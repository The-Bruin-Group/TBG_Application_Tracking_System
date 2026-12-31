#!/usr/bin/env python3
"""
Synthetic resume uploader for The Bruin Group ATS.

Takes the resumes generated under `output/pdf/` and pushes them into the
Supabase `documents` bucket, then records one `documents` row per file so the
app can serve them. This is the admin-side stand-in for the upload an applicant
normally performs from the application form -- same bucket, same path
convention (`{application_id}/{kind}.pdf`), so a resume loaded here is
indistinguishable from one uploaded for real.

Ordering matters: the written responses must exist as `applications` rows FIRST,
because that is what the resumes join to (by EMAIL, within the cycle). Import
applications through the ATS before running this script to attach resumes.

Credentials:
  Requires a SERVICE-ROLE key -- uploading into the bucket and writing
  `documents` rows both bypass row-level security.

    export SUPABASE_URL="http://127.0.0.1:55321"            # local only; anything else is refused
    export SUPABASE_SERVICE_ROLE_KEY="<service_role key>"   # from `npx supabase status`

Usage:
    python3 upload_resumes.py --dry-run        # show what would happen, write nothing
    python3 upload_resumes.py                   # upload resumes + write documents rows
    python3 upload_resumes.py --name-blocked    # also upload the redacted copies (manifest_blocked.csv)
    python3 upload_resumes.py --limit 5         # first 5 only, for a smoke test

Idempotent: re-running upserts (files with x-upsert, rows on the
application_id+kind unique key), so a partial run is safe to repeat.
"""

import argparse
import csv
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "output"
REPO_ROOT = HERE.parent
BUCKET_DEFAULT = "documents"
CONTENT_TYPE = "application/pdf"

# The kinds this script knows how to write, matching the `document_kind` enum.
# `name_blocked_resume` is what members see during the name-blind resume round;
# with --name-blocked it comes from the redacted set (generate_blocked_resumes.py),
# so the file members see genuinely has no name/contact info -- not the raw resume.
RESUME_KIND = "resume"
NAME_BLOCKED_KIND = "name_blocked_resume"


# --------------------------------------------------------------------------- #
# Config
# --------------------------------------------------------------------------- #

def load_dotenv(path: Path) -> None:
    """Populate os.environ from a KEY=VALUE .env. A NON-EMPTY shell value still
    wins (so a service-role key supplied on the command line overrides .env), but
    a variable that is unset OR exported as an empty string is filled from .env.
    Treating empty as absent matters: `export SUPABASE_URL=` (or a leftover empty
    export) would otherwise shadow .env and read as 'not set', since a plain
    setdefault only skips keys that are truly absent."""
    if not path.is_file():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip().strip('"').strip("'")
        if not os.environ.get(key):        # unset or empty -> take the .env value
            os.environ[key] = value


def project_origin(url: str) -> str:
    """The project origin (scheme://host), stripped of any path. SUPABASE_URL in
    the repo .env is configured for the frontend client and ends in `/rest/v1/`;
    we build the /rest/v1 and /storage/v1 paths ourselves, so we only want the
    origin here."""
    parts = urllib.parse.urlsplit(url.strip())
    if not parts.scheme or not parts.netloc:
        return ""
    return f"{parts.scheme}://{parts.netloc}"


def resolve_config() -> tuple[str, str]:
    load_dotenv(REPO_ROOT / ".env")
    base = project_origin(os.environ.get("SUPABASE_URL", ""))
    key = (
        os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        or os.environ.get("SUPABASE_SERVICE_KEY")
        or ""
    )
    if not base:
        sys.exit("SUPABASE_URL is not set (looked in the shell env and ../.env).")
    # Never a real project: this writes past every access rule, and .env can hold
    # the live site's address.
    if urllib.parse.urlsplit(base).hostname not in ("127.0.0.1", "localhost"):
        sys.exit(f"Refusing to upload to {base}: only a local Supabase stack (http://127.0.0.1:...) is allowed.")
    if not key:
        sys.exit(
            "No service-role key found. Set SUPABASE_SERVICE_ROLE_KEY "
            "(Dashboard > Project Settings > API > service_role). The anon key "
            "cannot upload files or write documents rows."
        )
    return base, key


# --------------------------------------------------------------------------- #
# Tiny HTTP layer (stdlib only, to match the other synthetic scripts)
# --------------------------------------------------------------------------- #

def _request(method: str, url: str, headers: dict, data: bytes | None):
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except urllib.error.URLError as e:
        sys.exit(f"Cannot reach {url}: {e.reason}")


def rest_get(base: str, key: str, path: str, query: dict) -> list:
    """A PostgREST GET, paginated so this scales past the default row cap."""
    rows: list = []
    limit, offset = 1000, 0
    while True:
        q = dict(query, limit=str(limit), offset=str(offset))
        url = f"{base}/rest/v1/{path}?{urllib.parse.urlencode(q)}"
        status, body = _request("GET", url, {
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "Accept": "application/json",
        }, None)
        if status >= 300:
            sys.exit(f"GET {path} failed ({status}): {body.decode(errors='replace')}")
        batch = json.loads(body or b"[]")
        rows.extend(batch)
        if len(batch) < limit:
            return rows
        offset += limit


def upload_object(base: str, key: str, bucket: str, obj_path: str, blob: bytes) -> None:
    url = f"{base}/storage/v1/object/{bucket}/{urllib.parse.quote(obj_path)}"
    status, body = _request("POST", url, {
        "apikey": key,
        "Authorization": f"Bearer {key}",
        "Content-Type": CONTENT_TYPE,
        "x-upsert": "true",
    }, blob)
    if status >= 300:
        raise RuntimeError(f"upload {obj_path} -> {status}: {body.decode(errors='replace')}")


def upsert_document(base: str, key: str, row: dict) -> None:
    # Merge on the (application_id, kind) unique key so a re-run updates the
    # existing row instead of erroring on the conflict.
    url = f"{base}/rest/v1/documents?on_conflict=application_id,kind"
    status, body = _request("POST", url, {
        "apikey": key,
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates,return=minimal",
    }, json.dumps(row).encode())
    if status >= 300:
        raise RuntimeError(f"documents row -> {status}: {body.decode(errors='replace')}")


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #

def main() -> None:
    ap = argparse.ArgumentParser(description="Upload synthetic resumes to Supabase.")
    ap.add_argument("--manifest", type=Path, default=OUT / "manifest.csv")
    ap.add_argument("--pdf-dir", type=Path, default=OUT / "pdf")
    ap.add_argument("--bucket", default=BUCKET_DEFAULT)
    ap.add_argument("--cycle", help="Cycle UUID (default: the active cycle).")
    ap.add_argument("--name-blocked", action="store_true",
                    help="Also upload each candidate's redacted resume as "
                         "name_blocked_resume (from the blocked manifest below).")
    ap.add_argument("--blocked-manifest", type=Path, default=OUT / "manifest_blocked.csv",
                    help="Manifest of redacted resumes (from generate_blocked_resumes.py).")
    ap.add_argument("--blocked-pdf-dir", type=Path, default=OUT / "pdf_blocked")
    ap.add_argument("--limit", type=int, help="Process at most N manifest rows.")
    ap.add_argument("--dry-run", action="store_true",
                    help="Report what would happen; write nothing.")
    args = ap.parse_args()

    if not args.manifest.is_file():
        sys.exit(f"Manifest not found: {args.manifest} (run generate_responses.py first).")

    base, key = resolve_config()

    # Which cycle are we loading into?
    if args.cycle:
        cycle_id = args.cycle
    else:
        cycles = rest_get(base, key, "cycles", {"select": "id", "is_active": "eq.true"})
        if not cycles:
            sys.exit("No active cycle. Pass --cycle <uuid> or activate a cycle first.")
        cycle_id = cycles[0]["id"]

    # email -> application_id for this cycle. This is the join the resumes hang on.
    apps = rest_get(base, key, "applications",
                    {"select": "id,email", "cycle_id": f"eq.{cycle_id}"})
    app_by_email = {a["email"].strip().lower(): a["id"] for a in apps if a.get("email")}
    print(f"Cycle {cycle_id}: {len(app_by_email)} applications on file.")

    kinds = [RESUME_KIND] + ([NAME_BLOCKED_KIND] if args.name_blocked else [])

    with args.manifest.open(newline="") as f:
        rows = list(csv.DictReader(f))
    if args.limit:
        rows = rows[: args.limit]

    # The redacted resumes live in a separate manifest, keyed by the same id.
    # Each kind therefore sources its own file: resume from --pdf-dir, and
    # name_blocked_resume from the redacted set -- never the same bytes.
    blocked_by_id: dict[str, Path] = {}
    if args.name_blocked:
        if not args.blocked_manifest.is_file():
            sys.exit(f"--name-blocked needs {args.blocked_manifest} "
                     "(run generate_blocked_resumes.py first).")
        with args.blocked_manifest.open(newline="") as f:
            for br in csv.DictReader(f):
                if br.get("pdf"):
                    blocked_by_id[br["id"]] = args.blocked_pdf_dir / br["pdf"]

    def source_for(kind: str, row: dict) -> Path | None:
        if kind == NAME_BLOCKED_KIND:
            return blocked_by_id.get(row["id"])
        name = (row.get("pdf") or "").strip()
        return (args.pdf_dir / name) if name else None

    uploaded = written = 0
    skipped_no_app: list[str] = []
    skipped_no_file: list[str] = []
    errors: list[str] = []

    for row in rows:
        email = (row.get("email") or "").strip().lower()
        app_id = app_by_email.get(email)

        if not app_id:
            skipped_no_app.append(email or f"(row {row.get('id')})")
            continue

        for kind in kinds:
            src = source_for(kind, row)
            if src is None or not src.is_file():
                skipped_no_file.append(f"{email} [{kind}] -> {src.name if src else '(no file)'}")
                continue
            blob = src.read_bytes()
            if not blob:
                skipped_no_file.append(f"{email} [{kind}] -> {src.name} (empty file)")
                continue

            storage_path = f"{app_id}/{kind}.pdf"
            if args.dry_run:
                print(f"  [dry-run] {email:32} {kind:20} {src.name} -> {storage_path}")
                continue
            try:
                upload_object(base, key, args.bucket, storage_path, blob)
                uploaded += 1
                upsert_document(base, key, {
                    "application_id": app_id,
                    "kind": kind,
                    "storage_path": storage_path,
                    "filename": src.name,
                    "content_type": CONTENT_TYPE,
                    "byte_size": len(blob),
                })
                written += 1
            except RuntimeError as e:
                errors.append(f"{email} [{kind}]: {e}")

    # ---- summary ------------------------------------------------------------
    print("\n--- summary ---")
    print(f"manifest rows processed : {len(rows)}")
    if args.dry_run:
        eligible = sum(
            1 for r in rows
            if app_by_email.get((r.get('email') or '').strip().lower())
            for kind in kinds
            if (s := source_for(kind, r)) is not None and s.is_file()
        )
        print(f"would upload            : {eligible} files "
              f"across {len(kinds)} kind(s)")
    else:
        print(f"files uploaded          : {uploaded}")
        print(f"documents rows written  : {written}")
    if skipped_no_app:
        print(f"skipped, no application : {len(skipped_no_app)} "
              f"(import responses.csv first) e.g. {skipped_no_app[:3]}")
    if skipped_no_file:
        print(f"skipped, no pdf file    : {len(skipped_no_file)} e.g. {skipped_no_file[:3]}")
    if errors:
        print(f"errors                  : {len(errors)}")
        for e in errors[:10]:
            print(f"    {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
