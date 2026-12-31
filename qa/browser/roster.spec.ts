import { type Page, expect, test } from '@playwright/test'
import { sql } from '../lib'
import { advance, decide, freshSeason } from './season'
import { browserFor } from './see'

const list = (page: Page) => page.getByRole('region', { name: 'Applicant list' })
const row = (page: Page, name: string) => list(page).getByRole('row', { name })
const search = (page: Page, name: string) => page.getByRole('searchbox', { name: 'Search applicants' }).fill(name)

test('an admin finds people by round, and by what is left to do', async ({ browser }) => {
  const season = await freshSeason()
  const [advanced, rejected] = ['07', '02'].map(season.person)
  await advance(season, advanced, 'application')
  await decide(season, rejected, 'rejected', 'application')
  const { context } = await browserFor(browser, season.admin)
  try {
    const page = await context.newPage()
    await test.step('it opens on the current round', async () => {
      await page.goto('/applicants')
      await expect(page.getByRole('button', { name: /^Application \d+ Now$/ })).toHaveAttribute('aria-pressed', 'true')
      await search(page, advanced.name)
      await expect(list(page).getByText('No applicants match')).toBeVisible()
    })
    await test.step('people who moved on can be added', async () => {
      await page.getByRole('button', { name: 'Include people who moved on' }).click()
      await expect(row(page, advanced.name)).toContainText('Advanced')
    })
    await test.step('and are under their own round', async () => {
      await page.getByRole('button', { name: /^Coffee Chat/ }).click()
      await expect(row(page, advanced.name)).toBeVisible()
    })
    await test.step("the admin home's link lists the undecided in every round", async () => {
      await page.goto('/applicants?show=undecided')
      await expect(page.getByRole('button', { name: /^All/ })).toHaveAttribute('aria-pressed', 'true')
      await search(page, advanced.name)
      await expect(row(page, advanced.name)).toBeVisible()
      await search(page, rejected.name)
      await expect(list(page).getByText('No applicants match')).toBeVisible()
      await page.getByRole('button', { name: 'Undecided' }).click()
      await expect(row(page, rejected.name)).toContainText('Not selected')
    })
  } finally {
    await context.close()
  }
})

test('a member refers someone from a phone', async ({ browser }) => {
  const season = await freshSeason()
  const person = season.person('07')
  const { context } = await browserFor(browser, season.member)
  try {
    const page = await context.newPage()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/applicants')
    await search(page, person.name)
    await list(page).getByRole('button', { name: person.name }).click()
    await page.getByRole('button', { name: `Refer ${person.name}` }).click()
    await page.getByPlaceholder('Why are you referring this candidate?').fill('Great to work with.')
    await page.getByRole('button', { name: 'Submit referral' }).click()
    await expect(page.getByRole('dialog', { name: person.name }).getByText('Great to work with.')).toBeVisible()
    expect(sql(`select body from referrals where application_id = '${person.appId}'`)).toBe('Great to work with.')
  } finally {
    await context.close()
  }
})
