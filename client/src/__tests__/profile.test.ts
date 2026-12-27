import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { loadProfile } from '../lib/profile.ts'

// Being signed out has to mean the server said no, never that it was briefly
// unreachable.

const realFetch = globalThis.fetch
const noWait = async () => {}
let calls = 0

/** Answer each request in turn; null is a dropped connection. The last repeats. */
function answers(...statuses: (number | null)[]) {
  calls = 0
  globalThis.fetch = (async () => {
    const status = statuses[Math.min(calls++, statuses.length - 1)]
    if (status === null) throw new TypeError('Failed to fetch')
    return Response.json(status === 200 ? { id: 'u1' } : { detail: 'no' }, { status })
  }) as typeof fetch
}

describe('loadProfile', () => {
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('rides out a brief failure', async () => {
    answers(null, 503, 200)
    assert.deepEqual(await loadProfile('tok', noWait), { user: { id: 'u1' } })
  })

  it('an outage is unreachable, not a rejection', async () => {
    for (const status of [null, 500, 503, 429]) {
      answers(status)
      assert.equal(await loadProfile('tok', noWait), 'unreachable', String(status))
      assert.equal(calls, 3)
    }
  })

  it('a refused account is rejected at once', async () => {
    for (const status of [401, 403]) {
      answers(status)
      assert.equal(await loadProfile('tok', noWait), 'rejected')
      assert.equal(calls, 1)
    }
  })

  it('waits for a new signup\'s row, and rejects only if it never appears', async () => {
    answers(404, 200)
    assert.deepEqual(await loadProfile('tok', noWait), { user: { id: 'u1' } })
    answers(404)
    assert.equal(await loadProfile('tok', noWait), 'rejected')
  })
})
