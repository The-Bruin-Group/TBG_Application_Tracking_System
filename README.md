# The Bruin Group ATS

The applicant tracking system for The Bruin Group at UCLA. Applicants apply and follow
their progress here, and the club uses it to review, interview and decide.

```
Application → Coffee Chat → Showcase & Final Round → Decision
```

## Features

**For applicants**

- Apply online, and edit the application until the deadline
- Sign up for session and interview times
- Follow their progress and see their decision

**For members**

- Compare resumes in pairs, without seeing names
- Score candidates and take notes, saved as they type
- Refer a candidate, and vote in deliberation

**For admins**

- Build the application form, with a preview
- Run recruiting cycles, sessions, groups, check-in and interviews
- See rankings and each grader's progress
- Decide on candidates, then preview and send decision emails

## Getting started

You need Node.js 22.19 or later and a Supabase project.

1. Install the packages.

   ```bash
   npm install
   ```

2. Copy `client/.env.example` to `client/.env.local`, and `server/.env.example` to
   `.dev.vars` in this folder. Fill both in from your Supabase project's API settings.

3. Start the server and the client, each in its own terminal.

   ```bash
   npm run dev:api
   ```

   ```bash
   npm run dev
   ```

4. Open http://localhost:5173.

> [!WARNING]
> Don't put production keys in `.dev.vars`, or your local server will read and change real
> applicant data.

To create the database, or to work on a copy of production, see [`db/README.md`](db/README.md).

## How it works

| Part | Built with | Role |
| --- | --- | --- |
| `client/` | React, TypeScript, Vite, Tailwind CSS | The website |
| `server/` | Cloudflare Worker, Hono, Zod | Serves the website and the API, and decides who may do what |
| `db/` | Supabase (Postgres) | Stores the data and calculates scores |

**The server makes every access decision.** The browser never talks to the database. It
uses Supabase only to sign in and to transfer files through links the server gives it. The
access rules are in [`server/src/authz/`](server/src/authz/).

**Resume comparisons are name-blind.** During the Application round, members see each
pair as "Candidate 1" and "Candidate 2", with the name-blocked resumes. They can still see
names on the Applicants page, which is intended.

**Rankings come from comparisons.** Members choose the stronger of two resumes, and a
Bradley-Terry model turns those choices into a ranking. Nobody has to read every resume.

### Roles

Everyone who signs up starts as an applicant. Admins give out the other roles on the Team
page.

| | Applicant | Member | Admin |
| --- | --- | --- | --- |
| Applications | Their own | All | All |
| Grading | – | Their assignments | All |
| Cycles, application form, decisions, team | – | – | Yes |

## Making changes

Open a pull request against `main`. **Merging deploys to production and applies any new
database migrations.**

Run these first:

```bash
npm run lint
npm run build
npm test
npx tsc --noEmit -p server/tsconfig.json
```

Database changes also need a migration and an update to `db/schema.sql`. The
[runbook](docs/MAINTAINER_RUNBOOK.md#3-schema-governance--migration-workflow) explains how.

## Documentation

| Document | What's in it |
| --- | --- |
| [Maintainer runbook](docs/MAINTAINER_RUNBOOK.md) | Deploying, secrets, backups, new cycles and incidents |
| [Architecture](docs/PROJECT.md) | Diagrams of how the client, server and database fit together |
| [Database guide](db/README.md) | Schema decisions, migrations and local data |
| [Testing](docs/TEST_INFRA.md) | What each test suite covers and where it lives |
| [Design system](docs/DESIGN_SYSTEM.md) | Colors, type and shared components |
| [Roadmap](docs/ROADMAP.md) | What still needs building |

This applicant tracking system is proprietary technology of The Bruin Group Consulting at UCLA.
