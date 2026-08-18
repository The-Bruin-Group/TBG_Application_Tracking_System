// Generates db/seed.sql from the frontend mock data, so the seeded database
// matches exactly what the screens render today.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'

const require = createRequire('/Users/srivallabhachintalapati/Documents/GitHub/TBG_Application_Tracking_System/frontend/')
const jiti = require('jiti')(
  '/Users/srivallabhachintalapati/Documents/GitHub/TBG_Application_Tracking_System/frontend/src/mock/',
  { interopDefault: true, esmResolve: true },
)
const data = jiti('/Users/srivallabhachintalapati/Documents/GitHub/TBG_Application_Tracking_System/frontend/src/mock/data.ts')

const { users, applications, reviews, pairwiseComparisons, interviewSlots, currentCycle } = data

// Stable uuid for a mock string id, so re-running produces the same database.
const uuid = (s) => {
  const h = createHash('md5').update(String(s)).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}

const q = (v) => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)
const arr = (xs) => (xs && xs.length ? `'{${xs.map((x) => `"${x}"`).join(',')}}'` : `'{}'`)
const json = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'::jsonb`
const num = (v) => (v === null || v === undefined ? 'null' : String(v))

const CYCLE = uuid('cycle_fall_2026')
const poolFor = (gradYear) => (gradYear >= 2030 ? 'freshman' : 'sophomore_plus')
const splitName = (full) => {
  const parts = String(full).trim().split(/\s+/)
  return [parts[0] ?? '', parts.slice(1).join(' ') || parts[0] || '']
}

const out = []
const w = (s = '') => out.push(s)

w(`-- The Bruin Group ATS — development seed data.`)
w(`--`)
w(`-- GENERATED from frontend/src/mock/data.ts. Do not hand-edit; regenerate instead.`)
w(`-- Every id is an md5-derived uuid of the mock id, so re-running is idempotent.`)
w(`--`)
w(`-- This is fake data for development. Delete it before a real cycle opens:`)
w(`--   delete from auth.users where email like '%@ucla.edu' or email like '%@bruingroup.org';`)
w(`--   delete from cycles where id = '${CYCLE}';`)
w()
w(`set search_path = public, extensions;`)
w()
w(`begin;`)
w()
w(`-- ---------------------------------------------------------------------------`)
w(`-- Reset — makes this script safe to re-run`)
w(`-- ---------------------------------------------------------------------------`)
w(`-- Applications go first: deleting the cycle cascades to questions, and`)
w(`-- application_responses restricts that until the answers are gone.`)
w(`delete from applications where cycle_id = '${CYCLE}';`)
w(`delete from cycles where id = '${CYCLE}';`)
w(`delete from auth.identities where email like '%@ucla.edu' or email like '%@bruingroup.org';`)
w(`delete from auth.users where email like '%@ucla.edu' or email like '%@bruingroup.org';`)
w()

// --- accounts -------------------------------------------------------------
// Everyone in the mock users list, plus a login for every applicant. The
// on_auth_user_created trigger mirrors these into public.users.
const accounts = new Map()
for (const u of users) {
  const [first, last] = splitName(u.full_name)
  accounts.set(u.id, { id: u.id, first, last, email: u.email, role: u.role })
}
// mock/data.ts points a_001 at u_app2 (Avery Chen) even though the application
// is Jordan Ellis's, so applicant_id and email disagree for that one row. Resolve
// the owner by email instead — otherwise the applicant who signs in as
// jellis@ucla.edu sees no application, which is a seed bug, not an RLS failure.
const byEmail = new Map([...accounts.values()].map((a) => [a.email.toLowerCase(), a.id]))
const ownerOf = new Map()
for (const a of applications) {
  const existing = byEmail.get(a.email.toLowerCase())
  if (existing) {
    ownerOf.set(a.id, existing)
    continue
  }
  const [first, last] = splitName(a.full_name)
  accounts.set(a.applicant_id, { id: a.applicant_id, first, last, email: a.email, role: 'applicant' })
  byEmail.set(a.email.toLowerCase(), a.applicant_id)
  ownerOf.set(a.id, a.applicant_id)
}

w(`-- ---------------------------------------------------------------------------`)
w(`-- Accounts (${accounts.size}) — all share the dev password 'tbg-dev-password'`)
w(`-- ---------------------------------------------------------------------------`)
w(`-- The token columns must be '' rather than NULL: GoTrue scans them into Go`)
w(`-- strings and a NULL makes every login fail with "Database error querying`)
w(`-- schema". Leaving them out of the insert is the classic seeding bug.`)
w(`insert into auth.users (`)
w(`  instance_id, id, aud, role, email, encrypted_password,`)
w(`  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at,`)
w(`  confirmation_token, recovery_token, email_change, email_change_token_new,`)
w(`  email_change_token_current, phone_change, phone_change_token, reauthentication_token`)
w(`) values`)
w(
  [...accounts.values()]
    .map(
      (a) =>
        `  ('00000000-0000-0000-0000-000000000000', '${uuid(a.id)}', 'authenticated', 'authenticated', ${q(a.email)},\n` +
        `   crypt('tbg-dev-password', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb,\n` +
        `   ${json({ first_name: a.first, last_name: a.last })}, now(), now(),\n` +
        `   '', '', '', '', '', '', '', '')`,
    )
    .join(',\n'),
)
w(`on conflict (id) do nothing;`)
w()
w(`-- GoTrue looks up an identity row for email sign-in; without it the password`)
w(`-- grant fails even though the user exists.`)
w(`-- 'email' is a generated column here (derived from identity_data), so it is`)
w(`-- deliberately absent from this column list.`)
w(`insert into auth.identities (`)
w(`  id, user_id, provider_id, provider, identity_data,`)
w(`  last_sign_in_at, created_at, updated_at`)
w(`) values`)
w(
  [...accounts.values()]
    .map(
      (a) =>
        `  ('${uuid('identity_' + a.id)}', '${uuid(a.id)}', '${uuid(a.id)}', 'email',\n` +
        `   ${json({ sub: uuid(a.id), email: a.email, email_verified: true, phone_verified: false })},\n` +
        `   now(), now(), now())`,
    )
    .join(',\n'),
)
w(`on conflict (id) do nothing;`)
w()
w(`-- The signup trigger defaults everyone to 'applicant'; raise the staff.`)
for (const a of [...accounts.values()].filter((x) => x.role !== 'applicant')) {
  w(`update users set role = ${q(a.role)} where id = '${uuid(a.id)}';`)
}
w()

// --- cycle ----------------------------------------------------------------
w(`-- ---------------------------------------------------------------------------`)
w(`-- Cycle`)
w(`-- ---------------------------------------------------------------------------`)
w(`insert into cycles (id, name, season, year, current_stage, applications_open_at,`)
w(`  applications_close_at, round_started_at, round_ends_at, decisions_release_at,`)
w(`  target_class_size, is_active) values`)
w(
  `  ('${CYCLE}', ${q(currentCycle.name)}, ${q(currentCycle.season)}, 2026, ${q(currentCycle.current_stage)},\n` +
    `   ${q(currentCycle.applications_open_at)}, ${q(currentCycle.applications_close_at)},\n` +
    `   ${q(currentCycle.round_started_at)}, ${q(currentCycle.round_ends_at)},\n` +
    `   ${q(currentCycle.decisions_release_at)}, ${num(currentCycle.target_class_size)}, true);`,
)
w()

// --- questions ------------------------------------------------------------
const QUESTIONS = [
  { key: 'why_tbg', position: 0, prompt: 'Why The Bruin Group?', scored: true, required: true, limit: 250 },
  { key: 'why_consulting', position: 1, prompt: 'Why Consulting?', scored: true, required: true, limit: 250 },
  { key: 'fun', position: 2, prompt: 'Tell us something about you that would not show up on a resume.', scored: false, required: false, limit: 150 },
  { key: 'additional_comments', position: 3, prompt: 'Anything else you would like us to know?', scored: false, required: false, limit: 200 },
]

w(`-- ---------------------------------------------------------------------------`)
w(`-- Written prompts — the fun question and additional comments are unscored`)
w(`-- ---------------------------------------------------------------------------`)
w(`insert into questions (id, cycle_id, key, position, prompt, is_scored, is_required, word_limit) values`)
w(
  QUESTIONS.map(
    (q1) =>
      `  ('${uuid('q_' + q1.key)}', '${CYCLE}', ${q(q1.key)}, ${q1.position}, ${q(q1.prompt)}, ${q1.scored}, ${q1.required}, ${q1.limit})`,
  ).join(',\n') + ';',
)
w()

// --- applications ---------------------------------------------------------
w(`-- ---------------------------------------------------------------------------`)
w(`-- Applications (${applications.length})`)
w(`-- ---------------------------------------------------------------------------`)
w(`insert into applications (id, cycle_id, applicant_id, first_name, last_name, email,`)
w(`  grad_year, standing, pool, majors, gpa, gpa_type, stage, status, submitted_at) values`)
w(
  applications
    .map((a) => {
      const [first, last] = splitName(a.full_name)
      return `  ('${uuid(a.id)}', '${CYCLE}', '${uuid(ownerOf.get(a.id) ?? a.applicant_id)}', ${q(first)}, ${q(last)}, ${q(a.email)}, ${a.grad_year}, ${q(a.standing)}, ${q(poolFor(a.grad_year))}, ${q(a.major)}, ${a.gpa}, ${q(a.gpa_type)}, ${q(a.stage)}, ${q(a.status)}, ${q(a.submitted_at)})`
    })
    .join(',\n') + ';',
)
w()

const responseRows = []
for (const a of applications) {
  for (const r of a.responses) {
    if (!r.answer) continue
    responseRows.push(
      `  ('${uuid(a.id)}', '${uuid('q_' + r.prompt_id)}', ${q(r.answer)}, ${r.answer.trim().split(/\s+/).length})`,
    )
  }
}
w(`-- Written answers (${responseRows.length})`)
w(`insert into application_responses (application_id, question_id, answer, word_count) values`)
w(responseRows.join(',\n') + ';')
w()

const demRows = applications
  .filter((a) => a.demographics)
  .map(
    (a) =>
      `  ('${uuid(a.id)}', ${q(a.demographics.gender)}, ${arr(a.demographics.race_ethnicity)}, ${q(a.demographics.first_gen)}, ${q(a.demographics.school)})`,
  )
w(`-- Demographics (${demRows.length}) — admin-only by policy`)
w(`insert into demographics (application_id, gender, race_ethnicity, first_gen, school) values`)
w(demRows.join(',\n') + ';')
w()

const docRows = []
for (const a of applications) {
  docRows.push(
    `  ('${uuid(a.id + '_resume')}', '${uuid(a.id)}', 'resume', ${q(`resumes/${a.id}/resume.pdf`)}, ${q(`${a.full_name.replace(/\s+/g, '_')}_Resume.pdf`)}, 'application/pdf', 184320)`,
  )
  docRows.push(
    `  ('${uuid(a.id + '_nb')}', '${uuid(a.id)}', 'name_blocked_resume', ${q(`resumes/${a.id}/name_blocked.pdf`)}, ${q(a.name_blocked_resume_filename ?? `name_blocked_${a.id}.pdf`)}, 'application/pdf', 181248)`,
  )
}
w(`-- Documents (${docRows.length}) — storage paths only; no files uploaded yet`)
w(`insert into documents (id, application_id, kind, storage_path, filename, content_type, byte_size) values`)
w(docRows.join(',\n') + ';')
w()

// --- assignments, reviews -------------------------------------------------
const assignRows = []
for (const a of applications) {
  for (const rid of a.assigned_reviewer_ids ?? []) {
    if (!accounts.has(rid)) continue
    assignRows.push(`  ('${uuid(a.id)}', '${uuid(rid)}', 'application')`)
  }
}
w(`-- Reviewer assignments (${assignRows.length})`)
w(`insert into review_assignments (application_id, reviewer_id, stage) values`)
w(assignRows.join(',\n') + '\non conflict do nothing;')
w()

const reviewRows = reviews.map(
  (r) =>
    `  ('${uuid(r.id)}', '${uuid(r.application_id)}', '${uuid(r.reviewer_id)}', ${q(r.stage)}, ${json(r.scores)}, ${json(r.note_fields)}, ${q(r.submitted_at)})`,
)
w(`-- Reviews (${reviewRows.length}) — drafts included (null submitted_at)`)
w(`insert into reviews (id, application_id, reviewer_id, stage, scores, note_fields, submitted_at) values`)
w(reviewRows.join(',\n') + ';')
w()

// --- pairwise -------------------------------------------------------------
const pwRows = pairwiseComparisons.map((c) => {
  const a = uuid(c.application_a_id)
  const b = uuid(c.application_b_id)
  const [lo, hi] = a < b ? [a, b] : [b, a] // schema requires the pair stored in order
  return `  ('${uuid(c.id)}', '${CYCLE}', '${uuid(c.reviewer_id)}', ${q(c.pool)}, '${lo}', '${hi}', ${c.winner_application_id ? `'${uuid(c.winner_application_id)}'` : 'null'}, ${arr(c.reason_tags)}, ${q(c.notes)}, ${q(c.submitted_at)})`
})
w(`-- Pairwise comparisons (${pwRows.length})`)
w(`insert into pairwise_comparisons (id, cycle_id, reviewer_id, pool, application_a_id,`)
w(`  application_b_id, winner_application_id, reason_tags, notes, submitted_at) values`)
w(pwRows.join(',\n') + ';')
w()

// --- interview slots ------------------------------------------------------
const byName = new Map([...accounts.values()].map((a) => [`${a.first} ${a.last}`, a.id]))
const slotRows = interviewSlots.map(
  (s) =>
    `  ('${uuid(s.id)}', '${CYCLE}', '${uuid(s.application_id)}', ${q(s.stage)}, ${q(s.scheduled_at)}, ${q(s.location)})`,
)
w(`-- Interview slots (${slotRows.length})`)
w(`insert into interview_slots (id, cycle_id, application_id, stage, scheduled_at, location) values`)
w(slotRows.join(',\n') + ';')
w()

const interviewerRows = []
for (const s of interviewSlots) {
  for (const name of s.interviewer_names ?? []) {
    const id = byName.get(name)
    if (!id) continue
    interviewerRows.push(`  ('${uuid(s.id)}', '${uuid(id)}')`)
  }
}
w(`-- Slot interviewers (${interviewerRows.length})`)
w(`insert into interview_slot_interviewers (slot_id, user_id) values`)
w(interviewerRows.join(',\n') + '\non conflict do nothing;')
w()

w(`commit;`)
w()

writeFileSync(
  '/Users/srivallabhachintalapati/Documents/GitHub/TBG_Application_Tracking_System/db/seed.sql',
  out.join('\n'),
)

console.log(`accounts=${accounts.size} applications=${applications.length} responses=${responseRows.length}`)
console.log(`demographics=${demRows.length} documents=${docRows.length} assignments=${assignRows.length}`)
console.log(`reviews=${reviewRows.length} pairwise=${pwRows.length} slots=${slotRows.length} interviewers=${interviewerRows.length}`)
