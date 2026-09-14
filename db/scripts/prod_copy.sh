#!/usr/bin/env bash
# ===========================================================================
# A local copy of production, for testing a branch against real data.
#
#   PROD_DB_URL=... db/scripts/prod_copy.sh dump     # read-only dump of prod
#   db/scripts/prod_copy.sh restore                  # load it into local Supabase
#   db/scripts/prod_copy.sh env                      # write the localdb env files
#   db/scripts/prod_copy.sh clean                    # delete the dump files
#
# Then run the app against it:
#   npm run build:worker && npx wrangler dev --port 8787 --env-file .env.localdb
#   npm run dev --workspace=client -- --mode localdb
#
# The only thing that ever touches prod is `dump`, and pg_dump only reads (it
# runs in a READ ONLY transaction). Everything else refuses any database that
# isn't the local stack on 127.0.0.1.
#
# The dump holds real applicant data and password hashes, so it goes to
# PRODCOPY_DIR (default ~/.tbg-prodcopy, mode 700) — outside the repo. Run
# `clean` and `supabase stop --no-backup` when you're done testing.
#
# Requires: a running local stack (`npx supabase start`, Postgres 17 per
# supabase/config.toml) and Postgres 17.6+ client tools. Homebrew's
# postgresql@18 is used automatically when installed.
#
# PROD_DB_URL must be the session pooler URL
# (postgresql://postgres.<ref>:<password>@aws-1-us-east-2.pooler.supabase.com:5432/postgres):
# the direct db.<ref>.supabase.co host is IPv6-only.
# ===========================================================================
set -euo pipefail

MODE="${1:-}"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
DIR="${PRODCOPY_DIR:-$HOME/.tbg-prodcopy}"
LOCAL="postgresql://postgres:postgres@127.0.0.1:54322/postgres"
# supabase_admin owns the auth and storage schemas on the local stack.
ADMIN="postgresql://supabase_admin:postgres@127.0.0.1:54322/postgres"

if [ -d /opt/homebrew/opt/postgresql@18/bin ]; then
  export PATH="/opt/homebrew/opt/postgresql@18/bin:$PATH"
fi

die() { echo "ERROR: $*" >&2; exit 1; }
step() { echo "== $*"; }
local_psql() { psql "$LOCAL" -v ON_ERROR_STOP=1 -q "$@"; }
admin_psql() { psql "$ADMIN" -v ON_ERROR_STOP=1 -q "$@"; }

require_local_stack() {
  pg_isready -q -h 127.0.0.1 -p 54322 || die "local Supabase isn't running — run: npx supabase start"
}

dump() {
  [ -n "${PROD_DB_URL:-}" ] || die "PROD_DB_URL is not set (the session pooler URL)"
  case "$PROD_DB_URL" in
    *127.0.0.1*|*localhost*) die "PROD_DB_URL points at this machine; dump reads from prod" ;;
  esac

  mkdir -p "$DIR" && chmod 700 "$DIR"
  step "dumping prod into $DIR (read-only)"
  # public: schema, data, and grants. Owners are dropped; the local objects
  # belong to whoever restores them.
  pg_dump "$PROD_DB_URL" --schema=public --no-owner -f "$DIR/public.sql"
  # auth and storage: rows only. The local stack creates those schemas itself,
  # from its own (slightly different) versions of Auth and Storage.
  pg_dump "$PROD_DB_URL" --data-only --table=auth.users --table=auth.identities -f "$DIR/auth.sql"
  # Bucket settings as JSON rather than COPY: prod's storage.buckets has columns
  # the local Storage version may not, so restore picks out the ones it needs.
  psql "$PROD_DB_URL" -v ON_ERROR_STOP=1 -Atc \
    "select coalesce(json_agg(json_build_object('id', id, 'name', name, 'public', public,
       'file_size_limit', file_size_limit, 'allowed_mime_types', allowed_mime_types)), '[]')
     from storage.buckets" > "$DIR/buckets.json"
  chmod 600 "$DIR"/*
  step "done — now run: db/scripts/prod_copy.sh restore"
}

restore() {
  for f in public.sql auth.sql buckets.json; do
    [ -f "$DIR/$f" ] || die "$DIR/$f is missing — run dump first"
  done
  require_local_stack

  if [ "${YES:-}" != "1" ]; then
    read -r -p "This wipes the LOCAL Supabase database and loads the prod copy. Continue? [y/N] " answer
    [ "$answer" = "y" ] || [ "$answer" = "Y" ] || die "aborted"
  fi

  step "1. reset the local database"
  (cd "$REPO" && npx supabase db reset --local)

  step "2. auth users and identities"
  # First: public.users.id references auth.users, and pg_dump adds that foreign
  # key after loading the data — adding it checks every row already there.
  admin_psql -f "$DIR/auth.sql" > /dev/null

  step "3. what the public dump assumes exists"
  # Prod keeps citext in schema public. app_backend (migration 034) is named in
  # the grants of dumps taken before migration 20260914200000 dropped it; locally
  # it only needs to exist for those, so it can't log in.
  local_psql -c 'create extension if not exists citext with schema public'
  admin_psql -c "do \$\$ begin
    if not exists (select 1 from pg_roles where rolname = 'app_backend') then create role app_backend nologin; end if;
  end \$\$"

  step "4. public schema and data"
  # The schema exists on any Supabase database already. The supabase_admin
  # default privileges can't be set by postgres, and the local stack has them.
  grep -v -e '^CREATE SCHEMA public;$' -e 'DEFAULT PRIVILEGES FOR ROLE supabase_admin' "$DIR/public.sql" \
    | local_psql > /dev/null

  step "5. storage bucket settings (file contents are not copied)"
  # An upsert: `supabase db reset` recreates buckets from config.toml, and
  # Storage forbids deleting them in SQL.
  admin_psql -v buckets="$(cat "$DIR/buckets.json")" <<'SQL'
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
select id, name, public, file_size_limit, allowed_mime_types
from jsonb_to_recordset(:'buckets'::jsonb)
  as b(id text, name text, public boolean, file_size_limit bigint, allowed_mime_types text[])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
SQL

  step "6. the signup trigger, which lives on auth.users and isn't in the public dump"
  admin_psql -c 'set client_min_messages = warning;
    drop trigger if exists on_auth_user_created on auth.users;
    create trigger on_auth_user_created after insert on auth.users
      for each row execute function public.handle_new_user();'

  step "7. this branch's migrations"
  # The copied schema_migrations table says what prod has, so exactly this
  # branch's migrations are pending.
  (cd "$REPO" && DATABASE_URL="$LOCAL" db/migrate.sh apply)

  step "done — sign in with the account's prod password; auth emails go to http://127.0.0.1:54324"
}

write_env() {
  require_local_stack
  local status
  status="$(cd "$REPO" && npx supabase status -o json 2> /dev/null)"
  field() { printf '%s' "$status" | python3 -c "import json,sys; print(json.load(sys.stdin)['$1'])"; }

  # Both files match the .env.* rule in .gitignore. The keys are the Supabase
  # CLI's fixed demo keys. No Google or Resend keys, on purpose: testing locally
  # must not email applicants or write to Drive.
  cat > "$REPO/.env.localdb" <<EOF
# Worker env for the local copy of prod (db/scripts/prod_copy.sh).
# npm run build:worker && npx wrangler dev --port 8787 --env-file .env.localdb
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_ANON_KEY=$(field ANON_KEY)
SUPABASE_SERVICE_ROLE_KEY=$(field SERVICE_ROLE_KEY)
SUPABASE_JWT_SECRET=$(field JWT_SECRET)
EOF
  cat > "$REPO/client/.env.localdb" <<EOF
# Client env for the local copy of prod (db/scripts/prod_copy.sh).
# npm run dev --workspace=client -- --mode localdb
VITE_SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_ANON_KEY=$(field ANON_KEY)
EOF
  step "wrote .env.localdb and client/.env.localdb"
}

case "$MODE" in
  dump) dump ;;
  restore) restore ;;
  env) write_env ;;
  clean) rm -rf "$DIR" && step "deleted $DIR" ;;
  *) sed -n '3,28p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
