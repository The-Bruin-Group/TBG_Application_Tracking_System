#!/usr/bin/env bash
# Prints needed=false if a pull request changes only what the browser tests can't
# notice, and needed=true otherwise. It lists what is safe to skip, so anything
# new is tested until someone decides otherwise.
# Usage: browser-tests-needed.sh [base] [head]   (default: a merge commit and its base)
set -euo pipefail
changed="$(git diff --name-only --no-renames "${1:-HEAD^1}" "${2:-HEAD}")"
safe='^docs/|\.md$|^synthetic/|^(client|server)/.*/__tests__/|^db/tests/|^\.github/workflows/(db-migrate|deploy-cloudflare|load-test|supabase-keepalive)\.yml$'
if [ -n "$changed" ] && ! grep -qvE "$safe" <<< "$changed"; then echo needed=false; else echo needed=true; fi
