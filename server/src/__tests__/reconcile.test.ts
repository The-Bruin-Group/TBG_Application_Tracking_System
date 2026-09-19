import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { handleReconcile } from '../queue/reconcile'
import { resetDriveTokenCache } from '../lib/drive'

// ---------------------------------------------------------------------------
// The sweep talks to PostgREST, the queue binding, and — only when it has rows to
// send — Google's token endpoint, to check the credential before queuing
// anything. The stub records the query strings so the tests can assert on the
// FILTERS — which rows the sweep selects is the whole design, and it is
// invisible from the messages alone.
// ---------------------------------------------------------------------------

const ENV = {
  SUPABASE_URL: 'https://stub.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  SUPABASE_ANON_KEY: 'anon-key',
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_REFRESH_TOKEN: 'refresh-token',
}

interface Captured {
  selects: string[]
  patches: { url: string; body: any }[]
  sent: any[][]
  tokenMints: number
}

const realFetch = globalThis.fetch
let captured: Captured

/** How Google's token endpoint answers: a status code, or not at all. */
type TokenAnswer = number | 'unreachable'

function installStub(rows: any[] = [], sendFails = false, token: TokenAnswer = 200) {
  captured = { selects: [], patches: [], sent: [], tokenMints: 0 }

  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()

    if (url.includes('oauth2.googleapis.com/token')) {
      captured.tokenMints += 1
      if (token === 'unreachable') throw new TypeError('network connection lost')
      if (token !== 200) return new Response('invalid_grant', { status: token })
      return Response.json({ access_token: 'access-token', expires_in: 3600 })
    }

    if (url.includes('/rest/v1/documents')) {
      if (method === 'PATCH') {
        captured.patches.push({ url, body: JSON.parse(init!.body as string) })
        return Response.json([])
      }
      captured.selects.push(url)
      return Response.json(rows)
    }
    throw new Error(`unexpected fetch in test: ${url}`)
  }) as typeof fetch

  return {
    DOC_SYNC: {
      sendBatch: async (messages: { body: unknown }[]) => {
        if (sendFails) throw new Error('queue unavailable')
        captured.sent.push(messages.map((m) => m.body))
      },
    },
  }
}

const row = (n: number, attempts = 0) => ({
  id: `doc-${n}`,
  application_id: `app-${n}`,
  kind: 'resume',
  sync_attempts: attempts,
})

/** The scan query is the last GET; the give-up PATCH fires before it. */
const scanQuery = () => captured.selects.at(-1)!

describe('doc-sync reconcile sweep', () => {
  // The token cache is module state: a token minted in one test would otherwise
  // let the next one skip its own mint, and the refused-token tests would pass
  // on a cached success.
  beforeEach(() => {
    resetDriveTokenCache()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('re-enqueues stalled pending rows', async () => {
    const env = installStub([row(1), row(2)])
    await handleReconcile({} as any, { ...ENV, ...env } as any)

    assert.equal(captured.sent.length, 1)
    assert.deepEqual(captured.sent[0], [
      { application_id: 'app-1', kind: 'resume' },
      { application_id: 'app-2', kind: 'resume' },
    ])
  })

  it('sweeps only pending rows, never failed ones', async () => {
    const env = installStub([])
    await handleReconcile({} as any, { ...ENV, ...env } as any)

    // A failed row already carries a verdict and a reason for a human to read;
    // re-driving it every fifteen minutes would relitigate that decision.
    assert.match(scanQuery(), /sync_status=eq\.pending/)
  })

  it('skips rows with no Drive origin', async () => {
    const env = installStub([])
    await handleReconcile({} as any, { ...ENV, ...env } as any)

    // Otherwise a pasted non-Drive link loops forever on work the consumer can
    // only ack.
    assert.match(scanQuery(), /source_file_id=not\.is\.null/)
  })

  it('respects the attempt budget and the staleness cutoff', async () => {
    const env = installStub([])
    await handleReconcile({} as any, { ...ENV, ...env } as any)

    assert.match(scanQuery(), /sync_attempts=lt\.10/)
    assert.match(scanQuery(), /uploaded_at=lt\./)
  })

  it('charges each re-enqueue against the attempt budget', async () => {
    const env = installStub([row(1, 3)])
    await handleReconcile({} as any, { ...ENV, ...env } as any)

    const bump = captured.patches.find((p) => p.body.sync_attempts !== undefined)
    assert.ok(bump, 'the sweep must bump attempts or a broken row is re-sent forever')
    assert.equal(bump.body.sync_attempts, 4)
  })

  it('retires rows that have exhausted the budget', async () => {
    const env = installStub([])
    await handleReconcile({} as any, { ...ENV, ...env } as any)

    const giveUp = captured.patches.find((p) => p.body.sync_status === 'failed')
    assert.ok(giveUp, 'exhausted rows must become visible, not sit in a swept-over state')
    assert.match(giveUp.body.sync_error, /gave up/)
    assert.match(giveUp.url, /sync_attempts=gte\.10/)
  })

  it('does nothing when there is nothing stalled', async () => {
    const env = installStub([])
    await handleReconcile({} as any, { ...ENV, ...env } as any)
    assert.equal(captured.sent.length, 0)
  })

  it('chunks a large backlog into sends the queue will accept', async () => {
    const env = installStub(Array.from({ length: 250 }, (_, i) => row(i)))
    await handleReconcile({} as any, { ...ENV, ...env } as any)

    assert.deepEqual(
      captured.sent.map((c) => c.length),
      [100, 100, 50],
    )
  })

  it('charges a full backlog in a handful of requests, not one per row', async () => {
    // 500 rows across three attempt counts. One update per row was 500
    // subrequests; a free-plan cron invocation gets 50.
    const rows = Array.from({ length: 500 }, (_, i) => row(i, i % 3))
    const env = installStub(rows)
    await handleReconcile({} as any, { ...ENV, ...env } as any)

    const charges = captured.patches.filter((p) => p.body.sync_attempts !== undefined)
    assert.ok(charges.length <= 8, `${charges.length} charge requests`)
    // Every row charged exactly once, each to its own count + 1.
    const charged = new Map<string, number>()
    for (const p of charges) {
      const ids = decodeURIComponent(new URL(p.url).searchParams.get('id')!).replace(/^in\.\(|\)$/g, '').split(',')
      for (const id of ids) {
        assert.equal(charged.has(id), false, `${id} charged twice`)
        charged.set(id, p.body.sync_attempts)
      }
    }
    assert.equal(charged.size, 500)
    for (const r of rows) assert.equal(charged.get(r.id), r.sync_attempts + 1, r.id)
  })

  it('does not charge attempts for sends that never happened', async () => {
    const env = installStub([row(1)], true)
    await handleReconcile({} as any, { ...ENV, ...env } as any)

    assert.equal(captured.sent.length, 0)
    assert.equal(
      captured.patches.filter((p) => p.body.sync_attempts !== undefined).length,
      0,
    )
  })

  it('skips cleanly when the queue binding is missing', async () => {
    installStub([row(1)])
    await handleReconcile({} as any, ENV as any)
    assert.equal(captured.selects.length, 0)
  })

  it('leaves stalled rows alone while the Drive secrets are unset', async () => {
    const env = installStub([row(1), row(2)])
    await handleReconcile({} as any, { ...ENV, ...env, ...{ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', GOOGLE_REFRESH_TOKEN: '' } } as any)
    // No scan, no send, no charge: the rows keep their whole budget for when
    // the secrets arrive, instead of being re-sent to fail every 15 minutes.
    assert.equal(captured.selects.length, 0)
    assert.equal(captured.sent.length, 0)
    assert.equal(captured.patches.length, 0)
  })

  it('leaves stalled rows pending when Google refuses the token', async () => {
    // Secrets present but wrong — a revoked grant, or a refresh token from a
    // different OAuth client. They pass driveConfigured(); only asking shows it.
    const env = installStub([row(1), row(2)], false, 400)
    await handleReconcile({} as any, { ...ENV, ...env } as any)

    assert.equal(captured.tokenMints, 1)
    assert.equal(captured.sent.length, 0, 'nothing is queued to fail')
    assert.equal(
      captured.patches.filter((p) => p.body.sync_attempts !== undefined).length,
      0,
      'rows keep their budget until the credential works',
    )
  })

  it('treats an unreachable token endpoint the same way', async () => {
    const env = installStub([row(1)], false, 'unreachable')
    await handleReconcile({} as any, { ...ENV, ...env } as any)

    assert.equal(captured.sent.length, 0)
    assert.equal(
      captured.patches.filter((p) => p.body.sync_attempts !== undefined).length,
      0,
    )
  })

  it('does not ask Google for a token when nothing is stalled', async () => {
    const env = installStub([], false, 400)
    await handleReconcile({} as any, { ...ENV, ...env } as any)
    assert.equal(captured.tokenMints, 0)
  })
})
