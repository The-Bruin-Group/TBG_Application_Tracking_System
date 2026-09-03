/**
 * Reviewer-load rebalance core for pairwise comparisons.
 *
 * Pure logic (no I/O, no Supabase) so it is unit-testable in isolation and the
 * server/client wrappers can call it without pulling in a DB client.
 *
 * PROBLEM. `generatePairwiseAssignments` only balances *new* pairs; it never
 * moves an existing one. A member who joins mid-cycle therefore carries less
 * open work than an early joiner, and nothing levels it out. This module
 * redistributes OPEN (unsubmitted) comparisons to equalize each member's total
 * open load across the whole cycle, while:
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
 *   Step 1 — pick ±1 target loads that minimize forced moves. With Q open rows
 *   and k members, floor = ⌊Q/k⌋ and r = Q mod k. Give the r members with the
 *   highest current open count a cap of floor+1, the rest floor. This maximizes
 *   retained rows, i.e. minimizes the surplus that must move. Members over their
 *   cap are donors; under are recipients.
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
 * Computes the minimum-move reassignment that levels total open load to ±1.
 * Inputs are read-only; the caller applies `reassignments` (updates reviewer_id
 * on those rows) and may show `finalOpenLoad`.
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

  const empty = (): RebalanceResult => ({ reassignments: [], finalOpenLoad: new Map(currentOpen) })
  if (k === 0 || Q === 0) return empty()

  // Pairs each member already holds (open OR submitted) — the uniqueness edge.
  const held = new Map<string, Set<string>>(memberIds.map((m) => [m, new Set()]))
  for (const r of rows) {
    if (memberSet.has(r.reviewer_id)) {
      held.get(r.reviewer_id)!.add(pairKey(r.application_a_id, r.application_b_id))
    }
  }

  // Step 1: ±1 caps that minimize forced moves — give floor+1 to the members
  // with the most current open work. Deterministic tie-break by id.
  const floor = Math.floor(Q / k)
  const extra = Q % k
  const byLoadDesc = [...memberIds].sort((a, b) => {
    const d = (currentOpen.get(b) ?? 0) - (currentOpen.get(a) ?? 0)
    return d !== 0 ? d : a < b ? -1 : a > b ? 1 : 0
  })
  const cap = new Map<string, number>()
  byLoadDesc.forEach((m, i) => cap.set(m, i < extra ? floor + 1 : floor))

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

  return { reassignments, finalOpenLoad }
}
