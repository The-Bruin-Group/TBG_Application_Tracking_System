import { supabase } from '../lib/supabase'
import type { Stage } from '../types'

/**
 * Round-day attendance — the admin check-in screen.
 *
 * A row in `round_attendance` means an applicant arrived for the in-person
 * round (Coffee Chat or Group Showcase). Presence is the whole signal, so
 * checking someone in inserts a row and undoing it deletes that row; there is
 * no "absent" state to store. The unique (application_id, stage) constraint
 * caps it at one record per applicant per round in the database, so a
 * double-tap can never create two. RLS makes the table admin-only.
 */

export interface AttendanceRecord {
  application_id: string
  stage: Stage
  checked_in_at: string
}

/** Everyone already checked in for a given round, so the table can flag them. */
export async function listAttendance(
  cycleId: string,
  stage: Stage,
): Promise<AttendanceRecord[]> {
  const { data, error } = await supabase
    .from('round_attendance')
    .select('application_id, stage, checked_in_at')
    .eq('cycle_id', cycleId)
    .eq('stage', stage)
  if (error) throw new Error(error.message)
  return (data ?? []) as AttendanceRecord[]
}

/**
 * Record an arrival. Upserts on (application_id, stage) so a repeat tap is a
 * no-op rather than an error, and refreshes the timestamp/actor if it somehow
 * runs twice.
 */
export async function checkIn(input: {
  cycleId: string
  applicationId: string
  stage: Stage
}): Promise<void> {
  const { data: auth } = await supabase.auth.getUser()
  const { error } = await supabase.from('round_attendance').upsert(
    {
      cycle_id: input.cycleId,
      application_id: input.applicationId,
      stage: input.stage,
      checked_in_at: new Date().toISOString(),
      checked_in_by: auth.user?.id ?? null,
    },
    { onConflict: 'application_id,stage' },
  )
  if (error) throw new Error(error.message)
}

/** Undo a check-in — deletes the row, since presence is the only state. */
export async function undoCheckIn(input: {
  applicationId: string
  stage: Stage
}): Promise<void> {
  const { error } = await supabase
    .from('round_attendance')
    .delete()
    .eq('application_id', input.applicationId)
    .eq('stage', input.stage)
  if (error) throw new Error(error.message)
}
