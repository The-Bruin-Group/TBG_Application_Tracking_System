import { execFileSync } from 'node:child_process'
import { type Page, expect, test } from '@playwright/test'
import { applicants, call, db, ok, sql } from '../lib'

/** Moving a test season along, the way the club would. */
export type Round = 'application' | 'coffee_chat' | 'group_showcase'
export interface Person { name: string; userId: string; appId: string; email: string }

export async function freshSeason() {
  execFileSync('npx', ['tsx', 'qa/seed.ts', '--undecided'], { stdio: 'pipe' })
  // Status pages show when someone applied, and one page is held against another.
  sql("update applications set submitted_at = date_trunc('minute', now())")
  const cycle = ok(await db.from('cycles').select('id').eq('is_active', true).single()) as { id: string }
  const apps = ok(await db.from('applications').select('id, applicant_id, email, full_name')) as { id: string; applicant_id: string; email: string; full_name: string }[]
  const users = ok(await db.from('users').select('id, email')) as { id: string; email: string }[]
  const staff = (name: string) => users.find((u) => u.email === `${name}@example.test`)!.id
  /** Someone from qa/season/applicants.json, by their number in it. */
  const person = (number: string): Person => {
    const { email } = applicants.find((a) => a.id === number)!
    const app = apps.find((a) => a.email === email)!
    return { name: app.full_name, userId: app.applicant_id, appId: app.id, email }
  }
  return { cycleId: cycle.id, admin: staff('admin'), otherAdmin: staff('admin2'), member: staff('member1'), otherMember: staff('member2'), person }
}
export type Season = Awaited<ReturnType<typeof freshSeason>>

const state = (...args: string[]) => execFileSync('bash', ['qa/state.sh', ...args], { stdio: 'pipe' })

/** Everyone still in the running, in this round, with sessions, groups and check-ins if it has them. The session is days away, unless it has begun. */
export async function startRound({ cycleId, admin, member, otherMember }: Season, round: Round, people: Person[], begun = false) {
  if (round === 'application') return []
  state('cohort', round)
  const inDays = (n: number) => new Date(Date.now() + n * 864e5).toISOString()
  const at = inDays(3)
  await call(admin, 'POST', '/api/sessions', { cycle_id: cycleId, stage: round, is_makeup: false, starts_at: at, minutes: 60, location: 'Kerckhoff 131' })
  await call(admin, 'PUT', '/api/sessions/open', { cycle_id: cycleId, stage: round, is_makeup: false, open: true })
  const sessionId = sql(`select id from round_sessions where cycle_id = '${cycleId}' and stage = '${round}'`)
  for (const p of people) await call(p.userId, 'PUT', '/api/sessions/mine', { cycle_id: cycleId, session_id: sessionId })
  if (round === 'group_showcase') {
    await call(admin, 'POST', '/api/interviews/slots', { cycle_id: cycleId, starts_at: [inDays(4), inDays(5)], minutes: 30, location: 'Powell 2', capacity: 9 })
    await call(admin, 'PUT', '/api/interviews/open', { cycle_id: cycleId, open: true })
    const slot = sql('select id from interview_slots order by starts_at limit 1')
    for (const p of people) await call(p.userId, 'PUT', '/api/interviews/mine', { cycle_id: cycleId, slot_id: slot })
    await call(admin, 'PUT', '/api/interviews/interviewers', { application_id: people[0].appId, slot_id: slot, user_id: member, on: true })
  }
  await call(admin, 'POST', '/api/groups/draw-session', { session_id: sessionId, groups: 1 })
  const groupId = sql(`select id from pnm_groups where stage = '${round}'`)
  for (const host of [member, otherMember]) await call(host, 'POST', '/api/groups/claim', { group_id: groupId })
  state(round, 'grading')
  if (begun) state('session', 'start')
  for (const p of people) await call(admin, 'POST', '/api/attendance', { cycle_id: cycleId, application_id: p.appId, stage: round })
  return [groupId]
}

export const setPhase = (round: Round | 'decision', phase: string) => void state(round, phase)

const seen = async (appId: string) => {
  const { stage, status } = ok(await db.from('applications').select('stage, status').eq('id', appId).single()) as { stage: string; status: string }
  return { [appId]: { stage, status } }
}
export async function decide({ admin }: Season, { appId }: Person, status: 'accepted' | 'rejected', round: Round) {
  await call(admin, 'POST', '/api/deliberation/status', { app_ids: [appId], status, round, note: 'secret-decision-note', seen: await seen(appId) })
}
export async function advance({ admin }: Season, { appId }: Person, from: Round) {
  await call(admin, 'POST', `/api/deliberation/candidates/${appId}/advance`, { from_stage: from, seen: await seen(appId) })
}
/** Undecide someone. */
export async function reset({ admin }: Season, { appId }: Person, round: Round) {
  await call(admin, 'POST', '/api/deliberation/reset', { app_id: appId, stage: round, seen: await seen(appId) })
}

/** Everyone signed up is in one group of their session, and nobody is in with the other pool. */
export function checkDraw(stage: Round, people: Person[]) {
  const seats = sql(`select m.application_id, g.id, g.pool, a.pool, g.session_id = s.session_id
    from pnm_group_members m join pnm_groups g on g.id = m.group_id join applications a on a.id = m.application_id
    left join session_signups s on s.application_id = a.id and s.stage = m.stage where m.stage = '${stage}'`)
    .split('\n').map((l) => l.split('|'))
  expect(seats.map(([id]) => id).sort(), 'everyone signed up has one place').toEqual(people.map((p) => p.appId).sort())
  for (const [, , group, person, theirs] of seats) {
    expect(person, 'freshmen and sophomores+ stay apart').toBe(group)
    expect(theirs, 'in a group of the session they picked').toBe('t')
  }
  return [...new Set(seats.map(([, id]) => id))]
}

/** Fills in the whole application as a freshman, up to the last step. */
export async function fillForm(page: Page) {
  const next = () => page.getByRole('button', { name: 'Continue →' }).click()
  await test.step('fill in step 1', async () => {
    await page.getByLabel('Phone number').fill('(310) 555-0199')
    await page.getByLabel('How many years have you attended UCLA?').selectOption('freshman')
    await page.getByLabel('Expected graduation year').fill('2030')
    await page.getByLabel('Primary major').selectOption('Economics')
    await page.getByRole('spinbutton', { name: /GPA/ }).fill('3.9')
    await page.getByLabel('Friend or current member').check()
    await next()
  })
  await test.step('answer the questions', async () => {
    await page.getByLabel('Why do you want to join The Bruin Group?').fill('I want to learn from people who care about the work.')
    await page.getByLabel('Why consulting?').fill('I like taking a messy question apart.')
    // An option with a comma in it, which once came apart into two.
    await page.getByLabel('Marketing, brand and growth').check()
    await page.getByLabel('How many hours a week can you commit?').selectOption('5 to 10')
    await next()
  })
  await test.step('upload the files', async () => {
    for (const [box, file] of [['Choose resume', 'resume.pdf'], ['Choose name-blocked resume', 'resume_name_blocked.pdf'], ['Choose headshot photo', 'headshot.jpg']]) {
      await page.getByLabel(box, { exact: true }).setInputFiles(`qa/fixtures/${file}`)
      await expect(page.getByText(file, { exact: true })).toBeVisible()
    }
    await next()
  })
}
