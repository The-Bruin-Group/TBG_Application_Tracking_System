import type { AttendanceRecord } from '../api/attendance'
import type { Stage } from '../types'

/** The saved attendance with one check-in added or undone. */
export function withCheckIn(
  records: AttendanceRecord[],
  tap: { application_id: string; stage: Stage; checked_in_at: string | null },
): AttendanceRecord[] {
  const others = records.filter((r) => r.application_id !== tap.application_id)
  return tap.checked_in_at === null ? others : [...others, { ...tap, checked_in_at: tap.checked_in_at }]
}

/**
 * Who is here: the saved attendance with the taps still being saved on top.
 * Keeping those apart means one that fails takes only itself back.
 */
export function presentNow(
  records: AttendanceRecord[],
  saving: ReadonlyMap<string, string | null>,
): Map<string, string> {
  const present = new Map(records.map((r) => [r.application_id, r.checked_in_at]))
  for (const [id, checkedInAt] of saving) {
    if (checkedInAt === null) present.delete(id)
    else present.set(id, checkedInAt)
  }
  return present
}
