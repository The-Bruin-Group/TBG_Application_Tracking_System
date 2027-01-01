# QA brief: The Bruin Group ATS

`npm run qa -- <PR number or sweep part>` builds each run's instructions from this file and
`FEATURES.md`, and leaves them in `prompt.md`. Keep the headings and step numbers: it reads them.

## Rules
You are testing a recruiting web app. Find bugs and confusing screens, and report them. **Do not fix anything.**

1. Use only `http://localhost:5174`. Never open thebruingroup-recruitment.com, any workers.dev address or any supabase.co address: those are the real site with real applicants.
2. Do not edit files outside `qa/results/`. No git commands. Do not run `npm run deploy`, `db:*` scripts or `wrangler` yourself.
3. Leave the other local stack alone (ports 5173, 8787, 54321 to 54324, containers ending `the-bruin-group-ats`).
4. Invented data only. New accounts use `@example.test`.
5. **Never press "Send ... emails" in the window that "Review and send" or "Email decisions" opens.** Opening that window to read a preview is fine.
6. One run at a time. All runs share one database and one browser sign-in, so parallel runs corrupt each other.

## Setup
- App: if `http://localhost:5174` does not load, run `qa/start.sh` and leave it running. If it says so, run `qa/setup.sh` first.
- Accounts: `qa/accounts.json`. Every account shares the one password in it. Where a step says "as `submitted`", look that name up there for the email address.
- 40 people have applied, listed in `qa/season/applicants.json`. Each has a resume, a blacked-out copy, a photo and answers. `fresh1` to `fresh3` have not applied.
- Upload files, good and bad: `qa/fixtures/`.
- `qa/reset.sh`: back to the starting data (under a minute). Run it before each run, then sign out and in again.
- `qa/state.sh upcoming|open|closed`: move the application window.
- `qa/state.sh <stage> [phase]`: move the round, e.g. `qa/state.sh coffee_chat grading`. Moves the cycle only, not the candidates.
- `qa/state.sh cohort coffee_chat` or `cohort group_showcase`: moves the cycle **and** everyone still in the running, and prints how many that is.
- `qa/state.sh session start|end` and `interview start|end`: make the next session or interview begin 10 minutes ago, or be over. Use these instead of waiting.
- Reload the page after any of these.
- Your browser holds one sign-in at a time. To be the next person, sign out and in. Where a step needs two people at once, it says how to do it with one browser.
- Features under test: `qa/FEATURES.md`. Use its IDs.

## Names that changed
- Showcase and Final Round are now one round, "Showcase & Final Round". In `state.sh` it is `group_showcase`; `final_round` no longer exists.
- Round Grading is now Grading, Applicant Rankings is Rankings, Email Management is Emails, Recruitment cycles is Cycles.
- After the resume round, a round's pages sit together in the sidebar under the round's name.

## Fixed since Runs 1 to 9
Runs 1 to 9 are finished; do not repeat them. If you come across one of these still broken, report it as a **regression**.
| # | What should happen now |
|---|---|
| F1 | Everything reported in Run 1: clear field errors, deadlines with a time zone, transfer guidance, drafts and unsaved edits kept. |
| F2 | Files that aren't really PDFs, and empty files, are refused with a reason. Over-long names are caught on step 1. |
| F3 | Someone accepted, rejected or advanced early sees **exactly** what an undecided person sees until the cycle moves on: same stage, same cards, same bookings, still able to change them. |
| F4 | Delete account works for someone who has applied. |
| F5 | Pop-ups on the status page: focus moves in, stays in, Escape closes, focus returns to the button. |
| F6 | A field with a problem is marked, and the error is linked to it. Step titles are not cut off at any width. Upload buttons show focus. Light grey text is darker. |
| F7 | The withdraw pop-up no longer promises to notify the team. Admins see the reason in the applicant's drawer. |
| F8 | Closed sign-up says "Sign-up isn't open right now", which is true before and after. Each card says the showcase and interview are booked separately. |
| F9 | Signing out clears loaded data. Choosing another group shows it on Groups without a reload. |
| F10 | Booking changes are announced, and focus stays on the card. |
| F11 | "Still to pick" and "Still to book" show emails. Rejected people who hold a spot have a "Rejected" tag, for admins only. |
| F12 | Grading says "Nothing to submit yet", and the notes placeholder is "Your notes". |
| F13 | On the application form, every wrong field has its own message under it, linked to it. Continue moves focus to the first one. A refused file explains itself in its own box. |
| F14 | If the form changes while someone is filling it in, submitting says so, keeps their answers, and shows the new question. |
| F15 | Signing out with an unsent application asks first. The line under the title says "Draft saved in this browser". |
| F16 | Dates must be between 1900 and 2100. The link message mentions both https:// and http://. |
| F17 | Once someone has their decision, their timeline no longer says when decisions release. |
| F18 | The applicant drawer shows admins the phone number and the name-blocked resume. Members see neither on screen. |
| F19 | Pressing a later step on the form opens the first unfinished one and says why. "Discard draft" and "Discard changes", at the bottom, ask first. |
| F20 | Every pop-up works by keyboard: focus stays in, Escape closes only the top one, focus returns to where it was. |
| F21 | Members are told nothing about who was accepted, rejected, advanced or withdrew, on screen or in any `/api/` response, and receive no phone numbers. Decided people look the same as everyone else; withdrawn people are left out. |
| F22 | Applicants and the other lists say when they could not load, and Retry works once the connection is back. |
| F23 | Two admins can't both withdraw one half of a duplicate pair. The second is told why nothing changed, and the pair refreshes. |
| F24 | "See who" on Home opens a list of exactly the undecided people, with that filter button on. "No reviewer yet" on Applicants does the same for people without one. Pressing a filter again stops it. |
| F25 | A long name with no spaces wraps in the drawer. The Applicants table's edge fades when there is more to the right. |
| F26 | "Remove club access" works, asks first, and takes effect at once. |
| F27 | Rejecting someone changes nothing a member can see in Groups, Grading or Applicants until the cycle reaches Decision. Admins do see them leave the group. |
| F28 | Members **never** see other graders' scores, averages or notes for the in-person rounds, on screen or in a response. Their Applicants list shows no scores or strength in any round, and `/api/scoring/rankings` answers them with an empty list. |
| F29 | Rankings says "Ready to rank" once each pool is connected. Freshmen and older students are separate pools on purpose. |
| F30 | "Offload backlog" says how many comparisons stayed and why, and does not raise the goal. |
| F31 | Your own application is not counted in your group's total on Grading. |
| F32 | A long location with no spaces wraps on Sessions, Interviews and the applicant's card. |
| F33 | An open status page checks once a minute, and on coming back to the tab. When decisions are released it goes straight to the outcome, never "Decisions pending" for someone who has one. |
| F34 | Advance, Accept, Reject and Reset only apply to someone who is still as the admin's page shows them. If another admin changed them first, the page says so and refreshes. In bulk, those people are skipped and counted. |
| F35 | Rejecting someone already advanced out of a round records them as cut in the round being decided, not the next one. |
| F36 | Emails warns about a variable that doesn't exist, such as `{{frist_name}}`, and the review window refuses to send it. |
| F37 | `/api/reviews/queue` comes back in the same order before and after a decision. |
| F38 | Coffee chat, make-up and showcase sessions have no size: any number of people can pick one, and there is no Spots field. Interview times keep theirs. |
| F39 | Save and Submit wait for files still uploading. A file that failed after you left its step is named on the review step. |
| F40 | The same PDF in both resume boxes gets a warning, but is allowed. |
| F41 | A phone number needs at least 7 digits, on the form and in Update contact info, where it can't be erased. |
| F42 | GPA errors give the range, and say "unweighted" only for high school. |
| F43 | The phone menu button hides as soon as the page scrolls down, even slowly. |
| F44 | Applicants shows Accepted, Not selected or Withdrawn as a label, for admins only. |
| F45 | Members can't fetch written answers from `/api/applications/<id>/responses`. Applicants can't fetch the grading scale. |
| F46 | Someone who withdraws after their session or interview has started is labelled Withdrawn on the admin Sessions and Interviews pages, isn't counted, and isn't in members' interview list. |
| F47 | "Without an interviewer" on the admin Interviews page counts interviews that have started too. |
| F48 | In the Decision round, Home says Accepted, Undecided and Not selected, and shows no phases. |
| F49 | A save from a page that is out of date is refused, and what was typed stays: grading, emails and the application form builder say who or what changed it and offer both versions. Cycles refuses and shows the current round. |
| F50 | The same for an applicant with two tabs open. The message never says why it changed beyond "perhaps in another tab". |
| F51 | People with the same name keep their places in the Applicants list when one of them is decided on. |
| F52 | Before applying, the status page lists the files to have ready. With a draft in this browser it says so, and the button is "Continue your application". |
| F53 | In Update contact info, changing a field clears the last error. |
| F54 | On the form at phone size, the first save of a draft moves no button: a tap on Finish later or Continue straight after typing works. |
| F55 | In the Decision round, Deliberation lists everyone from Showcase & Final Round with their scores, undecided people included, and they can be accepted or rejected there. Its undecided count matches Home's. |
| F56 | For Showcase & Final Round and Decision, Rankings and Applicants say Accepted or Not selected, never Advanced. |
| F57 | A session that runs past midnight shows its date once: "11:17 PM – 12:17 AM". |
| F58 | Under Resume and Name-blocked resume, the form shows a picture of an example: the same resume, with an invented name and then with it blacked out. Pressing one opens the whole page; Escape, the X or a press outside closes it. |
| F59 | Someone whose club access is removed while they have a tab open is taken to the applicant page the next time that tab asks the server for anything. |
| F60 | After adding someone on Team & Access, the search clears and only the success message shows. |
| F61 | Offline, picking a coffee chat, showcase or interview time fails but keeps the choice, so pressing the button again once back online works. |
| F62 | With no connection, messages say "Couldn't reach the server. Check your connection and try again.", never "Failed to fetch". |
| F63 | Scores, notes and group notes that failed to save offline save by themselves once back online. Nothing is submitted: after a failed Submit the card says "Draft saved, not submitted". |
| F64 | A very long location, such as a Zoom link, wraps on a phone and never pushes a page sideways. On Check-In the session menu is cut off instead. |
| F65 | In the Decision round, Emails says "final decisions" and Grading says "Grading is finished". Only admins are pointed to Deliberation. |
| F66 | "Contact details saved." shows on the status page after a save, and "Your account was deleted." on the sign-in page after deleting. Neither shows after a failure. |

## Removed: not missing
- The word cloud and its keywords, from Deliberation and the applicant panel (December 31, 2026). Do report anything left behind: an empty space, a heading with nothing under it, or a mention of it in Help.

## By design: not bugs
- **Your browser may draw a second small arrow ("▼") under the choice in every dropdown, and make it taller.** Ordinary browsers show one. Do not report it, or a date box with no calendar icon at phone size.
- The status page's timeline says "Group Showcase & Final Round", to match the cards applicants see.
- Decisions can be made well before applicants may see them. **Until the Decision round, nobody may be told, or be able to work out, that theirs has been made**, whoever they are. Do not suggest a warning or a notice about it. Do report anything that gives it away, as Critical.
- Candidates who were not moved into the round see no session or interview card.
- Withdrawing frees a session or interview still to come. Being rejected does **not**: the spot stays theirs until Decision, and they may turn up.
- An interview with 0 places typed in becomes 1. Location is optional everywhere.
- Choosing another group in the same session keeps your grading assignments for the first.
- Members see only upcoming interviews and their own.
- Decisions show as soon as the cycle moves to Decision, whatever the "Decisions released" date says.
- A session's time can't be edited, only its place.
- Once a session's groups are drawn, applicants can't join or leave it. Admins still can move people.
- Nobody is emailed about sessions, interviews or withdrawals.
- Interviews have no minimum or maximum number of interviewers.
- While applications are open, replacing a file on a submitted application takes effect at once. After the deadline, nothing may change it.
- A question that has answers can't change type or lose or reword its options. Removing it archives it, and reviewers can still read the answers.
- Preview uses the real form but never submits.
- Email previews can look blank in screenshots when the browser is set to an emulated screen size. Check them at the normal window size.
- `/api/me` 404s right after `qa/reset.sh` come from an old sign-in left in the browser. Sign out first.
- A no-show can pick a make-up once their session has ended, not while it is running.
- Handing over a backlog can take someone past 80 comparisons. 80 is the limit when generating.
- Members read written answers in Compare without names, and in Grading with names after the resume round.
- The phone menu button hides on scrolling down and returns on scrolling up.
- Members can see applicant names on the Applicants screen. Compare Applications hides them.
- Photos are simple drawn portraits, on purpose.
- People who already applied must answer newly required questions before saving an edit.
- Nobody, admins included, can review, vote on, refer or interview themselves.
- Members can change reviews and group notes only for the round that is running. Admins can still correct earlier rounds.
- More than 1,000 requests in a minute from one account gets "Too many requests". You will not reach this by hand; don't try to.
- On Applicants, search and sort reset on reload. The round and the filters are kept in the address. Choosing another round clears the filters.
- Applicants shows scores for the round on screen. "All" shows none, because the rounds use different scales.
- An email shows in the Applicants list only when two people share a name.
- Compare's web address and responses contain application IDs. A pair can be looked up that way by someone determined; do not report it again.
- In the drawer, admins see only their own notes under "Your notes". Everyone's notes are on Deliberation.
- A full interview time is not listed to applicants. Sessions are never full.
- The menu has Auto, Light and Dark, for applicants too. Auto follows the device. Light or Dark is remembered in that browser, also after signing out.
- Applicants have no Settings or Help page: both go back to the status page. The password is changed with Forgot password.
- The status page has no status badge. In the Decision round, or once someone withdraws, a message under the current stage says where they stand.
- Withdraw application and Delete account are small links under "Your progress", on purpose. Both still ask first. With no application, Delete account is under the message.
- In a browser tab, the club's name under the bear is too small to read.
- Notes over 20,000 characters do not save. The counter turns red and the card says to shorten them.
- Members see only their own Yes / No vote. Totals and votes by name are for admins.
- A grading card's Submit stays off until everyone in the group has a score.
- Emails keeps unsaved edits while you move around the app, marked "(not saved)". Closing the tab asks first. The preview is in the "Review and send" window.
- Deliberation shortcuts are only `j`, `k` and the up and down arrows, and are ignored while typing. Click an empty part of the page first.
- Deliberation's columns are resized by dragging the bars between them, by mouse or touch, not by keyboard. The widths are kept in that browser, and shrink to fit a smaller window.
- Deliberation's checkboxes appear after "Select several". Notes there are anonymous.
- The applicant panel has tabs for admins and none for members. It opens on Application in the Application round and on Scores after that.
- On Cycles, moving a round takes two presses ("Move to ..." or "Move here", then "Confirm move"), and so does choosing a phase. Application dates can't be changed there.
- Only optional questions are marked on the application form. "Finish later" leaves with the draft kept. On a phone, the step bar opens a list of every step.
- Sign-up does not verify the email address. The easter eggs after 40 comparisons and after a member's last one.

## The full sweep
Every major feature on the merged code, in parts. One part per conversation.
- Work at 1440x900 for staff and 375x812 for applicants unless a step says otherwise.
- Keep the browser console and network list open. Any red error or 500 response is a finding, even if the screen looks right.
- Each step names its features from `qa/FEATURES.md`.

### Part A: applying (1 to 10)
`qa/reset.sh`. This is the most important screen in the app: real applicants see it once.
1. **Accounts.** Sign up, sign in, sign out, wrong password, short password, email already used, Forgot password as far as the email. The privacy policy opens from the sign-in page, the menu and the last step of the form, signed in or not. (S1)
2. **First look.** As `fresh1`, before applying: is it clear what to do, what you will need and by when? (S2)
3. **Applying.** As `fresh1`, complete every step with real files and submit. Then as `fresh2`, as a transfer. The GPA must be asked for as the community college GPA. (S3, S4)
4. **Mistakes.** As `fresh3`, press Continue on an empty step, then leave two different mistakes at once. Every error must name the field and be next to it. (S3)
5. **Files.** Every file in `qa/fixtures/` in the wrong and right boxes, the same file twice, replacing a file, and moving on during an upload. (S4)
6. **Drafts.** Half fill the form, then reload, close the tab, and sign out and in. Is anything lost without being told? (S3)
7. **Editing.** As `submitted`, change an answer and replace the resume. As `admin`, check both. Then update contact info, including an email that is taken. (S5)
8. **The window.** Look at `/progress` and `/apply` as someone who applied and someone who didn't, in `upcoming`, `open` and `closed`. Leave the form open while it closes, then save. (S6)
9. **Leaving.** Withdraw as `submitted`, and delete the account of `fresh1`. Read every word of both warnings. What does `admin` see after each? (S7)
10. **Everyone can use it.** The form and status page by keyboard only, then at 320 wide and at 200% zoom. Then choose Dark in the menu and go through sign-in, every step of the form with an error showing, and the status page: is anything hard to read, invisible or left white? Choose Light again afterwards. (S8)

### Part B: one season, start to finish (11 to 22)
`qa/reset.sh`, then `qa/state.sh open`. **No resets in this part, and move the rounds from the Cycles page, not with `state.sh`** (`session` and `interview` commands are fine). Follow four people and look at their status page after every change: `fresh1` (will be accepted), `fresh2` (rejected after the showcase), `fresh3` (rejected after coffee chat), `submitted` (withdraws during coffee chat). Keep a table of exactly what each one saw at each point. **Any hint of a decision before Decision is Critical.**
11. The three fresh people apply. As `fresh1`, first look at `/progress`, then leave halfway with "Finish later" and come back from there. Read the last step's sentence about privacy and the policy it opens: is each clear and true of the app? As `admin`, the Home counts go up by three. (S2, S3, A1, F52)
12. On Cycles, move through the phases of the resume round. Is it clear what each does and what can't be undone? (A6)
13. **Resume round.** Members sign up to review. Generate comparisons, do several as `member1`, hand some to `member2`, and read Rankings and Grader Progress. After each comparison, do Home's reviewed, waiting and not started counts match a count by hand? (R1, R2, A1)
14. Open deliberation. At 1440 and 1100 wide, drag the bars between the columns both ways as far as they go, hide and show the side panel, reload, and make the window smaller: nothing may be cut off or overlap. Open "What graders wrote" and the applicant panel's Scores. Advance the three fresh people and at least six others, then move to Coffee Chat. (D1)
15. **Coffee chat.** Add two sessions and a make-up, open sign-up, and have all four pick one. Put more than 12 people in one session: it must never say full. (R3, F38)
16. Draw groups, host them as both members, begin the session, check people in, clear a no-show, and have that person take the make-up. (R4, R5)
17. Grade and write group notes as both members. Reload before and after saving. (R6)
18. `submitted` withdraws. Do Sessions, Groups, Check-In, Grading and Deliberation all agree they are gone? (S7)
19. **Deciding.** Vote as both members. As `admin`, advance `fresh1` and `fresh2`, and reject `fresh3`. All three must still look the same to themselves. (D1, D2, S9)
20. **Showcase & Final Round.** Move the cycle on. What does `fresh3` see? Then run showcase sessions, interviews, grading and votes for the other two. (R3 to R7)
21. Accept `fresh1`, reject `fresh2`, and read both email previews: right name, right cycle, right decision. Move to Decision and read each person's page as if you were them. (D1, D3, S9)
22. **Do the numbers agree?** Home, Applicants, Rankings and Deliberation must add up. Count by hand once. (A1)

### Part C: two people at once (23 to 30)
Leave this out. `npm run test:browser` does it now, in `qa/browser/together.spec.ts`.

### Part D: running the club (31 to 40)
`qa/reset.sh`.
31. **Applicants screen.** Every round's tab, search, every sort, every filter, and "Include people who moved on". Do the counts match the rows? Refer someone from the drawer, at 375 wide too. (A2)
32. **The drawer.** Open `submitted`, `comma`, `withdrawn` and `accepted`. Open every file. (A2)
33. **Duplicates.** Keep one pair apart and settle the other. (A3)
34. **Members' view.** As `member1`, on screen and in the `/api/` responses: no phone numbers, decisions, withdrawn people, or other graders' scores, averages and notes. (A4)
35. **Application Form.** Add one question of every type, reorder, add a step, remove an answered question, preview, save, then see it as `fresh1`. (A5)
36. **Emails.** Edit, save, reload, try `{{frist_name}}`, a very long subject and pasted Word text. Read a preview. (D3, F36)
37. **Team & Access.** Add someone, rename someone, remove club access from `member3` while they have a tab open. Can `admin` remove themselves or the last admin? (A7)
38. **A new season.** On Cycles, create one. Try a deadline before the opening, a repeated name and no dates. As someone rejected last season, apply again. Is anything from last season shown as this one? Can `admin` still read last season? (A6)
39. Start deleting the old cycle, and cancel at the last step. Is it clear what would be lost? (A6)
40. **Settings and Help**, as `member1` and `admin`. Name, password and photo, with bad values too. Does every link in Help work, and is it true of the app as it is now? Then choose Dark in the menu and walk through every page: is anything hard to read or left white (resumes and email previews should be)? Reload, and it must still be dark. (A8)

### Part E: when things go wrong (41 to 47)
41. As `fresh1` on Slow 3G, sign in, upload all files and submit. Is it always clear something is happening? Can you press anything twice? (S10)
42. Go offline halfway through an upload, and again as you press Submit. Come back. Is anything lost, sent twice, or wrongly called finished? (S10)
43. `qa/reset.sh`, `qa/state.sh cohort coffee_chat`. As `Theo Alvarez`, go offline and pick a session. Then leave `/progress` offline for two minutes. Does it recover by itself? (S9, S10)
44. As `member1`, go offline while grading, comparing and writing a group note. Is it clear what was and wasn't saved? (R2, R6)
45. As `admin`, go offline while checking someone in and while deciding. (R4, D1)
46. Block `/api/applications`, `/api/deliberation/roster` and `/api/sessions` in turn. Each page must say it did not load and offer Retry, never look empty. (S10)
47. Double-click every main button you can: Submit, Sign up, Check in, Advance, Generate, Save. (S10)

### Part F: how it looks and reads (48 to 52)
Opinions are welcome here. Keep them apart from bugs.
48. Every page as every role at 320, 375, 768, 1024 and 1440. Report cut-off text, sideways scrolling and anything overlapping. Pages scroll inside `<main>`, so measure its `scrollWidth`, not the document's. Include Sessions, Groups, Check-In, Interviews and Grading in the later rounds. Try a very long name, and a Zoom link as the location. Then every page as every role again in Dark, at 375 for applicants and 1440 for staff: text, borders, icons, buttons, pop-ups, errors and focus outlines must all be easy to see.
49. Every page as `admin` in each round, straight after `qa/reset.sh` with nothing set up. Does every empty page say what to do next?
50. Keyboard only through one full job per role: apply, grade a group, decide on five people. Focus must always be visible and never lost.
51. Read every message, label and warning as someone new. List anything unclear, two names for one thing, or wrong grammar.
52. The ten changes that would most help an applicant, then the five that would most help an admin, in order.

## Reporting
Fill in `findings.json`, beside your instructions. It already lists every check. Save it as you go, so nothing is lost if you stop early.
- **Each check** gets a `result`: `passed`, `failed` or `not tested`. The last two need a `note` saying what happened or why. Never pass a check you did not do.
- **Each problem** is one entry in `findings`:

```json
{
  "title": "Saving twice loses the second note",
  "kind": "bug",
  "feature": "R6",
  "severity": "High",
  "steps": ["qa/reset.sh, then qa/state.sh cohort coffee_chat", "As member1 at 1440 wide, open Grading", "..."],
  "expected": "Both notes are kept",
  "actual": "Only the first is there after a reload. PATCH /api/reviews answered 500",
  "screenshots": ["lost-note.png"],
  "seen_twice": true,
  "from_this_change": "yes"
}
```

- `kind`: `bug`, or `opinion` for anything about design or wording that works as intended.
- `severity`: `Critical` (data lost, the wrong person sees something, someone cannot apply), `High`, `Medium` or `Low`.
- `steps` start from a fresh reset and say the account, the state and the width.
- `actual` includes any console or network error.
- `screenshots` go in the same folder. Every bug you can see on screen needs one.
- `seen_twice`: repeat it from a fresh reset. If it did not happen again, `false`.
- `from_this_change`: `yes`, `no` or `unsure`. Report old bugs too.
