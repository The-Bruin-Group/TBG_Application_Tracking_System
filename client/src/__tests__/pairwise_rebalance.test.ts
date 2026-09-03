import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { computeRebalance, type RebalanceRow } from '../lib/pairwiseRebalance.ts'

/**
 * Pairwise reviewer-load REBALANCE contract, run against the production core
 * `computeRebalance` (client/src/lib/pairwiseRebalance.ts).
 *
 * `generatePairwiseAssignments` (client/src/api/pairwise.ts) only load-balances
 * *newly created* pairs: it seeds each member's count from their existing rows
 * and greedily assigns new pairs to the lightest queue. It never moves an
 * already-assigned pair. So a member who joins mid-cycle can carry far fewer
 * pairs than an early joiner, and nothing ever levels that out. The rebalance
 * core fixes that by redistributing OPEN rows.
 *
 * These assertions are OUTCOME INVARIANTS, not tied to a specific algorithm:
 *  1. FROZEN — submitted rows (submitted_at set) are never reassigned.
 *  2. COVERAGE PRESERVED — only reviewer_id changes; the multiset of
 *     (application_a, application_b) pairs is identical, so per-applicant
 *     coverage and graph connectivity are untouched.
 *  3. UNIQUENESS — no member holds the same pair twice (open or submitted),
 *     mirroring the DB `unique (reviewer_id, application_a_id, application_b_id)`.
 *  4. BALANCED — when uniqueness does not block it, total open load ends within
 *     ±1 across all members, including a mid-cycle newcomer that started at 0.
 *  5. BLOCKED-IS-SAFE — when uniqueness makes ±1 impossible, the pass still
 *     terminates and never violates invariants 1–3.
 */

type Row = RebalanceRow & { pool?: string }

function pairKey(a: string, b: string): string {
  return a < b ? `${a}__${b}` : `${b}__${a}`
}

/** Runs the production core and applies the returned reassignments. */
function applyRebalance(before: Row[], memberIds: string[]) {
  const { reassignments, finalOpenLoad } = computeRebalance(before, memberIds)
  const to = new Map(reassignments.map((r) => [r.id, r.to]))
  const after: Row[] = before.map((r) => (to.has(r.id) ? { ...r, reviewer_id: to.get(r.id)! } : { ...r }))
  return { after, reassignments, moved: reassignments.length, finalOpenLoad }
}

// ---- Shared invariant checks ----

function pairMultiset(rows: Row[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const r of rows) {
    const k = pairKey(r.application_a_id, r.application_b_id)
    m.set(k, (m.get(k) ?? 0) + 1)
  }
  return m
}

function assertCoveragePreserved(before: Row[], after: Row[]) {
  assert.equal(after.length, before.length, 'no rows added or dropped')
  assert.deepEqual(
    pairMultiset(after),
    pairMultiset(before),
    'the multiset of compared pairs must be identical — only reviewer_id may change',
  )
}

function assertSubmittedFrozen(before: Row[], after: Row[]) {
  const byId = new Map(after.map((r) => [r.id, r]))
  for (const b of before) {
    if (b.submitted_at === null) continue
    const a = byId.get(b.id)!
    assert.equal(a.reviewer_id, b.reviewer_id, `submitted row ${b.id} must not move`)
    assert.equal(a.submitted_at, b.submitted_at, `submitted row ${b.id} must stay submitted`)
  }
}

function assertUniqueness(rows: Row[]) {
  const seen = new Set<string>()
  for (const r of rows) {
    const k = `${r.reviewer_id}__${pairKey(r.application_a_id, r.application_b_id)}`
    assert.ok(!seen.has(k), `member ${r.reviewer_id} holds pair ${k} more than once`)
    seen.add(k)
  }
}

function openLoadByMember(rows: Row[], memberIds: string[]): Map<string, number> {
  const load = new Map<string, number>(memberIds.map((id) => [id, 0]))
  for (const r of rows) {
    if (r.submitted_at === null) load.set(r.reviewer_id, (load.get(r.reviewer_id) ?? 0) + 1)
  }
  return load
}

/** Forced-move lower bound: Q − Σ min(currentOpen[m], cap[m]) with the ±1 caps. */
function forcedMoveLowerBound(before: Row[], memberIds: string[]): number {
  const openRows = before.filter((r) => r.submitted_at === null)
  const q = openRows.length
  const k = memberIds.length
  const cur = new Map(memberIds.map((m) => [m, 0]))
  for (const r of openRows) if (cur.has(r.reviewer_id)) cur.set(r.reviewer_id, (cur.get(r.reviewer_id) ?? 0) + 1)
  const floor = Math.floor(q / k)
  const extra = q % k
  const order = [...memberIds].sort((a, b) => (cur.get(b)! - cur.get(a)!) || (a < b ? -1 : 1))
  let kept = 0
  order.forEach((m, i) => {
    const cap = i < extra ? floor + 1 : floor
    kept += Math.min(cur.get(m)!, cap)
  })
  return q - kept
}

function distinctPairs(applicantCount: number): [string, string][] {
  const ids = Array.from({ length: applicantCount }, (_, i) => `app-${String(i).padStart(2, '0')}`)
  const pairs: [string, string][] = []
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) pairs.push([ids[i], ids[j]])
  }
  return pairs
}

let rowSeq = 0
function openRow(reviewer: string, a: string, b: string, pool?: string): Row {
  return { id: `row-${rowSeq++}`, reviewer_id: reviewer, application_a_id: a, application_b_id: b, submitted_at: null, pool }
}
function submittedRow(reviewer: string, a: string, b: string): Row {
  return { id: `row-${rowSeq++}`, reviewer_id: reviewer, application_a_id: a, application_b_id: b, submitted_at: '2026-09-01T00:00:00Z' }
}

describe('Pairwise reviewer-load redistribution (mid-cycle fairness)', () => {
  describe('Suite 1: Baseline — the gap a newcomer inherits', () => {
    it('demonstrates the pre-rebalance imbalance: veterans heavy, newcomer at 0', () => {
      const members = ['vet-A', 'vet-B', 'vet-C', 'new-D']
      const pairs = distinctPairs(8)
      let p = 0
      const rows: Row[] = []
      for (const vet of ['vet-A', 'vet-B', 'vet-C']) {
        for (let k = 0; k < 6; k++) rows.push(openRow(vet, ...pairs[p++]))
      }
      const load = openLoadByMember(rows, members)
      assert.equal(load.get('new-D'), 0, 'newcomer starts with no work')
      assert.equal(load.get('vet-A'), 6)
      const values = members.map((m) => load.get(m)!)
      assert.equal(Math.max(...values) - Math.min(...values), 6, 'baseline spread is wide')
    })
  })

  describe('Suite 2: Rebalance levels open load within ±1', () => {
    it('redistributes open pairs so every member — newcomer included — is within ±1', () => {
      const members = ['vet-A', 'vet-B', 'vet-C', 'new-D']
      const pairs = distinctPairs(8)
      let p = 0
      const before: Row[] = []
      for (const vet of ['vet-A', 'vet-B', 'vet-C']) {
        for (let k = 0; k < 6; k++) before.push(openRow(vet, ...pairs[p++]))
      }
      // Two SUBMITTED rows on vet-A: frozen work that must not move or count.
      before.push(submittedRow('vet-A', ...pairs[p++]))
      before.push(submittedRow('vet-A', ...pairs[p++]))

      const { after } = applyRebalance(before, members)

      assertCoveragePreserved(before, after)
      assertSubmittedFrozen(before, after)
      assertUniqueness(after)

      const load = openLoadByMember(after, members)
      const values = members.map((m) => load.get(m)!)
      assert.ok(
        Math.max(...values) - Math.min(...values) <= 1,
        `open load must be within ±1, got ${JSON.stringify(values)}`,
      )
      assert.equal(values.reduce((s, v) => s + v, 0), 18, 'total open work is conserved')
      assert.ok((load.get('new-D') ?? 0) >= 4, 'newcomer receives a fair share')
      const vetASubmitted = after.filter((r) => r.reviewer_id === 'vet-A' && r.submitted_at !== null)
      assert.equal(vetASubmitted.length, 2, 'vet-A keeps its completed judgments')
    })

    it('conserves total open work regardless of how lopsided the start is', () => {
      const members = ['m0', 'm1', 'm2', 'm3', 'm4']
      const pairs = distinctPairs(12)
      let p = 0
      const before: Row[] = []
      for (let k = 0; k < 20; k++) before.push(openRow('m0', ...pairs[p++]))

      const { after } = applyRebalance(before, members)

      assertCoveragePreserved(before, after)
      assertUniqueness(after)
      const values = members.map((m) => openLoadByMember(after, members).get(m)!)
      assert.equal(values.reduce((s, v) => s + v, 0), 20)
      assert.ok(
        Math.max(...values) - Math.min(...values) <= 1,
        `expected ±1 balance, got ${JSON.stringify(values)}`,
      )
    })
  })

  describe('Suite 3: Uniqueness constraint is respected while balancing', () => {
    it('never assigns a member a pair they already hold (open or submitted)', () => {
      const members = ['a', 'b', 'c']
      const pairs = distinctPairs(4)
      const before: Row[] = [
        openRow('a', ...pairs[0]),
        openRow('a', ...pairs[1]),
        openRow('a', ...pairs[2]),
        openRow('a', ...pairs[3]),
        submittedRow('b', ...pairs[0]), // b owns pairs[0] — must never receive it again
      ]

      const { after } = applyRebalance(before, members)

      assertCoveragePreserved(before, after)
      assertSubmittedFrozen(before, after)
      assertUniqueness(after)
      const key0 = pairKey(...pairs[0])
      const bPair0 = after.filter(
        (r) => r.reviewer_id === 'b' && pairKey(r.application_a_id, r.application_b_id) === key0,
      )
      assert.equal(bPair0.length, 1, 'b keeps its single (submitted) copy of pairs[0], no duplicate')
    })

    it('splits multi-coverage of the same pair across distinct members', () => {
      // Target coverage means the SAME pair has several open rows (different
      // reviewers). Rebalancing must never funnel two of them onto one member.
      const members = ['a', 'b', 'c', 'd']
      const [x, y] = distinctPairs(2)[0] // one pair
      const other = distinctPairs(6)
      const before: Row[] = [
        // three open copies of the same pair, all on 'a'
        openRow('a', x, y),
        openRow('a', x, y),
        openRow('a', x, y),
      ]
      // pad 'a' with distinct rows so it is clearly the donor
      for (let i = 0; i < 3; i++) before.push(openRow('a', ...other[i]))

      const { after } = applyRebalance(before, members)
      assertCoveragePreserved(before, after)
      assertUniqueness(after)
      // Each member holds at most one copy of pair (x,y).
      const key = pairKey(x, y)
      const holders = new Map<string, number>()
      for (const r of after) {
        if (pairKey(r.application_a_id, r.application_b_id) === key) {
          holders.set(r.reviewer_id, (holders.get(r.reviewer_id) ?? 0) + 1)
        }
      }
      for (const [m, n] of holders) assert.ok(n <= 1, `member ${m} holds pair (x,y) ${n} times`)
    })
  })

  describe('Suite 4: Blocked-is-safe — uniqueness can make ±1 impossible', () => {
    it('terminates without violating invariants when no legal move improves balance', () => {
      const members = ['a', 'b']
      const pairs = distinctPairs(3) // exactly 3 possible pairs: 01, 02, 12
      const before: Row[] = [
        openRow('a', ...pairs[0]),
        openRow('a', ...pairs[1]),
        openRow('a', ...pairs[2]),
        submittedRow('b', ...pairs[0]),
        submittedRow('b', ...pairs[1]),
        submittedRow('b', ...pairs[2]),
      ]

      const { after } = applyRebalance(before, members)

      assertCoveragePreserved(before, after)
      assertSubmittedFrozen(before, after)
      assertUniqueness(after)
      const load = openLoadByMember(after, members)
      assert.equal(load.get('a'), 3, 'a keeps its open work — nowhere legal to send it')
      assert.equal(load.get('b'), 0)
    })
  })

  describe('Suite 5: Minimum-move optimality', () => {
    it('moves exactly the forced lower bound when placement is unobstructed', () => {
      const members = ['big', 'a', 'b', 'c']
      const pairs = distinctPairs(8)
      const before: Row[] = []
      for (let k = 0; k < 10; k++) before.push(openRow('big', ...pairs[k]))

      const { after, moved } = applyRebalance(before, members)
      assertCoveragePreserved(before, after)
      assertUniqueness(after)

      const expected = forcedMoveLowerBound(before, members)
      assert.equal(moved, expected, `should move exactly the minimum (${expected})`)

      const values = members.map((m) => openLoadByMember(after, members).get(m)!)
      assert.ok(Math.max(...values) - Math.min(...values) <= 1, `balanced ±1, got ${JSON.stringify(values)}`)
    })
  })

  describe('Suite 6: Total-load scope across pools', () => {
    it('balances by TOTAL open load, so a member may end up holding both pools', () => {
      const members = ['x', 'w', 'n'] // n = mid-cycle newcomer
      const fresh = distinctPairs(6) // freshman-pool pairs
      const soph = Array.from({ length: 6 }, (_, i) => [`s-${i}a`, `s-${i}b`] as [string, string]) // sophomore-pool pairs
      const before: Row[] = []
      for (let k = 0; k < 4; k++) before.push(openRow('x', ...fresh[k], 'freshman'))
      for (let k = 0; k < 4; k++) before.push(openRow('w', ...soph[k], 'sophomore_plus'))
      // n starts empty.

      const { after } = applyRebalance(before, members)
      assertCoveragePreserved(before, after)
      assertUniqueness(after)

      const load = openLoadByMember(after, members)
      const values = members.map((m) => load.get(m)!)
      assert.ok(Math.max(...values) - Math.min(...values) <= 1, `total-load balance ±1, got ${JSON.stringify(values)}`)

      // The newcomer absorbs surplus from BOTH donors → holds a freshman AND a
      // sophomore_plus row. (Pool never partitions the balancing.)
      const nPools = new Set(after.filter((r) => r.reviewer_id === 'n').map((r) => r.pool))
      assert.ok(nPools.has('freshman'), 'newcomer received a freshman-pool row')
      assert.ok(nPools.has('sophomore_plus'), 'newcomer received a sophomore_plus-pool row')
    })
  })
})
