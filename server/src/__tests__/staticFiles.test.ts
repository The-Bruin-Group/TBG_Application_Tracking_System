import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { app } from '../index'

// Cloudflare serves files that exist; these are the requests that reach the
// Worker because nothing matched.
const env = {
  ASSETS: {
    fetch: async (req: Request) =>
      new Response(`page ${new URL(req.url).pathname}`, { headers: { 'Content-Type': 'text/html' } }),
  },
} as any

describe('paths with no file', () => {
  for (const path of ['/static/index-gone.css', '/static/Team-gone.js', '/assets/index-gone.css']) {
    it(`answers ${path} with an error no browser keeps`, async () => {
      const res = await app.request(path, {}, env)
      assert.equal(res.status, 404)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.doesNotMatch(res.headers.get('content-type') ?? '', /html/)
    })
  }

  it('serves the SPA for a page opened directly', async () => {
    const res = await app.request('/home', {}, env)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), 'page /')
  })
})
