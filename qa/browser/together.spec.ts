import { type Browser, type Page, expect, test } from '@playwright/test'
import { call, request, sql } from '../lib'
import { type Person, checkDraw, decide, fillForm, freshSeason, setPhase, startRound } from './season'
import { browserFor } from './see'

/**
 * Two people using the app at once, each with a page that was right when it
 * loaded. Whoever is second must not undo the first without knowing, and must
 * be told what happened.
 */
test.describe.configure({ timeout: 120_000 })

/** Opens the app as two people at once: each their own browser, side by side. */
async function both(browser: Browser, one: string, other: string, path: string, act: (a: Page, b: Page) => Promise<void>) {
  const theirs = await Promise.all([browserFor(browser, one), browserFor(browser, other)])
  try {
    const [a, b] = await Promise.all(theirs.map(({ context }) => context.newPage()))
    await Promise.all([a.goto(path), b.goto(path)])
    await act(a, b)
    expect(theirs.flatMap(({ outside }) => outside), 'nothing leaves this computer').toEqual([])
  } finally {
    await Promise.all(theirs.map(({ context }) => context.close()))
  }
}

const stands = (p: Person) => sql(`select stage || ' ' || status from applications where id = '${p.appId}'`)
/** Both reach the server together, or as near as two people ever would. */
const atOnce = (...acts: (() => unknown)[]) => Promise.all(acts.map((act) => act()))
const inDays = (n: number) => new Date(Date.now() + n * 864e5).toISOString()

test('two admins decide on the same people', async ({ browser }) => {
  const season = await freshSeason()
  const [theo, grace, caleb, nina, rohan, sofia, elias, camila] = ['02', '07', '08', '09', '14', '15', '16', '17'].map(season.person)
  setPhase('application', 'deliberation')

  const open = async (page: Page, p: Person) => {
    await page.getByRole('searchbox', { name: 'Search the list' }).fill(p.email)
    await page.getByText(p.name, { exact: true }).first().click()
    await expect(page.getByRole('heading', { name: p.name })).toBeVisible()
  }
  const press = (page: Page, name: string | RegExp) => page.getByRole('button', { name }).click()
  const says = (page: Page, tag: string) => expect(page.locator('span').getByText(tag, { exact: true })).toBeVisible()
  const ADVANCE = 'Advance to Coffee Chat'
  const REJECT = /^Reject$/

  await both(browser, season.admin, season.otherAdmin, '/deliberation', async (first, second) => {
    await test.step('the second is told, and changes nothing', async () => {
      await atOnce(() => open(first, theo), () => open(second, theo))
      await press(first, REJECT)
      await says(first, 'Not selected')
      await press(second, ADVANCE)
      await expect(second.getByRole('alert')).toContainText(`Couldn't advance ${theo.name}. Someone else has already rejected them.`)
      await says(second, 'Not selected')
      expect(stands(theo)).toBe('application rejected')

      await atOnce(() => open(first, camila), () => open(second, camila))
      await press(first, ADVANCE)
      await says(first, 'Advancing')
      await press(second, REJECT)
      await expect(second.getByRole('alert')).toContainText(`Couldn't reject ${camila.name}. They are now in the Coffee Chat round.`)
      await says(second, 'Advancing')
      expect(stands(camila)).toBe('coffee_chat in_progress')
      await press(first, REJECT)
      await says(first, 'Not selected')
      expect(stands(camila), 'turned down in the round being decided, not the next').toBe('application rejected')
    })
    await test.step('agreeing is not a clash', async () => {
      await atOnce(() => open(first, grace), () => open(second, grace))
      await press(first, REJECT)
      await says(first, 'Not selected')
      await press(second, REJECT)
      await says(second, 'Not selected')
      await expect(second.getByRole('alert')).toHaveCount(0)
      expect(sql(`select count(*) from application_events where application_id = '${grace.appId}' and to_status = 'rejected'`), 'on record once').toBe('1')
    })
    await test.step('at the same moment, one decision counts and the other admin hears of it', async () => {
      await atOnce(() => open(first, caleb), () => open(second, caleb))
      await atOnce(() => press(first, ADVANCE), () => press(second, REJECT))
      const alerts = async () => [await first.getByRole('alert').count(), await second.getByRole('alert').count()]
      await expect.poll(alerts).toContain(1)
      const advanced = stands(caleb) === 'coffee_chat in_progress'
      if (!advanced) expect(stands(caleb)).toBe('application rejected')
      expect(await alerts(), 'only the one whose decision did not count').toEqual(advanced ? [0, 1] : [1, 0])
      for (const page of [first, second]) await says(page, advanced ? 'Advancing' : 'Not selected')
    })
    await test.step('several at once leaves out whoever changed, and says so', async () => {
      await second.getByRole('searchbox', { name: 'Search the list' }).fill('')
      await second.getByLabel('Select several').check()
      for (const p of [nina, rohan]) {
        await second.locator('div').filter({ hasText: p.name }).filter({ has: second.getByRole('checkbox') }).last().getByRole('checkbox').check()
      }
      await open(first, nina)
      await press(first, REJECT)
      await says(first, 'Not selected')
      await second.getByRole('button', { name: 'Advance', exact: true }).click()
      await second.getByRole('dialog').getByRole('button', { name: 'Advance 2 candidates' }).click()
      await expect(second.getByRole('alert')).toContainText('1 of 2 advanced. The other 1 had been changed by someone else')
      expect([stands(nina), stands(rohan)]).toEqual(['application rejected', 'coffee_chat in_progress'])
    })
  })

  await test.step('an applicant withdraws while an admin is looking at them', () => both(browser, season.admin, sofia.userId, '/', async (admin, applicant) => {
    await admin.goto('/deliberation')
    await open(admin, sofia)
    await applicant.goto('/progress')
    await applicant.getByRole('button', { name: 'Withdraw application' }).click()
    await applicant.getByRole('button', { name: 'Confirm Withdrawal' }).click()
    await expect(applicant.getByRole('heading', { name: 'Application withdrawn' })).toBeVisible()
    await press(admin, ADVANCE)
    await expect(admin.getByRole('alert')).toContainText(`Couldn't advance ${sofia.name}. They have withdrawn.`)
    expect(stands(sofia)).toBe('application withdrawn')
  }))
  await test.step('an admin rejects someone while they are withdrawing', async () => {
    const seen = { [elias.appId]: { stage: 'application', status: 'in_progress' } }
    await atOnce(
      () => request(season.admin, 'POST', '/api/deliberation/status', { app_ids: [elias.appId], status: 'rejected', round: 'application', note: '', seen }),
      () => call(elias.userId, 'POST', '/api/applications/withdraw', { cycle_id: season.cycleId }),
    )
    expect(stands(elias), 'leaving is the last word').toBe('application withdrawn')
  })
})

test('people want the same interview time', async ({ browser }) => {
  const season = await freshSeason()
  const [theo, grace, caleb, nina, rohan, sofia, elias, camila] = ['02', '07', '08', '09', '14', '15', '16', '17'].map(season.person)
  await startRound(season, 'group_showcase', [camila])
  const addTime = async (days: number, location: string) => {
    await call(season.admin, 'POST', '/api/interviews/slots', { cycle_id: season.cycleId, starts_at: [inDays(days)], minutes: 30, location, capacity: 1 })
    return sql(`select id from interview_slots where location = '${location}'`)
  }
  const last = await addTime(6, 'Royce 1')
  const spare = await addTime(7, 'Royce 2')
  const has = (slot: string) => sql(`select application_id from interview_bookings where slot_id = '${slot}'`).split('\n').filter(Boolean)
  const book = (p: Person, slot: string | null) => request(p.userId, 'PUT', '/api/interviews/mine', { cycle_id: season.cycleId, slot_id: slot })

  await test.step('two applicants press Book for the last place', () => both(browser, theo.userId, grace.userId, '/progress', async (a, b) => {
    const pages = [a, b]
    for (const page of pages) await page.getByRole('radio', { name: /Royce 1/ }).check()
    await atOnce(...pages.map((page) => () => page.getByRole('button', { name: 'Book this time' }).click()))
    await expect.poll(async () => (await a.getByRole('alert').count()) + (await b.getByRole('alert').count())).toBe(1)
    expect(has(last), 'one place, one person').toHaveLength(1)
    const [winner, loser] = has(last)[0] === theo.appId ? [a, b] : [b, a]
    await expect(winner.getByText(/Royce 1/)).toBeVisible()
    await expect(winner.getByRole('button', { name: 'Change time' }).last()).toBeVisible()
    await expect(loser.getByRole('alert')).toHaveText('That time was just taken. Pick another.')
    await expect(loser.getByRole('radio', { name: /Royce 1/ }), 'no longer offered').toHaveCount(0)
    await loser.getByRole('radio', { name: /Royce 2/ }).check()
    await loser.getByRole('button', { name: 'Book this time' }).click()
    await expect(loser.getByText(/Royce 2/)).toBeVisible()
    await expect.poll(() => has(spare)).toHaveLength(1)
  }))

  const crowd = [caleb, nina, rohan, sofia, elias]
  await test.step('five go for one place, over and over', async () => {
    for (let i = 0; i < 5; i++) {
      const slot = await addTime(8 + i, `Haines ${i}`)
      const answers = await Promise.all(crowd.map((p) => book(p, slot)))
      expect(answers.filter((r) => r.ok), 'one is told yes').toHaveLength(1)
      expect(answers.filter((r) => r.status >= 500), 'and nobody gets a crash').toEqual([])
      expect(has(slot)).toEqual([crowd[answers.findIndex((r) => r.ok)].appId])
      await Promise.all(crowd.map((p) => book(p, null)))
    }
  })
  await test.step('booking and withdrawing at once never keeps a place', async () => {
    const slots = sql(`select id from interview_slots where location like 'Haines%'`).split('\n')
    await atOnce(...crowd.flatMap((p, i) => [
      () => book(p, slots[i]),
      () => call(p.userId, 'POST', '/api/applications/withdraw', { cycle_id: season.cycleId }),
    ]))
    expect(slots.flatMap(has)).toEqual([])
  })

  await test.step('a member picks up an interview that has just moved', () => both(browser, season.member, camila.userId, '/', async (member, applicant) => {
    await member.goto('/interviews')
    const pickUp = member.getByRole('button', { name: `Drop ${camila.name}'s interview` })
    await expect(pickUp).toBeVisible()
    await pickUp.click()
    await expect(member.getByRole('button', { name: `Pick up ${camila.name}'s interview` })).toBeVisible()
    await applicant.goto('/progress')
    const card = applicant.locator('div').filter({ has: applicant.getByRole('heading', { name: 'Final Round interview' }) }).last().locator('..')
    await card.getByRole('button', { name: 'Change time' }).click()
    await card.getByRole('radio', { name: /Haines 0/ }).check()
    await card.getByRole('button', { name: 'Move my interview' }).click()
    await expect(card.getByText(/Haines 0/)).toBeVisible()
    await member.getByRole('button', { name: `Pick up ${camila.name}'s interview` }).click()
    await expect(member.getByRole('alert')).toHaveText('This interview was moved or cancelled. Check the list again.')
    await expect(member.getByText(/Haines 0/), 'and the new time is there').toBeVisible()
    expect(sql('select count(*) from interview_interviewers')).toBe('0')
  }))
})

test('two members score the same group', async ({ browser }) => {
  const season = await freshSeason()
  const people = ['02', '07', '08'].map(season.person)
  const [groupId] = await startRound(season, 'group_showcase', people)
  const card = (page: Page, p: Person) => page.locator('div').filter({ has: page.getByRole('heading', { name: p.name, exact: true }) }).filter({ has: page.getByRole('radiogroup') }).last()
  const saved = (reviewer: string) => sql(`select string_agg(distinct (select string_agg(value, '') from jsonb_each_text(scores)), ',') || '|' || count(submitted_at)
    from reviews where reviewer_id = '${reviewer}' and stage = 'group_showcase'`)

  await test.step('each keeps their own scores and notes', () => both(browser, season.member, season.otherMember, `/grade?group=${groupId}`, async (a, b) => {
    const graders = [[a, 5, 'They built on each other.'], [b, 2, 'One person did the talking.']] as const
    await atOnce(...graders.map(([page, score, note]) => async () => {
      await page.getByLabel('Group notes').fill(note)
      for (const p of people) await card(page, p).getByRole('radio', { name: new RegExp(`^${score}`) }).click()
    }))
    await atOnce(...graders.map(([page]) => () => page.getByRole('button', { name: 'Submit all 3' }).click()))
    for (const [page] of graders) await expect(page.getByText('3 of 3 submitted')).toBeVisible()
    expect([saved(season.member), saved(season.otherMember)]).toEqual(['5|3', '2|3'])
    const notes = () => sql(`select string_agg(n::text, ' ') from pnm_group_notes n where group_id = '${groupId}'`)
    for (const [, , note] of graders) await expect.poll(notes).toContain(note)
  }))

  await test.step('grading closes while someone is still writing', () => both(browser, season.member, season.admin, '/', async (member, admin) => {
    await member.goto(`/grade?group=${groupId}`)
    await admin.goto('/cycles')
    const theirs = card(member, people[0])
    await expect(theirs.getByRole('textbox').first()).toBeVisible()
    const closed = admin.getByRole('listitem').filter({ hasText: 'The round is over' })
    await closed.getByRole('radio').check()
    await closed.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect.poll(() => sql('select current_phase from cycles where is_active')).toBe('closed')
    await theirs.getByRole('textbox').first().fill('Asked the best question of the night.')
    await expect(theirs.getByText(/can only be changed during the grading or deliberation phase/)).toBeVisible()
    await expect(theirs.getByRole('textbox').first(), 'their words are still there to copy').toHaveValue('Asked the best question of the night.')
  }))
})

test('one member grades on two devices', async ({ browser }) => {
  const season = await freshSeason()
  const people = ['02', '07'].map(season.person)
  const [groupId] = await startRound(season, 'coffee_chat', people)
  await both(browser, season.member, season.member, `/grade?group=${groupId}`, async (laptop, phone) => {
    const card = (page: Page) => page.locator('div').filter({ has: page.getByRole('heading', { name: people[0].name, exact: true }) }).filter({ has: page.getByRole('radiogroup') }).last()
    for (const page of [laptop, phone]) await expect(card(page).getByRole('textbox').first()).toBeVisible()
    await card(laptop).getByRole('textbox').first().fill('Everything worth remembering about them.')
    const saved = () => sql(`select note_fields::text || scores::text from reviews where application_id = '${people[0].appId}' and reviewer_id = '${season.member}'`)
    await expect.poll(saved).toContain('worth remembering')
    // The phone's page still has them blank.
    await card(phone).getByRole('radio', { name: /^4/ }).click()
    await expect(card(phone).getByText(/Draft saved|another device/)).toBeVisible()
    expect(saved(), 'the notes are not wiped').toContain('worth remembering')
  })
})

test('two admins run the round', async ({ browser }) => {
  const season = await freshSeason()
  const people = ['02', '07', '08', '09', '14', '15', '16', '17'].map(season.person)
  // Its session, but not the groups: once a session has some, nobody can join it.
  await startRound(season, 'coffee_chat', people.slice(0, 1))
  const session = sql("select id from round_sessions where stage = 'coffee_chat'")
  sql("delete from round_attendance; delete from pnm_groups; delete from review_assignments where stage = 'coffee_chat'")
  setPhase('coffee_chat', 'setup')
  for (const p of people.slice(1)) await call(p.userId, 'PUT', '/api/sessions/mine', { cycle_id: season.cycleId, session_id: session })

  await test.step('both draw the groups', () => both(browser, season.admin, season.otherAdmin, '/groups', async (a, b) => {
    const draw = (page: Page) => page.getByRole('button', { name: /^Draw groups for/ })
    for (const page of [a, b]) await expect(draw(page)).toBeVisible()
    await atOnce(() => draw(a).click(), () => draw(b).click())
    await expect.poll(async () => (await a.getByText(/^Drew \d+ groups? for 8 applicants/).count()) + (await b.getByText(/^Drew \d+ groups? for 8 applicants/).count())).toBe(1)
    const told = /^everyone in this .* is already in a group/
    await expect.poll(async () => (await a.getByText(told).count()) + (await b.getByText(told).count()), 'the other is told why not').toBe(1)
    checkDraw('coffee_chat', people)
  }))
  await test.step('four draws at once make one set of groups', async () => {
    for (let i = 0; i < 5; i++) {
      sql('delete from pnm_groups')
      const answers = await Promise.all([1, 2, 3, 4].map((groups) => request(season.admin, 'POST', '/api/groups/draw-session', { session_id: session, groups: groups + 1 })))
      expect(answers.map((r) => r.status).sort(), 'one draws, the rest are refused').toEqual([200, 422, 422, 422])
      checkDraw('coffee_chat', people)
    }
  })
  await test.step('both check the same person in', async () => {
    const body = { cycle_id: season.cycleId, application_id: people[0].appId, stage: 'coffee_chat' }
    await atOnce(...[season.admin, season.otherAdmin].map((admin) => () => call(admin, 'POST', '/api/attendance', body)))
    expect(sql(`select count(*) from round_attendance where application_id = '${people[0].appId}'`)).toBe('1')
  })
  await test.step('everyone moves to another group while it is redrawn', async () => {
    sql('delete from round_attendance')
    const groups = sql('select id from pnm_groups').split('\n')
    await Promise.all([
      request(season.admin, 'POST', '/api/groups/draw-session', { session_id: session, groups: 2, redraw: true }),
      ...people.map((p, i) => request(season.otherAdmin, 'POST', '/api/groups/move', { application_id: p.appId, group_id: groups[i % groups.length] })),
    ])
    const seats = sql("select application_id from pnm_group_members where stage = 'coffee_chat'").split('\n')
    expect(new Set(seats).size, 'nobody has two places').toBe(seats.length)
  })

  const cycle = () => sql(`select current_stage || ' ' || current_phase from cycles where id = '${season.cycleId}'`)
  await test.step('both move to the next round', () => both(browser, season.admin, season.otherAdmin, '/cycles', async (a, b) => {
    setPhase('coffee_chat', 'closed')
    for (const page of [a, b]) {
      await page.reload()
      await page.getByRole('button', { name: 'Move to Showcase & Final Round' }).click()
    }
    const go = (page: Page) => page.getByRole('button', { name: 'Confirm move' })
    await atOnce(() => go(a).click(), () => go(b).click())
    for (const page of [a, b]) await expect(go(page)).toHaveCount(0)
    expect(cycle(), 'one round on, not two').toBe('group_showcase setup')
  }))
})

test('a page from the last round cannot set the phase of this one', async ({ browser }) => {
  const season = await freshSeason()
  setPhase('application', 'closed')
  const cycle = () => sql(`select current_stage || ' ' || current_phase from cycles where id = '${season.cycleId}'`)
  await both(browser, season.admin, season.otherAdmin, '/cycles', async (a, b) => {
    const grading = b.getByRole('listitem').filter({ hasText: 'Reviewers can submit and change grades' })
    await grading.getByRole('radio').check()
    await a.getByRole('button', { name: 'Move to Coffee Chat' }).click()
    await a.getByRole('button', { name: 'Confirm move' }).click()
    await expect.poll(cycle).toBe('coffee_chat setup')
    await grading.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(grading.getByRole('button', { name: 'Confirm', exact: true })).toHaveCount(0)
    expect(cycle(), 'the new round is left as it was').toBe('coffee_chat setup')
  })
})

/** What an admin adding a required question leaves behind. */
const addQuestion = (cycleId: string) =>
  sql(`insert into questions (cycle_id, position, key, type, prompt, is_required) values ('${cycleId}', 99, 'new_one', 'short_text', 'What is new?', true)`)

test('two admins set up the season', async ({ browser }) => {
  const season = await freshSeason()
  await test.step('they settle the same duplicate differently', () => both(browser, season.admin, season.otherAdmin, '/applicants', async (a, b) => {
    const pair = (page: Page) => page.getByRole('region', { name: 'Avery Chen and Avery Chen' })
    for (const page of [a, b]) await page.getByRole('button', { name: /possible duplicate/ }).click()
    await pair(a).getByRole('button', { name: 'Keep this one: avery.chen@example.test' }).click()
    await pair(b).getByRole('button', { name: 'Keep this one: avery.chen2@example.test' }).click()
    await pair(a).getByRole('button', { name: 'Withdraw it' }).click()
    await expect(pair(a)).toHaveCount(0)
    await pair(b).getByRole('button', { name: 'Withdraw it' }).click()
    await expect(b.getByRole('alert')).toHaveText('The application you chose to keep has already been withdrawn, so nothing was changed.')
    expect(sql("select string_agg(email, ',') from applications where email like 'avery.chen%' and status = 'in_progress'"), 'one of them is left').toBe('avery.chen@example.test')
  }))
})

test('a question is added while someone is on the last step', async ({ browser }) => {
  const season = await freshSeason()
  const fresh1 = sql("select id from users where email = 'fresh1@example.test'")
  await both(browser, fresh1, season.admin, '/', async (page) => {
    await page.goto('/apply')
    await fillForm(page)
    addQuestion(season.cycleId)
    await page.getByLabel('I confirm that I have reviewed my application').check()
    await page.getByRole('button', { name: 'Submit Application' }).click()
    await expect(page.getByRole('alert').filter({ hasText: 'The application form changed while you were filling it in. Your answers are kept.' })).toBeVisible()
    expect(sql(`select count(*) from applications where applicant_id = '${fresh1}'`)).toBe('0')
    await page.getByRole('button', { name: 'Written Responses', exact: true }).click()
    await expect(page.getByLabel('Why consulting?'), 'what they wrote is still there').toHaveValue('I like taking a messy question apart.')
    await page.getByLabel('What is new?').fill('This question.')
    await page.getByRole('button', { name: 'Review & Submit' }).click()
    await page.getByLabel('I confirm that I have reviewed my application').check()
    await page.getByRole('button', { name: 'Submit Application' }).click()
    await expect(page.getByText('Current stage')).toBeVisible()
  })
})

test('a decision reaches a status page left open', async ({ browser }) => {
  const season = await freshSeason()
  const [nina, theo] = ['09', '02'].map(season.person)
  setPhase('application', 'deliberation')
  await decide(season, nina, 'accepted', 'application')
  await decide(season, theo, 'rejected', 'application')
  await both(browser, nina.userId, theo.userId, '/', async (a, b) => {
    for (const page of [a, b]) {
      await page.clock.install()
      await page.goto('/progress')
      await expect(page.getByText('Current stage')).toBeVisible()
      await page.clock.runFor('01:05')
      await expect(page.getByText(/congratulations|application update/i), 'nothing yet').toHaveCount(0)
    }
    setPhase('decision', 'setup')
    for (const page of [a, b]) await page.clock.runFor('01:05')
    await expect(a.getByText('Congratulations!')).toBeVisible()
    await expect(b.getByText('Application update')).toBeVisible()
  })
})

test('two admins change the application form', async ({ browser }) => {
  const season = await freshSeason()
  await both(browser, season.admin, season.otherAdmin, '/application', async (a, b) => {
    const save = async (page: Page) => {
      await page.getByRole('button', { name: 'Save form' }).click()
      await expect(page.getByRole('status').filter({ hasText: /All changes saved|someone else/ })).toBeVisible()
    }
    await expect(b.getByLabel('Step name').first()).toBeVisible()
    await a.getByLabel('Step name').first().fill('All about you')
    await save(a)
    addQuestion(season.cycleId)
    await b.getByLabel('Step description').nth(1).fill('Take your time.')
    await save(b)
    expect.soft(sql(`select form_layout::text from cycles where id = '${season.cycleId}'`), "the first admin's words are kept").toContain('All about you')
    expect.soft(sql("select count(*) from questions where key = 'new_one'"), 'and their question').toBe('1')
  })
})

test('two admins edit the same email', async ({ browser }) => {
  const season = await freshSeason()
  await both(browser, season.admin, season.otherAdmin, '/templates', async (a, b) => {
    const subject = (page: Page) => page.getByLabel('Subject')
    for (const page of [a, b]) await expect(subject(page)).toBeVisible()
    await subject(a).fill('Written by the first')
    await a.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(a.getByText('Saved.')).toBeVisible()
    await subject(b).fill('Written by the second')
    await b.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(b.getByText(/^Saved\.|someone else/)).toBeVisible()
    expect(sql('select subject from email_templates where updated_by is not null'), 'the second is told first').toContain('Written by the first')
  })
})

test('an applicant edits in two tabs', async ({ browser }) => {
  const season = await freshSeason()
  const theo = season.person('02')
  await both(browser, theo.userId, theo.userId, '/apply', async (a, b) => {
    const save = async (page: Page) => {
      await page.getByRole('button', { name: 'Review & Submit' }).click()
      await page.getByLabel('I confirm that I have reviewed my application').check()
      await page.getByRole('button', { name: 'Save Changes' }).click()
      await expect(page.getByText('Current stage').or(page.getByRole('alert'))).toBeVisible()
    }
    await expect(b.getByLabel('Phone number')).toBeVisible()
    await a.getByLabel('Phone number').fill('(310) 555-0177')
    await save(a)
    await b.getByLabel('Expected graduation year').fill('2029')
    await save(b)
    expect(sql(`select phone from applications where id = '${theo.appId}'`), 'the first change is kept').toContain('0177')
  })
})

test('someone loses club access with a tab open, and is given it back', async ({ browser }) => {
  const season = await freshSeason()
  await both(browser, season.admin, season.member, '/applicants', async (admin, member) => {
    const list = member.getByRole('heading', { name: 'Applicants', exact: true })
    await expect(list).toBeVisible()
    await admin.goto('/team')
    const role = admin.getByRole('combobox', { name: 'Role for Member1 Tester' })

    await role.selectOption('applicant')
    await admin.getByRole('button', { name: 'Remove access' }).click()
    await expect(role).toHaveCount(0)
    // The next thing they press is refused, and they land where applicants do.
    await member.getByRole('link', { name: 'Home' }).click()
    await expect(member).toHaveURL(/\/progress$/)
    await expect(list).toHaveCount(0)
    await expect(member.getByText('Check your connection')).toHaveCount(0)

    await admin.getByRole('button', { name: 'Add someone' }).click()
    const dialog = admin.getByRole('dialog')
    await dialog.getByLabel('Search accounts by name or email').fill('member1@example.test')
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog.getByRole('status')).toHaveText('Member1 Tester is now on the team.')
    await expect(dialog.getByText('No account matches that')).toHaveCount(0)
  })
})
