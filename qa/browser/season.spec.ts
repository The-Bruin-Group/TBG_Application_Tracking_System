import { readFileSync } from 'node:fs'
import { type Browser, type Page, expect, test } from '@playwright/test'
import { call, db, ok, sql } from '../lib'
import { type Person, type Round, type Season, advance, freshSeason } from './season'
import { browserFor } from './see'

/**
 * One recruiting season, start to finish, through the screens the club uses. Each
 * test carries on from what the last one left. Whatever takes forty people to do
 * is clicked through once and asked of the Worker directly for the rest.
 *
 * Draws and pairings are random, so this checks the rules they keep, never who
 * ended up where.
 */
test.describe.configure({ mode: 'serial', timeout: 120_000 })

let season: Season
/** Applies through the form, and is accepted at the end. */
let hero: Person
let theo: Person, grace: Person, caleb: Person, nina: Person, rohan: Person, sofia: Person, elias: Person, camila: Person
let coffee: Person[], showcase: Person[]

let outside: string[] = []
test.afterEach(() => {
  expect(outside, 'nothing leaves this computer').toEqual([])
})

/** Opens the app as someone, does something there, and closes it. */
async function as<T>(browser: Browser, userId: string | undefined, path: string, act: (page: Page) => Promise<T>) {
  const their = await browserFor(browser, userId)
  outside = their.outside
  try {
    const page = await their.context.newPage()
    await page.goto(path)
    return await act(page)
  } finally {
    await their.context.close()
  }
}

/** The Los Angeles date some days from now, as a date box takes it. */
const dateIn = (days: number) => new Date(Date.now() + days * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
const cycleNow = async () => ok(await db.from('cycles').select('current_stage, current_phase').eq('id', season.cycleId).single()) as { current_stage: string; current_phase: string }
const row = async (p: Person) => ok(await db.from('applications').select('stage, status').eq('id', p.appId).single()) as { stage: string; status: string }

const phase = (browser: Browser, name: 'Grading' | 'Deliberation' | 'Closed') => as(browser, season.admin, '/cycles', async (page) => {
  const line = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Set phase' }) }).filter({ hasText: name })
  await line.first().getByRole('button', { name: 'Set phase' }).click()
  await page.getByRole('button', { name: 'Confirm', exact: true }).click()
  if (name === 'Closed') await page.getByRole('button', { name: 'Stay on Cycles' }).click()
  await expect.poll(async () => (await cycleNow()).current_phase).toBe(name.toLowerCase())
})
const nextRound = (browser: Browser, name: string, stage: string) => as(browser, season.admin, '/cycles', async (page) => {
  await page.getByRole('button', { name: 'Advance round' }).click()
  await page.getByRole('button', { name: `Move to ${name}` }).click()
  await expect.poll(cycleNow).toEqual({ current_stage: stage, current_phase: 'setup' })
})

/** Decides one person from their page in Deliberation. */
async function decideOn(page: Page, person: Person, button: string | RegExp, tag: string) {
  const roster = page.getByPlaceholder('Search candidate, email, major…')
  await roster.fill(person.email)
  await page.getByText(person.name, { exact: true }).first().click()
  await expect(page.getByRole('heading', { name: person.name })).toBeVisible()
  await page.getByRole('button', { name: button }).click()
  await expect(page.locator('span').getByText(tag, { exact: true })).toBeVisible()
  await roster.fill('')
}

/** Everyone signed up is in one group of their session, and nobody is in with the other pool. */
function checkDraw(stage: Round, people: Person[]) {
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

test('someone applies', async ({ browser }) => {
  season = await freshSeason()
  ;[theo, grace, caleb, nina, rohan, sofia, elias, camila] = ['02', '07', '08', '09', '14', '15', '16', '17'].map(season.person)
  const { password } = JSON.parse(readFileSync('qa/accounts.json', 'utf8'))

  await as(browser, undefined, '/', async (page) => {
    const next = () => page.getByRole('button', { name: 'Continue →' }).click()
    await test.step('sign in', async () => {
      await page.getByPlaceholder('you@ucla.edu').fill('fresh1@example.test')
      await page.getByPlaceholder('Password').fill(password)
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      await page.getByRole('button', { name: 'Start your application' }).click()
    })
    await test.step('the form refuses to go on without what it needs', async () => {
      await next()
      await expect(page.getByRole('heading', { name: 'Step 1' })).toBeVisible()
      await expect(page.locator('[aria-invalid=true]').first()).toBeVisible()
    })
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
    await test.step('coming back finds the draft', async () => {
      // Saved a moment after the last change, sooner than a person could leave.
      await page.waitForFunction(() => Object.values(localStorage).some((v) => String(v).includes('headshot.jpg')))
      await page.reload()
      await expect(page.getByText('We restored your previous draft')).toBeVisible()
    })
    await test.step('submit', async () => {
      await page.getByRole('button', { name: 'Review & Submit' }).click()
      const submit = page.getByRole('button', { name: 'Submit Application' })
      await expect(submit).toBeDisabled()
      await page.getByLabel('I confirm that I have reviewed my application').check()
      await submit.click()
      await expect(page.getByRole('heading', { name: 'Hi Fresh1' })).toBeVisible()
      await expect(page.getByText('Current stage')).toBeVisible()
    })
  })

  const saved = ok(await db.from('applications').select('id, applicant_id, full_name, email, pool, stage, status').eq('email', 'fresh1@example.test').single()) as { id: string; applicant_id: string; full_name: string; email: string; pool: string; stage: string; status: string }
  expect(saved).toMatchObject({ full_name: 'Fresh1 Applicant', pool: 'freshman', stage: 'application', status: 'in_progress' })
  hero = { name: saved.full_name, userId: saved.applicant_id, appId: saved.id, email: saved.email }
  expect(sql(`select string_agg(kind::text, ',' order by kind::text) from documents where application_id = '${hero.appId}'`)).toBe('headshot,name_blocked_resume,resume')

  await test.step('an admin sees them, answers and all', () => as(browser, season.admin, '/applicants', async (page) => {
    await page.getByPlaceholder('Search name, email, or major').fill(hero.name)
    await page.getByText(hero.name, { exact: true }).first().click()
    await page.getByRole('button', { name: 'Show resume and written responses' }).click()
    await expect(page.getByRole('dialog').getByText('I like taking a messy question apart.')).toBeVisible()
    await expect(page.getByRole('dialog').getByText('Marketing, brand and growth')).toBeVisible()
  }))
})

test('the resume round', async ({ browser }) => {
  await phase(browser, 'Grading')
  await test.step('an admin hands out the comparisons', () => as(browser, season.admin, '/rankings', async (page) => {
    await page.getByRole('button', { name: 'Preview plan' }).click()
    await page.getByRole('button', { name: /^Confirm & Create \d+ Pairs$/ }).click()
    await expect(page.getByText(/^Created \d+ new comparisons/)).toBeVisible()
  }))

  interface Pair { id: string; reviewer_id: string; application_a_id: string; application_b_id: string; winner_application_id: string | null }
  const pairs = async () => ok(await db.from('pairwise_comparisons').select('id, reviewer_id, application_a_id, application_b_id, winner_application_id').eq('cycle_id', season.cycleId)) as Pair[]
  const all = await pairs()
  await test.step('every pair is fair', async () => {
    const pool = Object.fromEntries((ok(await db.from('applications').select('id, pool')) as { id: string; pool: string }[]).map((a) => [a.id, a.pool]))
    for (const p of all) expect(pool[p.application_a_id], 'both from one pool').toBe(pool[p.application_b_id])
    const once = all.map((p) => [p.reviewer_id, ...[p.application_a_id, p.application_b_id].sort()].join())
    expect(new Set(once).size, 'nobody is asked the same pair twice').toBe(once.length)
  })

  // Everyone answers: whoever comes first here is the stronger. One pair is left for the screen.
  // Whoever the hero meets comes next, so everyone else loses to one of them and only the hero is unbeaten.
  const met = all.filter((p) => [p.application_a_id, p.application_b_id].includes(hero.appId)).flatMap((p) => [p.application_a_id, p.application_b_id])
  const byStrength = [hero.appId, ...met, ...sql('select id from applications order by email').split('\n')]
  const last = all.find((p) => p.reviewer_id === season.member && ![p.application_a_id, p.application_b_id].includes(hero.appId))!
  const rest = all.filter((p) => p !== last)
  for (let i = 0; i < rest.length; i += 10) {
    await Promise.all(rest.slice(i, i + 10).map((p) => call(p.reviewer_id, 'POST', `/api/pairwise/comparisons/${p.id}/submit`, {
      winner_application_id: [p.application_a_id, p.application_b_id].sort((a, b) => byStrength.indexOf(a) - byStrength.indexOf(b))[0],
    })))
  }

  await test.step('a member compares the last pair', () => as(browser, season.member, '/compare', async (page) => {
    // Forty done brings up the surprise egg, which has to let them carry on.
    if (all.filter((p) => p.reviewer_id === season.member).length > 40) {
      await page.getByRole('dialog', { name: '40 comparisons down' }).getByRole('button').click()
      await page.getByRole('dialog', { name: 'Mid round check in' }).getByRole('button', { name: 'Close' }).click()
    }
    await expect(page.getByText('Awaiting comparison')).toBeVisible()
    for (const id of [last.application_a_id, last.application_b_id]) {
      const { full_name } = ok(await db.from('applications').select('full_name').eq('id', id).single()) as { full_name: string }
      await expect(page.getByText(full_name), 'names are hidden').toHaveCount(0)
    }
    const second = page.locator('#candidate-pane-b')
    const line = await second.locator('p').filter({ hasText: 'GPA' }).first().innerText()
    await second.getByRole('button', { name: 'Choose as stronger' }).click()
    await page.getByRole('button', { name: /^Submit & next pair/ }).click()
    await expect.poll(async () => (await pairs()).filter((p) => !p.winner_application_id).length).toBe(0)
    const { winner_application_id } = (await pairs()).find((p) => p.id === last.id)!
    const winner = ok(await db.from('applications').select('majors, gpa').eq('id', winner_application_id!).single()) as { majors: string; gpa: number }
    expect(line, 'the one chosen is the one saved').toContain(`${winner.majors} · GPA ${winner.gpa.toFixed(2)}`)
  }))

  await phase(browser, 'Deliberation')
  await test.step('whoever won every comparison leads their pool', () => as(browser, season.admin, '/rankings', async (page) => {
    await page.getByRole('combobox').filter({ hasText: 'All cohorts' }).selectOption('freshman')
    const first = page.getByRole('row').nth(1)
    await expect(first).toContainText(hero.name)
    await expect(first).toContainText(/\d+-0/)
  }))

  await test.step('decide', () => as(browser, season.admin, '/deliberation', async (page) => {
    await decideOn(page, hero, 'Advance to Coffee Chat', 'Advancing')
    await decideOn(page, caleb, /^Reject$/, 'Not Selected')
    for (const p of [theo, rohan]) {
      await page.locator('div').filter({ hasText: p.name }).filter({ has: page.getByRole('checkbox') }).last().getByRole('checkbox').check()
    }
    await expect(page.getByText('2 selected')).toBeVisible()
    await page.getByRole('button', { name: 'Advance', exact: true }).click()
    const sure = page.getByRole('dialog')
    for (const p of [theo, rohan]) await expect(sure.getByText(p.name)).toBeVisible()
    await sure.getByRole('button', { name: 'Advance 2 candidates' }).click()
    await expect(sure).toHaveCount(0)
  }))
  coffee = [hero, theo, grace, nina, rohan, sofia, elias, camila]
  for (const p of coffee) if ((await row(p)).stage === 'application') await advance(season, p, 'application')
  for (const p of coffee) expect(await row(p)).toEqual({ stage: 'coffee_chat', status: 'in_progress' })

  await phase(browser, 'Closed')
  await nextRound(browser, 'Coffee Chat', 'coffee_chat')
  await test.step('a rejected applicant is told nothing yet', () => as(browser, caleb.userId, '/progress', async (page) => {
    await expect(page.getByText('Current stage')).toBeVisible()
    await expect(page.getByText(/not selected|application update|can't extend/i)).toHaveCount(0)
  }))
})

/** An admin adds a session and opens sign-up. */
async function addSession(browser: Browser, stage: Round) {
  await as(browser, season.admin, '/sessions', async (page) => {
    await page.getByLabel('Date').fill(dateIn(3))
    await page.getByLabel('Starts').fill('18:00')
    await page.getByLabel('Location').fill('Kerckhoff 131')
    await page.getByRole('button', { name: 'Add session' }).click()
    await expect(page.getByText('Added the session.')).toBeVisible()
    await page.getByRole('button', { name: /^Open (Coffee chat|Showcase) sign-up$/ }).click()
    await expect(page.getByText(/sign-up is open\./)).toBeVisible()
  })
  return sql(`select id from round_sessions where stage = '${stage}'`)
}

/** The hero picks the session on their status page; everyone else asks for it directly. */
async function signUp(browser: Browser, sessionId: string, people: Person[]) {
  await as(browser, hero.userId, '/progress', async (page) => {
    await page.getByRole('radio', { name: /Kerckhoff 131/ }).check()
    await page.getByRole('button', { name: 'Sign up', exact: true }).click()
    await expect(page.getByText(/6:00.*7:00.*Kerckhoff 131/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Change time' }).first()).toBeVisible()
  })
  await Promise.all(people.filter((p) => p !== hero).map((p) => call(p.userId, 'PUT', '/api/sessions/mine', { cycle_id: season.cycleId, session_id: sessionId })))
}

const draw = (browser: Browser, people: number) => as(browser, season.admin, '/groups', async (page) => {
  await page.getByRole('button', { name: /^Draw groups for/ }).click()
  await expect(page.getByText(new RegExp(`^Drew \\d+ groups? for ${people} applicants`))).toBeVisible()
})

/** An admin checks the hero in at the door; the rest are checked in directly. */
async function checkIn(browser: Browser, stage: Round, people: Person[]) {
  await as(browser, season.admin, '/check-in', async (page) => {
    await page.getByPlaceholder('Search name, email, or major...').fill(hero.name)
    await page.getByRole('button', { name: 'Check in', exact: true }).click()
    await expect(page.getByText('Checked in', { exact: true }).first()).toBeVisible()
  })
  for (const p of people) if (p !== hero) await call(season.admin, 'POST', '/api/attendance', { cycle_id: season.cycleId, application_id: p.appId, stage })
}

const groupOf = (p: Person, stage: Round) => {
  const [id, label] = sql(`select g.id, g.label from pnm_groups g join pnm_group_members m on m.group_id = g.id where m.application_id = '${p.appId}' and m.stage = '${stage}'`).split('|')
  return { id, label, people: sql(`select application_id from pnm_group_members where group_id = '${id}'`).split('\n') }
}

/** A member opens the hero's group and scores all of it: the hero highest. */
const scoreGroup = (browser: Browser, stage: Round, people: Person[]) => as(browser, season.member, '/grade', async (page) => {
  const group = groupOf(hero, stage)
  await page.getByRole('button', { name: new RegExp(`^${group.label}\\b`) }).click()
  const submit = page.getByRole('button', { name: /^(Submit all|Score \d+ more)/ })
  await expect(submit).toBeDisabled()
  for (const p of people.filter((x) => group.people.includes(x.appId))) {
    const card = page.locator('div').filter({ has: page.getByRole('heading', { name: p.name, exact: true }) }).filter({ has: page.getByRole('radiogroup') }).last()
    await card.getByRole('radio', { name: p === hero ? /^5/ : /^3/ }).click()
  }
  await page.getByRole('button', { name: `Submit all ${group.people.length}` }).click()
  await expect(page.getByText(`${group.people.length} of ${group.people.length} submitted`)).toBeVisible()
})

/** Everyone still to be scored in a round, by one grader. */
async function scoreRest(userId: string, stage: Round | 'final_round', people: Person[], score: (p: Person) => number) {
  const keys = sql(`select key from round_categories where cycle_id = '${season.cycleId}' and stage = '${stage}'`).split('\n')
  for (const p of people) {
    await call(userId, 'PUT', '/api/reviews', { application_id: p.appId, stage, scores: Object.fromEntries(keys.map((k) => [k, score(p)])), submit: true })
  }
}

test('coffee chats', async ({ browser }) => {
  const sessionId = await test.step('add a session and open sign-up', () => addSession(browser, 'coffee_chat'))
  await test.step('applicants pick it', () => signUp(browser, sessionId, coffee))
  await test.step('draw the groups', async () => {
    await draw(browser, coffee.length)
    for (const id of checkDraw('coffee_chat', coffee)) await call(season.otherMember, 'POST', '/api/groups/claim', { group_id: id })
  })
  await phase(browser, 'Grading')
  await test.step('check people in', () => checkIn(browser, 'coffee_chat', coffee))
  await test.step('a member scores a whole group', () => scoreGroup(browser, 'coffee_chat', coffee))
  await scoreRest(season.otherMember, 'coffee_chat', coffee, (p) => (p === hero ? 4 : 2))

  await phase(browser, 'Deliberation')
  await test.step('two graders make an average', () => as(browser, season.admin, '/rankings', async (page) => {
    const line = page.getByRole('row').filter({ hasText: hero.name })
    await expect(line).toContainText('4.50')
    await expect(page.getByRole('row').nth(1), 'the highest is first').toContainText(hero.name)
  }))
  await test.step('decide', () => as(browser, season.admin, '/deliberation', async (page) => {
    await decideOn(page, hero, /^Advance to Showcase/, 'Advancing')
    await decideOn(page, camila, /^Reject$/, 'Not Selected')
  }))
  showcase = [hero, theo, grace, rohan, sofia, elias]
  for (const p of showcase.slice(1)) await advance(season, p, 'coffee_chat')
  await phase(browser, 'Closed')
  await nextRound(browser, 'Showcase & Final Round', 'group_showcase')
})

test('showcase and interviews', async ({ browser }) => {
  const sessionId = await test.step('add a showcase and open sign-up', () => addSession(browser, 'group_showcase'))
  await test.step('add interview times and open booking', () => as(browser, season.admin, '/interviews', async (page) => {
    await page.getByLabel('Date').fill(dateIn(4))
    await page.getByLabel('From').fill('17:00')
    await page.getByLabel('Until').fill('20:00')
    await page.getByLabel('Location').fill('Powell 2')
    await page.getByRole('button', { name: 'Add times' }).click()
    await expect(page.getByText('Added 6 times.')).toBeVisible()
    await page.getByRole('button', { name: 'Open sign-up' }).click()
    await expect(page.getByText('Sign-up is open.')).toBeVisible()
  }))
  await test.step('applicants pick the showcase', () => signUp(browser, sessionId, showcase))

  const slots = sql('select id from interview_slots order by starts_at').split('\n')
  await test.step('an applicant books an interview', () => as(browser, hero.userId, '/progress', async (page) => {
    await page.getByRole('radio', { name: /5:00.*5:30.*Powell 2/ }).check()
    await page.getByRole('button', { name: 'Book this time' }).click()
    await expect(page.getByText(/5:00.*5:30.*Powell 2/)).toBeVisible()
  }))
  await test.step('a time that is gone is no longer offered', () => as(browser, theo.userId, '/progress', async (page) => {
    await expect(page.getByRole('radio', { name: /5:30.*6:00/ })).toBeVisible()
    await expect(page.getByRole('radio', { name: /5:00.*5:30/ })).toHaveCount(0)
  }))
  for (const [i, p] of showcase.entries()) if (i > 0) await call(p.userId, 'PUT', '/api/interviews/mine', { cycle_id: season.cycleId, slot_id: slots[i] })
  await test.step('a member picks up an interview', () => as(browser, season.member, '/interviews', async (page) => {
    await page.getByRole('button', { name: `Pick up ${hero.name}'s interview` }).click()
    await expect(page.getByRole('button', { name: `Drop ${hero.name}'s interview` })).toBeVisible()
  }))

  await test.step('draw the groups', async () => {
    await draw(browser, showcase.length)
    checkDraw('group_showcase', showcase)
  })
  await phase(browser, 'Grading')
  await test.step('check people in', () => checkIn(browser, 'group_showcase', showcase))
  await test.step('a member scores a whole group', () => scoreGroup(browser, 'group_showcase', showcase))
  await test.step('the interviewer scores the interview', () => as(browser, season.member, '/grade?part=interviews', async (page) => {
    await expect(page.getByText(hero.name).first()).toBeVisible()
    const submit = page.getByRole('button', { name: 'Submit & next' })
    await expect(submit).toBeDisabled()
    const highest = page.getByRole('radio', { name: /^5/ })
    await expect(highest).toHaveCount(3)
    for (let i = 0; i < 3; i++) await highest.nth(i).click()
    await submit.click()
    await expect.poll(() => sql(`select count(*) from reviews where application_id = '${hero.appId}' and stage = 'final_round' and submitted_at is not null`)).toBe('1')
  }))
  for (const stage of ['group_showcase', 'final_round'] as const) await scoreRest(season.otherMember, stage, showcase, (p) => (p === hero ? 5 : 3))

  await phase(browser, 'Deliberation')
  await test.step('members vote', () => as(browser, season.member, '/applicants', async (page) => {
    await page.getByPlaceholder('Search name, email, or major').fill(hero.name)
    await page.getByText(hero.name, { exact: true }).first().click()
    await page.getByRole('dialog').getByRole('button', { name: /^Yes/ }).click()
    await expect(page.getByText('Vote saved: Yes.')).toBeVisible()
  }))
  await test.step('accept and reject', () => as(browser, season.admin, '/deliberation', async (page) => {
    await decideOn(page, hero, 'Accept into TBG', 'Accepted')
    await decideOn(page, theo, /^Reject$/, 'Not Selected')
  }))
  await test.step('nobody is told before the Decision round', async () => {
    for (const p of [hero, theo]) {
      await as(browser, p.userId, '/progress', async (page) => {
        await expect(page.getByText('Current stage')).toBeVisible()
        await expect(page.getByText(/congratulations|application update/i)).toHaveCount(0)
      })
    }
  })
  await phase(browser, 'Closed')
  await nextRound(browser, 'Decision', 'decision')
})

test('decisions', async ({ browser }) => {
  const told = (p: Person, words: string) => as(browser, p.userId, '/progress', async (page) => {
    await expect(page.getByText(words)).toBeVisible()
  })
  await test.step('everyone gets their own answer', async () => {
    await told(hero, 'Congratulations!')
    // Turned down in the last round, the coffee chat and the resume round.
    for (const p of [theo, camila, caleb]) await told(p, 'Application update')
    await told(grace, 'Decisions pending')
  })
  await test.step('close the cycle', () => as(browser, season.admin, '/cycles', async (page) => {
    await page.getByRole('button', { name: 'Close cycle' }).click()
    await page.getByRole('button', { name: 'Confirm close' }).click()
    await expect(page.getByText('Cycle closed')).toBeVisible()
  }))
  await test.step('the answer is still there afterwards', () => told(hero, 'Congratulations!'))
})
