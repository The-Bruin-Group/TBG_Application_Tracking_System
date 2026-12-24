import type { Stage } from '../types'

/**
 * Rounds that offer make-up groups (#175). The database supports Group Showcase
 * too; the Worker's CreateMakeupGroupSchema has to be widened along with this.
 */
export const MAKEUP_STAGES: readonly Stage[] = ['coffee_chat']

/** Mirrors create_makeup_pnm_group_for_actor. */
export const MAX_MAKEUP_SIZE = 12

/**
 * A make-up group nobody has checked in to yet. Its people are waiting for it
 * rather than missing, so the no-show sweep and the attendance badges leave them
 * alone. Same rule as clear_not_checked_in_pnm_members_core: check-ins, not the
 * clock, since a make-up can run late or have no time set.
 */
export function isUpcomingMakeup(
  group: { is_makeup?: boolean; members: { application_id: string }[] },
  checkedInAppIds: Set<string>,
): boolean {
  return !!group.is_makeup && !group.members.some((m) => checkedInAppIds.has(m.application_id))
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
