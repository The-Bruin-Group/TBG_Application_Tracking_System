import type { Stage } from '../types'

/**
 * Rounds that offer make-up groups (#175). The database supports Group Showcase
 * too; the Worker's CreateMakeupGroupSchema has to be widened along with this.
 */
export const MAKEUP_STAGES: readonly Stage[] = ['coffee_chat']

/** When each checked-in applicant arrived, by application id. */
export type CheckInTimes = ReadonlyMap<string, string>

export function checkInTimes(attendance: { application_id: string; checked_in_at: string }[]): CheckInTimes {
  return new Map(attendance.map((a) => [a.application_id, a.checked_in_at]))
}

/** How long before a make-up's time a check-in counts as arriving for it. */
const EARLY_ARRIVAL_MS = 60 * 60_000

export interface MeetingGroup {
  is_makeup?: boolean
  scheduled_at?: string | null
  session_id?: string | null
  members: { application_id: string }[]
}

/**
 * A group that hasn't met yet. Its people are waiting for it rather than missing,
 * so the no-show sweep, the attendance badges and the grading screen's "Next
 * group" leave it alone. `groups` is every group in the round.
 *
 * Same rule as clear_not_checked_in_pnm_members_core. A session's groups have met
 * once it has started and someone in any of them has checked in. A make-up with
 * no session has met once someone in it checks in around its time: attendance is
 * per round, so having come to the regular one doesn't count. With no time set
 * there is no telling, so it stays upcoming. A regular group with no session, in
 * a round where others have one, has met once anyone in it checks in.
 */
export function isUpcomingGroup(group: MeetingGroup, checkIns: CheckInTimes, groups: MeetingGroup[]): boolean {
  if (group.session_id) {
    const met = groups.some(
      (g) => g.session_id === group.session_id && g.members.some((m) => checkIns.has(m.application_id)),
    )
    return !met || Date.parse(group.scheduled_at!) > Date.now()
  }
  if (!group.is_makeup) {
    const inSessions = groups.some((g) => g.session_id && !g.is_makeup)
    return inSessions && !group.members.some((m) => checkIns.has(m.application_id))
  }
  if (!group.scheduled_at) return true
  const opens = Date.parse(group.scheduled_at) - EARLY_ARRIVAL_MS
  return !group.members.some((m) => {
    const at = checkIns.get(m.application_id)
    return at !== undefined && Date.parse(at) >= opens
  })
}

/**
 * Everyone still in the round who never checked in, by whether a make-up is
 * lined up for them. Null until all three reads have loaded, so "not loaded" is
 * never shown as "nobody missed it".
 */
export function missedCandidates<T extends { application_id: string }>(
  eligible: T[] | undefined,
  attendance: { application_id: string }[] | undefined,
  makeupAppIds: string[] | undefined,
): { waiting: T[]; unresolved: T[] } | null {
  if (!eligible || !attendance || !makeupAppIds) return null
  const present = new Set(attendance.map((a) => a.application_id))
  const seated = new Set(makeupAppIds)
  const missed = eligible.filter((a) => !present.has(a.application_id))
  return {
    waiting: missed.filter((a) => seated.has(a.application_id)),
    unresolved: missed.filter((a) => !seated.has(a.application_id)),
  }
}

/** An ISO time as the local `YYYY-MM-DDTHH:mm` a datetime-local input holds. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

/** The other way; a blank input is no time. */
export function fromLocalInput(value: string): string | null {
  return value ? new Date(value).toISOString() : null
}
