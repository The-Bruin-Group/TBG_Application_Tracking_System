import { type Browser, test } from '@playwright/test'
import { call } from '../lib'
import { type Person, type Round, type Season, advance, decide, freshSeason, setPhase, startRound } from './season'
import { type Sight, answers, expectNowhere, expectSame, expectSomewhere, screens, without } from './see'

/**
 * Hard rules: members never learn a decision, who withdrew, a phone number, or
 * how anyone else graded an in-person round.
 */
const PATHS = ['/member', '/applicants', '/groups', '/interviews', '/compare', '/grade', '/settings', '/help']
const THEO = '02', GRACE = '07', CALEB = '08', ROHAN = '14'
const PHONE = /\(?310\)?[ -]?555-?01\d\d/
/** Known gaps, each with its own test at the end. Take one out of here when it is fixed. */
const FINAL_QUEUE = /reviews\/queue\?.*stage=final_round/
const ATTENDANCE = /api\/attendance\?/
const NOTE = 'secret-note-from-member-2'

async function look(browser: Browser, userId: string, people: Person[], groups: string[]): Promise<Sight> {
  return {
    ...(await answers(userId, { apps: people.map((p) => p.appId), groups })),
    ...(await screens(browser, userId, PATHS, people[0].name)),
  }
}
const grade = (userId: string, { appId }: Person, stage: Round) =>
  call(userId, 'PUT', '/api/reviews', { application_id: appId, stage, scores: scoresFor[stage], note_fields: { overall: NOTE, overall_notes: NOTE }, submit: true })
const scoresFor: Record<string, Record<string, number>> = {}
async function learnCategories({ admin, cycleId }: Season, stage: Round) {
  const rows = await call<{ stage: string; key: string }[]>(admin, 'GET', `/api/cycles/${cycleId}/categories?stage=${stage}`)
  scoresFor[stage] = Object.fromEntries(rows.map((r) => [r.key, 2]))
}

for (const round of ['application', 'coffee_chat', 'group_showcase'] as Round[]) {
  for (const phase of ['grading', 'deliberation']) {
    test(`${round}, ${phase}: a decision changes nothing a member can see`, async ({ browser }) => {
      const season = await freshSeason()
      const people = [THEO, GRACE, ROHAN, CALEB].map(season.person)
      const [theo, grace, rohan] = people
      const groups = await startRound(season, round, people, true)
      setPhase(round, phase)
      const see = async () => without(await look(browser, season.member, people, groups), round === 'coffee_chat' ? FINAL_QUEUE : /^$/)
      const before = await see()
      await decide(season, theo, 'rejected', round)
      if (round === 'group_showcase') await decide(season, rohan, 'accepted', round)
      else await advance(season, grace, round)
      expectSame(before, await see(), `after deciding in ${round}`)
    })
  }
}

for (const round of ['coffee_chat', 'group_showcase'] as Round[]) {
  for (const phase of ['grading', 'deliberation']) {
    test(`${round}, ${phase}: members never see how others graded`, async ({ browser }) => {
      const season = await freshSeason()
      const people = [THEO, GRACE].map(season.person)
      const groups = await startRound(season, round, people, true)
      await learnCategories(season, round)
      setPhase(round, phase)
      const before = await look(browser, season.member, people, groups)
      for (const p of people) await grade(season.otherMember, p, round)
      if (round === 'group_showcase') await call(season.otherMember, 'PUT', `/api/groups/${groups[0]}/note`, { notes: NOTE })
      const after = await look(browser, season.member, people, groups)
      expectNowhere(after, NOTE, 'another grader’s note')
      expectSame(before, after, 'after someone else graded')
      expectSomewhere(await answers(season.admin, { apps: people.map((p) => p.appId), groups }), NOTE, 'the note')
    })
  }
}

test('members never get a phone number, or anything about someone who withdrew', async ({ browser }) => {
  const season = await freshSeason()
  const people = [THEO, GRACE, ROHAN].map(season.person)
  const gone = season.person(CALEB)
  for (const round of ['application', 'coffee_chat', 'group_showcase'] as Round[]) {
    await test.step(round, async () => {
      const groups = await startRound(season, round, round === 'application' ? people : [...people, ...(round === 'coffee_chat' ? [gone] : [])], true)
      if (round === 'coffee_chat') {
        await call(gone.userId, 'POST', '/api/applications/withdraw', { cycle_id: season.cycleId, reason: 'secret-withdrawal-reason' })
      }
      const seen = await look(browser, season.member, people, groups)
      expectNowhere(seen, PHONE, 'a phone number')
      if (round !== 'application') {
        for (const secret of [gone.name, gone.email, gone.appId, 'secret-withdrawal-reason']) expectNowhere(without(seen, ATTENDANCE), secret, 'someone who withdrew')
      }
    })
  }
  const admin = await answers(season.admin, { apps: people.map((p) => p.appId) })
  expectSomewhere(admin, PHONE, 'the phone number')
  expectSomewhere(admin, 'secret-withdrawal-reason', 'the reason')
})

test.describe('known gaps, expected to fail until they are fixed', () => {
  test.fail()

  test('rejecting someone before their session leaves them in their group for members', async () => {
    const season = await freshSeason()
    const theo = season.person(THEO)
    const groups = await startRound(season, 'coffee_chat', [theo, season.person(GRACE)])
    const see = () => answers(season.member, { apps: [theo.appId], groups })
    const before = await see()
    await decide(season, theo, 'rejected', 'coffee_chat')
    expectSame(before, await see(), 'after rejecting')
  })

  test('the final round queue shows members nobody before the cycle gets there', async () => {
    const season = await freshSeason()
    const [theo, grace] = [THEO, GRACE].map(season.person)
    const groups = await startRound(season, 'coffee_chat', [theo, grace], true)
    const see = () => answers(season.member, { apps: [grace.appId], groups })
    const before = await see()
    await advance(season, grace, 'coffee_chat')
    expectSame(before, await see(), 'after advancing')
  })

  test('check-ins leave out someone who withdrew', async () => {
    const season = await freshSeason()
    const [theo, gone] = [THEO, CALEB].map(season.person)
    await startRound(season, 'coffee_chat', [theo, gone], true)
    await call(gone.userId, 'POST', '/api/applications/withdraw', { cycle_id: season.cycleId, reason: null })
    expectNowhere(await answers(season.member, { apps: [theo.appId] }), gone.appId, 'someone who withdrew')
  })
})
