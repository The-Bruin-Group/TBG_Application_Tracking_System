-- ===========================================================================
-- Structural fingerprint of the application schema, one fact per line, sorted.
--
-- Used by db/tests/ci/check_schema_drift.sh to compare a database built from
-- db/schema.sql against one built by replaying db/migrations. Two databases
-- with the same fingerprint have the same tables, columns, constraints,
-- indexes, triggers, functions (signature, attributes and body), views,
-- policies, enum labels, and privileges.
--
-- Deliberately NOT part of the fingerprint:
--   * column position — ALTER TABLE ... ADD COLUMN appends while CREATE TABLE
--     places columns inline, so position differs harmlessly between the two
--     build paths. Columns are listed by name.
--   * ownership, comments, and row data (seed rows, storage.buckets rows).
--   * whitespace and `--` comments inside function bodies.
--   * the auth/storage stand-in tables from 00_auth_shim.sql — only what the
--     app itself attaches to them (triggers, policies) is compared.
--
-- Run with: psql -X -At -f schema_fingerprint.sql
-- ===========================================================================

with
app_rel as (
  select c.oid, c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity,
         c.relacl, c.reloptions, n.nspname
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
),
app_fn as (
  -- Functions an extension installed into public (citext's max(), pgcrypto's
  -- pgp_*) belong to the extension, not the app, and are left out.
  select p.*, n.nspname
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and not exists (
      select 1 from pg_depend d
      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
    )
),
facts(line) as (
  -- Enum types and their labels, in declared order (order is semantic).
  select format('enum %s [%s]', t.typname,
                string_agg(e.enumlabel, ', ' order by e.enumsortorder))
  from pg_type t
  join pg_namespace n on n.oid = t.typnamespace and n.nspname = 'public'
  join pg_enum e on e.enumtypid = t.oid
  group by t.typname

  -- Tables, with row-level security switches.
  union all
  select format('table %s rls=%s force_rls=%s', relname, relrowsecurity, relforcerowsecurity)
  from app_rel where relkind in ('r', 'p')

  -- Columns by name: type, nullability, default, generation.
  union all
  select format('column %s.%s %s%s%s%s', r.relname, a.attname,
                format_type(a.atttypid, a.atttypmod),
                case when a.attnotnull then ' not null' else '' end,
                coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), ''),
                case a.attgenerated when 's' then ' generated stored' else '' end)
  from app_rel r
  join pg_attribute a on a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
  left join pg_attrdef d on d.adrelid = r.oid and d.adnum = a.attnum
  where r.relkind in ('r', 'p', 'v')

  -- Constraints, by name and definition. Names matter: a later migration's
  -- `drop constraint if exists <name>` silently does nothing on a mismatch.
  union all
  select format('constraint %s.%s %s', r.relname, co.conname, pg_get_constraintdef(co.oid))
  from app_rel r
  join pg_constraint co on co.conrelid = r.oid

  -- Indexes (including those backing constraints).
  union all
  select format('index %s', pg_get_indexdef(i.indexrelid))
  from app_rel r
  join pg_index i on i.indrelid = r.oid

  -- Triggers the app attaches anywhere, including to auth.users.
  union all
  select format('trigger %s', pg_get_triggerdef(tg.oid))
  from pg_trigger tg
  join pg_class c on c.oid = tg.tgrelid
  join pg_namespace n on n.oid = c.relnamespace
  where not tg.tgisinternal
    and n.nspname in ('public', 'auth', 'storage')

  -- Views: definition and options such as security_barrier.
  union all
  select format('view %s options=%s md5=%s', relname, coalesce(reloptions::text, '{}'),
                md5(pg_get_viewdef(oid, true)))
  from app_rel where relkind = 'v'

  -- Functions: signature and attributes, then a hash of the normalized body.
  union all
  select format('function %s(%s) returns %s lang=%s secdef=%s volatility=%s config=%s',
                f.proname, pg_get_function_identity_arguments(f.oid),
                pg_get_function_result(f.oid), l.lanname, f.prosecdef, f.provolatile,
                coalesce(f.proconfig::text, '{}'))
  from app_fn f
  join pg_language l on l.oid = f.prolang
  union all
  select format('function-body %s(%s) md5=%s', f.proname,
                pg_get_function_identity_arguments(f.oid),
                md5(btrim(regexp_replace(regexp_replace(f.prosrc, '--[^\n]*', '', 'g'), '\s+', ' ', 'g'))))
  from app_fn f

  -- RLS policies on app tables and on storage.objects (the bucket policies).
  union all
  select format('policy %s.%s.%s %s %s to %s using (%s) check (%s)',
                schemaname, tablename, policyname, cmd, permissive, roles,
                coalesce(qual, ''), coalesce(with_check, ''))
  from pg_policies
  where schemaname in ('public', 'storage')

  -- Privileges: tables/views, individual columns, functions.
  union all
  select format('acl %s %s', relname, coalesce(relacl::text, '{}'))
  from app_rel where relkind in ('r', 'p', 'v')
  union all
  select format('column-acl %s.%s %s', r.relname, a.attname, a.attacl::text)
  from app_rel r
  join pg_attribute a on a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
  where a.attacl is not null
  union all
  select format('function-acl %s(%s) %s', proname, pg_get_function_identity_arguments(oid),
                coalesce(proacl::text, '{}'))
  from app_fn

  -- Default privileges: what the NEXT table, sequence or function gets. A drift
  -- here is invisible in every existing object's ACL until someone adds one.
  union all
  select format('default-acl %s %s %s %s',
                pg_get_userbyid(d.defaclrole),
                coalesce(n.nspname, '(global)'),
                d.defaclobjtype,
                d.defaclacl::text)
  from pg_default_acl d
  left join pg_namespace n on n.oid = d.defaclnamespace
)
select line from facts order by line;
