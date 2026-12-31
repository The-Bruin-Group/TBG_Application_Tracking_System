import { type Browser, type Page, expect } from '@playwright/test'
import { app } from '../../server/src/index'
import { StageEnum } from '../../server/src/types'
import { db, env, ok, request, tokenFor } from '../lib'

/**
 * Everything one person can see: the answer to every GET route the Worker has,
 * and the HTML of their screens. The hard rules are then a comparison: whatever
 * must stay hidden, taking it away or adding it changes nothing here.
 */
export type Sight = Record<string, string>

export interface Subject {
  /** Applications worth asking about by id. */
  apps: string[]
  groups?: string[]
}

/** What differs from read to read and says nothing: signing tokens in file links, and the order of someone's reviewers. */
const steady = (text: string) => text
  .replace(/\?token=[\w.-]+/g, '?token')
  .replace(/"assigned_reviewer_ids":\[([^\]]*)\]/g, (_, ids: string) => `"assigned_reviewer_ids":[${ids.split(',').sort()}]`)

const cycleId = async () => (ok(await db.from('cycles').select('id').eq('is_active', true).single()) as { id: string }).id

/** Every GET route, with real ids in place of its parameters. A route this can't fill in fails the test. */
async function readRoutes({ apps, groups = [] }: Subject) {
  const cycle = await cycleId()
  const ids = (path: string): string[] => {
    if (/^\/api\/(cycles|templates)\/:/.test(path)) return [cycle]
    if (/^\/api\/(applications|deliberation\/candidates)\/:/.test(path)) return apps
    if (path.startsWith('/api/groups/:')) return groups
    throw new Error(`${path} is new: say what its id is, in qa/browser/see.ts`)
  }
  const routes = [...new Set(app.routes.filter((r) => r.method === 'GET' && r.path.startsWith('/api/')).map((r) => r.path))]
  return routes.map((path) => {
    const filled = path.includes(':') ? ids(path).map((id) => path.replace(/:\w+(\{[^/]*\})?/, id)) : [path]
    // Each route takes the parameters it knows from these, and ignores the rest.
    const common = `cycle_id=${cycle}&q=example`
    return {
      path,
      urls: filled.flatMap((url) => StageEnum.options.flatMap((stage) => [
        ...(path === '/api/groups/notes' ? apps.map((a) => `${url}?application_id=${a}`) : [`${url}?${common}&stage=${stage}`]),
        ...(path === '/api/reviews/queue' ? groups.map((g) => `${url}?${common}&stage=${stage}&group_id=${g}`) : []),
      ])),
    }
  })
}

export async function answers(userId: string, subject: Subject): Promise<Sight> {
  const sight: Sight = {}
  for (const { path, urls } of await readRoutes(subject)) {
    const statuses = await Promise.all([...new Set(urls)].map(async (url) => {
      const res = await request(userId, 'GET', url)
      sight[`GET ${url}`] = steady(`${res.status} ${await res.text()}`)
      return res.status
    }))
    // Refused for a bad question is not refused for good: the rule was never tried.
    if (statuses.length && statuses.every((s) => s === 422 || s >= 500)) {
      throw new Error(`${path} only answers ${statuses[0]}: give it what it needs in qa/browser/see.ts`)
    }
  }
  return sight
}

/** The app's fonts, and the videos on Help. Blocked like everything else, but no surprise. */
const KNOWN_OUTSIDE = ['https://fonts.googleapis.com/', 'https://www.youtube.com/embed/']

/** A browser of someone's own. Signed in as them if named, and never let out to the internet. */
export async function browserFor(browser: Browser, userId?: string) {
  const context = await browser.newContext()
  const outside: string[] = []
  if (userId) {
    const { user } = ok(await db.auth.admin.getUserById(userId) as { data: { user: { email?: string } }; error: null })
    await context.addInitScript(([key, session]) => localStorage.setItem(key, session), [
      `sb-${new URL(env.SUPABASE_URL).hostname.split('.')[0]}-auth-token`,
      JSON.stringify({ access_token: tokenFor(userId), refresh_token: 'none', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: userId, email: user.email } }),
    ] as const)
  }
  await context.route((url) => /^http/.test(url.protocol) && !['localhost', '127.0.0.1'].includes(url.hostname), (route) => {
    if (!KNOWN_OUTSIDE.some((known) => route.request().url().startsWith(known))) outside.push(route.request().url())
    return route.abort()
  })
  return { context, outside }
}

export async function screens(browser: Browser, userId: string, paths: string[], openDrawerOf?: string): Promise<Sight> {
  const { context, outside } = await browserFor(browser, userId)
  const sight: Sight = {}
  try {
    await Promise.all(paths.map(async (path) => {
      const page = await context.newPage()
      const settled = watch(page)
      page.on('response', async (res) => {
        const url = new URL(res.url())
        if (!url.pathname.startsWith('/api/')) return
        const body = await res.text().catch(() => '')
        sight[`${path} asked ${res.request().method()} ${url.pathname}${url.search}`] = steady(`${res.status()} ${body}`)
      })
      await page.goto(path)
      await settled()
      expect(new URL(page.url()).pathname, 'signed in, and allowed on this screen').toBe(path)
      if (openDrawerOf && path === '/applicants') {
        await page.getByRole('searchbox', { name: 'Search applicants' }).fill(openDrawerOf)
        await page.getByText(openDrawerOf, { exact: true }).first().click()
        await expect(page.getByRole('dialog')).toBeVisible()
        await settled()
      }
      // React leaves an empty style on a page it hid while a screen loaded, and showed again.
      sight[`screen ${path}`] = steady(await page.locator('body').innerHTML()).replaceAll(' style=""', '').replace(/></g, '>\n<')
      sight[`text ${path}`] = await page.locator('body').innerText()
    }))
  } finally {
    await context.close()
  }
  expect(outside, 'nothing leaves this computer').toEqual([])
  return sight
}

/** Waits until a page has asked for nothing for a moment. Playwright's own network wait only covers the first load. */
function watch(page: Page) {
  let waiting = 0
  let last = Date.now()
  const change = (by: number) => () => { waiting += by; last = Date.now() }
  page.on('request', change(1)).on('requestfinished', change(-1)).on('requestfailed', change(-1))
  return async () => {
    last = Date.now()
    await expect.poll(() => waiting === 0 && Date.now() - last > 300, { intervals: [50] }).toBe(true)
    await expect(page.getByText(/^Loading/)).toHaveCount(0)
  }
}

/** Fails naming each place that differs, which one big comparison would bury. */
export function expectSame(before: Sight, after: Sight, what: string) {
  expect(Object.keys(before).length, 'something was captured').toBeGreaterThan(20)
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    expect.soft(after[key], `${what}: ${key}`).toBe(before[key])
  }
}

export function expectNowhere(sight: Sight, secret: string | RegExp, what: string) {
  const found = Object.keys(sight).filter((k) => (typeof secret === 'string' ? sight[k].includes(secret) : secret.test(sight[k])))
  expect.soft(found, `${what} must not be sent`).toEqual([])
}
export function expectSomewhere(sight: Sight, secret: string | RegExp, what: string) {
  const found = Object.values(sight).some((t) => (typeof secret === 'string' ? t.includes(secret) : secret.test(t)))
  expect(found, `${what} is there for an admin to see, so this test can tell`).toBe(true)
}
