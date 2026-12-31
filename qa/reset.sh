#!/usr/bin/env bash
# Back to the starting data: applications open, Application round, setup phase.
# --undecided leaves out the withdrawn, accepted, rejected and finalist examples.
set -euo pipefail
. "$(dirname "$0")/config.sh"
npx tsx qa/seed.ts "$@"
