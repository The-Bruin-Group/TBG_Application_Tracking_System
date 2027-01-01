import { readFileSync } from 'node:fs'
import { type Page, expect, test } from '@playwright/test'
import { sql } from '../lib'
import { freshSeason, setPhase, startRound } from './season'
import { browserFor } from './see'

/** What a page says and how it fits, where a mistake is easy to miss. */

const ZOOM = 'https://ucla.zoom.us/j/91234567890?pwd=Zk9QbGxhV2FzSGVyZTEyMzQ1Njc4OTA5ODc2NTQ.1'

/** How far a page can be dragged sideways. Staff and applicant pages scroll inside <main>, so the document always says none. */
const sideways = (page: Page) => page.locator('main').evaluate((main) => main.scrollWidth - main.clientWidth)

test('a Zoom link as the location fits on a phone', async ({ browser }) => {
  const season = await freshSeason()
  const [theo, grace] = ['02', '07'].map(season.person)
  await startRound(season, 'group_showcase', [theo], true)
  sql(`insert into round_sessions (cycle_id, stage, is_makeup, starts_at, minutes, location)
    select cycle_id, stage, is_makeup, starts_at + interval '1 day', minutes, '' from round_sessions`)
  sql(`update round_sessions set location = '${ZOOM}'; update interview_slots set location = '${ZOOM}'`)
  const everyone: [string, string, string[]][] = [
    ['admin', season.admin, ['/sessions', '/check-in', '/groups', '/interviews']],
    ['member', season.member, ['/member', '/groups', '/interviews']],
    ['booked', theo.userId, ['/progress']],
    ['still picking', grace.userId, ['/progress']],
  ]
  await Promise.all(everyone.map(async ([who, id, paths]) => {
    const { context } = await browserFor(browser, id)
    try {
      const page = await context.newPage()
      for (const path of paths) {
        await page.goto(path)
        await expect(page.locator('main').getByText('ucla.zoom.us').first(), `${who} ${path}`).toBeAttached()
        for (const width of [320, 375, 768]) {
          await page.setViewportSize({ width, height: 900 })
          await expect.poll(() => sideways(page), `${who} ${path} at ${width}`).toBeLessThanOrEqual(1)
        }
      }
    } finally {
      await context.close()
    }
  }))
})

test('each round is called what it is', async ({ browser }) => {
  const season = await freshSeason()
  const admin = await browserFor(browser, season.admin)
  const member = await browserFor(browser, season.member)
  try {
    const [boss, grader] = await Promise.all([admin.context.newPage(), member.context.newPage()])
    setPhase('application', 'grading')
    await boss.goto('/grade')
    await expect(boss.getByText(/of \d+ reviews submitted/)).toBeVisible()
    await boss.goto('/templates')
    await expect(boss.getByText('Tell people about the Application decisions')).toBeVisible()

    setPhase('decision', 'setup')
    await boss.goto('/templates')
    await expect(boss.getByText('Tell people about the final decisions')).toBeVisible()
    await Promise.all([boss.goto('/grade'), grader.goto('/grade')])
    for (const page of [boss, grader]) await expect(page.getByText('Grading is finished')).toBeVisible()
    await expect(grader.locator('main').getByText(/Deliberation/), 'members cannot open it').toHaveCount(0)
    await boss.getByRole('button', { name: 'Go to Deliberation' }).click()
    await expect(boss).toHaveURL(/\/deliberation/)
  } finally {
    await Promise.all([admin.context.close(), member.context.close()])
  }
})

test('applicants hear that it worked, and only when it did', async ({ page, context }) => {
  const season = await freshSeason()
  const grace = season.person('07')
  await page.goto('/')
  await page.locator('input[type=email]').fill(grace.email)
  await page.locator('input[type=password]').fill(JSON.parse(readFileSync('qa/accounts.json', 'utf8')).password)
  await page.keyboard.press('Enter')
  const saved = page.getByText('Contact details saved.')
  const open = page.getByRole('button', { name: 'Update contact info' })

  await open.click()
  await page.getByLabel('Phone number').fill('(310) 555-0177')
  await context.setOffline(true)
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible()
  await expect(saved).toHaveCount(0)
  await context.setOffline(false)
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(saved).toBeVisible()
  await open.click()
  await expect(saved, 'gone the next time').toHaveCount(0)
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'Delete account' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox').fill('DELETE')
  await context.setOffline(true)
  await dialog.getByRole('button', { name: /^Delete|^Permanently/ }).click()
  await expect(dialog.getByText(/Couldn't reach the server/)).toBeVisible()
  await context.setOffline(false)
  await dialog.getByRole('button', { name: /^Delete|^Permanently/ }).click()
  const deleted = page.getByText('Your account was deleted.')
  await expect(deleted).toBeVisible()
  expect(sql(`select count(*) from users where id = '${grace.userId}'`)).toBe('0')
  await page.reload()
  await expect(page.locator('input[type=email]')).toBeVisible()
  await expect(deleted, 'said once').toHaveCount(0)
})
