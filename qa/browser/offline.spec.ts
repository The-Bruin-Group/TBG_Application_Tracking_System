import { type Page, expect, test } from '@playwright/test'
import { sql } from '../lib'
import { type Person, freshSeason, setPhase, startRound } from './season'
import { browserFor } from './see'

/** Losing the connection halfway: nothing typed or picked is lost, and it is plain what was saved. */
const UNREACHABLE = "Couldn't reach the server. Check your connection and try again."

test('signing up for times offline', async ({ browser }) => {
  const season = await freshSeason()
  const [theo, grace] = ['02', '07'].map(season.person)
  await startRound(season, 'group_showcase', [theo])
  setPhase('group_showcase', 'setup')
  // Theo's session is already in groups, so two more: one stays, one goes away while Grace is offline.
  sql(`insert into round_sessions (cycle_id, stage, is_makeup, starts_at, minutes, location)
    select cycle_id, stage, is_makeup, starts_at + interval '1 day', minutes, place from round_sessions, unnest(array['Royce 160', 'Going away']) place where stage = 'group_showcase'`)
  const { context } = await browserFor(browser, grace.userId)
  try {
    const page = await context.newPage()
    await page.goto('/progress')
    const signUp = page.getByRole('button', { name: 'Sign up', exact: true })

    await page.getByRole('radio', { name: /Going away/ }).check()
    await context.setOffline(true)
    await signUp.click()
    await expect(page.getByRole('alert')).toHaveText(UNREACHABLE)
    await expect(page.getByRole('radio', { name: /Going away/ }), 'the choice is kept').toBeChecked()
    await expect(signUp).toBeEnabled()
    sql("delete from round_sessions where location = 'Going away'")
    await context.setOffline(false)
    await expect(page.getByRole('radio', { name: /Going away/ })).toHaveCount(0)
    await expect(signUp, 'nothing to sign up for once it has gone').toBeDisabled()

    for (const [time, button, count] of [
      [/Royce 160/, signUp, 'session_signups'],
      [/Powell 2/, page.getByRole('button', { name: 'Book this time' }), 'interview_bookings'],
    ] as const) {
      const rows = () => sql(`select count(*) from ${count} where application_id = '${grace.appId}'`)
      // The first interview is at the same time as the session, so it would be refused.
      const radio = page.getByRole('radio', { name: time }).last()
      await radio.check()
      await context.setOffline(true)
      await button.click()
      await expect(page.getByRole('alert')).toHaveText(UNREACHABLE)
      await expect(radio).toBeChecked()
      expect(rows()).toBe('0')
      await context.setOffline(false)
      await button.click()
      await expect.poll(rows).toBe('1')
    }
  } finally {
    await context.close()
  }
})

test('grading offline', async ({ browser }) => {
  const season = await freshSeason()
  const people = ['02', '07'].map(season.person)
  const [groupId] = await startRound(season, 'group_showcase', people)
  const { context } = await browserFor(browser, season.member)
  try {
    const page = await context.newPage()
    const card = (p: Person) => page.locator('div').filter({ has: page.getByRole('heading', { name: p.name, exact: true }) }).filter({ has: page.getByRole('radiogroup') }).last()
    const reviews = () => sql(`select count(*) || '|' || count(submitted_at) from reviews where reviewer_id = '${season.member}' and stage = 'group_showcase'`)
    const failed = (where: Page | ReturnType<typeof card>) => where.getByText(UNREACHABLE)
    await page.goto(`/grade?group=${groupId}`)
    await expect(page.getByLabel('Group notes')).toBeVisible()

    await context.setOffline(true)
    for (const p of people) await card(p).getByRole('radio', { name: /^4/ }).click()
    await card(people[0]).getByRole('textbox').first().fill('Written on a train.')
    await page.getByLabel('Group notes').fill('Quick to agree.')
    await page.getByLabel('Group notes').blur()
    for (const p of people) await expect(failed(card(p))).toBeVisible()
    await expect(page.getByText('Could not save.')).toBeVisible()
    await page.getByRole('button', { name: 'Submit all 2' }).click()
    for (const p of people) await expect(failed(card(p))).toBeVisible()
    expect(reviews()).toBe('0|0')

    await context.setOffline(false)
    for (const p of people) await expect(card(p).getByText('Draft saved, not submitted')).toBeVisible()
    await expect.poll(() => sql(`select notes from pnm_group_notes where group_id = '${groupId}'`)).toBe('Quick to agree.')
    expect(reviews(), 'saved, and never submitted for them').toBe('2|0')
    expect(sql(`select note_fields::text from reviews where application_id = '${people[0].appId}' and reviewer_id = '${season.member}'`)).toContain('Written on a train.')

    await page.getByRole('button', { name: 'Submit all 2' }).click()
    await expect(page.getByText('2 of 2 submitted')).toBeVisible()
    expect(reviews()).toBe('2|2')
  } finally {
    await context.close()
  }
})

test('signing in offline', async ({ page, context }) => {
  await page.goto('/')
  await page.locator('input[type=email]').fill('member1@example.test')
  await page.locator('input[type=password]').fill('not a password')
  await context.setOffline(true)
  await page.keyboard.press('Enter')
  await expect(page.getByText(UNREACHABLE)).toBeVisible()
})
