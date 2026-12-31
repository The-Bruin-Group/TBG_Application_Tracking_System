import type {
  Bindings,
  ClaimGroupPayload,
  ClearNotCheckedInPayload,
  CreateGroupPayload,
  CreateMakeupGroupPayload,
  DrawSessionPayload,
  GenerateGroupsPayload,
  MoveGroupMemberPayload,
  RemoveGroupMemberPayload,
  ResetGroupsPayload,
  SwapGroupMembersPayload,
  UpdateMakeupGroupPayload,
} from '../types'
import type { Actor } from '../authz/actor'
import { notFound } from '../authz/errors'
import { inRound, ownsApplication, requireAdmin, requireStaff, storagePathBelongsTo } from '../authz/policies'
import { serviceClient } from './client'
import { signObjects } from './documents'
import { refusal } from './refusal'
import { thumbPath } from './thumbnails'

const parse = (data: unknown) => (typeof data === 'string' ? JSON.parse(data) : data) as Record<string, any> | null

/** Draw groups for everyone in the round who has none yet (admin only). */
export async function generateGroups(env: Bindings, actor: Actor, input: GenerateGroupsPayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('draw_pnm_groups', {
    p_cycle: input.cycle_id,
    p_stage: input.stage,
    p_groups: input.groups ?? null,
  })
  if (error) throw refusal('group generation', error)
  return drawn(data)
}

function drawn(data: unknown) {
  const result = parse(data)
  return {
    groups_created: result?.groups_created ?? 0,
    applicants_assigned: result?.applicants_assigned ?? 0,
  }
}

/**
 * Draw groups for whoever in one session has none yet, or start the session over
 * (admin only). A 409 if that would delete group notes, unless delete_notes.
 */
export async function drawSession(env: Bindings, actor: Actor, input: DrawSessionPayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('draw_session_groups', {
    p_session: input.session_id,
    p_groups: input.groups ?? null,
    p_redraw: input.redraw,
    p_delete_notes: input.delete_notes,
  })
  if (error) throw refusal('session draw', error)
  return drawn(data)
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

/** Make one group from hand-picked applicants who have none yet (admin only). */
export async function createGroup(env: Bindings, actor: Actor, input: CreateGroupPayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('create_pnm_group_for_actor', {
    p_cycle: input.cycle_id,
    p_stage: input.stage,
    p_applications: input.application_ids,
    p_actor: actor.id,
  })
  if (error) throw refusal('group creation', error)
  return createdGroup(data)
}

function createdGroup(data: unknown) {
  const result = parse(data)
  return {
    group_id: String(result?.group_id),
    label: String(result?.label ?? ''),
    applicants_assigned: result?.applicants_assigned ?? 0,
  }
}

/**
 * Delete a group, make-up or not, with nobody active in it (admin only). One
 * database call, so nobody can be seated between the check and the delete. A 409
 * if it has group notes, unless deleteNotes says to delete them too.
 */
export async function deleteGroup(env: Bindings, actor: Actor, groupId: string, deleteNotes: boolean) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('delete_pnm_group_for_actor', {
    p_group: groupId,
    p_actor: actor.id,
    p_delete_notes: deleteNotes,
  })
  if (error) throw refusal('group delete', error)
  if (data !== true) throw notFound('Group not found')
}

/**
 * Wipe the round's groups, host claims and review assignments (admin only). A 409
 * if any has group notes, unless delete_notes says to delete them too.
 */
export async function resetGroups(env: Bindings, actor: Actor, input: ResetGroupsPayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('reset_pnm_groups', {
    p_cycle: input.cycle_id,
    p_stage: input.stage,
    p_delete_notes: input.delete_notes,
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
// Make-up groups (#175)
// ---------------------------------------------------------------------------

/**
 * Add a make-up group to a drawn round and seat the people who missed it (admin
 * only). One database call, so nobody is seated unless everyone can be.
 */
export async function createMakeupGroup(env: Bindings, actor: Actor, input: CreateMakeupGroupPayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env).rpc('create_makeup_pnm_group_for_actor', {
    p_cycle: input.cycle_id,
    p_stage: input.stage,
    p_applications: input.application_ids,
    p_scheduled_at: input.scheduled_at,
    p_location: input.location,
    p_actor: actor.id,
  })
  if (error) throw refusal('make-up group creation', error)
  return createdGroup(data)
}

/** Change when and where a make-up group meets (admin only). One in a session meets when that does. */
export async function updateMakeupGroup(env: Bindings, actor: Actor, groupId: string, input: UpdateMakeupGroupPayload) {
  requireAdmin(actor)
  const { data, error } = await serviceClient(env)
    .from('pnm_groups')
    .update({ scheduled_at: input.scheduled_at, location: input.location || null })
    .eq('id', groupId)
    .eq('is_makeup', true)
    .is('session_id', null)
    .select('id')
  if (error) throw new Error(`make-up group update failed: ${error.message}`)
  if (!data?.length) throw notFound('Make-up group not found')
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
 * Sign the thumbnail of each applicant's ready headshot, in their own folders only. The browser
 * used to hand the raw storage path to the avatar, which can't load a private
 * bucket object — so group rosters showed initials.
 */
async function headshotUrls(env: Bindings, apps: MemberApp[]) {
  const chosen = new Map<string, string>()
  for (const app of apps) {
    const d = (app.documents ?? []).find((doc) => doc.kind === 'headshot' && doc.sync_status === 'ready')
    if (d && storagePathBelongsTo(d.storage_path, 'headshot', app)) chosen.set(app.id, thumbPath(d.storage_path))
  }
  const signed = await signObjects(env, [...chosen.values()])
  return (appId: string) => {
    const path = chosen.get(appId)
    return path ? signed[path] : undefined
  }
}

const toMember = (actor: Actor, app: MemberApp, headshot: (id: string) => string | undefined) => ({
  application_id: app.id,
  full_name: app.full_name ?? 'Applicant',
  pool: app.pool,
  cohort: app.cohort,
  standing: app.standing ?? null,
  grad_year: app.grad_year ?? 0,
  majors: app.majors ?? null,
  headshot_thumb_url: headshot(app.id),
  // Nobody grades themselves, so the screen leaves them out of its count.
  ...(ownsApplication(actor, app) ? { is_you: true } : {}),
})

/** A round's groups, with members and hosts (staff). */
export async function listGroups(env: Bindings, actor: Actor, cycleId: string, stage: string) {
  requireStaff(actor)
  const { data, error } = await serviceClient(env)
    .from('pnm_groups')
    .select(`
      id, cycle_id, stage, label, pool, capacity, scheduled_at, location, is_makeup, session_id,
      round_sessions ( location, minutes ),
      pnm_group_members ( application_id, applications ( ${MEMBER_APP_COLUMNS} ) ),
      pnm_group_hosts ( member_id, users ( full_name, email ) )
    `)
    .eq('cycle_id', cycleId)
    .eq('stage', stage)
  if (error) throw new Error(`groups read failed: ${error.message}`)

  // Sorted here rather than in SQL: Postgres orders labels as text, which puts
  // "Group 10" between "Group 1" and "Group 2".
  // Sessions come first, in the order they meet.
  const meets = (row: any) => (row.session_id ? Date.parse(row.scheduled_at) : Infinity)
  const rows = ((data ?? []) as any[]).sort((a, b) =>
    (meets(a) === meets(b) ? 0 : meets(a) - meets(b)) || a.label.localeCompare(b.label, undefined, { numeric: true }))
  // The grading queue leaves out the same people, so the two screens agree.
  const active = (m: any) => m.applications && inRound(actor, m.applications.status)
  const headshot = await headshotUrls(env, rows.flatMap((r) => (r.pnm_group_members ?? []).filter(active).map((m: any) => m.applications)))

  return rows.map((row) => ({
    id: row.id,
    cycle_id: row.cycle_id,
    stage: row.stage,
    label: row.label,
    pool: row.pool,
    capacity: row.capacity,
    scheduled_at: row.scheduled_at ?? null,
    location: (row.round_sessions?.location ?? row.location) || null,
    is_makeup: row.is_makeup === true,
    session_id: row.session_id ?? null,
    minutes: row.round_sessions?.minutes ?? null,
    members: (row.pnm_group_members ?? []).filter(active).map((m: any) => toMember(actor, m.applications, headshot)),
    hosts: (row.pnm_group_hosts ?? []).map((h: any) => ({
      member_id: h.member_id,
      full_name: h.users?.full_name ?? 'Member',
      email: h.users?.email ?? '',
    })),
  }))
}

/**
 * The applications in a round's make-ups: seated in a make-up group, or signed up
 * for a make-up session that hasn't been drawn (staff). Just the ids, so
 * deliberation can badge them without reading every group and signing its
 * headshots. Unlike listGroups it keeps candidates since rejected.
 */
export async function makeupApplicationIds(env: Bindings, actor: Actor, cycleId: string, stage: string) {
  requireStaff(actor)
  const db = serviceClient(env)
  const makeups = (table: 'pnm_groups' | 'round_sessions', people: string) =>
    db.from(table).select(`people:${people} ( application_id )`).eq('cycle_id', cycleId).eq('stage', stage).eq('is_makeup', true)
  const reads = await Promise.all([
    makeups('pnm_groups', 'pnm_group_members'),
    makeups('round_sessions', 'session_signups'),
  ])
  const ids = reads.flatMap(({ data, error }) => {
    if (error) throw new Error(`make-ups read failed: ${error.message}`)
    const rows = (data ?? []) as unknown as { people: { application_id: string }[] }[]
    return rows.flatMap((row) => row.people.map((p) => p.application_id))
  })
  return [...new Set(ids)]
}

/** Applicants in a round who could be put in a group — active, by name (admin). */
export async function groupableApplicants(env: Bindings, actor: Actor, cycleId: string, stage: string) {
  requireAdmin(actor)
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
  return apps.map((a) => toMember(actor, a, headshot))
}
