# Design: The Bruin Group ATS

Why the app is built the way it is, and what each choice costs. The
[architecture page](PROJECT.md) shows the parts, and the
[design system](DESIGN_SYSTEM.md) covers how it looks.

Read this before changing how access, scoring or decisions work.

## The problem

Recruitment is very hard to run. The club used to need three separate systems for one cycle:
one to grade resumes, one for coffee chat notes, and one to grade the final round.

This app puts all of it in one place. An applicant has one record from the day they apply to
the day they hear back, and every grade, note and decision is attached to it.

### What it has to do

1. Run every round, from application to decision, without another tool.
2. Judge resumes without names, and share out the reading so nobody reads everything.
3. Let only the right person see or change something, whatever their browser sends. One system
   means every resume, grade and note is in one place, so this matters more than it did.
4. Let many members work on the same round at once.
5. Record who decided what about each candidate, and when.

### What it leaves out

- **Other clubs.** There is one organization and one live cycle at a time.
- **Automatic email.** An admin previews and sends every decision email.
- **Instant updates.** Screens that need to stay current check again every 15 to 60 seconds.

## The main decisions

### 1. Only the Worker can reach the database

The browser has no access to any table or function. Every read and write goes through the
Worker, which decides, then queries with a key that bypasses the database's own rules.

**Why.** The rules depend on role, ownership, round and phase together. As plain TypeScript
functions they can be read together and tested for each role and round. They used to be
row-level security policies, which filter rows but not columns, so hiding a name needed a
separate view.

**Cost.** The database won't catch a missing check in `server/src/data/`. Two things
make up for that: `architecture.test.ts` fails the build if code outside `data/` uses the
key, and `authz.test.ts` tests the rules. Row-level security stays on with no policies, so a
table opened to browsers by mistake still returns nothing.

### 2. Roles are looked up, not carried in the token

The sign-in token says only who someone is. The Worker reads their role from `users`, and
remembers it for 15 seconds.

**Why.** Tokens outlive role changes. Someone removed from the team loses access within
15 seconds, not when their token expires.

**Cost.** An extra read every 15 seconds per person. Links to files already handed out keep
working for up to an hour.

### 3. The round and phase decide what can be written

`cycles.current_stage` and `current_phase` say what the club is doing now. Members can
compare resumes only while the Application round is grading, and vote only during
deliberation. Changing the round puts the phase back to Setup.

**Why.** What members wrote in a finished round is what people were decided on, so it stays as
it was. The round is checked as well as the phase because every round has a Grading phase:
checking only the phase would reopen old rounds.

**Cost.** An admin has to move the cycle along, or members are refused. That refusal is a 409
("not right now"), not a 403 ("not you"), so a screen can explain it.

Showcase and Final Round are one round, because nobody is cut between them. `final_round`
still exists in the database, but only to tell interview reviews from showcase reviews. No
cycle or application is ever at that stage, and a constraint enforces it.

### 4. Resumes are compared, not scored

Members see two applications at a time and pick the stronger. A Bradley-Terry model turns the
picks into a ranking, separately for freshmen and for everyone else.

**Why.** One person's 4 is another's 3, but "which is stronger" means the same thing to both.
Nobody has to read everything, and names aren't needed.

**How much.** New pairs are planned to give each candidate 8 to 12 comparisons and each member
at most 80. The admin's browser plans them, and the Worker checks the plan: it enforces the
cap and drops any pair containing that member's own application.

**Cost.** A comparison says who is stronger, not by how much, and a candidate with few
comparisons is ranked with little certainty. Withdrawn applicants are left out, but people who
have advanced stay in, so moving someone on doesn't shift everyone else's rank.

### 5. Interview scores are adjusted for the scorer

After the resume round, staff score each category from 1 to 5. Admins see the plain average
and an adjusted one, which estimates how lenient each scorer is and takes that out. Members
see neither, nor each other's notes.

**Why.** Different people score different candidates. Without this, being seen by a harsh
scorer looks the same as doing badly.

**Cost.** The estimate needs overlap. If two sets of scorers share no candidates, nothing
can tell a harsh set from a weak group. Someone with only a few reviews is assumed to be close
to average.

### 6. Rankings and scores are worked out on read

Neither is stored. Each request computes them in Postgres from the comparisons and reviews.

**Why.** An out-of-date ranking is worse than a slow one, and every screen and export gets the
same number from the same place.

**Cost.** It slows down as a cycle grows. The [load tests](MAINTAINER_RUNBOOK.md#5a-scalability--load-testing)
time it. If it becomes too slow, store the result and refresh it when a comparison is submitted.

### 7. A decision is one database step, and is always logged

Advancing, accepting and rejecting all go through `apply_candidate_transition`, which
changes the application and writes to `application_events` in one transaction. Existing log
entries can't be edited.

**Why.** Two admins can act on the same person at once. Each decision says what the
admin's screen showed, and the function skips anyone who has changed since. So a second click
can't move someone two rounds, and one admin can't undo another's decision without seeing it.

**Cost.** This logic lives in SQL, so changing it takes a migration. Fixing a candidate by hand
with a plain `UPDATE` skips the log: use the function.

### 8. Files don't pass through the Worker

The Worker checks permission, then signs a link to one file. The browser uploads or downloads
straight from Storage. The Worker picks the path, never the browser.

**Why.** Resumes would use up the Worker's time and memory for nothing. Files uploaded before
submitting are drafts, copied into the application's own folder on submit, so a later draft
can't change what was sent.

**Cost.** Anyone holding a link can open the file until it expires, up to an hour later.
Submitting also touches both Postgres and Storage, which can't share a transaction, so if a
later step fails the Worker deletes what it had written.

### 9. An admin sends the emails, and each one is recorded

The preview and the send work out the list with the same code, so they can't disagree.
`application_notifications` keeps what each person was told for each round. Someone whose
decision changed afterwards is listed again as a correction.

**Why.** A wrong decision email can't be taken back.

**Cost.** Sending and recording are separate steps. If an email goes out but recording it
fails, the person looks as if they were never emailed. The send reports how many were
unrecorded; check before sending again.

### 10. Each cycle has its own form and rubric

Questions, scored categories and rubric wording belong to a cycle, and a new cycle starts with
a copy. Taking an answered question off the form hides it instead of deleting it.

**Why.** Changing next year's form must not rewrite what last year's applicants were asked.

**Cost.** Improving the rubric in one cycle doesn't improve it in others that already exist.

### 11. One Worker, released by merging

The same Worker serves the website and the API. Merging to `main` migrates the database,
deploys, then checks the live site.

**Why.** There is one thing to deploy and no version mismatch between two hosts to manage.

**Cost.** For a moment the old Worker runs on the new database, so a migration can't remove
something the live code still uses. Remove it in a later release.

## When something fails

| What fails | What happens |
| --- | --- |
| Supabase's public keys can't be fetched | Keys are remembered for 10 minutes. After that requests get a 503, not a 401, so nobody is signed out |
| Sign-in can't be reached when the app opens | A "Can't reach the server" page with a retry button |
| The rate limiter | Requests are allowed. It guards against runaway scripts and shouldn't stop an event |
| A batch of emails is refused | That batch is retried one person at a time |
| A migration | That migration is undone, and nothing is deployed |
| A browser asks for a file from another version of the site | A 404 it won't remember, instead of a page saved as the wrong file |

## Known limits

- **Blind means the comparison, not the whole app.** Members can still see names on the
  Applicants page during the Application round. That is intended.
- **The ranking hasn't been checked against a known answer.** The tests check who is ranked and
  that scores stay steady, not that the math is right. It is on the [roadmap](ROADMAP.md).
- **Rate limits count accounts, not addresses,** because a whole room shares one on campus Wi-Fi.

## Adding to it

1. Put the access check in a `data/` function, using the rules in `authz/`. A route only reads
   the request and calls it.
2. Return 403 for "not you", 404 when they shouldn't know it exists, and 409 for "not right now".
3. If a write touches several rows that must agree, make it one database function and pass in
   who is acting.
4. If it changes where a candidate stands, write to `application_events`.
5. If it changes something on this page, update the page in the same pull request.
