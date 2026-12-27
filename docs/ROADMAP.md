# What still needs building

What is open, not what has shipped: the README lists what the app does, and git has
the history. Bugs and feature requests live in
[GitHub issues](https://github.com/The-Bruin-Group/TBG_Application_Tracking_System/issues).

## Email

Decision emails work: an admin previews and sends them for a round from Deliberation, and
edits their wording on the Emails screen. Nothing is sent automatically.

- [ ] Interview invitations and session reminders
- [ ] Reminders to graders who are behind
- [ ] Sending decisions on a schedule. `cycles.decisions_release_at` only sets the date
      applicants are shown

## Correctness

- [ ] Test the Bradley-Terry ranking against a known closed-form answer. The SQL suites
      check who is ranked and that scores hold still, not that the fit itself is right
- [ ] Remove `generate_pnm_groups`. The Worker calls `draw_pnm_groups` instead

## Operational

- [ ] Move production secrets into a protected GitHub environment, so only `main` can use them
- [ ] Decide whether to enable the staff email domain rule. It is built and tested but
      off: `staff_email_domains` is empty, so any address can hold a staff role if an
      admin grants it
- [ ] Delete the `Winter 2027 Recruitment` cycle, made to test the cycle switcher, if it
      is still there and empty

Email confirmation must stay on in Supabase Auth: an imported application links itself to
whoever signs up with its address, and confirmation is what proves they own that inbox.
