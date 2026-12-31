import type { AttendanceCheckInPayload, AttendanceUndoPayload, Bindings, Stage } from '../types'
import type { Actor } from '../authz/actor'
import { HttpError } from '../authz/errors'
import { isAdmin, requireAdmin, requireStaff } from '../authz/policies'
import { findApplicationContext } from './applications'
import { serviceClient } from './client'
import { pick } from './shape'

/** cycle_id and checked_in_by are never taken from the request — see checkIn. */
const CHECK_IN_WRITABLE = ['application_id', 'stage'] as const

/**
 * Record that an applicant arrived for an in-person round (Coffee Chat or Group
 * Showcase). One row per applicant per round; checking in again refreshes it.
 *
 * Admin only — round-day check-in is run by admins at the door (migrations 021
 * and 025; /check-in is an admin-only screen). The route used to admit any staff
 * member and rely on RLS to refuse the write, which showed members a 422 RLS
 * message instead of a 403.
 *
 * The cycle comes from the application; a request naming another cycle is a 422.
 */
export async function checkIn(env: Bindings, actor: Actor, input: AttendanceCheckInPayload): Promise<void> {
  requireAdmin(actor)

  const app = await findApplicationContext(env, input.application_id)
  if (app.cycle_id !== input.cycle_id) {
    throw new HttpError(422, 'application is not in that cycle')
  }

  const { error } = await serviceClient(env)
    .from('round_attendance')
    .upsert(
      {
        ...pick(input, CHECK_IN_WRITABLE),
        cycle_id: app.cycle_id,
        checked_in_at: new Date().toISOString(),
        checked_in_by: actor.id,
      },
      { onConflict: 'application_id,stage' },
    )

  if (error) throw new HttpError(422, error.message)
}

/**
 * Undo a check-in. Admin only.
 *
 * Idempotent on purpose: an undo means "this applicant is not checked in for
 * this round", so undoing one that isn't there is already done — a double tap
 * at the door should not surface an error. (Referral delete, by contrast,
 * names one row by id, so a missing one is a 404.) What used to be wrong here
 * was a member's undo answering 204 while RLS deleted nothing; that is a 403 now.
 */
export async function undoCheckIn(env: Bindings, actor: Actor, input: AttendanceUndoPayload): Promise<void> {
  requireAdmin(actor)

  const { error } = await serviceClient(env)
    .from('round_attendance')
    .delete()
    .eq('application_id', input.application_id)
    .eq('stage', input.stage)

  if (error) throw new HttpError(422, error.message)
}

/** Who has checked in to a round (staff — the old round_attendance_staff_read policy). */
export async function listAttendance(env: Bindings, actor: Actor, cycleId: string, stage: string) {
  requireStaff(actor)
  const { data, error } = await serviceClient(env)
    .from('round_attendance')
    .select('application_id, stage, checked_in_at, applications!inner(status)')
    .eq('cycle_id', cycleId)
    .eq('stage', stage)
  if (error) throw new Error(`attendance read failed: ${error.message}`)
  // Members aren't told who withdrew, and a check-in with nobody to match it says so.
  return ((data ?? []) as unknown as { application_id: string; stage: Stage; checked_in_at: string; applications: { status: string } }[])
    .filter((r) => isAdmin(actor) || r.applications.status !== 'withdrawn')
    .map(({ application_id, stage, checked_in_at }) => ({ application_id, stage, checked_in_at }))
}
