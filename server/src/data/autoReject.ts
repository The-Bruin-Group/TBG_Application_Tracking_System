import type { Bindings, Stage } from '../types'
import { COHORT_STAGES, cohortStage } from '../lib/stages'
import { serviceClient } from './client'
import { chunks } from './shape'

/**
 * Auto-rejection of upperclassmen at intake (#171).
 *
 * The recruiting cycles are for freshmen and sophomores, so a new application
 * whose cohort is junior or senior is rejected the moment it lands. Junior
 * transfers are left for review: a first-year transfer is the kind of applicant
 * the room still wants to see.
 *
 * Only NEW applications. A resubmission never rejects, so an admin who resets an
 * auto-rejected applicant (a form answered with the wrong year) is not overruled
 * by the next submission.
 *
 * No email: the decision goes out with everyone else's through Notify, and the
 * applicant portal holds every decision back until the cycle reaches the
 * Decision round (applicantFacingStatus), so nothing is revealed early.
 */

/** The cohorts rejected at intake. junior_transfer is deliberately absent. */
export const AUTO_REJECT_COHORTS: readonly string[] = ['junior', 'senior']

/**
 * The start of the application_events note an auto-rejection records. The
 * Applicants screen finds auto-rejected candidates by it, so it is a contract.
 */
export const AUTO_REJECT_NOTE_PREFIX = 'Auto-rejected:'

/**
 * Reject the junior and senior applications among `newAppIds`.
 *
 * The cohort is read back rather than computed here: the database derives it
 * from standing and graduation year as the row is written
 * (sync_application_cohort_pool), and that is the one definition to trust.
 * Only rows still open in the application round are touched. The change goes
 * through the audited transition with no actor — the system made it — and a
 * note naming the cohort. Returns how many were rejected.
 *
 * Best effort by design: a failure is logged and the application stays open
 * for the room to decide, which is the safe way for this to fail.
 */
export async function autoRejectByCohort(env: Bindings, newAppIds: string[]): Promise<number> {
  if (newAppIds.length === 0) return 0
  const db = serviceClient(env)
  try {
    const byCohort = new Map<string, string[]>()
    for (const batch of chunks(newAppIds)) {
      const { data, error } = await db
        .from('applications')
        .select('id, cohort, stage, status')
        .in('id', batch)
      if (error) throw new Error(`cohort read failed: ${error.message}`)
      for (const a of data ?? []) {
        if (!AUTO_REJECT_COHORTS.includes(a.cohort as string)) continue
        if (a.stage !== 'application' || a.status !== 'in_progress') continue
        byCohort.set(a.cohort as string, [...(byCohort.get(a.cohort as string) ?? []), a.id as string])
      }
    }

    let rejected = 0
    for (const [cohort, ids] of byCohort) {
      const { data, error } = await db.rpc('batch_set_candidate_status_for_actor', {
        p_app_ids: ids,
        p_status: 'rejected',
        p_note: `${AUTO_REJECT_NOTE_PREFIX} ${cohort} cohort`,
        p_actor: null,
      })
      if (error) throw new Error(`auto-reject failed: ${error.message}`)
      rejected += typeof data === 'number' ? data : ids.length
    }
    return rejected
  } catch (err) {
    console.error('auto-reject:', err)
    return 0
  }
}

/**
 * The status an applicant is shown for their own application.
 *
 * A decision (accepted or rejected) is held back until the cycle reaches the
 * Decision round: before that the applicant sees "in progress". Without this
 * an auto-rejection would show the moment they submitted, and a mid-round
 * deliberation decision before it was announced. Withdrawn is the
 * applicant's own act and always shows. Staff always see the real status.
 */
export function applicantFacingStatus(status: string, cycleStage: string | null | undefined): string {
  if ((status === 'rejected' || status === 'accepted') && cycleStage !== 'decision') return 'in_progress'
  return status
}

/**
 * The round an applicant is shown for their own application: never past the
 * cycle's own.
 *
 * Deciding someone moves them on at once: to the next round when they advance,
 * and to Decision when the final round accepts or rejects them. Shown before the
 * cycle moves too, that says they have been decided on.
 */
export function applicantFacingStage(stage: string, cycleStage: string | null | undefined): string {
  const position = (s: string) => COHORT_STAGES.indexOf(cohortStage(s as Stage))
  return cycleStage && position(stage) > position(cycleStage) ? cycleStage : stage
}
