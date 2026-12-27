import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../index'
import { ENV } from './support/worker'

// /health is what the deploy's smoke test waits on. The Worker reads and writes
// everything with the service key, so a deploy without it must not count as
// ready — even though it can still answer /health itself.

const realFetch = globalThis.fetch

async function health(env: Record<string, string>) {
  const res = await app.request('/health', {}, env)
  return { status: res.status, body: (await res.json()) as { status: string; version: string | null; config: Record<string, boolean> } }
}

describe('/health', () => {
  beforeEach(() => {
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === 'string' ? input : input.url
      if (url.endsWith('/auth/v1/.well-known/jwks.json')) return Response.json({ keys: [] })
      throw new Error(`unexpected fetch in test: ${url}`)
    }) as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('is ready with every required setting', async () => {
    const { status, body } = await health(ENV)
    assert.equal(status, 200)
    assert.equal(body.status, 'ok')
    assert.equal(body.config.supabase_service_role_key, true)
  })

  it('names the commit it was deployed from, which the smoke test waits for', async () => {
    assert.equal((await health({ ...ENV, DEPLOY_VERSION: 'abc123' })).body.version, 'abc123')
    assert.equal((await health(ENV)).body.version, null)
  })

  it('is not ready without the service key, and says which setting is missing', async () => {
    const { status, body } = await health({ ...ENV, SUPABASE_SERVICE_ROLE_KEY: '   ' })
    assert.equal(status, 503)
    assert.equal(body.status, 'misconfigured')
    assert.equal(body.config.supabase_service_role_key, false)
  })

  it('reports presence only, never a value', async () => {
    const { body } = await health(ENV)
    const text = JSON.stringify(body)
    for (const secret of [ENV.SUPABASE_SERVICE_ROLE_KEY, ENV.SUPABASE_JWT_SECRET, ENV.SUPABASE_ANON_KEY]) {
      assert.ok(!text.includes(secret), 'a configured value appeared in /health')
    }
  })
})
