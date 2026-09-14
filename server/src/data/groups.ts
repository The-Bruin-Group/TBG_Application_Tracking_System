import type {
  Bindings,
  ClaimGroupPayload,
  GenerateGroupsPayload,
  MoveGroupMemberPayload,
  ResetGroupsPayload,
} from '../types'
import type { Actor } from '../authz/actor'
import { HttpError } from '../authz/errors'
import { requireAdmin, requireStaff } from '../authz/policies'
import { serviceClient } from './client'

/**
 * The group functions refuse with their own messages under P0001 — "groups can
 * only be generated during the setup phase", "Group 3 is full (5 of 5 seats
 * taken)" — written for the admin reading them, so those still reach the
 * client as a 422. Anything else is unexpected and becomes a generic 500
 * instead of echoing Postgres, which the old route did for every error.
 */
function refusal(what: string, error: { code?: string; message: string }): Error {
  if (error.code === 'P0001') return new HttpError(422, error.message)
  return new Error(`${what} failed: ${error.message}`)
}

const parse = (data: unknown) => (typeof data === 'string' ? JSON.parse(data) : data) as Record<string, any> | null

/** Draw the round's groups (admin only). */
export async function generateGroups(env: Bindings, actor: Actor, input: GenerateGroupsPayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('generate_pnm_groups', {
    p_cycle: input.cycle_id,
    p_stage: input.stage,
    p_size: input.size,
  })
  if (error) throw refusal('group generation', error)

  const result = parse(data)
  return {
    groups_created: result?.groups_created ?? 0,
    applicants_assigned: result?.applicants_assigned ?? 0,
  }
}

/**
 * The actor hosts a group: they move to it for the round and get a review
 * assignment for each applicant in it. Staff only; the host is always the actor.
 */
export async function claimGroup(env: Bindings, actor: Actor, input: ClaimGroupPayload) {
  requireStaff(actor)
  const { data, error } = await serviceClient(env).rpc('claim_pnm_group_for_actor', {
    p_group: input.group_id,
    p_actor: actor.id,
  })
  if (error) throw refusal('group claim', error)

  const result = parse(data)
  return {
    group_id: String(result?.group_id || input.group_id),
    stage: result?.stage,
    assignments_created: result?.assignments_created ?? 0,
  }
}

/** Wipe the round's groups, host claims and review assignments (admin only). */
export async function resetGroups(env: Bindings, actor: Actor, input: ResetGroupsPayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('reset_pnm_groups', {
    p_cycle: input.cycle_id,
    p_stage: input.stage,
  })
  if (error) throw refusal('group reset', error)

  const result = parse(data)
  return { groups_removed: result?.groups_removed ?? 0 }
}

/**
 * Move one applicant to another group, or place an ungrouped one (admin only).
 * The actor is recorded in application_events.
 */
export async function moveGroupMember(env: Bindings, actor: Actor, input: MoveGroupMemberPayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('move_pnm_group_member_for_actor', {
    p_application: input.application_id,
    p_to_group: input.to_group_id,
    p_actor: actor.id,
  })
  if (error) throw refusal('group move', error)

  const result = parse(data)
  return {
    moved: result?.moved ?? false,
    from_group_id: result?.from_group_id ?? null,
    to_group_id: String(result?.to_group_id || input.to_group_id),
    to_group_pool: result?.to_group_pool ?? null,
    assignments_removed: result?.assignments_removed ?? 0,
    assignments_created: result?.assignments_created ?? 0,
  }
}
