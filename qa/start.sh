#!/usr/bin/env bash
# Run the app on the test season: http://localhost:5174. Run setup.sh first.
set -euo pipefail
. "$(dirname "$0")/config.sh"
[ -f .env.qa ] || { echo "run qa/setup.sh first"; exit 1; }
docker ps --format '{{.Names}}' | grep -qx "$QA_DB_CONTAINER" || npx supabase start --workdir qa -x studio,realtime,edge-runtime,logflare,vector,imgproxy,postgres-meta,supavisor > /dev/null
mkdir -p client/dist # wrangler refuses to start without it
npm run build:worker
trap 'kill 0' EXIT
# If either stops, both do: half an app only looks slow to start.
(npx wrangler dev --port "$WORKER_PORT" --inspector-port 9230 --env-file .env.qa || kill 0) &
(npm run dev --workspace=client -- --mode qa --port "$QA_APP_PORT" --strictPort || kill 0) &
wait
