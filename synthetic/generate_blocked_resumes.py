#!/usr/bin/env python3
r"""
Name-blind resume generator for The Bruin Group ATS.

Produces the `name_blocked_resume` copies members see during the resume round:
the SAME resumes generate_resumes.py already made, with the identifying header
info -- name, phone, email, LinkedIn, GitHub, and location -- COVERED by solid
black redaction bars, the way a censored document looks. Everything below the
header (Education, Experience, Projects, Skills, ...) is untouched.

The text under each bar is NOT kept in the PDF: each bar is sized with
\settowidth (which measures the string in a discarded box) and the string never
reaches the page or the PDF's text/metadata layer, so a reviewer cannot select,
copy, or otherwise recover the name -- the resume is genuinely name-blind, it
just reads as redacted rather than blank.

Why redact the generated .tex instead of regenerating? Because the blocked copy
must be the SAME candidate as the real resume -- same experience, same projects,
same wording -- so a pairwise reviewer is comparing content, not noise. This
script therefore reads output/tex/*.tex (the finished, already page-fit sources)
and edits only the header, guaranteeing a byte-for-byte identical body. The bars
occupy the same header footprint the text did, so the one-page fit still holds.

Run generate_resumes.py FIRST -- this consumes its output/tex + output/manifest.csv.

Output (keyed 1:1 to the originals by manifest id / email):
    output/tex_blocked/{id}_blocked.tex
    output/pdf_blocked/{id}_blocked.pdf     (unless --no-pdf)
    output/manifest_blocked.csv             id, email, profile, template, tex, pdf

The blocked files are named `{id}_blocked` -- never the candidate's name -- so
nothing identifying leaks through the filename either.

Usage:
    python3 generate_blocked_resumes.py                 # redact + compile all
    python3 generate_blocked_resumes.py --no-pdf        # .tex only
    python3 generate_blocked_resumes.py --limit 5       # first 5, for a smoke test
"""

import argparse
import csv
import re
import sys
from pathlib import Path

# Reuse the original generator's compile + page-count machinery so behavior
# (tectonic invocation, one-page check) stays identical.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import generate_resumes as g  # noqa: E402

HERE = Path(__file__).resolve().parent
OUT = HERE / "output"
SRC_TEX = OUT / "tex"
BLK_TEX = OUT / "tex_blocked"
BLK_PDF = OUT / "pdf_blocked"

# The header is the ONLY place PII lives. In tech_minimal / executive it is the
# first `\begin{center}...\end{center}` block; in moderncv it is a set of
# preamble commands that \makecvtitle renders.
_CENTER_RE = re.compile(r"\\begin\{center\}.*?\\end\{center\}", re.DOTALL)
_MODERNCV_NAME_RE = re.compile(r"\\name\{[^}]*\}\{[^}]*\}")
# Every preamble command that carries PII in moderncv. \makecvtitle would render
# these; we empty/drop them and print our own black-bar header instead.
_MODERNCV_DROP_RE = re.compile(r"(?m)^\\(?:address|phone|email|social)\b.*\n")

# Injected once per file, right before \begin{document}. \piibar draws a solid
# black rule exactly as wide as its argument would be if typeset in the current
# font: \settowidth measures the string in a box that is then discarded, so the
# string never reaches the page. \piibar is only ever used in the document BODY
# (never in \name or any other command that feeds PDF-string metadata), so the
# measured name cannot leak into the PDF text or metadata layer. The deferred
# \hypersetup blanks the author/title/subject fields for good measure.
_PII_MACRO = (
    "\\newlength{\\piiw}%\n"
    "\\newcommand{\\piibar}[1]{\\settowidth{\\piiw}{#1}\\rule[-0.25ex]{\\piiw}{1.5ex}}%\n"
    "\\AtBeginDocument{\\hypersetup{pdfauthor={},pdftitle={},pdfsubject={}}}%\n"
)


def _inject_macro(tex: str) -> str:
    return tex.replace("\\begin{document}", _PII_MACRO + "\\begin{document}", 1)


def _bar_header(name: str, size: str, upper: bool) -> str:
    """A centered black-bar header: a name bar sized to the real name, over a
    fixed-width contact bar."""
    text = name.upper() if upper else name
    return (
        "\\begin{center}\n"
        f"    {{{size} \\textbf{{\\piibar{{{text}}}}}}} \\\\ \\vspace{{4pt}}\n"
        "    \\rule{0.55\\linewidth}{1.1ex}\n"
        "\\end{center}"
    )


def redact(tex: str, template: str, name: str) -> str:
    """Cover the identifying header info with solid black bars, leaving the whole
    resume body intact. `name` is used only to size the name bar (measured, never
    printed) so the bar matches the width the real name occupied."""
    tex = _inject_macro(tex)

    if template == "moderncv":
        # moderncv builds its header (and PDF author metadata) from \name + the
        # contact commands. Empty them so no PII or macro reaches that machinery,
        # then swap \makecvtitle for our own black-bar header printed in the body.
        tex = _MODERNCV_NAME_RE.sub(lambda _: "\\name{}{}", tex, count=1)
        tex = _MODERNCV_DROP_RE.sub("", tex)
        return tex.replace(
            "\\makecvtitle", _bar_header(name, r"\Huge", upper=False) + "\n\\bigskip", 1)

    # tech_minimal (\Huge) and executive (\LARGE, uppercase) both key off the
    # first center block: a name line and a contact line. Cover both with bars.
    size, upper = (r"\LARGE", True) if template == "executive" else (r"\Huge", False)
    return _CENTER_RE.sub(lambda _: _bar_header(name, size, upper), tex, count=1)


def main() -> int:
    ap = argparse.ArgumentParser(description="Generate name-blocked resumes.")
    ap.add_argument("--manifest", type=Path, default=OUT / "manifest.csv")
    ap.add_argument("--limit", type=int, help="Process at most N resumes.")
    ap.add_argument("--no-pdf", action="store_true", help="Emit .tex only, skip compile.")
    args = ap.parse_args()

    if not args.manifest.is_file():
        sys.exit(f"Manifest not found: {args.manifest} (run generate_resumes.py first).")
    if not SRC_TEX.is_dir():
        sys.exit(f"Source .tex not found: {SRC_TEX} (run generate_resumes.py first).")

    BLK_TEX.mkdir(parents=True, exist_ok=True)
    tectonic = g.shutil.which("tectonic")
    do_pdf = not args.no_pdf and tectonic is not None
    if not args.no_pdf and tectonic is None:
        print("WARNING: tectonic not found; generating .tex only.")
    if do_pdf:
        BLK_PDF.mkdir(parents=True, exist_ok=True)

    with args.manifest.open(newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    if args.limit:
        rows = rows[: args.limit]

    blocked_manifest, failures, overflow = [], [], []
    for row in rows:
        rid, template = row["id"], row["template"]
        src = SRC_TEX / row["tex"]
        if not src.is_file():
            failures.append(f"{rid} (missing {row['tex']})")
            continue

        redacted = redact(src.read_text(encoding="utf-8"), template, row["name"])

        stem = f"{rid}_blocked"
        tex_out = BLK_TEX / f"{stem}.tex"
        tex_out.write_text(redacted, encoding="utf-8")

        pdf_name = ""
        if do_pdf:
            ok, pdf_out, err = g.compile_one(tectonic, tex_out, BLK_PDF)
            if not ok:
                failures.append(f"{rid} (compile failed)")
                print(f"  FAILED compile: {tex_out.name}")
                continue
            if g.page_count(pdf_out) > 1:
                overflow.append(pdf_out.name)
            pdf_name = f"{stem}.pdf"

        blocked_manifest.append({
            "id": rid, "email": row["email"], "profile": row["profile"],
            "template": template, "tex": f"{stem}.tex", "pdf": pdf_name,
        })
        print(f"[{rid}] {template:12s} -> {stem}")

    if not blocked_manifest:
        sys.exit("Nothing produced -- check that output/tex/ is populated.")

    with (OUT / "manifest_blocked.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(blocked_manifest[0].keys()))
        w.writeheader()
        w.writerows(blocked_manifest)

    # Drop any aux/log tectonic leaves behind, matching the original script.
    if do_pdf:
        for junk in BLK_PDF.glob("*"):
            if junk.suffix != ".pdf":
                junk.unlink()
        made = len(list(BLK_PDF.glob("*.pdf")))
        print(f"\nCompiled {made}/{len(rows)} blocked PDFs -> {BLK_PDF}")
        if overflow:
            print(f"WARNING: spilled to a second page: {overflow}")
    print(f"Generated {len(blocked_manifest)} blocked .tex -> {BLK_TEX}")
    print(f"Manifest -> {OUT / 'manifest_blocked.csv'}")
    if failures:
        print(f"FAILED: {failures}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
