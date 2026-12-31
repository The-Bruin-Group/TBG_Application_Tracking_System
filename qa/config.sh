# The QA stack's name and ports, for every script here. Each can be set from
# outside. The Supabase ones must match supabase/config.toml.
export QA_DB_CONTAINER="${QA_DB_CONTAINER:-supabase_db_tbg-antigravity-qa}"
export QA_SUPABASE_URL="${QA_SUPABASE_URL:-http://127.0.0.1:55321}"
export QA_APP_PORT="${QA_APP_PORT:-5174}"
export WORKER_PORT="${WORKER_PORT:-8788}"
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Nothing here may ever reach a real project.
case "$QA_SUPABASE_URL" in
  http://127.0.0.1:* | http://localhost:*) ;;
  *) echo "refusing: $QA_SUPABASE_URL is not a local Supabase stack" >&2; exit 1 ;;
esac
qa_psql() { docker exec -i "$QA_DB_CONTAINER" psql -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
