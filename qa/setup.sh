#!/usr/bin/env bash
# Build the whole test season: local Supabase, the schema, then everyone in it.
# Run it first, and again when db/schema.sql changes. Needs Docker.
set -euo pipefail
. "$(dirname "$0")/config.sh"

npx supabase start --workdir qa -x studio,realtime,edge-runtime,logflare,vector,imgproxy,postgres-meta,supavisor > /dev/null
status="$(npx supabase status --workdir qa -o json 2> /dev/null)"
field() { node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8"))[process.argv[1]]' "$1" <<< "$status"; }
# Both are gitignored. The keys are the Supabase CLI's fixed demo keys. No Resend
# or Google keys, on purpose: nothing here may send an email.
cat > .env.qa <<ENV
SUPABASE_URL=$QA_SUPABASE_URL
SUPABASE_ANON_KEY=$(field ANON_KEY)
SUPABASE_SERVICE_ROLE_KEY=$(field SERVICE_ROLE_KEY)
SUPABASE_JWT_SECRET=$(field JWT_SECRET)
ALLOWED_ORIGINS=http://localhost:$QA_APP_PORT
ENV
cat > client/.env.qa <<ENV
VITE_SUPABASE_URL=$QA_SUPABASE_URL
VITE_SUPABASE_ANON_KEY=$(field ANON_KEY)
ENV

echo "set client_min_messages=warning; drop trigger if exists on_auth_user_created on auth.users; drop schema public cascade; create schema public;" | qa_psql
qa_psql < db/tests/ci/01_grants.sql
(echo "set client_min_messages=warning;"; cat db/schema.sql) | qa_psql
# The API remembers the old schema until told.
echo "notify pgrst, 'reload schema'" | qa_psql
npx tsx qa/seed.ts
