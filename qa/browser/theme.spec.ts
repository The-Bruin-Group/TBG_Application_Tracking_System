import { type Page, expect, test } from '@playwright/test'
import { freshSeason } from './season'
import { browserFor } from './see'

/** Light and dark follow the device until someone chooses, and the choice is kept. */
const modeOf = (page: Page) => page.evaluate(() => [
  document.documentElement.dataset.theme,
  getComputedStyle(document.body).backgroundColor === 'rgb(17, 21, 31)' ? 'dark' : 'light',
])
const expectMode = (page: Page, mode: 'light' | 'dark') => expect.poll(() => modeOf(page)).toEqual([mode, mode])

test('follows the device, remembers a choice, and goes back to following', async ({ browser }) => {
  const season = await freshSeason()
  const { context } = await browserFor(browser, season.person('02').userId)
  const page = await context.newPage()
  const choose = (name: string) => page.getByRole('group', { name: 'Appearance' }).getByText(name, { exact: true }).click()
  const chosen = (name: string) => expect(page.getByRole('radio', { name, exact: true })).toBeChecked()

  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/progress')
  await chosen('Auto')
  await expectMode(page, 'light')

  await test.step('the device switches with the page open', async () => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await expectMode(page, 'dark')
  })

  await test.step('a choice beats the device, through a refresh', async () => {
    await choose('Light')
    await expectMode(page, 'light')
    await page.reload()
    await chosen('Light')
    await expectMode(page, 'light')
  })

  await test.step('another tab follows along', async () => {
    const other = await context.newPage()
    await other.goto('/progress')
    await expectMode(other, 'light')
    await choose('Dark')
    await expectMode(other, 'dark')
    await other.close()
  })

  await test.step('signing out keeps it', async () => {
    await page.emulateMedia({ colorScheme: 'light' })
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await expectMode(page, 'dark')
  })
  await context.close()
})

test('Auto goes back to the device, and stays after a refresh', async ({ browser }) => {
  const season = await freshSeason()
  const { context } = await browserFor(browser, season.member)
  const page = await context.newPage()
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/settings')
  const group = page.getByRole('group', { name: 'Appearance' })
  await group.getByText('Dark', { exact: true }).click()
  await expectMode(page, 'dark')
  await group.getByText('Auto', { exact: true }).click()
  await expectMode(page, 'light')
  await page.reload()
  await expect(page.getByRole('radio', { name: 'Auto' })).toBeChecked()
  await page.emulateMedia({ colorScheme: 'dark' })
  await expectMode(page, 'dark')
  await context.close()
})
