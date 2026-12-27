import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { app } from '../index'
import { clearActorCache } from '../authz/actor'
import { ENV, answerUsers, makeToken, user } from './support/worker'

const ADMIN = user('admin')
const MEMBER = user('member')

/** Cloudflare's limiter, without the clock. */
const limiter = (limit: number) => {
  const seen = new Map<string, number>()
  return {
    limit: async ({ key }: { key?: string }) => {
      seen.set(key!, (seen.get(key!) ?? 0) + 1)
      return { success: seen.get(key!)! <= limit }
    },
  } as unknown as RateLimit
}

const call = (method: string, path: string, who: string | null, env: object, body?: unknown) =>
  app.request(
    path,
    {
      method,
      headers: { 'content-type': 'application/json', ...(who && { authorization: `Bearer ${makeToken(who)}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    { ...ENV, ...env },
  )

describe('rate limits', () => {
  const realFetch = globalThis.fetch
  let reads = 0
  beforeEach(() => {
    clearActorCache()
    reads = 0
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      reads += 1
      return answerUsers(typeof input === 'string' ? input : input.url, init, [ADMIN, MEMBER])
    }) as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('counts each account on its own, and refuses before touching the database', async () => {
    const env = { API_LIMIT: limiter(2) }
    for (let i = 0; i < 2; i++) assert.equal((await call('GET', '/api/me', MEMBER.id, env)).status, 200)
    const before = reads
    const refused = await call('GET', '/api/me', MEMBER.id, env)
    assert.equal(refused.status, 429)
    assert.equal(refused.headers.get('retry-after'), '60')
    assert.match(((await refused.json()) as { detail: string }).detail, /Wait a minute/)
    assert.equal(reads, before)
    assert.equal((await call('GET', '/api/me', ADMIN.id, env)).status, 200)
  })

  it('holds uploads and decision emails to the tighter limit, and nothing else', async () => {
    const env = { API_LIMIT: limiter(100), COSTLY_LIMIT: limiter(0) }
    for (const path of ['/api/documents/upload-url', '/api/me/avatar/upload-url', '/api/deliberation/notify-round']) {
      assert.equal((await call('POST', path, ADMIN.id, env, {})).status, 429, path)
    }
    assert.equal((await call('GET', '/api/me', ADMIN.id, env)).status, 200)
  })

  it('lets people through when the limiter is missing or broken', async () => {
    const broken = { limit: async () => { throw new Error('down') } } as unknown as RateLimit
    assert.equal((await call('GET', '/api/me', MEMBER.id, {})).status, 200)
    assert.equal((await call('GET', '/api/me', MEMBER.id, { API_LIMIT: broken })).status, 200)
  })

  it('a missing sign-in is still a 401 and spends nobody’s limit', async () => {
    assert.equal((await call('GET', '/api/me', null, { API_LIMIT: limiter(0) })).status, 401)
  })

  it('both limits are set up in wrangler.jsonc', () => {
    // A misspelled binding would otherwise just switch the limit off.
    const config = readFileSync(new URL('../../../wrangler.jsonc', import.meta.url), 'utf8')
    for (const name of ['API_LIMIT', 'COSTLY_LIMIT']) assert.ok(config.includes(`"name": "${name}"`), name)
  })
})
