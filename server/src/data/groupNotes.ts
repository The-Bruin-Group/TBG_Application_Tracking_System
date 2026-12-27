import type { Bindings, Stage } from '../types'
import type { Actor } from '../authz/actor'
import { HttpError, notFound } from '../authz/errors'
import { requireCurrentRound, requirePhase, type RoundPhase } from '../authz/phase'
import { isAdmin, requireStaff } from '../authz/policies'
import { serviceClient } from './client'

/** The caller's own note on a group, or '' if they haven't written one (staff). */
export async function myGroupNote(env: Bindings, actor: Actor, groupId: string) {
  requireStaff(actor)
  const { data, error } = await serviceClient(env)
    .from('pnm_group_notes')
    .select('notes')
    .eq('group_id', groupId)
    .eq('author_id', actor.id)
    .maybeSingle()
  if (error) throw new Error(`group note read failed: ${error.message}`)
  return { notes: (data?.notes as string | undefined) ?? '' }
}

/**
 * Save the caller's own note on a showcase group, on the same terms as a review:
 * staff only, never anyone else's, and members only while that round is running, and
 * grading or deliberating. A blank note deletes theirs.
 */
export async function saveGroupNote(env: Bindings, actor: Actor, groupId: string, text: string) {
  requireStaff(actor)
  const db = serviceClient(env)
  const { data, error } = await db
    .from('pnm_groups')
    .select('stage, cycles ( current_stage, current_phase )')
    .eq('id', groupId)
    .maybeSingle()
  if (error) throw new Error(`group lookup failed: ${error.message}`)
  if (!data) throw notFound('Group not found')
  const group = data as unknown as { stage: Stage; cycles: { current_stage: Stage; current_phase: RoundPhase } }
  if (group.stage !== 'group_showcase') throw new HttpError(422, 'Group notes are for Group Showcase only')
  if (!isAdmin(actor)) {
    requireCurrentRound(group.cycles, group.stage, 'Group notes')
    requirePhase(group.cycles, ['grading', 'deliberation'], 'group notes')
  }

  const notes = text.trim()
  const { error: writeError } = notes
    ? await db
        .from('pnm_group_notes')
        .upsert({ group_id: groupId, author_id: actor.id, notes }, { onConflict: 'group_id,author_id' })
    : await db.from('pnm_group_notes').delete().eq('group_id', groupId).eq('author_id', actor.id)
  if (writeError) throw new Error(`group note save failed: ${writeError.message}`)
}

/**
 * The notes on the showcase group an applicant is in now (staff): every
 * grader's for an admin, only the caller's own for a member. They carry no
 * author, only whether each is the caller's, as deliberation reads notes
 * without names.
 */
export async function groupNotesForApplicant(env: Bindings, actor: Actor, applicationId: string) {
  requireStaff(actor)
  const db = serviceClient(env)
  const { data: seat, error } = await db
    .from('pnm_group_members')
    .select('group_id, pnm_groups ( label )')
    .eq('application_id', applicationId)
    .eq('stage', 'group_showcase')
    .maybeSingle()
  if (error) throw new Error(`group lookup failed: ${error.message}`)
  if (!seat) return { group_label: null, notes: [] }

  let query = db.from('pnm_group_notes').select('author_id, notes').eq('group_id', seat.group_id)
  if (!isAdmin(actor)) query = query.eq('author_id', actor.id)
  // By id, so the order says nothing about who wrote first.
  const { data, error: notesError } = await query.order('author_id')
  if (notesError) throw new Error(`group notes read failed: ${notesError.message}`)
  return {
    group_label: (seat.pnm_groups as unknown as { label: string }).label,
    notes: (data ?? []).map((n) => ({ text: n.notes as string, mine: n.author_id === actor.id })),
  }
}
