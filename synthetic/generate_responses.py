#!/usr/bin/env python3
"""
Synthetic application-response generator for The Bruin Group ATS.

Reads the resume manifest (output/manifest.csv) and, for each candidate,
writes answers to the two scored application questions:

    why_tbg         -> "Why The Bruin Group?"   (<= 250 words)
    why_consulting  -> "Why Consulting?"         (<= 250 words)

Essays are assembled from large fragment pools, personalized by the candidate's
major and career profile, and vary in QUALITY (strong / solid / weak) so the
pool looks like a real applicant round for testing scoring + deliberation.

Output (alongside the resumes, keyed 1:1 by manifest id / email):
    output/responses.csv    Import-ready for the ATS spreadsheet importer. Column
                            HEADERS are the human-readable application questions
                            ("First Name", "Why The Bruin Group?", ...) so the
                            importer's fuzzy header matcher auto-maps them. The
                            per-essay word counts are diagnostic only and live in
                            the JSON, NOT the CSV -- keeping a numeric column next
                            to the essays is what previously let the importer map
                            "Why The Bruin Group?" to a word count instead of the
                            actual answer.
    output/responses.json   Full data (incl. word counts, profile, transfer flag)
                            as a list of objects, for inspection.

Usage:
    python3 generate_responses.py                 # reads output/manifest.csv
    python3 generate_responses.py --manifest X    # custom manifest path
    python3 generate_responses.py --seed 7        # reproducible
"""

import argparse
import csv
import json
import random
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "output"
WORD_LIMIT = 250

# --------------------------------------------------------------------------- #
# Personalization by career profile
# --------------------------------------------------------------------------- #

PROFILE_LENS = {
    "consulting": "a structured, hypothesis-driven approach to problem solving",
    "finance":    "a quantitative, valuation-minded lens",
    "tech":       "a systems-oriented, technical perspective",
    "data":       "a data-driven, analytical toolkit",
    "general":    "strong communication and a creative, client-first instinct",
}

PROFILE_FIELD = {
    "consulting": "strategy and operations",
    "finance":    "finance and corporate strategy",
    "tech":       "technology and product",
    "data":       "analytics and data science",
    "general":    "marketing and business operations",
}

# --------------------------------------------------------------------------- #
# WHY THE BRUIN GROUP -- fragment pools
# --------------------------------------------------------------------------- #

TBG_HOOK = [
    "The Bruin Group stood out to me as the rare campus organization where students take on real, high-stakes engagements for actual clients rather than hypothetical case packets.",
    "What first drew me to The Bruin Group was its reputation for pairing rigorous, client-facing casework with a genuinely tight-knit community of driven Bruins.",
    "I want to join The Bruin Group because it offers something I have struggled to find elsewhere at UCLA: the chance to deliver tangible impact for real clients while still an undergraduate.",
    "The Bruin Group's model of consulting for organizations across a range of industries is exactly the kind of hands-on, high-ownership experience I have been looking for.",
    "The Bruin Group appealed to me the moment I learned that its members own client relationships end to end, from scoping the problem to presenting the final recommendation.",
    "I am applying to The Bruin Group because few organizations on campus combine real consulting work, a serious commitment to member development, and a community that clearly enjoys the work together.",
]

TBG_COMMUNITY = [
    "I am equally drawn to the mentorship structure, where experienced members invest in developing newer analysts through casework, feedback, and honest coaching.",
    "The culture of collaboration and the alumni network across top firms make TBG a place where I am confident I would grow quickly and be pushed by my peers.",
    "Talking with current members, I was struck by how genuinely they support one another; it read as a team that holds a high bar while still having each other's backs.",
    "What sealed it for me was the sense of community: a group of ambitious students who take the work seriously without taking themselves too seriously.",
    "The emphasis on professional development, from case workshops to mock interviews, tells me TBG is invested in its members long after they are recruited.",
]

TBG_CONTRIBUTE = [
    "As a {major} student, I would bring {lens} to every engagement, and I am eager to learn the parts of consulting that a classroom cannot teach.",
    "Coming from a {major} background, I would contribute {lens}, along with a willingness to do the unglamorous work that good client deliverables require.",
    "My work in {field} has given me {lens}, and I want to sharpen it against the kind of ambiguous, real-world problems TBG takes on.",
    "I would join with {lens} and a track record of following through on commitments, whether in the classroom or on a team.",
]

TBG_CLOSE = [
    "Joining The Bruin Group would let me sharpen my problem solving while contributing to work that genuinely matters, and that combination is why it is my top choice.",
    "More than a resume line, TBG represents the community and the caliber of work I want to be part of for the rest of my time at UCLA.",
    "I am confident I would give a great deal to The Bruin Group, and I am just as confident it would make me a far sharper thinker in return.",
    "I would be thrilled to earn a place on the team and to prove that I can meet the standard TBG sets for its members.",
]

# --------------------------------------------------------------------------- #
# WHY CONSULTING -- fragment pools
# --------------------------------------------------------------------------- #

CONS_HOOK = [
    "Consulting appeals to me because it turns ambiguous, open-ended problems into structured, defensible recommendations, and that kind of thinking genuinely energizes me.",
    "I am drawn to consulting for its breadth: the ability to work across industries and functions instead of committing to a single narrow lane this early in my career.",
    "What excites me about consulting is the blend of analytical rigor and human persuasion; you have to be equally comfortable with a spreadsheet and a difficult client conversation.",
    "Consulting sits at the intersection of the two things I enjoy most: breaking a messy problem into its parts, and communicating the answer clearly enough to drive a decision.",
    "I want to pursue consulting because every engagement is a chance to parachute into an unfamiliar business, learn it quickly, and leave it better than I found it.",
    "The appeal of consulting, for me, is the steep learning curve: you are expected to develop real judgment fast, under pressure, alongside people who are just as ambitious.",
]

CONS_PERSONAL = [
    "Through my coursework in {major} and my internship experiences, I found that I do my best work when a problem is unstructured and the right answer is not obvious.",
    "My background in {field} taught me how much I enjoy sitting with a hard question, testing assumptions, and building a recommendation I can actually defend.",
    "As a {major} student, I have gravitated toward projects that reward clear thinking over rote execution, which is precisely what consulting demands.",
    "Every time I have worked on a {field} problem, the part I enjoyed most was framing it, not just solving it, and consulting makes that framing the entire job.",
]

CONS_SKILLS = [
    "Consulting offers an unusually fast path to developing the core skills I care about: structured problem solving, crisp communication, and comfort with ambiguity.",
    "Few careers force you to build analytical depth and client-facing polish at the same time, and I want to be pushed on both at once.",
    "I am motivated by the idea of being surrounded by people who will raise my standards for how I think, write, and present.",
    "The variety keeps the learning curve permanently steep, and a steep learning curve is exactly what I am looking for right now.",
]

CONS_CLOSE = [
    "Ultimately, I want a start to my career that rewards curiosity and rigor in equal measure, and consulting is the clearest path I have found to both.",
    "Consulting is where I believe I can grow the fastest and contribute the most, and I want to begin building toward it now.",
    "I am pursuing consulting because I would rather spend my early career learning broadly and deeply than optimizing for a single, comfortable track.",
    "For all these reasons, consulting is not a fallback for me; it is the deliberate choice I am working toward.",
]

# Weak-tier sentences: generic, a little cliched, shorter.
TBG_WEAK = [
    "I am very interested in joining The Bruin Group because it is a great and well-known organization on campus.",
    "The Bruin Group would help me build my skills and meet a lot of like-minded people.",
    "I think being part of The Bruin Group would look great and teach me a lot about the real world.",
    "I have always wanted to be part of a club that does consulting, and The Bruin Group seems like the best one.",
    "Joining The Bruin Group would be an amazing opportunity for my personal and professional growth.",
]

CONS_WEAK = [
    "I want to do consulting because it is a great career with a lot of opportunities.",
    "Consulting seems interesting because you get to work on many different projects and companies.",
    "I like solving problems and working with people, so I think consulting would be a good fit for me.",
    "Consulting pays well and opens a lot of doors, which is why I am interested in it.",
    "I believe consulting would help me learn a lot and grow my career quickly.",
]

# quality mix across the applicant pool
QUALITY_WEIGHTS = {"strong": 28, "solid": 50, "weak": 22}


# --------------------------------------------------------------------------- #
# Assembly
# --------------------------------------------------------------------------- #

def personalize(sentence, major, lens, field):
    return (sentence.replace("{major}", major)
                    .replace("{lens}", lens)
                    .replace("{field}", field))


def clamp_words(text, limit=WORD_LIMIT):
    words = text.split()
    if len(words) <= limit:
        return text
    return " ".join(words[:limit]).rstrip(",;:") + "."


def word_count(text):
    return len(re.findall(r"\S+", text))


def build_essay(hooks, mids, closes, weak_pool, quality, rng, major, lens, field):
    if quality == "weak":
        parts = rng.sample(weak_pool, k=rng.choice([2, 3]))
        essay = " ".join(parts)
    elif quality == "solid":
        parts = [rng.choice(hooks)] + rng.sample(mids, 1) + [rng.choice(closes)]
        essay = " ".join(parts)
    else:  # strong: hook + three distinct middles + close
        mids_pick = rng.sample(mids, 3)
        parts = [rng.choice(hooks)] + mids_pick + [rng.choice(closes)]
        essay = " ".join(parts)
    essay = personalize(essay, major, lens, field)
    return clamp_words(essay)


def why_tbg(quality, rng, major, lens, field):
    return build_essay(TBG_HOOK, TBG_COMMUNITY + TBG_CONTRIBUTE, TBG_CLOSE,
                       TBG_WEAK, quality, rng, major, lens, field)


def why_consulting(quality, rng, major, lens, field):
    return build_essay(CONS_HOOK, CONS_PERSONAL + CONS_SKILLS, CONS_CLOSE,
                       CONS_WEAK, quality, rng, major, lens, field)


def split_name(full):
    parts = full.split()
    return parts[0], " ".join(parts[1:]) if len(parts) > 1 else ""


def slug(s):
    return re.sub(r"[^a-z0-9]+", "", s.lower())


def main():
    ap = argparse.ArgumentParser(description="Generate synthetic responses.")
    ap.add_argument("--manifest", default=str(OUT / "manifest.csv"))
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--outdir", default=str(OUT))
    args = ap.parse_args()

    manifest_path = Path(args.manifest)
    if not manifest_path.exists():
        raise SystemExit(f"Manifest not found: {manifest_path}\n"
                         "Run generate_resumes.py first (it writes output/manifest.csv).")

    outdir = Path(args.outdir)
    outdir.mkdir(parents=True, exist_ok=True)

    with manifest_path.open(newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))

    qualities = list(QUALITY_WEIGHTS.keys())
    qweights = list(QUALITY_WEIGHTS.values())

    out_rows = []
    for r in rows:
        rid = r["id"]
        name = r["name"]
        profile = r.get("profile", "consulting")
        major = r.get("major", "Business Economics")
        first, last = split_name(name)
        email = f"{slug(first)}.{slug(last)}@example.test"

        # Per-candidate deterministic RNG (stable regardless of pool size).
        rng = random.Random(f"{args.seed}:{rid}:{name}")
        quality = r.get("quality") or rng.choices(qualities, weights=qweights, k=1)[0]
        lens = PROFILE_LENS.get(profile, PROFILE_LENS["consulting"])
        field = PROFILE_FIELD.get(profile, PROFILE_FIELD["consulting"])

        ans_tbg = why_tbg(quality, rng, major, lens, field)
        ans_cons = why_consulting(quality, rng, major, lens, field)

        out_rows.append({
            "id": rid,
            "email": r.get("email") or email,
            "first_name": first,
            "last_name": last,
            "grad_year": r.get("grad_year", ""),
            "gpa": r.get("gpa", ""),
            "majors": major,
            "standing": r.get("standing", ""),
            "transfer": r.get("transfer", ""),
            "profile": profile,
            "quality": quality,
            "why_tbg": ans_tbg,
            "why_consulting": ans_cons,
            "why_tbg_words": word_count(ans_tbg),
            "why_consulting_words": word_count(ans_cons),
        })

    # CSV headers are the human-readable application questions, so the ATS
    # importer's fuzzy header matcher auto-maps every column. Crucially, the
    # numeric word-count columns are NOT written here -- a number sitting next to
    # the essays is what let the importer map "Why The Bruin Group?" to a word
    # count. (header shown in CSV -> key in out_rows). "id" is a trailing
    # diagnostic column the importer ignores.
    CSV_COLUMNS = [
        ("First Name", "first_name"),
        ("Last Name", "last_name"),
        ("Email", "email"),
        ("Graduation Year", "grad_year"),
        ("Standing", "standing"),
        ("Major(s)", "majors"),
        ("GPA", "gpa"),
        ("Why The Bruin Group?", "why_tbg"),
        ("Why Consulting?", "why_consulting"),
        ("id", "id"),
    ]
    csv_path = outdir / "responses.csv"
    with csv_path.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow([header for header, _ in CSV_COLUMNS])
        for row in out_rows:
            w.writerow([row.get(key, "") for _, key in CSV_COLUMNS])

    json_path = outdir / "responses.json"
    json_path.write_text(json.dumps(out_rows, indent=2), encoding="utf-8")

    # Summary
    over = [r["id"] for r in out_rows
            if r["why_tbg_words"] > WORD_LIMIT or r["why_consulting_words"] > WORD_LIMIT]
    from collections import Counter
    qcount = Counter(r["quality"] for r in out_rows)
    print(f"Generated responses for {len(out_rows)} candidates.")
    print(f"Quality mix: {dict(qcount)}")
    print(f"Over {WORD_LIMIT}-word limit: {len(over)} {over if over else ''}")
    print(f"CSV  -> {csv_path}")
    print(f"JSON -> {json_path}")


if __name__ == "__main__":
    main()
