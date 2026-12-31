#!/usr/bin/env python3
"""
Synthetic resume generator for The Bruin Group ATS.

Fills three single-column LaTeX templates with realistic, varied fake data and
(optionally) compiles each to a single, page-filling PDF with `tectonic`.

Layout rules honored:
  * Every resume is a single vertical stack of full-width sections.
  * Header + Education are pinned at the top; the remaining sections
    (Experience, Projects, Extracurricular, Additional, Skills) appear in a
    randomized order, still stacked one on top of the next.
  * \flushbottom + inter-section stretch glue fills each page to the bottom
    margin; an auto-trim pass guarantees each resume stays on ONE page.

All data is synthetic -- names, schools, companies, and metrics are randomly
assembled from the pools below.

Usage:
    python3 generate_resumes.py --count 30            # generate + compile 30
    python3 generate_resumes.py --count 300           # scale up
    python3 generate_resumes.py --count 30 --no-pdf   # .tex only, skip compile
    python3 generate_resumes.py --seed 7              # same people every run
    python3 generate_resumes.py --people ../qa/season/applicants.json
                                                      # a written list instead of random people
"""

import argparse
import csv
import json
import random
import re
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "output"
TEX_DIR = OUT / "tex"
PDF_DIR = OUT / "pdf"

# The five reorderable sections (Education + header stay pinned at the top).
REORDERABLE = ["experience", "projects", "extracurricular", "additional", "skills"]

# --------------------------------------------------------------------------- #
# Data pools -- all synthetic
# --------------------------------------------------------------------------- #

FIRST_NAMES = [
    "Aarav", "Sofia", "Liam", "Mia", "Noah", "Zoe", "Ethan", "Ava", "Kai",
    "Priya", "Diego", "Chloe", "Marcus", "Amara", "Jayden", "Isabella", "Omar",
    "Leila", "Wesley", "Hana", "Tomas", "Nina", "Andre", "Grace", "Rohan",
    "Elena", "Caleb", "Yuki", "Malik", "Camila", "Sean", "Aisha", "Victor",
    "Emma", "Devon", "Lucia", "Rahul", "Naomi", "Julian", "Sana", "Cole",
    "Bianca", "Nathaniel", "Farah", "Owen", "Talia", "Ibrahim", "Renee",
    "Gabriel", "Ingrid", "Darius", "Mei", "Theo", "Simone", "Arjun", "Paige",
    "Lorenzo", "Anaya", "Felix", "Dahlia",
]

LAST_NAMES = [
    "Nguyen", "Patel", "Kim", "Garcia", "Chen", "Rodriguez", "Okafor", "Silva",
    "Johnson", "Martinez", "Wang", "Singh", "Brown", "Hernandez", "Lee",
    "Gupta", "Ali", "Torres", "Cohen", "Diaz", "Park", "Reyes", "Khan",
    "Nakamura", "Adeyemi", "Rossi", "Novak", "Ivanov", "Mensah", "Sato",
    "Flores", "Bauer", "Petrov", "Haddad", "Osei", "Larsen", "Costa",
    "Mwangi", "Delgado", "Fischer", "Yamamoto", "Abbas", "Romano", "Dubois",
    "Andersson", "Kowalski", "Vargas", "Tanaka", "Bianchi", "Serrano",
]

UNIVERSITIES = [
    ("University of California, Los Angeles", "Los Angeles, CA"),
    ("University of California, Berkeley", "Berkeley, CA"),
    ("University of Southern California", "Los Angeles, CA"),
    ("University of Michigan", "Ann Arbor, MI"),
    ("University of Texas at Austin", "Austin, TX"),
    ("New York University", "New York, NY"),
    ("Georgia Institute of Technology", "Atlanta, GA"),
    ("University of Washington", "Seattle, WA"),
    ("University of Illinois Urbana-Champaign", "Champaign, IL"),
    ("Boston University", "Boston, MA"),
    ("University of California, San Diego", "La Jolla, CA"),
    ("Carnegie Mellon University", "Pittsburgh, PA"),
    ("University of Virginia", "Charlottesville, VA"),
    ("Purdue University", "West Lafayette, IN"),
    ("University of Florida", "Gainesville, FL"),
]

CITIES = [
    "San Francisco, CA", "New York, NY", "Los Angeles, CA", "Seattle, WA",
    "Austin, TX", "Chicago, IL", "Boston, MA", "Denver, CO", "Atlanta, GA",
    "San Jose, CA", "Dallas, TX", "Washington, DC", "Irvine, CA", "Remote",
]

ORGS = [
    "Consulting Club", "Undergraduate Investment Group", "Data Science Society",
    "Product Management Club", "Entrepreneurship Society", "Model United Nations",
    "Debate Union", "Undergraduate Business Council", "Women in Tech",
    "Robotics Team", "Finance Association", "Marketing Association",
    "Case Competition Club", "Student Government", "Habitat for Humanity",
    "Volunteer Income Tax Assistance", "Hackathon Organizing Committee",
]

ORG_ROLES = [
    "President", "Vice President", "Project Lead", "Treasurer",
    "Director of Operations", "Senior Analyst", "Committee Chair", "Founder",
    "Team Captain", "Mentor", "Events Coordinator", "Finance Chair",
]

LEADERSHIP_BULLETS = [
    "Led a team of {n} members to organize {n} events reaching {n}00+ students",
    "Grew active membership by {p}% through targeted outreach and programming",
    "Secured ${d}K in sponsorship to fund club initiatives and travel",
    "Mentored {n} underclassmen through weekly professional-development sessions",
    "Coordinated a {n}-week program engaging {n}00+ participants across campus",
    "Managed a ${d}K operating budget spanning {n} recurring events",
]

SPOKEN = [
    "English (Native)", "Spanish (Fluent)", "Mandarin (Conversational)",
    "French (Professional)", "Hindi (Native)", "Arabic (Conversational)",
    "German (Professional)", "Portuguese (Fluent)", "Japanese (Conversational)",
    "Korean (Native)", "Vietnamese (Fluent)", "Italian (Conversational)",
]

VOLUNTEER = [
    "Tutored underserved high-school students in math and college readiness",
    "Organized a campus-wide food drive collecting 2,000+ items",
    "Led weekend coding workshops for local middle-school students",
    "Coordinated fundraising events raising $10K+ for local nonprofits",
    "Volunteered 100+ hours at a community health clinic",
]

INTERESTS = [
    "Marathon Running", "Chess", "Jazz Piano", "Rock Climbing", "Photography",
    "Competitive Debate", "Soccer", "Cooking", "Backpacking", "Film Scoring",
    "Cycling", "Ceramics", "Basketball", "Creative Writing",
]

# profile -> content
PROFILES = {
    "consulting": {
        "titles": ["Bachelor of Arts", "Bachelor of Science"],
        "majors": [
            "Business Economics", "Economics", "Public Affairs",
            "Political Science", "Global Studies", "Sociology",
        ],
        "roles": [
            "Strategy Consulting Intern", "Business Analyst Intern",
            "Management Consulting Extern", "Operations Analyst",
            "Corporate Strategy Intern", "Research Analyst",
        ],
        "companies": [
            "Deloitte Consulting", "Accenture Strategy", "L.E.K. Consulting",
            "Kearney", "ZS Associates", "Slalom", "Huron Consulting Group",
            "West Monroe Partners", "Guidehouse", "Simon-Kucher",
        ],
        "coursework": [
            "Managerial Economics", "Corporate Finance", "Statistics",
            "Operations Management", "Marketing Strategy", "Game Theory",
            "Data Analytics for Business", "Organizational Behavior",
        ],
        "skills_langs": ["Excel / Financial Modeling", "SQL", "Python", "R"],
        "skills_frame": ["Tableau", "Power BI", "PowerPoint", "Alteryx"],
        "skills_tools": ["Salesforce", "Bloomberg Terminal", "Asana", "Miro"],
        "skills_db": ["PostgreSQL", "Snowflake"],
        "verbs": ["Spearheaded", "Synthesized", "Formulated", "Advised",
                  "Structured", "Benchmarked", "Facilitated", "Streamlined"],
        "projects": [
            ("Market Entry Strategy", "Excel, Tableau, PowerPoint"),
            ("Cost Reduction Diagnostic", "Excel, Alteryx"),
            ("Go-to-Market Analysis", "SQL, Power BI"),
            ("Operational Efficiency Study", "Excel, Python"),
            ("Customer Segmentation Model", "SQL, Tableau"),
        ],
        "certs": ["Google Data Analytics", "Bloomberg Market Concepts",
                  "Six Sigma Yellow Belt", "Tableau Desktop Specialist"],
    },
    "finance": {
        "titles": ["Bachelor of Science", "Bachelor of Arts"],
        "majors": [
            "Business Economics", "Economics", "Mathematics / Economics",
            "Financial Actuarial Mathematics", "Statistics and Data Science",
            "Mathematics of Computation",
        ],
        "roles": [
            "Investment Banking Summer Analyst", "Equity Research Intern",
            "Private Equity Analyst Intern", "Corporate Development Intern",
            "Financial Analyst Intern", "Asset Management Intern",
        ],
        "companies": [
            "Morgan Stanley", "J.P. Morgan", "Evercore", "Lazard",
            "Houlihan Lokey", "William Blair", "Jefferies", "Piper Sandler",
            "Moelis & Company", "RBC Capital Markets",
        ],
        "coursework": [
            "Corporate Finance", "Investments", "Financial Accounting",
            "Econometrics", "Derivatives", "Valuation", "Fixed Income",
            "Financial Statement Analysis",
        ],
        "skills_langs": ["Excel / Financial Modeling", "VBA", "Python", "SQL"],
        "skills_frame": ["Bloomberg Terminal", "Capital IQ", "FactSet",
                         "PitchBook"],
        "skills_tools": ["PowerPoint", "Tableau", "Refinitiv"],
        "skills_db": ["PostgreSQL", "Snowflake"],
        "verbs": ["Built", "Modeled", "Valued", "Analyzed", "Constructed",
                  "Evaluated", "Underwrote", "Forecasted"],
        "projects": [
            ("LBO Model -- Consumer Retail", "Excel, Capital IQ"),
            ("DCF Valuation -- SaaS Target", "Excel, FactSet"),
            ("Comparable Companies Analysis", "Excel, Bloomberg"),
            ("Pitch Book -- Sell-Side M&A", "PowerPoint, PitchBook"),
            ("Three-Statement Operating Model", "Excel, VBA"),
        ],
        "certs": ["Bloomberg Market Concepts", "CFA Level I Candidate",
                  "Wall Street Prep Financial Modeling",
                  "Excel Expert Certification"],
    },
    "tech": {
        "titles": ["Bachelor of Science"],
        "majors": [
            "Computer Science", "Computer Engineering",
            "Electrical Engineering", "Computer Science and Engineering",
            "Mathematics of Computation",
        ],
        "roles": [
            "Software Engineering Intern", "Backend Engineering Intern",
            "Full-Stack Developer Intern", "Platform Engineering Intern",
            "Site Reliability Engineering Intern", "Mobile Developer Intern",
        ],
        "companies": [
            "Stripe", "Datadog", "Cloudflare", "Snowflake", "Airbnb",
            "DoorDash", "Robinhood", "Twilio", "Asana", "Coinbase",
            "Palantir", "Ramp",
        ],
        "coursework": [
            "Data Structures", "Algorithms", "Operating Systems",
            "Distributed Systems", "Databases", "Computer Networks",
            "Software Engineering", "Computer Architecture",
        ],
        "skills_langs": ["Python", "TypeScript", "Go", "Java", "C++", "SQL",
                         "Rust", "Bash"],
        "skills_frame": ["React", "Node.js", "FastAPI", "Django", "Next.js",
                         "gRPC", "Kubernetes"],
        "skills_tools": ["Docker", "Git", "GitHub Actions", "Terraform",
                         "Kafka", "Prometheus"],
        "skills_db": ["PostgreSQL", "Redis", "DynamoDB", "MongoDB"],
        "verbs": ["Engineered", "Built", "Designed", "Refactored", "Automated",
                  "Optimized", "Scaled", "Deployed"],
        "projects": [
            ("Distributed Rate Limiter", "Go, Redis, Kubernetes"),
            ("Real-Time Chat Platform", "TypeScript, WebSocket, PostgreSQL"),
            ("CI/CD Pipeline Orchestrator", "Python, Docker, GitHub Actions"),
            ("URL Shortener at Scale", "Go, DynamoDB, gRPC"),
            ("Kubernetes Autoscaler", "Go, Prometheus, Helm"),
        ],
        "certs": ["AWS Certified Solutions Architect",
                  "Google Cloud Associate Engineer",
                  "HashiCorp Terraform Associate",
                  "Certified Kubernetes Application Developer"],
    },
    "data": {
        "titles": ["Bachelor of Science"],
        "majors": [
            "Statistics and Data Science", "Data Theory", "Applied Mathematics",
            "Computer Science", "Cognitive Science",
            "Mathematics of Computation",
        ],
        "roles": [
            "Data Science Intern", "Machine Learning Intern",
            "Data Analyst Intern", "Applied Scientist Intern",
            "Analytics Engineering Intern", "Research Assistant",
        ],
        "companies": [
            "Netflix", "Spotify", "Meta", "Uber", "LinkedIn", "Instacart",
            "Nubank", "Wayfair", "Chime", "Verily", "Scale AI",
        ],
        "coursework": [
            "Machine Learning", "Probability Theory", "Linear Algebra",
            "Statistical Inference", "Deep Learning", "Data Mining",
            "Regression Analysis", "Optimization",
        ],
        "skills_langs": ["Python", "R", "SQL", "Scala", "Julia"],
        "skills_frame": ["PyTorch", "TensorFlow", "scikit-learn", "Pandas",
                         "Spark", "dbt"],
        "skills_tools": ["Airflow", "Docker", "MLflow", "Tableau", "Git"],
        "skills_db": ["PostgreSQL", "Snowflake", "BigQuery", "Redshift"],
        "verbs": ["Trained", "Modeled", "Engineered", "Deployed", "Analyzed",
                  "Optimized", "Automated", "Forecasted"],
        "projects": [
            ("Churn Prediction Model", "Python, scikit-learn, XGBoost"),
            ("Recommendation Engine", "PyTorch, Spark, Airflow"),
            ("A/B Test Analysis Platform", "Python, SQL, dbt"),
            ("Demand Forecasting Pipeline", "Python, Prophet, BigQuery"),
            ("NLP Sentiment Classifier", "PyTorch, Hugging Face, FastAPI"),
        ],
        "certs": ["TensorFlow Developer Certificate",
                  "AWS Certified Machine Learning",
                  "Databricks Data Engineer Associate",
                  "Google Advanced Data Analytics"],
    },
    "general": {
        "titles": ["Bachelor of Arts", "Bachelor of Science"],
        "majors": [
            "Communication", "Psychology", "Anthropology", "Sociology",
            "International Development Studies", "Political Science",
        ],
        "roles": [
            "Marketing Intern", "Operations Intern", "Product Marketing Intern",
            "Business Development Intern", "Program Coordinator",
            "Growth Analyst Intern",
        ],
        "companies": [
            "HubSpot", "Warby Parker", "Glossier", "Peloton", "Sweetgreen",
            "Rivian", "Allbirds", "Notion", "Figma", "Canva",
        ],
        "coursework": [
            "Consumer Behavior", "Marketing Analytics", "Statistics",
            "Business Communication", "Project Management",
            "Behavioral Economics", "Research Methods", "Microeconomics",
        ],
        "skills_langs": ["Excel", "SQL", "Python (basic)"],
        "skills_frame": ["Tableau", "Google Analytics", "HubSpot",
                         "Figma", "Canva"],
        "skills_tools": ["Asana", "Notion", "Salesforce", "Slack", "Jira"],
        "skills_db": ["Airtable", "PostgreSQL"],
        "verbs": ["Coordinated", "Launched", "Grew", "Managed", "Drove",
                  "Organized", "Executed", "Optimized"],
        "projects": [
            ("Brand Awareness Campaign", "Google Analytics, Canva"),
            ("Customer Segmentation Study", "Excel, Tableau"),
            ("Social Media Growth Plan", "HubSpot, Figma"),
            ("Market Research Report", "Excel, Qualtrics"),
            ("Email Lifecycle Program", "HubSpot, SQL"),
        ],
        "certs": ["Google Analytics Certified", "HubSpot Content Marketing",
                  "Meta Digital Marketing Associate",
                  "Google Project Management"],
    },
}

# Only single-column, fully-stacked templates remain in rotation.
TEMPLATE_FOR_PROFILE = {
    "consulting": ["executive", "moderncv"],
    "finance": ["executive", "moderncv"],
    "tech": ["tech_minimal", "moderncv"],
    "data": ["tech_minimal", "moderncv"],
    "general": ["moderncv", "executive"],
}

PROFILE_WEIGHTS = {
    "consulting": 30, "finance": 22, "tech": 24, "data": 14, "general": 10,
}

BULLET_TASKS = {
    "consulting": [
        "a market-entry diagnostic across {n} target segments",
        "a client operating model spanning {n} business units",
        "a pricing strategy for a ${d}M product portfolio",
        "an operating-cost study for a Fortune {n00} client",
        "a growth roadmap drawn from {n} stakeholder interviews",
        "a due-diligence review of {n} acquisition candidates",
    ],
    "finance": [
        "a three-statement model for a ${d}M acquisition target",
        "a leveraged buyout analysis across {n} financing scenarios",
        "a DCF valuation supporting a ${d}M transaction",
        "a comparable-companies set covering {n} public peers",
        "an equity research note on a ${d}B market-cap issuer",
        "a sensitivity study across {n} operating scenarios",
    ],
    "tech": [
        "a microservice handling {n}K requests per second",
        "an event-driven pipeline processing {n}M records per day",
        "a caching layer that cut p99 latency by {p}%",
        "an internal tool adopted by {n} engineers",
        "a CI/CD workflow reducing deploy time by {p}%",
        "an observability stack covering {n} production services",
    ],
    "data": [
        "a model improving prediction accuracy by {p}%",
        "a feature pipeline serving {n}M daily inferences",
        "an experimentation framework covering {n} live tests",
        "a forecasting system reducing error by {p}%",
        "a data-quality monitor across {n} production tables",
        "a self-serve dashboard used by {n} analysts",
    ],
    "general": [
        "a campaign reaching {n}K users across {n} channels",
        "a customer segmentation covering {n}K accounts",
        "a go-to-market plan that grew signups by {p}%",
        "a content calendar increasing engagement by {p}%",
        "an onboarding revamp cutting churn by {p}%",
        "a partnerships pipeline generating {n} qualified leads",
    ],
}

OUTCOMES = [
    "increasing revenue by {p}%",
    "reducing cost by {p}%",
    "improving efficiency by {p}%",
    "saving {n} hours per week",
    "raising retention by {p}%",
    "cutting turnaround time by {p}%",
    "presented to senior leadership",
    "adopted org-wide within one quarter",
]

# Density tiers used by the auto-trim pass (0 = fullest, higher = lighter).
# (num_experiences, bullets_each, num_projects, proj_bullets, num_extracurric)
DENSITY = [
    (3, 3, 3, 2, 2),
    (3, 2, 3, 2, 2),
    (3, 2, 2, 2, 2),
    (2, 2, 2, 2, 2),
    (2, 2, 2, 1, 1),
]

# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #

def latex_escape(text: str) -> str:
    replacements = {
        "\\": r"\textbackslash{}", "&": r"\&", "%": r"\%", "$": r"\$",
        "#": r"\#", "_": r"\_", "{": r"\{", "}": r"\}",
        "~": r"\textasciitilde{}", "^": r"\textasciicircum{}",
    }
    return "".join(replacements.get(ch, ch) for ch in text)


def fill(template: str, rng: random.Random) -> str:
    template = template.replace("{n00}", str(rng.choice([100, 200, 500])))
    template = template.replace("{n}", str(rng.randint(3, 40)))
    template = template.replace("{d}", str(rng.randint(5, 250)))
    template = template.replace("{p}", str(rng.randint(12, 65)))
    return template


def make_bullets(tasks_pool, verbs_pool, n, rng):
    """N bullets, each with a distinct task and verb."""
    tasks = rng.sample(tasks_pool, min(n, len(tasks_pool)))
    verbs = rng.sample(verbs_pool, min(n, len(verbs_pool)))
    out = []
    for i in range(n):
        verb = verbs[i % len(verbs)]
        task = fill(tasks[i % len(tasks)], rng)
        outcome = fill(rng.choice(OUTCOMES), rng)
        out.append(f"{verb} {task}, {outcome}.")
    return out


def make_leadership_bullets(n, rng):
    """Leadership phrases are already complete, verb-led sentences."""
    picks = rng.sample(LEADERSHIP_BULLETS, min(n, len(LEADERSHIP_BULLETS)))
    return [fill(t, rng) + "." for t in picks]


def slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def month_range(rng: random.Random) -> str:
    months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
              "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    start_y = rng.choice([2023, 2024, 2024, 2025])
    si = rng.randint(0, 11)
    end_y = start_y if rng.random() < 0.4 else start_y + 1
    ei = rng.randint(si, 11) if end_y == start_y else rng.randint(0, 11)
    return f"{months[si]} {start_y} -- {months[ei]} {end_y}"


def grad_date(rng: random.Random) -> str:
    # Graduation must fall within [June 2027, June 2030] inclusive. Only common
    # graduation months (spring May/Jun, fall Dec) that stay inside the window.
    valid = [
        "Jun 2027", "Dec 2027",
        "May 2028", "Jun 2028", "Dec 2028",
        "May 2029", "Jun 2029", "Dec 2029",
        "May 2030", "Jun 2030",
    ]
    return rng.choice(valid)


def gpa(rng: random.Random) -> str:
    return f"{rng.choice([3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.95, 4.0]):.2f}"


# --------------------------------------------------------------------------- #
# Person model
# --------------------------------------------------------------------------- #

EMAIL_DOMAIN = "example.test"

# Given "today" is Aug 2026, a candidate's expected class standing follows from
# their graduation year (grad window is June 2027 - June 2030).
GRAD_TO_STANDING = {2027: "senior", 2028: "junior", 2029: "sophomore", 2030: "freshman"}

# Fraction of the pool that transfers into UCLA as juniors (typically from a
# California community college). The ATS has no separate "junior transfer"
# standing enum -- a transfer is recorded as standing "freshman" (0-1 years at
# UCLA) with a graduation year within two years, which derive_grade_cohort()
# reads as the Junior Transfer cohort. See db/schema.sql; the rule is applied by
# the sync_application_cohort_pool trigger.
TRANSFER_RATE = 0.20

# Community colleges that feed the UC transfer pipeline, with their locations.
COMMUNITY_COLLEGES = [
    ("Santa Monica College", "Santa Monica, CA"),
    ("Pasadena City College", "Pasadena, CA"),
    ("De Anza College", "Cupertino, CA"),
    ("Diablo Valley College", "Pleasant Hill, CA"),
    ("Orange Coast College", "Costa Mesa, CA"),
    ("El Camino College", "Torrance, CA"),
    ("Irvine Valley College", "Irvine, CA"),
    ("Foothill College", "Los Altos Hills, CA"),
    ("Moorpark College", "Moorpark, CA"),
    ("Mt. San Antonio College", "Walnut, CA"),
    ("Santa Barbara City College", "Santa Barbara, CA"),
    ("American River College", "Sacramento, CA"),
]

# Associate-for-transfer degrees a UCLA-bound transfer would hold.
TRANSFER_DEGREES = [
    "Associate of Arts for Transfer",
    "Associate of Science for Transfer",
]


def transfer_grad_date(rng: random.Random) -> str:
    """Graduation for a junior transfer: within two years of 'today' (Aug 2026)
    so the app derives the Junior Transfer cohort. A transfer completes UCLA in
    ~2 years, so they graduate spring/fall of the next two cycles."""
    return rng.choice(["Jun 2027", "Dec 2027", "May 2028", "Jun 2028"])


def community_college(rng: random.Random, grad_year: int) -> dict:
    """The prior CCC record for a transfer: a two-year associate ending the
    summer before UCLA entry (UCLA entry = grad_year - 2)."""
    name, city = rng.choice(COMMUNITY_COLLEGES)
    entry_year = grad_year - 2          # year they started at UCLA
    return {
        "name": name, "city": city,
        "degree": rng.choice(TRANSFER_DEGREES),
        "dates": f"Aug {entry_year - 2} -- Jun {entry_year}",
    }


def contact_links(local: str) -> dict:
    """Contact details that can't belong to anyone: example.test never resolves."""
    return {
        "email": f"{local}@{EMAIL_DOMAIN}",
        "linkedin": f"linkedin.example.test/in/{local}",
        "github": f"github.example.test/{local}",
    }


def draw_identity(rng: random.Random, profile: str, listed: dict | None = None) -> dict:
    """Stable fields that do NOT change when content is trimmed for fit. `listed`
    is someone from a --people file, whose own details win over the random ones."""
    p = PROFILES[profile]
    first, last = rng.choice(FIRST_NAMES), rng.choice(LAST_NAMES)
    if listed:
        first, last = listed["first_name"], listed["last_name"]
    # Every applicant attends UCLA.
    university, uni_city = "University of California, Los Angeles", "Los Angeles, CA"
    is_transfer = listed["class"] == "transfer" if listed else rng.random() < TRANSFER_RATE
    if is_transfer:
        grad = f"Jun {listed['grad_year']}" if listed else transfer_grad_date(rng)
        grad_year = int(grad.split()[-1])
        # Recorded as "freshman" (0-1 years at UCLA); grad within two years makes
        # the app classify them as a Junior Transfer.
        standing = "freshman"
        cc = community_college(rng, grad_year)
    else:
        grad = f"Jun {listed['grad_year']}" if listed else grad_date(rng)
        grad_year = int(grad.split()[-1])
        standing = GRAD_TO_STANDING.get(grad_year, "junior")
        cc = None
    return {
        "first": first, "last": last, "name": f"{first} {last}",
        "university": university, "uni_city": uni_city,
        "title": rng.choice(p["titles"]), "major": listed["major"] if listed else rng.choice(p["majors"]),
        "grad": grad, "grad_year": grad_year,
        "standing": standing,
        "transfer": is_transfer, "cc": cc,
        "gpa": f"{listed['gpa']:.2f}" if listed else gpa(rng),
        # 555-0100 to 555-0199 are set aside for made-up numbers.
        "phone": listed["phone"] if listed else f"(310) 555-01{rng.randint(0, 99):02d}",
        **contact_links(listed["email"].split("@")[0] if listed else f"{slugify(first)}.{slugify(last)}"),
        "tagline": rng.choice(p["roles"]),
        "coursework": rng.sample(p["coursework"], 5),
        "langs": ", ".join(rng.sample(p["skills_langs"], min(4, len(p["skills_langs"])))),
        "frames": ", ".join(rng.sample(p["skills_frame"], min(5, len(p["skills_frame"])))),
        "tools": ", ".join(rng.sample(p["skills_tools"], min(4, len(p["skills_tools"])))),
        "dbs": ", ".join(rng.sample(p["skills_db"], min(2, len(p["skills_db"])))),
        "certs": rng.sample(p["certs"], 2),
        "spoken": ", ".join(rng.sample(SPOKEN, 2)),
        "volunteer": rng.choice(VOLUNTEER),
        "interests": ", ".join(rng.sample(INTERESTS, 3)),
    }


class Person:
    def __init__(self, rng, profile, density=0, identity=None):
        self.rng = rng
        self.profile = profile
        n_exp, exp_bul, n_proj, proj_bul, n_extra = DENSITY[density]
        p = PROFILES[profile]

        if identity is None:
            identity = draw_identity(rng, profile)
        for k, v in identity.items():
            setattr(self, k, v)

        # Experience
        roles = rng.sample(p["roles"], min(n_exp, len(p["roles"])))
        comps = rng.sample(p["companies"], min(n_exp, len(p["companies"])))
        self.experiences = [{
            "title": roles[i], "company": comps[i],
            "city": rng.choice(CITIES), "dates": month_range(rng),
            "bullets": make_bullets(BULLET_TASKS[profile], p["verbs"], exp_bul, rng),
        } for i in range(n_exp)]

        # Projects
        projs = rng.sample(p["projects"], min(n_proj, len(p["projects"])))
        self.projects = [{
            "name": nm, "stack": st,
            "dates": f"{rng.choice(['Spring','Summer','Fall','Winter'])} {rng.choice([2024,2025])}",
            "bullets": make_bullets(BULLET_TASKS[profile], p["verbs"], proj_bul, rng),
        } for nm, st in projs]

        # Extracurricular
        orgs = rng.sample(ORGS, n_extra)
        roles2 = rng.sample(ORG_ROLES, n_extra)
        self.extracurriculars = [{
            "org": orgs[i], "role": roles2[i],
            "city": rng.choice(CITIES), "dates": month_range(rng),
            "bullets": make_leadership_bullets(2, rng),
        } for i in range(n_extra)]

    def section_order(self):
        order = REORDERABLE[:]
        self.rng.shuffle(order)
        return order


# --------------------------------------------------------------------------- #
# Section builders (return full \section blocks) -- one set per template family
# --------------------------------------------------------------------------- #

def _items(bullets, e):
    inner = "\n".join(f"        \\item {e(b)}" for b in bullets)
    return ("    \\begin{itemize}[leftmargin=*,noitemsep,topsep=2pt]\n"
            f"{inner}\n    \\end{{itemize}}")


# ---- tech_minimal (article, 10.5pt) --------------------------------------- #

def tm_sections(p, e):
    exp = "".join(
        f"    \\item \\textbf{{{e(x['title'])}}} \\hfill {e(x['dates'])} \\\\\n"
        f"    \\textit{{{e(x['company'])}}} \\hfill \\textit{{{e(x['city'])}}}\n"
        f"{_items(x['bullets'], e)}\n\n" for x in p.experiences)
    proj = "".join(
        f"    \\item \\textbf{{{e(x['name'])}}} $|$ \\textit{{{e(x['stack'])}}} \\hfill {e(x['dates'])}\n"
        f"{_items(x['bullets'], e)}\n\n" for x in p.projects)
    extra = "".join(
        f"    \\item \\textbf{{{e(x['org'])}}} $|$ \\textit{{{e(x['role'])}}} \\hfill {e(x['dates'])}\n"
        f"{_items(x['bullets'], e)}\n\n" for x in p.extracurriculars)
    return {
        "experience": f"\\section{{Experience}}\n\\begin{{itemize}}[leftmargin=0.15in, label={{}}]\n{exp}\\end{{itemize}}",
        "projects": f"\\section{{Projects}}\n\\begin{{itemize}}[leftmargin=0.15in, label={{}}]\n{proj}\\end{{itemize}}",
        "extracurricular": f"\\section{{Extracurricular \\& Leadership}}\n\\begin{{itemize}}[leftmargin=0.15in, label={{}}]\n{extra}\\end{{itemize}}",
        "additional": (
            "\\section{Additional}\n\\begin{itemize}[leftmargin=0.15in, label={}]\n"
            "    \\item \\small{\n"
            f"        \\textbf{{Certifications:}} {e(', '.join(p.certs))} \\\\\n"
            f"        \\textbf{{Languages:}} {e(p.spoken)} \\\\\n"
            f"        \\textbf{{Volunteer:}} {e(p.volunteer)} \\\\\n"
            f"        \\textbf{{Interests:}} {e(p.interests)}\n"
            "    }\n\\end{itemize}"),
        "skills": (
            "\\section{Technical Skills}\n\\begin{itemize}[leftmargin=0.15in, label={}]\n"
            "    \\item \\small{\n"
            f"        \\textbf{{Languages:}} {e(p.langs)} \\\\\n"
            f"        \\textbf{{Frameworks \\& Libraries:}} {e(p.frames)} \\\\\n"
            f"        \\textbf{{Databases \\& Cloud:}} {e(p.dbs)}, {e(p.tools)}\n"
            "    }\n\\end{itemize}"),
    }


def r_tech_minimal(p):
    e = latex_escape
    secs = tm_sections(p, e)
    cc_item = ""
    if p.transfer:
        cc_item = (
            f"    \\item \\textbf{{{e(p.cc['name'])}}} \\hfill {e(p.cc['city'])} \\\\\n"
            f"    \\textit{{{e(p.cc['degree'])}, transferred to UCLA}} \\hfill \\textit{{{e(p.cc['dates'])}}}\n")
    edu = (
        "\\section{Education}\n\\begin{itemize}[leftmargin=0.15in, label={}]\n"
        f"    \\item \\textbf{{{e(p.university)}}} \\hfill {e(p.uni_city)} \\\\\n"
        f"    \\textit{{{e(p.title)} in {e(p.major)}}} \\hfill \\textit{{{e(p.grad)}}} \\\\\n"
        f"    \\small{{\\textbf{{GPA:}} {e(p.gpa)}/4.00 $|$ \\textbf{{Relevant Coursework:}} {e(', '.join(p.coursework))}}}\n"
        f"{cc_item}"
        "\\end{itemize}")
    body = _stack(edu, [secs[k] for k in p.section_order()])
    return rf"""%------------------------- Compact Single-Column Minimalist Tech
\documentclass[letterpaper,10.5pt]{{article}}
\usepackage[empty]{{fullpage}}
\usepackage{{titlesec}}
\usepackage{{enumitem}}
\usepackage[hidelinks]{{hyperref}}
\usepackage{{tabularx}}
\usepackage{{geometry}}
\geometry{{letterpaper, margin=0.45in}}
\pagestyle{{empty}}
\flushbottom
\raggedright
\titleformat{{\section}}{{\vspace{{-4pt}}\scshape\raggedright\large}}{{}}{{0em}}{{}}[\titlerule \vspace{{-4pt}}]
\begin{{document}}
\begin{{center}}
    {{\Huge \textbf{{{e(p.name)}}}}} \\ \vspace{{2pt}}
    \small {e(p.phone)} $|$ \href{{mailto:{p.email}}}{{{e(p.email)}}} $|$ \href{{https://{p.linkedin}}}{{{e(p.linkedin)}}} $|$ \href{{https://{p.github}}}{{{e(p.github)}}}
\end{{center}}

{body}
\end{{document}}
"""


# ---- executive (article, 10pt, charter) ----------------------------------- #

def ex_sections(p, e):
    def block(bullets):
        inner = "\n".join(f"    \\item {e(b)}" for b in bullets)
        return ("\\begin{itemize}[leftmargin=1.5em, noitemsep, topsep=2pt]\n"
                f"{inner}\n\\end{{itemize}}")
    exp = "".join(
        f"\\textbf{{{e(x['company'].upper())}}} \\hfill \\textbf{{{e(x['city'])}}} \\\\\n"
        f"\\textit{{{e(x['title'])}}} \\hfill \\textit{{{e(x['dates'])}}}\n{block(x['bullets'])}\n\n"
        for x in p.experiences)
    proj = "".join(
        f"\\textbf{{{e(x['name'])}}} $|$ \\textit{{{e(x['stack'])}}} \\hfill \\textit{{{e(x['dates'])}}}\n{block(x['bullets'])}\n\n"
        for x in p.projects)
    extra = "".join(
        f"\\textbf{{{e(x['org'].upper())}}} \\hfill \\textbf{{{e(x['city'])}}} \\\\\n"
        f"\\textit{{{e(x['role'])}}} \\hfill \\textit{{{e(x['dates'])}}}\n{block(x['bullets'])}\n\n"
        for x in p.extracurriculars)
    return {
        "experience": f"\\section{{Professional Experience}}\n{exp}".rstrip(),
        "projects": f"\\section{{Projects}}\n{proj}".rstrip(),
        "extracurricular": f"\\section{{Leadership \\& Case Competitions}}\n{extra}".rstrip(),
        "additional": (
            "\\section{Additional Information}\n"
            "\\begin{itemize}[leftmargin=1.5em, noitemsep, topsep=2pt]\n"
            f"    \\item \\textbf{{Certifications:}} {e(', '.join(p.certs))}\n"
            f"    \\item \\textbf{{Languages:}} {e(p.spoken)}\n"
            f"    \\item \\textbf{{Volunteer:}} {e(p.volunteer)}\n"
            f"    \\item \\textbf{{Interests:}} {e(p.interests)}\n"
            "\\end{itemize}"),
        "skills": (
            "\\section{Skills}\n"
            "\\begin{itemize}[leftmargin=1.5em, noitemsep, topsep=2pt]\n"
            f"    \\item \\textbf{{Technical Tools:}} {e(p.langs)}, {e(p.frames)}\n"
            f"    \\item \\textbf{{Platforms:}} {e(p.tools)}, {e(p.dbs)}\n"
            "\\end{itemize}"),
    }


def r_executive(p):
    e = latex_escape
    secs = ex_sections(p, e)
    cc_block = ""
    if p.transfer:
        cc_block = (
            f"\n\\textbf{{{e(p.cc['name'].upper())}}} \\hfill \\textbf{{{e(p.cc['city'])}}} \\\\\n"
            f"\\textit{{{e(p.cc['degree'])}, Transferred to UCLA}} \\hfill \\textit{{{e(p.cc['dates'])}}}")
    edu = (
        "\\section{Education}\n"
        f"\\textbf{{{e(p.university.upper())}}} \\hfill \\textbf{{{e(p.uni_city)}}} \\\\\n"
        f"\\textit{{{e(p.title)} in {e(p.major)}}} \\hfill \\textit{{{e(p.grad)}}}\n"
        "\\begin{itemize}[leftmargin=1.5em, noitemsep, topsep=2pt]\n"
        f"    \\item \\textbf{{Academic Standing:}} GPA: {e(p.gpa)}/4.00; Dean's Honor List\n"
        f"    \\item \\textbf{{Selected Coursework:}} {e(', '.join(p.coursework))}\n"
        "\\end{itemize}"
        f"{cc_block}")
    body = _stack(edu, [secs[k] for k in p.section_order()])
    return rf"""%------------------------- Consulting / Finance / Executive Clean
\documentclass[10pt,letterpaper]{{article}}
\usepackage[margin=0.5in]{{geometry}}
\usepackage{{titlesec}}
\usepackage{{enumitem}}
\usepackage[hidelinks]{{hyperref}}
\usepackage{{charter}}
\pagestyle{{empty}}
\flushbottom
\raggedright
\titleformat{{\section}}{{\scshape\large\raggedright}}{{}}{{0em}}{{}}[\vspace{{-2pt}}\rule{{\textwidth}}{{0.8pt}}\vspace{{-4pt}}]
\begin{{document}}
\begin{{center}}
    {{\LARGE \textbf{{{e(p.name.upper())}}}}} \\[3pt]
    \small {e(p.uni_city)} $\;\bullet\;$ {e(p.phone)} $\;\bullet\;$ {e(p.email)} $\;\bullet\;$ {e(p.linkedin)}
\end{{center}}
\vspace{{-6pt}}

{body}
\end{{document}}
"""


# ---- moderncv (moderncv class) -------------------------------------------- #

def mc_sections(p, e):
    def entries(items, title_key, org_key, city, has_bullets=True):
        out = ""
        for x in items:
            body = ""
            if has_bullets:
                inner = "\n".join(f"    \\item {e(b)}" for b in x["bullets"])
                body = f"\n\\begin{{itemize}}\n{inner}\n\\end{{itemize}}"
            out += (f"\\cventry{{{e(x['dates'])}}}{{{e(x[title_key])}}}"
                    f"{{{e(x[org_key])}}}{{{e(x[city])}}}{{}}{{{body}}}\n\n")
        return out
    exp = entries(p.experiences, "title", "company", "city")
    extra = entries(p.extracurriculars, "role", "org", "city")
    proj = "".join(
        f"\\cventry{{{e(x['dates'])}}}{{{e(x['name'])}}}{{{e(x['stack'])}}}{{}}{{}}{{\n"
        f"\\begin{{itemize}}\n" + "\n".join(f"    \\item {e(b)}" for b in x["bullets"]) +
        "\n\\end{itemize}}\n\n" for x in p.projects)
    return {
        "experience": f"\\section{{Experience}}\n{exp}".rstrip(),
        "projects": f"\\section{{Projects}}\n{proj}".rstrip(),
        "extracurricular": f"\\section{{Extracurricular \\& Leadership}}\n{extra}".rstrip(),
        "additional": (
            "\\section{Additional}\n"
            f"\\cvitem{{Certifications}}{{{e(', '.join(p.certs))}}}\n"
            f"\\cvitem{{Languages}}{{{e(p.spoken)}}}\n"
            f"\\cvitem{{Volunteer}}{{{e(p.volunteer)}}}\n"
            f"\\cvitem{{Interests}}{{{e(p.interests)}}}"),
        "skills": (
            "\\section{Technical Skills}\n"
            f"\\cvitem{{Languages}}{{{e(p.langs)}}}\n"
            f"\\cvitem{{Frameworks}}{{{e(p.frames)}}}\n"
            f"\\cvitem{{Tools \\& Cloud}}{{{e(p.tools)}, {e(p.dbs)}}}"),
    }


def r_moderncv(p):
    e = latex_escape
    secs = mc_sections(p, e)
    cc_entry = ""
    if p.transfer:
        cc_entry = (
            f"\n\\cventry{{{e(p.cc['dates'])}}}{{{e(p.cc['degree'])}}}{{{e(p.cc['name'])}}}"
            f"{{{e(p.cc['city'])}}}{{}}{{Transferred to UCLA}}")
    edu = (
        "\\section{Education}\n"
        f"\\cventry{{{e(p.grad)}}}{{{e(p.title)} in {e(p.major)}}}{{{e(p.university)}}}"
        f"{{{e(p.uni_city)}}}{{\\textit{{GPA: {e(p.gpa)}/4.00}}}}{{Relevant Coursework: {e(', '.join(p.coursework))}}}"
        f"{cc_entry}")
    body = _stack(edu, [secs[k] for k in p.section_order()])
    return rf"""%------------------------- Classic Academic / Corporate (moderncv)
\documentclass[11pt,a4paper,sans]{{moderncv}}
\moderncvstyle{{classic}}
\moderncvcolor{{blue}}
\usepackage[scale=0.88]{{geometry}}
\name{{{e(p.first)}}}{{{e(p.last)}}}
\title{{{e(p.tagline)}}}
\address{{{e(p.uni_city)}}}{{}}{{USA}}
\phone[mobile]{{{e(p.phone)}}}
\email{{{p.email}}}
\social[linkedin]{{{slugify(p.first)}-{slugify(p.last)}}}
\social[github]{{{slugify(p.first)}{slugify(p.last)}}}
\begin{{document}}
\flushbottom
\makecvtitle
\vspace*{{-8pt}}

{body}
\end{{document}}
"""


def _stack(edu, ordered_sections):
    """Join Education + shuffled sections with page-filling stretch glue.

    Education stays pinned at the top. The glue carries FINITE stretch
    (``plus 30pt``): under ``\\flushbottom`` it expands to push the last section
    down to the bottom margin, so the page fills -- but because the stretch is
    finite (not ``\\fill``), LaTeX does not treat it as an inviting page-break
    point, so short resumes still stay on a single page.
    """
    glue = "\n\\vspace{0pt plus 30pt}\n\n"
    return edu + glue + glue.join(ordered_sections)


RENDERERS = {
    "tech_minimal": r_tech_minimal,
    "executive": r_executive,
    "moderncv": r_moderncv,
}

# --------------------------------------------------------------------------- #
# Driver
# --------------------------------------------------------------------------- #

def weighted_profiles(count, rng):
    return rng.choices(list(PROFILE_WEIGHTS.keys()),
                       weights=list(PROFILE_WEIGHTS.values()), k=count)


QPDF = shutil.which("qpdf")


def page_count(pdf: Path) -> int:
    """Reliable, uncached page count. Reads the file directly via qpdf."""
    if QPDF is None:
        return -1
    try:
        out = subprocess.run([QPDF, "--show-npages", str(pdf)],
                             capture_output=True, text=True)
        return int(out.stdout.strip())
    except (ValueError, FileNotFoundError):
        return -1


def compile_one(tectonic, tex_path, pdf_dir):
    proc = subprocess.run(
        [tectonic, "-X", "compile", "--outdir", str(pdf_dir), str(tex_path)],
        capture_output=True, text=True)
    pdf_out = pdf_dir / (tex_path.stem + ".pdf")
    return proc.returncode == 0 and pdf_out.exists(), pdf_out, proc.stderr


def main():
    ap = argparse.ArgumentParser(description="Generate synthetic resumes.")
    ap.add_argument("--count", type=int, default=30)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--no-pdf", action="store_true")
    ap.add_argument("--people", type=Path, help="JSON list of people to write resumes for, instead of --count random ones.")
    args = ap.parse_args()

    rng = random.Random(args.seed)
    if OUT.exists():
        shutil.rmtree(OUT)
    TEX_DIR.mkdir(parents=True, exist_ok=True)
    PDF_DIR.mkdir(parents=True, exist_ok=True)

    tectonic = shutil.which("tectonic")
    do_pdf = not args.no_pdf and tectonic is not None
    if not args.no_pdf and tectonic is None:
        print("WARNING: tectonic not found; generating .tex only.")

    people = json.loads(args.people.read_text(encoding="utf-8")) if args.people else None
    profiles = [p["profile"] for p in people] if people else weighted_profiles(args.count, rng)
    manifest, failures, trimmed = [], [], 0
    seen_emails = set()

    for i, profile in enumerate(profiles, start=1):
        listed = people[i - 1] if people else None
        template = rng.choice(TEMPLATE_FOR_PROFILE[profile])
        rid = listed["id"] if listed else f"{i:04d}"

        # Identity is fixed up front so trimming only removes content, never
        # renames the file -> each density attempt overwrites the same path.
        identity = draw_identity(rng, profile, listed)
        # Guarantee unique emails (the ATS importer rejects duplicates). On a
        # name collision, append a number to email / linkedin / github so the
        # rendered resume and the import row stay consistent.
        local = identity["email"].split("@")[0]
        n, uniq = 1, local
        while f"{uniq}@{EMAIL_DOMAIN}" in seen_emails:
            n += 1
            uniq = f"{local}{n}"
        if n > 1:
            identity.update(contact_links(uniq))
        seen_emails.add(identity["email"])
        slug = slugify(identity["name"])
        tex_path = TEX_DIR / f"{rid}_{slug}.tex"

        person = None
        for density in range(len(DENSITY)):
            person = Person(rng, profile, density=density, identity=identity)
            tex_path.write_text(RENDERERS[template](person), encoding="utf-8")
            if not do_pdf:
                break
            ok, pdf_out, err = compile_one(tectonic, tex_path, PDF_DIR)
            if not ok:
                failures.append(tex_path.name)
                print(f"  FAILED compile: {tex_path.name}")
                break
            pages = page_count(pdf_out)
            if pages <= 1:
                if density > 0:
                    trimmed += 1
                break
            # overflowed: try a lighter density next iteration
        manifest.append({
            "id": rid, "name": person.name, "email": person.email,
            "profile": profile, "template": template,
            "university": person.university, "major": person.major,
            "gpa": person.gpa, "grad_year": person.grad_year,
            "standing": person.standing, "transfer": person.transfer,
            "quality": listed["quality"] if listed else "",
            "tex": f"{rid}_{slug}.tex",
            "pdf": f"{rid}_{slug}.pdf" if do_pdf else "",
        })
        tag = " [transfer]" if person.transfer else ""
        print(f"[{rid}] {person.name:26s} {profile:10s} {template}{tag}")

    with (OUT / "manifest.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(manifest[0].keys()))
        w.writeheader()
        w.writerows(manifest)

    # Clean any stray aux/log files tectonic may leave in the pdf dir.
    if do_pdf:
        for junk in PDF_DIR.glob("*"):
            if junk.suffix != ".pdf":
                junk.unlink()
        made = len(list(PDF_DIR.glob("*.pdf")))
        two_page = [p.name for p in PDF_DIR.glob("*.pdf") if page_count(p) > 1]
        print(f"\nCompiled {made}/{len(manifest)} PDFs -> {PDF_DIR}")
        print(f"Auto-trimmed to fit one page: {trimmed}")
        if two_page:
            print(f"WARNING: still multi-page: {two_page}")
        if failures:
            print(f"FAILED: {failures}")
    print(f"Generated {len(manifest)} .tex -> {TEX_DIR}")
    print(f"Manifest -> {OUT / 'manifest.csv'}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
