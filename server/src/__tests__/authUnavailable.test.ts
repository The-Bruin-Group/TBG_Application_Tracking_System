import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { app } from '../index'
import { ENV } from './support/worker'

// The browser signs people out on a 401, so one must mean the token is bad,
// not that Supabase's signing keys couldn't be fetched to check it.

const realFetch = globalThis.fetch

const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url')
const token = [
  b64({ alg: 'ES256', typ: 'JWT', kid: 'some-key' }),
  b64({ aud: 'authenticated', sub: crypto.randomUUID(), exp: Math.floor(Date.now() / 1000) + 3600 }),
  b64('signature'),
].join('.')

const me = (keys: () => Response) => {
  globalThis.fetch = (async () => keys()) as typeof fetch
  return app.request('/api/me', { headers: { Authorization: `Bearer ${token}` } }, ENV)
}

describe('when the signing keys cannot be fetched', () => {
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('answers 503, whether Supabase errors or cannot be reached', async () => {
    assert.equal((await me(() => new Response('down', { status: 500 }))).status, 503)
    assert.equal((await me(() => { throw new TypeError('network') })).status, 503)
  })

  it('still answers 401 for a key Supabase does not have', async () => {
    assert.equal((await me(() => Response.json({ keys: [] }))).status, 401)
  })

  it('does not ask Supabase again for every made-up key', async () => {
    let fetches = 0
    for (let i = 0; i < 5; i++) {
      const res = await me(() => { fetches += 1; return Response.json({ keys: [] }) })
      // Not a 401: a real key could be this new, and that would sign them out.
      assert.equal(res.status, 503)
    }
    assert.equal(fetches, 0)
  })
})
