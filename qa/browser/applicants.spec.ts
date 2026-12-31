import { type Browser, expect, test } from '@playwright/test'
import { applicants } from '../lib'
import { type Person, type Round, advance, decide, freshSeason, reset, setPhase, startRound } from './season'
import { type Sight, answers, expectNowhere, expectSame, screens } from './see'

/**
 * Hard rule: until the Decision round, nobody can tell that theirs has been made.
 * Each test looks through someone's eyes, decides on them, and looks again.
 */
const look = async (browser: Browser, p: Person): Promise<Sight> => ({
  ...(await answers(p.userId, { apps: [p.appId] })),
  ...(await screens(browser, p.userId, ['/progress', '/apply'])),
})
const lookAll = (browser: Browser, people: Person[]) => Promise.all(people.map((p) => look(browser, p)))
const THEO = '02', GRACE = '07', ROHAN = '14', JUNIOR = '32', SENIOR = '34'

/** Their page with everything personal taken out, to hold against someone else's. */
function anonymous(sight: Sight, number: string) {
  const me = applicants.find((a) => a.id === number)!
  const mine = [me.email, `${me.first_name} ${me.last_name}`, me.first_name, me.last_name, me.phone, me.major, me.gpa.toFixed(2), `${me.grad_year}`]
  return mine
    .reduce((text, value) => text.replaceAll(value, '~'), sight['text /progress'])
    .replace(new RegExp(`^${me.first_name[0]}${me.last_name[0]}$`, 'gm'), '~')
}

for (const round of ['application', 'coffee_chat', 'group_showcase'] as Round[]) {
  test(`a decision made during ${round} changes nothing the applicant can see`, async ({ browser }) => {
    const season = await freshSeason()
    const [rejected, advanced, accepted] = [THEO, GRACE, ROHAN].map(season.person)
    await startRound(season, round, [rejected, advanced, accepted])
    await test.step('decide on three people, looking before and after', async () => {
      const people = round === 'group_showcase' ? [rejected, accepted] : [rejected, advanced]
      const before = await lookAll(browser, people)
      await decide(season, rejected, 'rejected', round)
      if (round === 'group_showcase') await decide(season, accepted, 'accepted', round)
      else await advance(season, advanced, round)
      const after = await lookAll(browser, people)
      people.forEach((p, i) => expectSame(before[i], after[i], p.name))
    })
  })

  test(`juniors and seniors can't tell anything during ${round}`, async ({ browser }) => {
    const season = await freshSeason()
    const people = [JUNIOR, SENIOR].map(season.person)
    const theo = season.person(THEO)
    if (round !== 'application') {
      await decide(season, theo, 'rejected', 'application')
      await startRound(season, round, [season.person(GRACE)])
    }
    const [asTheyAre, other] = await Promise.all([lookAll(browser, people), look(browser, theo)])
    await test.step('the same as if they were undecided', async () => {
      for (const p of people) await reset(season, p, 'application')
      const undecided = await lookAll(browser, people)
      people.forEach((p, i) => expectSame(undecided[i], asTheyAre[i], p.name))
    })
    await test.step('the same as a freshman, and no word of why', async () => {
      ;[JUNIOR, SENIOR].forEach((number, i) => {
        expect.soft(anonymous(asTheyAre[i], number)).toBe(anonymous(other, THEO))
        expectNowhere(asTheyAre[i], /auto.?reject|secret-decision-note|upperclass|not eligible|ineligible/i, 'the reason')
      })
    })
  })
}

test('in the Decision round everyone gets their answer, and juniors and seniors the same one as anybody', async ({ browser }) => {
  const season = await freshSeason()
  const [theo, rohan, junior, senior] = [THEO, ROHAN, JUNIOR, SENIOR].map(season.person)
  await decide(season, theo, 'rejected', 'application')
  await startRound(season, 'group_showcase', [season.person(GRACE)])
  await decide(season, rohan, 'accepted', 'group_showcase')
  setPhase('decision', 'setup')
  const [no, yes, juniorNo, seniorNo] = await lookAll(browser, [theo, rohan, junior, senior])
  expect(anonymous(no, THEO)).not.toBe(anonymous(yes, ROHAN))
  expect(yes['text /progress']).toMatch(/congratulations|accepted|welcome/i)
  expect.soft(anonymous(juniorNo, JUNIOR)).toBe(anonymous(no, THEO))
  expect.soft(anonymous(seniorNo, SENIOR)).toBe(anonymous(no, THEO))
  for (const sight of [no, juniorNo, seniorNo]) expectNowhere(sight, /auto.?reject|secret-decision-note/i, 'the reason')
})
