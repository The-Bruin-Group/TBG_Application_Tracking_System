import type { Bindings, RoundSignupPayload, SignupStage } from '../types'
import { SIGNUP_STAGES } from '../types'
import type { Actor } from '../authz/actor'
import { HttpError, conflict, forbidden, notFound } from '../authz/errors'
import type { RoundPhase } from '../authz/phase'
import { isAdmin, requireStaff } from '../authz/policies'
import { serviceClient } from './client'

/**
 * Which rounds staff have signed up to take part in (#183). A row means signed
 * up. The application round's list is the pairwise generator's default reviewer
 * set, so it has to be trustworthy once assignments are handed out.
 */

export interface RoundSignup {
  stage: SignupStage
  user_id: string
  full_name: string
}

/**
 * Members may change their own sign-up until the round starts: any round still
 * ahead, or the current one while it is in setup. From then on people may hold
 * assigned work, so a change has to go through an admin, who can hand it over.
 * Interviews share the showcase's round and come later in it, so that sign-up
 * stays open until the round's grading ends.
 */
export function signupOpen(
  cycle: { current_stage: string; current_phase: RoundPhase },
  stage: SignupStage,
): boolean {
  const order: readonly string[] = [...SIGNUP_STAGES, 'decision']
  if (stage === 'final_round' && cycle.current_stage === 'group_showcase') {
    return cycle.current_phase === 'setup' || cycle.current_phase === 'grading'
  }
  const ahead = order.indexOf(stage) - order.indexOf(cycle.current_stage)
  return ahead > 0 || (ahead === 0 && cycle.current_phase === 'setup')
}

/**
 * Everyone signed up for each round of a cycle, by name (staff). Accounts that
 * are deactivated or no longer staff are left out: they cannot review, so
 * counting them would promise coverage that never arrives.
 */
export async function listRoundSignups(env: Bindings, actor: Actor, cycleId: string): Promise<RoundSignup[]> {
  requireStaff(actor)
  const { data, error } = await serviceClient(env)
    .from('round_participants')
    .select('stage, user_id, user:users!inner(full_name, role, is_active)')
    .eq('cycle_id', cycleId)
    .eq('user.is_active', true)
    .in('user.role', ['admin', 'member'])
  if (error) throw new Error(`round sign-ups read failed: ${error.message}`)

  const rows = (data ?? []) as unknown as {
    stage: SignupStage
    user_id: string
    user: { full_name: string }
  }[]
  return rows
    .map((r) => ({ stage: r.stage, user_id: r.user_id, full_name: r.user.full_name }))
    .sort((a, b) => a.full_name.localeCompare(b.full_name))
}

/**
 * Sign people up for a round, or take them off it. Without `user_ids` it is the
 * caller. Only an admin may name anyone else, or change a round that has
 * started or a cycle that is not live. Idempotent both ways.
 */
export async function setRoundSignup(env: Bindings, actor: Actor, input: RoundSignupPayload): Promise<void> {
  requireStaff(actor)
  const userIds = [...new Set(input.user_ids ?? [actor.id])]
  if (!isAdmin(actor) && userIds.some((id) => id !== actor.id)) {
    throw forbidden('only an admin can change someone else’s sign-up')
  }

  const db = serviceClient(env)
  const { data: cycle, error: cycleErr } = await db
    .from('cycles')
    .select('is_active, current_stage, current_phase')
    .eq('id', input.cycle_id)
    .maybeSingle()
  if (cycleErr) throw new Error(`cycle lookup failed: ${cycleErr.message}`)
  if (!cycle) throw notFound('cycle not found')
  if (!isAdmin(actor)) {
    if (!cycle.is_active) throw conflict('Sign-ups are only open for the active cycle.')
    if (!signupOpen(cycle as { current_stage: string; current_phase: RoundPhase }, input.stage)) {
      throw conflict('This round has already started. Ask an admin to change your sign-up.')
    }
  }

  if (!input.signed_up) {
    const { error } = await db
      .from('round_participants')
      .delete()
      .eq('cycle_id', input.cycle_id)
      .eq('stage', input.stage)
      .in('user_id', userIds)
    if (error) throw new Error(`round sign-up removal failed: ${error.message}`)
    return
  }

  // Your own account was just checked as active staff; anyone else's was not.
  if (userIds.some((id) => id !== actor.id)) {
    const { data: staff, error } = await db
      .from('users')
      .select('id')
      .in('id', userIds)
      .in('role', ['admin', 'member'])
      .eq('is_active', true)
    if (error) throw new Error(`staff lookup failed: ${error.message}`)
    if ((staff ?? []).length !== userIds.length) {
      throw new HttpError(422, 'Only active staff can be signed up for a round.')
    }
  }

  const { error } = await db.from('round_participants').upsert(
    userIds.map((user_id) => ({ cycle_id: input.cycle_id, stage: input.stage, user_id })),
    { onConflict: 'cycle_id,user_id,stage', ignoreDuplicates: true },
  )
  if (error) throw new Error(`round sign-up failed: ${error.message}`)
}
