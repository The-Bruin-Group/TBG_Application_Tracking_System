import type {
  Bindings,
  ClaimGroupPayload,
  ClearNotCheckedInPayload,
  GenerateGroupsPayload,
  MoveGroupMemberPayload,
  RemoveGroupMemberPayload,
  ResetGroupsPayload,
  SwapGroupMembersPayload,
} from '../types'
import type { Actor } from '../authz/actor'
import { HttpError } from '../authz/errors'
import { requireAdmin, requireStaff, storagePathBelongsTo } from '../authz/policies'
import { serviceClient } from './client'
import { signObjects } from './documents'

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

/**
 * Take one applicant out of their group for the round — the no-show pool (admin
 * only). They keep their place in the round itself, so the Groups page lists
 * them as unassigned and a late arrival is re-seated with an ordinary move.
 * Idempotent: removing someone already ungrouped reports removed: false.
 */
export async function removeGroupMember(env: Bindings, actor: Actor, input: RemoveGroupMemberPayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('remove_pnm_group_member_for_actor', {
    p_application: input.application_id,
    p_stage: input.stage,
    p_actor: actor.id,
  })
  if (error) throw refusal('group member removal', error)

  const result = parse(data)
  return {
    removed: result?.removed ?? false,
    from_group_id: result?.from_group_id ?? null,
    assignments_removed: result?.assignments_removed ?? 0,
  }
}

/**
 * Empty every group in the round of everyone with no check-in (admin only).
 *
 * One RPC with its loop inside the database rather than a removal per
 * applicant: a round of 200 would be 200 subrequests, well past the Workers
 * free plan's 50. The function refuses outright while nobody at all has been
 * checked in, since that sweep would empty every group.
 */
export async function clearNotCheckedIn(env: Bindings, actor: Actor, input: ClearNotCheckedInPayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('clear_not_checked_in_pnm_members_for_actor', {
    p_cycle: input.cycle_id,
    p_stage: input.stage,
    p_actor: actor.id,
  })
  if (error) throw refusal('no-show clear', error)

  const result = parse(data)
  return {
    removed: result?.removed ?? 0,
    assignments_removed: result?.assignments_removed ?? 0,
    application_ids: (result?.application_ids ?? []) as string[],
  }
}

/**
 * Two applicants trade groups (admin only).
 *
 * A swap is net-zero on both groups, so unlike a move it can target a FULL
 * one — which is the whole point of having it. Both must already be in a group;
 * with one side ungrouped the function refuses and says to move instead.
 *
 * The two pools come back because a cross-pool swap flips BOTH badges to
 * 'mixed': a_from_group_pool is the pool of the group A started in (the one B
 * lands in), b_from_group_pool the other.
 */
export async function swapGroupMembers(env: Bindings, actor: Actor, input: SwapGroupMembersPayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('swap_pnm_group_members_for_actor', {
    p_app_a: input.application_a_id,
    p_app_b: input.application_b_id,
    p_stage: input.stage,
    p_actor: actor.id,
  })
  if (error) throw refusal('group swap', error)

  const result = parse(data)
  return {
    swapped: result?.swapped ?? false,
    a_from_group_id: result?.a_from_group_id ?? null,
    a_to_group_id: result?.a_to_group_id ?? null,
    a_from_group_pool: result?.a_from_group_pool ?? null,
    b_from_group_id: result?.b_from_group_id ?? null,
    b_to_group_id: result?.b_to_group_id ?? null,
    b_from_group_pool: result?.b_from_group_pool ?? null,
    assignments_removed: result?.assignments_removed ?? 0,
    assignments_created: result?.assignments_created ?? 0,
  }
}

// ---------------------------------------------------------------------------
// Reads (staff — pnm_groups_read / pnm_group_members_read / pnm_group_hosts_read)
// ---------------------------------------------------------------------------

interface MemberApp {
  id: string
  applicant_id: string | null
  full_name: string | null
  pool: string
  cohort: string
  standing: string | null
  status: string | null
  grad_year: number | null
  majors: string | null
  documents: { kind: string; storage_path: string; sync_status: string }[] | null
}

const MEMBER_APP_COLUMNS =
  'id, applicant_id, full_name, pool, cohort, standing, status, grad_year, majors, documents ( kind, storage_path, sync_status )'

/**
 * Sign each applicant's ready headshot, in their own folders only. The browser
 * used to hand the raw storage path to the avatar, which can't load a private
 * bucket object — so group rosters showed initials.
 */
async function headshotUrls(env: Bindings, apps: MemberApp[]) {
  const chosen = new Map<string, string>()
  for (const app of apps) {
    const d = (app.documents ?? []).find((doc) => doc.kind === 'headshot' && doc.sync_status === 'ready')
    if (d && storagePathBelongsTo(d.storage_path, 'headshot', app)) chosen.set(app.id, d.storage_path)
  }
  const signed = await signObjects(env, [...chosen.values()])
  return (appId: string) => {
    const path = chosen.get(appId)
    return path ? signed[path] : undefined
  }
}

const toMember = (app: MemberApp, headshot: (id: string) => string | undefined) => ({
  application_id: app.id,
  full_name: app.full_name ?? 'Applicant',
  pool: app.pool,
  cohort: app.cohort,
  standing: app.standing ?? null,
  status: app.status ?? 'in_progress',
  grad_year: app.grad_year ?? 0,
  majors: app.majors ?? null,
  headshot_url: headshot(app.id),
})

/** A round's groups, with members and hosts (staff). */
export async function listGroups(env: Bindings, actor: Actor, cycleId: string, stage: string) {
  requireStaff(actor)
  const { data, error } = await serviceClient(env)
    .from('pnm_groups')
    .select(`
      id, cycle_id, stage, label, pool, capacity, scheduled_at, location,
      pnm_group_members ( application_id, applications ( ${MEMBER_APP_COLUMNS} ) ),
      pnm_group_hosts ( member_id, users ( full_name, email ) )
    `)
    .eq('cycle_id', cycleId)
    .eq('stage', stage)
  if (error) throw new Error(`groups read failed: ${error.message}`)

  // Sorted here rather than in SQL: Postgres orders labels as text, which puts
  // "Group 10" between "Group 1" and "Group 2".
  const rows = ((data ?? []) as any[]).sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { numeric: true }))
  // A candidate since rejected or withdrawn is no longer part of the group;
  // the grading queue already leaves them out, so the two screens agree.
  const active = (m: any) => m.applications && m.applications.status !== 'rejected' && m.applications.status !== 'withdrawn'
  const headshot = await headshotUrls(env, rows.flatMap((r) => (r.pnm_group_members ?? []).filter(active).map((m: any) => m.applications)))

  return rows.map((row) => ({
    id: row.id,
    cycle_id: row.cycle_id,
    stage: row.stage,
    label: row.label,
    pool: row.pool,
    capacity: row.capacity,
    scheduled_at: row.scheduled_at ?? null,
    location: row.location ?? null,
    members: (row.pnm_group_members ?? []).filter(active).map((m: any) => toMember(m.applications, headshot)),
    hosts: (row.pnm_group_hosts ?? []).map((h: any) => ({
      member_id: h.member_id,
      full_name: h.users?.full_name ?? 'Member',
      email: h.users?.email ?? '',
    })),
  }))
}

/** Applicants in a round who could be put in a group — active, by name (staff). */
export async function groupableApplicants(env: Bindings, actor: Actor, cycleId: string, stage: string) {
  requireStaff(actor)
  const { data, error } = await serviceClient(env)
    .from('applications')
    .select(MEMBER_APP_COLUMNS)
    .eq('cycle_id', cycleId)
    .eq('stage', stage)
    .neq('status', 'withdrawn')
    .neq('status', 'rejected')
    .order('full_name', { ascending: true })
  if (error) throw new Error(`groupable applicants read failed: ${error.message}`)
  const apps = (data ?? []) as unknown as MemberApp[]
  const headshot = await headshotUrls(env, apps)
  return apps.map((a) => toMember(a, headshot))
}
