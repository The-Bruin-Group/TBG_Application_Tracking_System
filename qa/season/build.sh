#!/usr/bin/env bash
# Rebuild the saved files from applicants.json: resumes, blacked-out copies,
# answers and headshots. Only needed after changing that list (about a minute).
# Needs `tectonic` and `qpdf`. The PDFs differ slightly on every build, so commit
# them only when the people changed.
set -euo pipefail
cd "$(dirname "$0")"
GEN="$PWD/../../synthetic"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
pids=()
for part in 0 1 2 3; do
  mkdir "$TMP/$part"
  cp "$GEN"/generate_*.py "$TMP/$part"
  python3 -c "import json,sys; p=json.load(open('applicants.json')); json.dump(p[$part::4], open('$TMP/$part/people.json','w'))"
  (cd "$TMP/$part" && {
    python3 generate_resumes.py --people people.json --seed "2026$part"
    python3 generate_blocked_resumes.py
    python3 generate_responses.py --seed 2026
  } > log 2>&1 || { cat log; exit 1; }) &
  pids+=($!)
done
for pid in "${pids[@]}"; do wait "$pid"; done

rm -rf resumes blocked && mkdir resumes blocked
for f in "$TMP"/*/output/pdf/*.pdf; do n="$(basename "$f")"; cp "$f" "resumes/${n%%_*}.pdf"; done
for f in "$TMP"/*/output/pdf_blocked/*.pdf; do n="$(basename "$f")"; cp "$f" "blocked/${n%%_*}.pdf"; done
python3 - "$TMP" <<'PY'
import glob, json, sys
rows = [r for f in glob.glob(sys.argv[1] + '/*/output/responses.json') for r in json.load(open(f))]
answers = {r['id']: {'why_tbg': r['why_tbg'], 'why_consulting': r['why_consulting']} for r in sorted(rows, key=lambda r: r['id'])}
open('answers.json', 'w').write(json.dumps(answers, indent=2, ensure_ascii=False) + '\n')
PY
node headshots.mjs
echo "$(ls resumes | wc -l) resumes, $(ls blocked | wc -l) blacked-out copies, $(ls headshots | wc -l) headshots"
for f in resumes/*.pdf blocked/*.pdf; do [ "$(qpdf --show-npages "$f")" = 1 ] || { echo "$f is not one page"; exit 1; }; done
