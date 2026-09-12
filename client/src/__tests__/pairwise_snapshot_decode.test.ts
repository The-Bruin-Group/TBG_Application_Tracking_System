import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { getAssignedComparisonCounts, getPoolComparisonCount } from '../api/pairwise'

// The admin pairwise snapshot arrives as {columns, rows} per table. The client
// must rebuild objects by the column NAMES it was sent, so a reordered or added
// column on the server can't silently shift every field.

const realFetch = globalThis.fetch
let requests = 0

function serve(body: unknown) {
  requests = 0
  globalThis.fetch = (async () => {
    requests += 1
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

describe('pairwise snapshot decoding', () => {
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('rebuilds rows by column name, whatever order the columns come in', async () => {
    serve({
      comparisons: {
        // Deliberately not the server's order.
        columns: ['application_b_id', 'pool', 'id', 'application_a_id', 'reviewer_id', 'submitted_at'],
        rows: [
          ['b', 'freshman', 'c1', 'a', 'r1', null],
          ['c', 'freshman', 'c2', 'a', 'r2', '2026-09-10T00:00:00Z'],
          ['z', 'sophomore_plus', 'c3', 'y', 'r1', null],
        ],
      },
      applications: { columns: ['id'], rows: [] },
      reviewers: { columns: ['id'], rows: [] },
    })

    const counts = await getAssignedComparisonCounts('cycle-decode-1', 'freshman')
    assert.deepEqual(Object.fromEntries(counts), { a: 2, b: 1, c: 1 })
    assert.equal(await getPoolComparisonCount('cycle-decode-1', 'all'), 3)
    assert.equal(await getPoolComparisonCount('cycle-decode-1', 'sophomore_plus'), 1)
    // Three questions of one snapshot within its 5 s window: one download.
    assert.equal(requests, 1)
  })
})
