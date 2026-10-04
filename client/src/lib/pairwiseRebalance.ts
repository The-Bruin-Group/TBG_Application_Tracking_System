/**
 * Reviewer-load rebalance core for pairwise comparisons.
 *
 * Pure logic (no I/O, no Supabase) so it is unit-testable in isolation and the
 * server/client wrappers can call it without pulling in a DB client.
 *
 * PROBLEM. `generatePairwiseAssignments` only balances *new* pairs; it never
 * moves an existing one. A member who joins mid-cycle therefore carries less
 * work than an early joiner, and nothing levels it out.
 *
 * WHAT GETS EQUALIZED: TOTAL comparisons (submitted + open), not the open queue.
 * Levelling the open queue alone gives a member who has already judged 40 the
 * same remaining work as a member who has judged 0 — the first ends the cycle
 * having done 40 more. Balancing on the total instead means a member who is far
 * ahead is handed NO further comparisons until the rest catch up to them.
 * Submitted rows are frozen, so each member's submitted count is a FLOOR on
 * their final total; a member already past the fair share cannot be brought
 * down, only excluded from receiving more.
 *
 * Invariants, unchanged:
 *   - FROZEN: never touching a submitted row,
 *   - COVERAGE PRESERVED: only permuting reviewer_id (the pair multiset is
 *     unchanged, so per-applicant coverage and graph connectivity are intact),
 *   - UNIQUENESS: never letting a member hold the same pair twice (mirrors the
 *     DB `unique (reviewer_id, application_a_id, application_b_id)`).
 *
 * ALGORITHM (min-cost b-matching, specialized to 0/1 move cost).
 * A row that stays with its reviewer is always legal and costs 0; a move costs
 * 1. So minimizing moves splits into two exact steps:
 *
 *   Step 1 — water-fill to a target TOTAL level. With Q open rows to place and
 *   submitted counts S_m, find the smallest level L with
 *   Σ_m max(0, L − S_m) ≥ Q: that is the lowest ceiling the open rows can be
 *   poured up to. Every member is allocated up to L−1 − S_m, and the leftover
 *   R = Q − Σ max(0, (L−1) − S_m) units go one each to members who can still
 *   rise to L. Final totals are therefore L−1 or L for everyone except members
 *   already above L, who are LOCKED at their submitted count and get an open
 *   cap of 0. (A flat ⌊Q/k⌋ split is the special case where nobody has
 *   submitted anything.) The leftover units are handed out preferring members
 *   whose current open count already exceeds their base cap, since only those
 *   turn a bonus slot into a retained row — that keeps the move count minimal.
 *   Members over their cap are donors; under are recipients.
 *
 *   Step 2 — place every donor's surplus into recipient slots via max-flow.
 *   Because target coverage means the SAME pair legitimately has several open
 *   rows (different reviewers), two surplus rows can share a pair — so the
 *   placement must also forbid giving one member two rows of the same pair. The
 *   flow enforces all three limits at once: one placement per row, ≤ residual
 *   per member, and ≤ 1 of any given pair per member. Max-flow places as many
 *   surplus rows as possible; if uniqueness blocks a full placement (dense/small
 *   pools) the leftover rows simply stay put — best-effort and still safe.
 */

export interface RebalanceRow {
  id: string
  reviewer_id: string
  application_a_id: string
  application_b_id: string
  submitted_at: string | null
}

export interface Reassignment {
  id: string
  from: string
  to: string
}

export interface RebalanceResult {
  reassignments: Reassignment[]
  /** Open-row count per member after the reassignments are applied. */
  finalOpenLoad: Map<string, number>
  /**
   * TOTAL (submitted + open) count per member after the reassignments — the
   * quantity being equalized. Members whose submitted count already exceeds the
   * level sit above it and receive nothing.
   */
  finalTotalLoad: Map<string, number>
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}__${b}` : `${b}__${a}`
}

// ---- Minimal Dinic max-flow over integer capacities ----

interface FlowEdge {
  to: number
  cap: number
  rev: number // index of the paired edge in graph[to]
}

class MaxFlow {
  private graph: FlowEdge[][]

  constructor(nodeCount: number) {
    this.graph = Array.from({ length: nodeCount }, () => [])
  }

  addEdge(from: number, to: number, cap: number): void {
    this.graph[from].push({ to, cap, rev: this.graph[to].length })
    this.graph[to].push({ to: from, cap: 0, rev: this.graph[from].length - 1 })
  }

  private bfs(source: number, sink: number, level: Int32Array): boolean {
    level.fill(-1)
    level[source] = 0
    const queue = [source]
    let head = 0
    while (head < queue.length) {
      const u = queue[head++]
      for (const e of this.graph[u]) {
        if (e.cap > 0 && level[e.to] < 0) {
          level[e.to] = level[u] + 1
          queue.push(e.to)
        }
      }
    }
    return level[sink] >= 0
  }

  private dfs(u: number, sink: number, pushed: number, level: Int32Array, iter: Int32Array): number {
    if (u === sink) return pushed
    for (; iter[u] < this.graph[u].length; iter[u]++) {
      const e = this.graph[u][iter[u]]
      if (e.cap > 0 && level[u] + 1 === level[e.to]) {
        const d = this.dfs(e.to, sink, Math.min(pushed, e.cap), level, iter)
        if (d > 0) {
          e.cap -= d
          this.graph[e.to][e.rev].cap += d
          return d
        }
      }
    }
    return 0
  }

  maxflow(source: number, sink: number): number {
    const n = this.graph.length
    const level = new Int32Array(n)
    let flow = 0
    while (this.bfs(source, sink, level)) {
      const iter = new Int32Array(n)
      let f: number
      while ((f = this.dfs(source, sink, Infinity, level, iter)) > 0) flow += f
    }
    return flow
  }

  /** Forward edges out of `node` that carry flow (used to recover the matching). */
  usedEdges(node: number): FlowEdge[] {
    // A forward edge whose paired reverse edge has positive cap carried flow.
    return this.graph[node].filter((e) => this.graph[e.to][e.rev].cap > 0 && e.to !== node)
  }
}

/**
 * Computes the minimum-move reassignment that levels each member's TOTAL
 * comparison count (submitted + open) as evenly as frozen submitted work allows:
 * every member ends on one of two adjacent totals, except members whose already
 * submitted count sits above that level, who receive nothing further.
 *
 * Inputs are read-only; the caller applies `reassignments` (updates reviewer_id
 * on those rows) and may show `finalOpenLoad` / `finalTotalLoad`.
 */
export function computeRebalance(
  rows: RebalanceRow[],
  memberIds: string[],
): RebalanceResult {
  const memberSet = new Set(memberIds)
  const openRows = rows.filter((r) => r.submitted_at === null)
  const Q = openRows.length
  const k = memberIds.length

  const currentOpen = new Map<string, number>(memberIds.map((m) => [m, 0]))
  for (const r of openRows) {
    if (memberSet.has(r.reviewer_id)) {
      currentOpen.set(r.reviewer_id, (currentOpen.get(r.reviewer_id) ?? 0) + 1)
    }
  }

  // Submitted work is frozen, so this is a floor on each member's final total
  // and the reason the split is a water-fill rather than a flat ⌊Q/k⌋.
  const submitted = new Map<string, number>(memberIds.map((m) => [m, 0]))
  for (const r of rows) {
    if (r.submitted_at !== null && memberSet.has(r.reviewer_id)) {
      submitted.set(r.reviewer_id, (submitted.get(r.reviewer_id) ?? 0) + 1)
    }
  }

  const totalsFrom = (open: Map<string, number>): Map<string, number> =>
    new Map(memberIds.map((m) => [m, (submitted.get(m) ?? 0) + (open.get(m) ?? 0)]))

  const empty = (): RebalanceResult => ({
    reassignments: [],
    finalOpenLoad: new Map(currentOpen),
    finalTotalLoad: totalsFrom(currentOpen),
  })
  if (k === 0 || Q === 0) return empty()

  // Pairs each member already holds (open OR submitted) — the uniqueness edge.
  const held = new Map<string, Set<string>>(memberIds.map((m) => [m, new Set()]))
  for (const r of rows) {
    if (memberSet.has(r.reviewer_id)) {
      held.get(r.reviewer_id)!.add(pairKey(r.application_a_id, r.application_b_id))
    }
  }

  // Step 1: water-fill the Q open rows up to a target TOTAL level.
  //
  // f(L) = Σ max(0, L − submitted) is how many open rows fit if nobody's total
  // may exceed L. It is non-decreasing, so the smallest feasible ceiling is the
  // first L with f(L) >= Q; pouring to L−1 leaves R rows over, and those R go
  // one each to members who can still rise to L. Members already above L−1 are
  // locked at their submitted count: cap 0, they receive nothing.
  const fits = (level: number): number =>
    memberIds.reduce((sum, m) => sum + Math.max(0, level - (submitted.get(m) ?? 0)), 0)

  let level = Math.min(...memberIds.map((m) => submitted.get(m) ?? 0))
  while (fits(level) < Q) level += 1

  const base = level - 1
  const cap = new Map<string, number>(
    memberIds.map((m) => [m, Math.max(0, base - (submitted.get(m) ?? 0))]),
  )
  let leftover = Q - fits(base)

  // Hand the leftover units to members who can still take one (submitted <= base),
  // preferring those whose current open count already exceeds their base cap:
  // only for those does a bonus slot retain a row that would otherwise move, so
  // this keeps the move count at the forced minimum. Deterministic tie-break by id.
  const bonusOrder = memberIds
    .filter((m) => (submitted.get(m) ?? 0) <= base)
    .sort((a, b) => {
      const surplusA = (currentOpen.get(a) ?? 0) - (cap.get(a) ?? 0)
      const surplusB = (currentOpen.get(b) ?? 0) - (cap.get(b) ?? 0)
      if (surplusA !== surplusB) return surplusB - surplusA
      return a < b ? -1 : a > b ? 1 : 0
    })
  for (const m of bonusOrder) {
    if (leftover <= 0) break
    cap.set(m, (cap.get(m) ?? 0) + 1)
    leftover -= 1
  }

  // Recipients get residual slots; donors shed their surplus rows. Orphan rows
  // (reviewer no longer a member) are all surplus.
  const residual = new Map<string, number>()
  for (const m of memberIds) {
    const slack = (cap.get(m) ?? 0) - (currentOpen.get(m) ?? 0)
    if (slack > 0) residual.set(m, slack)
  }

  const openByReviewer = new Map<string, RebalanceRow[]>()
  for (const row of openRows) {
    const list = openByReviewer.get(row.reviewer_id) ?? []
    list.push(row)
    openByReviewer.set(row.reviewer_id, list)
  }

  const surplus: RebalanceRow[] = []
  for (const [reviewer, list] of openByReviewer) {
    if (!memberSet.has(reviewer)) {
      surplus.push(...list) // orphan: everything moves
      continue
    }
    const over = (currentOpen.get(reviewer) ?? 0) - (cap.get(reviewer) ?? 0)
    if (over > 0) {
      const sorted = [...list].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      surplus.push(...sorted.slice(0, over))
    }
  }

  if (surplus.length === 0 || residual.size === 0) return empty()

  // Step 2: max-flow placement.
  //   source -> row (cap 1)
  //   row -> (member,pair) (cap 1) for each recipient not already holding the pair
  //   (member,pair) -> member (cap 1)   [≤1 of a pair per member]
  //   member -> sink (cap residual)     [≤ residual per member]
  const recipients = [...residual.keys()]
  const source = 0
  const rowBase = 1
  const memberBase = rowBase + surplus.length
  const memberNode = new Map<string, number>()
  recipients.forEach((m, i) => memberNode.set(m, memberBase + i))
  const pmBase = memberBase + recipients.length
  const pmNode = new Map<string, number>() // key `${member}::${pairKey}` -> node id
  let pmCount = 0
  const pmNodeId = (member: string, key: string): number => {
    const k2 = `${member}::${key}`
    let id = pmNode.get(k2)
    if (id === undefined) {
      id = pmBase + pmCount++
      pmNode.set(k2, id)
    }
    return id
  }

  // First pass: discover (member,pair) nodes so we can size the graph.
  interface Cand {
    rowIdx: number
    key: string
    members: string[]
  }
  const cands: Cand[] = surplus.map((row, idx) => {
    const key = pairKey(row.application_a_id, row.application_b_id)
    const eligible = recipients.filter((m) => !held.get(m)!.has(key))
    // Reserve node ids now so the graph is sized correctly.
    for (const m of eligible) pmNodeId(m, key)
    return { rowIdx: idx, key, members: eligible }
  })

  const sink = pmBase + pmCount
  const flow = new MaxFlow(sink + 1)
  for (let i = 0; i < surplus.length; i++) flow.addEdge(source, rowBase + i, 1)
  for (const m of recipients) flow.addEdge(memberNode.get(m)!, sink, residual.get(m)!)
  const pmToMemberAdded = new Set<number>()
  for (const c of cands) {
    for (const m of c.members) {
      const pm = pmNodeId(m, c.key)
      flow.addEdge(rowBase + c.rowIdx, pm, 1)
      if (!pmToMemberAdded.has(pm)) {
        flow.addEdge(pm, memberNode.get(m)!, 1)
        pmToMemberAdded.add(pm)
      }
    }
  }

  flow.maxflow(source, sink)

  // Recover: each row node with a used forward edge is placed on that pair-member
  // node's member. Map (member,pair) node id back to its member.
  const pmIdToMember = new Map<number, string>()
  for (const [k2, id] of pmNode) pmIdToMember.set(id, k2.slice(0, k2.indexOf('::')))

  const reassignments: Reassignment[] = []
  const finalOpenLoad = new Map(currentOpen)
  for (let i = 0; i < surplus.length; i++) {
    const used = flow.usedEdges(rowBase + i).find((e) => pmIdToMember.has(e.to))
    if (!used) continue // unplaced (uniqueness-blocked) — stays put
    const to = pmIdToMember.get(used.to)!
    const from = surplus[i].reviewer_id
    if (to === from) continue
    reassignments.push({ id: surplus[i].id, from, to })
    if (finalOpenLoad.has(from)) finalOpenLoad.set(from, (finalOpenLoad.get(from) ?? 0) - 1)
    finalOpenLoad.set(to, (finalOpenLoad.get(to) ?? 0) + 1)
  }

  return { reassignments, finalOpenLoad, finalTotalLoad: totalsFrom(finalOpenLoad) }
}
