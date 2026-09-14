-- Everything the admin pairwise tools plan from, in one read.
--
-- The generator, preview, rebalance and coverage summary each read every
-- comparison, eligible application and staff account in the cycle, and the
-- browser did it in pages of 1,000 — about 60 requests per read for a cycle of
-- 60,000 comparisons. Behind the Worker that is more than the free plan's 50
-- subrequests, and parsing the result would blow its 10 ms CPU budget. So the
-- database builds the whole snapshot as one JSON value and the Worker passes
-- the body through without parsing it.
--
-- Each table comes as its column names once and then its rows as plain arrays
-- — {"columns": [...], "rows": [[...], ...]} — rather than an object per row
-- repeating every key, which roughly halves the size. Rows are ordered by id,
-- so a plan computed from the snapshot is deterministic. Applications are the
-- whole cycle (the tools filter stage, status and pool themselves); reviewers
-- are every admin and member account, as the tools read them before, with
-- is_active so they can tell.
--
-- SECURITY INVOKER, callable only by the service role (checked in the body as
-- well as by grants, because CI grants every function to authenticated). The
-- Worker checks the actor is an admin first.
--
-- db/schema.sql carries the same definition.

begin;

create or replace function pairwise_admin_snapshot(p_cycle uuid)
returns json
language plpgsql
stable
security invoker
set search_path = public
as $$
begin
  if coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'pairwise_admin_snapshot is callable only by the service role' using errcode = '42501';
  end if;

  return json_build_object(
    'comparisons', json_build_object(
      'columns', json_build_array('id', 'pool', 'reviewer_id', 'application_a_id', 'application_b_id', 'submitted_at'),
      'rows', coalesce((
        select json_agg(json_build_array(
                 c.id, c.pool, c.reviewer_id, c.application_a_id, c.application_b_id, c.submitted_at
               ) order by c.id)
        from pairwise_comparisons c
        where c.cycle_id = p_cycle
      ), '[]'::json)
    ),
    'applications', json_build_object(
      'columns', json_build_array('id', 'pool', 'cohort', 'standing', 'grad_year', 'stage', 'status'),
      'rows', coalesce((
        select json_agg(json_build_array(
                 a.id, a.pool, a.cohort, a.standing, a.grad_year, a.stage, a.status
               ) order by a.id)
        from applications a
        where a.cycle_id = p_cycle
      ), '[]'::json)
    ),
    'reviewers', json_build_object(
      'columns', json_build_array('id', 'full_name', 'email', 'role', 'is_active'),
      'rows', coalesce((
        select json_agg(json_build_array(
                 u.id, u.full_name, u.email, u.role, u.is_active
               ) order by u.id)
        from users u
        where u.role in ('admin', 'member')
      ), '[]'::json)
    )
  );
end;
$$;

revoke all on function pairwise_admin_snapshot(uuid) from public, anon, authenticated;
grant execute on function pairwise_admin_snapshot(uuid) to service_role;

comment on function pairwise_admin_snapshot(uuid) is
  'Comparisons, applications and staff for the admin pairwise tools, as one JSON value. Service role only.';

commit;
