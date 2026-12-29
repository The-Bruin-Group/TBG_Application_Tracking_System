/**
 * Bucketing the grading queue into the real PNM groups it belongs to.
 *
 * Groups are drawn on the server at an admin-chosen size (2–12), so the client
 * must read membership rather than infer it. An earlier version sliced the queue
 * into fixed chunks of five and called those "groups", which mislabelled every
 * group whose real size was not five and split a single selected group in two.
 */

import { isUpcomingGroup, type CheckInTimes } from './makeups'

/** The shape of a real group, as returned by `listPnmGroups`. */
export interface GroupMembership {
  id: string
  label: string
  members: { application_id: string; status?: string; is_you?: boolean }[]
}

/** A group plus who is hosting it — enough to say where the reviewer sits. */
export interface HostedGroup extends GroupMembership {
  hosts: { member_id: string }[]
  is_makeup?: boolean
  scheduled_at?: string | null
  session_id?: string | null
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

/** One group's standing for the signed-in reviewer, as the group picker shows it. */
export interface GroupProgress {
  id: string
  label: string
  /** Gradeable members: the server drops withdrawn and rejected from the queue. */
  total: number
  /** Members this reviewer has submitted a complete grade for. */
  done: number
  /** Whether this reviewer is a host of the group (claimed it). */
  hosting: boolean
  /** Its session or make-up hasn't met, so there is nobody to grade in it yet. */
  upcoming: boolean
  /** When its session starts, where the round has them. */
  starts_at: string | null
}

const GRADEABLE = (status?: string) => status !== 'withdrawn' && status !== 'rejected'

/**
 * Every group in the round with this reviewer's progress through it. Computed
 * from the full group list rather than the loaded queue, which only ever holds
 * the one selected group.
 */
export function groupProgress(
  groups: HostedGroup[] | null | undefined,
  isDone: (applicationId: string) => boolean,
  userId: string,
  /** Null while attendance loads, when no session or make-up counts as having met. */
  checkIns: CheckInTimes | null,
): GroupProgress[] {
  return (groups ?? []).map((group) => {
    const members = group.members.filter((m) => GRADEABLE(m.status) && !m.is_you)
    return {
      id: group.id,
      label: group.label,
      total: members.length,
      done: members.filter((m) => isDone(m.application_id)).length,
      hosting: group.hosts.some((h) => h.member_id === userId),
      upcoming: isUpcomingGroup(group, checkIns ?? new Map(), groups ?? []),
      starts_at: group.session_id ? group.scheduled_at ?? null : null,
    }
  })
}

/**
 * Where "Next group" goes once the reviewer has finished the group they are on.
 *
 * Graders pick the group they start at and work forward from there, so this
 * walks the draw order from the group after the current one, wrapping past the
 * end, and stops at the first group with someone left to grade. A group that
 * hasn't met is passed over: going there would claim it. Returns null
 * when every group is finished (or empty) — there is nowhere useful to go.
 *
 * A current group that is missing from the list (null, or redrawn away) has no
 * position to walk forward from, so the walk starts at the top.
 */
export function pickNextGroup(
  groups: GroupProgress[],
  currentGroupId: string | null,
): string | null {
  const current = groups.findIndex((g) => g.id === currentGroupId)
  // current === -1 makes the first candidate index 0: start from the top.
  for (let step = 1; step <= groups.length; step++) {
    const group = groups[(current + step) % groups.length]
    if (group.id !== currentGroupId && !group.upcoming && group.done < group.total) return group.id
  }
  return null
}

/** How long before its session a group counts as the one to open. */
const OPENS_EARLY_MS = 60 * 60_000

/**
 * The group to open for someone arriving to grade: the one they host. With one
 * at each session, that is the latest to have started (or be about to), or
 * before any has, the first.
 */
export function hostedGroupToOpen(groups: GroupProgress[], now: number): string | null {
  const hosted = groups.filter((g) => g.hosting)
  const started = hosted.filter((g) => !g.starts_at || Date.parse(g.starts_at) - OPENS_EARLY_MS <= now)
  return (started.at(-1) ?? hosted[0])?.id ?? null
}

/** Where one candidate's card stands, as far as submitting the group goes. */
export interface CardSubmitState {
  id: string
  /** Every category is scored. */
  ready: boolean
  /** Already submitted (and still fully scored). */
  submitted: boolean
  /** A note is over the length limit, so the server would refuse it. */
  tooLong: boolean
  /**
   * Attendance has loaded and this candidate isn't checked in. Absent candidates
   * don't hold the group up; one scored anyway (check-in lags the door) is still
   * submitted with it. False while attendance is loading, so nothing loosens early.
   */
  absent: boolean
}

/**
 * A group is submitted whole: nobody in it can be submitted until everyone
 * still unsubmitted has a score (and every note is within the limit). Graders
 * sit with the whole group at once, so a lone early submit is almost always a
 * grade given before the others were weighed against it.
 *
 * `toSubmit` is everyone still unsubmitted once the group qualifies, and empty
 * until then; `unscored` and `tooLong` say what is holding it up.
 */
export function groupSubmission(cards: CardSubmitState[]): {
  canSubmit: boolean
  toSubmit: string[]
  unscored: number
  tooLong: number
} {
  const pending = cards.filter((c) => !c.submitted)
  const unscored = pending.filter((c) => !c.ready && !c.absent).length
  const tooLong = pending.filter((c) => c.ready && c.tooLong).length
  const toSubmit = pending.filter((c) => c.ready)
  const canSubmit = toSubmit.length > 0 && tooLong === 0 && unscored === 0
  return { canSubmit, toSubmit: canSubmit ? toSubmit.map((c) => c.id) : [], unscored, tooLong }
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
