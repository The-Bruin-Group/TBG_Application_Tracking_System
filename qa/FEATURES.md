# Major features

Steps are in `qa/ANTIGRAVITY_BRIEF.md`. `npm run qa` reads this file to tell which features a
pull request touches. **Code** is where each one starts: a screen (`pages/Login`), or the name of a
file wherever it is (`sessions` is the client's, the route's and the data layer's). Everything else is
found through what imports it, so a new component needs no entry. A new screen does.

| ID | Applicants | Steps | Code |
|---|---|---|---|
| S1 | Sign up, sign in, forgot password, privacy policy | 1 | pages/Login, pages/Privacy, users |
| S2 | Status page before applying | 2, 8 | pages/ApplicantProgress |
| S3 | The application form: steps, drafts, errors, every question type | 3, 4, 6, 29 | pages/ApplicationForm, applications |
| S4 | File uploads and transfer GPA | 3, 5 | pages/ApplicationForm, documents, draftFiles |
| S5 | Editing after submitting, contact info | 7, 25 | pages/ApplicationForm, pages/ApplicantProgress, applications |
| S6 | Opening and closing dates | 8 | pages/ApplicationForm, pages/ApplicantProgress |
| S7 | Withdraw, delete account | 9, 18 | pages/ApplicantProgress, account |
| S8 | Phones, keyboard, zoom | 10, 48, 50 | pages/ApplicationForm, pages/ApplicantProgress |
| S9 | Status page through the rounds, with no early hint of a decision | 19 to 21, 30, 43 | pages/ApplicantProgress, autoReject |
| S10 | Slow or lost connection, failed loads, double clicks | 41 to 47 | failedLoads, missingChunk, ErrorBoundary, useAsync |

| ID | Rounds | Steps | Code |
|---|---|---|---|
| R1 | Reviewer sign-up and generating comparisons | 13 | RoundSignups, roundSignups, PairwiseOperationsPanel |
| R2 | Compare Applications, Rankings, Grader Progress, handing over work | 13, 44 | pages/ApplicationCompare, pages/ApplicationRankings, pages/Scoreboard, pairwise, scoring |
| R3 | Sessions of any size, make-ups, sign-up open and closed | 15, 20 | pages/Sessions, sessions, MySessionCard |
| R4 | Check-in and no-shows | 16, 45 | pages/CheckIn, attendance |
| R5 | Groups: draw, by hand, move, host | 16, 28 | pages/Groups, groups |
| R6 | Grading and group notes | 17, 44 | pages/GradingScreen, grading, reviews, groupNotes |
| R7 | Interviews: times, booking, members picking them up, interview grading | 20, 28 | pages/Interviews, pages/InterviewPickup, interviews, MyInterviewCard |

| ID | Decisions | Steps | Code |
|---|---|---|---|
| D1 | Deliberation: advance, accept, reject, reset, in bulk, from stale tabs | 14, 19, 21, 23, 24 | pages/Deliberation, deliberation |
| D2 | Yes / No votes, flags | 19 | deliberationVotes, DeliberationRoster |
| D3 | Email templates and previews (sending can't be tested here) | 21, 27, 36 | pages/EmailTemplates, templates, email, decisionEmails |

| ID | Admin | Steps | Code |
|---|---|---|---|
| A1 | Home and its counts | 11, 22 | pages/AdminHome, pages/MemberHome, overview |
| A2 | Applicants list and drawer | 31, 32 | pages/Applicants, applicants, referrals, ApplicationDrawer |
| A3 | Possible duplicates | 26, 33 | duplicates, DuplicateWarnings |
| A4 | What members can and can't see | 34 | policies, applicants, deliberation, grading |
| A5 | Application Form builder | 27, 29, 35 | pages/ApplicationDesigner, questions |
| A6 | Cycles: phases, rounds, a new season | 12, 38, 39 | pages/Cycles, cycles, CycleContext |
| A7 | Team & Access | 37 | pages/Team, team |
| A8 | Settings and Help | 40 | pages/Settings, pages/Help, account, avatars, theme |

Not testable here: whether real emails arrive, and replies reaching the club inbox.
