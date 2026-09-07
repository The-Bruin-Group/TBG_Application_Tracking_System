/**
 * Bucketing the grading queue into the real PNM groups it belongs to.
 *
 * Groups are drawn on the server at an admin-chosen size (2–12), so the client
 * must read membership rather than infer it. An earlier version sliced the queue
 * into fixed chunks of five and called those "groups", which mislabelled every
 * group whose real size was not five and split a single selected group in two.
 */

/** The shape of a real group, as returned by `listPnmGroups`. */
export interface GroupMembership {
  id: string
  label: string
  members: { application_id: string }[]
}

/** Anything queue-row-shaped: the grading screen's rows, or a test stub. */
export interface HasAppId {
  app: { id: string }
}

export interface QueueGroupOf<T> {
  id: string
  label: string
  rows: T[]
}

/**
 * Group the queue by real membership, keeping only groups that contribute at
 * least one row. Returns null when there is nothing to group by, which is the
 * caller's signal to list the queue flat.
 */
export function buildQueueGroups<T extends HasAppId>(
  groups: GroupMembership[] | null | undefined,
  rows: T[],
): QueueGroupOf<T>[] | null {
  if (!groups || groups.length === 0) return null

  const rowByApp = new Map(rows.map((row) => [row.app.id, row]))
  const out: QueueGroupOf<T>[] = []

  for (const group of groups) {
    const groupRows = group.members
      .map((m) => rowByApp.get(m.application_id))
      .filter((row): row is T => row !== undefined)
    if (groupRows.length > 0) out.push({ id: group.id, label: group.label, rows: groupRows })
  }

  return out.length > 0 ? out : null
}

/**
 * Order the queue so each group is contiguous — that is what keeps prev/next
 * inside the group being reviewed. Rows in no group (added after the draw)
 * trail at the end rather than being dropped.
 */
export function orderQueueByGroups<T extends HasAppId>(
  groups: QueueGroupOf<T>[] | null,
  rows: T[],
): T[] {
  if (!groups) return rows
  const seen = new Set(groups.flatMap((g) => g.rows.map((r) => r.app.id)))
  return [...groups.flatMap((g) => g.rows), ...rows.filter((row) => !seen.has(row.app.id))]
}

/** The slice of the ordered queue that prev/next may move within. */
export function groupWindow<T extends HasAppId>(
  groups: QueueGroupOf<T>[] | null,
  orderedRows: T[],
  selectedAppId: string,
): { index: number; start: number; end: number; group: QueueGroupOf<T> | null } {
  if (!groups) return { index: -1, start: 0, end: orderedRows.length, group: null }

  const index = groups.findIndex((g) => g.rows.some((r) => r.app.id === selectedAppId))
  if (index < 0) return { index: -1, start: 0, end: orderedRows.length, group: null }

  const group = groups[index]
  const start = orderedRows.findIndex((r) => r.app.id === group.rows[0].app.id)
  return { index, start, end: start + group.rows.length, group }
}
