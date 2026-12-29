import type { ApplicantPool, GradeCohort, GroupPool, Stage, Standing } from '../types'
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from '../lib/api'

export interface PnmGroupMember {
  application_id: string
  full_name: string
  pool: ApplicantPool
  cohort: GradeCohort
  standing?: Standing | null
  grad_year: number
  majors: string | null
  /** Signed headshot URL from the Worker; absent while importing or not uploaded. */
  headshot_url?: string
  /** The signed-in user's own application, from before they joined. */
  is_you?: boolean
}

export interface PnmGroupHost {
  member_id: string
  full_name: string
  email: string
}

export interface PnmGroup {
  id: string
  cycle_id: string
  stage: Stage
  label: string
  pool: GroupPool
  capacity: number
  scheduled_at: string | null
  location: string | null
  /** An extra group for people who missed the round (#175). */
  is_makeup: boolean
  /** The session it meets in. scheduled_at, minutes and location are then the session's. */
  session_id: string | null
  minutes: number | null
  members: PnmGroupMember[]
  hosts: PnmGroupHost[]
}

export interface GenerateGroupsResult {
  groups_created: number
  applicants_assigned: number
}

export interface ClaimGroupResult {
  group_id: string
  stage: Stage
  assignments_created: number
}

export async function listPnmGroups(cycleId: string, stage: Stage): Promise<PnmGroup[]> {
  const params = new URLSearchParams({ cycle_id: cycleId, stage })
  return apiGet<PnmGroup[]>(`/api/groups?${params}`)
}

/**
 * Draw this many groups for everyone in the round who isn't in one yet. See
 * planGroups for how the count is shared out; left out, it is about one per five.
 */
export async function generatePnmGroups(
  cycleId: string,
  stage: Stage,
  groups?: number,
): Promise<GenerateGroupsResult> {
  return await apiPost<GenerateGroupsResult>('/api/groups/generate', {
    cycleId,
    stage,
    groups,
  })
}

/**
 * Draw groups for whoever in a session has none yet, or with `redraw` start it
 * over. A 409 if that would delete group notes and `delete_notes` is false.
 */
export function drawSessionGroups(input: {
  session_id: string
  groups?: number
  redraw: boolean
  delete_notes: boolean
}): Promise<GenerateGroupsResult> {
  return apiPost<GenerateGroupsResult>('/api/groups/draw-session', input)
}

export async function claimPnmGroupReviews(groupId: string): Promise<ClaimGroupResult> {
  return await apiPost<ClaimGroupResult>('/api/groups/claim', {
    groupId,
  })
}

export interface ResetGroupsResult {
  groups_removed: number
}

/**
 * Clear a round's groups so they can be regenerated from scratch. generate
 * leaves existing groups alone, so this is the only way to reshuffle everyone.
 * Wipes the groups, their host claims, and this stage's grading assignments;
 * submitted grades are kept. A 409 if there are group notes and deleteNotes is false.
 */
export async function resetPnmGroups(
  cycleId: string,
  stage: Stage,
  deleteNotes: boolean,
): Promise<ResetGroupsResult> {
  return await apiPost<ResetGroupsResult>('/api/groups/reset', {
    cycleId,
    stage,
    delete_notes: deleteNotes,
  })
}

export interface MoveGroupMemberResult {
  moved: boolean
  from_group_id: string | null
  to_group_id: string
  to_group_pool: GroupPool | null
  assignments_removed: number
  assignments_created: number
}

/**
 * Move one applicant into another group for the round, or place an applicant
 * who has no group yet. The surgical alternative to reset + regenerate, which
 * wipes every group, host claim, and grading assignment for the stage.
 *
 * The server re-syncs grading claims (old group's hosts lose this applicant,
 * the new group's hosts gain them) and re-derives both groups' pool badges.
 * Hosts who already submitted a grade keep their assignment.
 */
export async function movePnmGroupMember(
  applicationId: string,
  toGroupId: string,
): Promise<MoveGroupMemberResult> {
  return await apiPost<MoveGroupMemberResult>('/api/groups/move', {
    applicationId,
    toGroupId,
  })
}

export interface RemoveGroupMemberResult {
  removed: boolean
  from_group_id: string | null
  assignments_removed: number
}

/**
 * Take one applicant out of their group for the round — the not-checked-in
 * pool. They keep their place in the round, so they reappear in the page's
 * unassigned list and a late arrival is re-seated with an ordinary move.
 *
 * Idempotent: removing someone who is already ungrouped reports removed: false
 * rather than failing, so a double-tap is harmless.
 */
export async function removePnmGroupMember(
  applicationId: string,
  stage: Stage,
): Promise<RemoveGroupMemberResult> {
  return await apiPost<RemoveGroupMemberResult>('/api/groups/remove', {
    applicationId,
    stage,
  })
}

export interface ClearNotCheckedInResult {
  removed: number
  assignments_removed: number
  application_ids: string[]
}

/**
 * Empty the round's groups of everyone with no check-in, in one request.
 *
 * The server refuses outright while nobody at all has been checked in — before
 * the door opens this would clear every group — so callers should also keep the
 * action disabled until attendance has actually loaded.
 */
export async function clearNotCheckedInPnmMembers(
  cycleId: string,
  stage: Stage,
): Promise<ClearNotCheckedInResult> {
  return await apiPost<ClearNotCheckedInResult>('/api/groups/clear-no-shows', {
    cycleId,
    stage,
  })
}

export interface MakeupDetails {
  scheduled_at: string | null
  location: string | null
}

export interface CreateGroupResult {
  group_id: string
  label: string
  applicants_assigned: number
}

/** Make one group from these applicants, who must not be in one yet (admin only). */
export function createPnmGroup(
  cycleId: string,
  stage: Stage,
  applicationIds: string[],
): Promise<CreateGroupResult> {
  return apiPost<CreateGroupResult>('/api/groups', {
    cycle_id: cycleId,
    stage,
    application_ids: applicationIds,
  })
}

/** Refused while anyone is still in the group; a 409 if it has notes and deleteNotes is false. */
export function deletePnmGroup(groupId: string, deleteNotes: boolean): Promise<void> {
  return apiDelete<void>(`/api/groups/${groupId}${deleteNotes ? '?delete_notes=true' : ''}`)
}

/** Add a make-up group to a drawn round and seat these applicants (admin only). */
export function createMakeupGroup(
  input: { cycle_id: string; stage: Stage; application_ids: string[] } & MakeupDetails,
): Promise<CreateGroupResult> {
  return apiPost<CreateGroupResult>('/api/groups/makeup', input)
}

export function updateMakeupGroup(groupId: string, input: MakeupDetails): Promise<void> {
  return apiPatch<void>(`/api/groups/makeup/${groupId}`, input)
}

/** Applications seated in a round's make-up groups, including any since rejected. */
export function listMakeupApplicationIds(cycleId: string, stage: Stage): Promise<string[]> {
  const params = new URLSearchParams({ cycle_id: cycleId, stage })
  return apiGet<string[]>(`/api/groups/makeup?${params}`)
}

export interface SwapGroupMembersResult {
  swapped: boolean
  a_from_group_id: string | null
  a_to_group_id: string | null
  /** The pool of the group A started in, after the trade. */
  a_from_group_pool: GroupPool | null
  b_from_group_id: string | null
  b_to_group_id: string | null
  /** The pool of the group B started in, after the trade. */
  b_from_group_pool: GroupPool | null
  assignments_removed: number
  assignments_created: number
}

/**
 * Two applicants trade groups.
 *
 * Unlike a move this leaves both groups the size they were, so it works even
 * when the other group is at the maximum. Both must already be seated — with one
 * side ungrouped the server refuses and says to move instead.
 *
 * Grading claims follow both applicants, and hosts who already submitted keep
 * their assignment. Both pool badges come back, because a cross-pool trade
 * flips both groups to 'mixed', not just one.
 */
export async function swapPnmGroupMembers(
  applicationAId: string,
  applicationBId: string,
  stage: Stage,
): Promise<SwapGroupMembersResult> {
  return await apiPost<SwapGroupMembersResult>('/api/groups/swap', {
    applicationAId,
    applicationBId,
    stage,
  })
}

/**
 * Everyone eligible for this round's groups, grouped or not. The page subtracts
 * the ids already in a group to find the applicants who advanced after the draw
 * and are currently sitting in no group at all.
 *
 * Eligibility mirrors draw_pnm_groups: this cycle, this stage, not withdrawn.
 */
export async function listGroupableApplicants(
  cycleId: string,
  stage: Stage,
): Promise<PnmGroupMember[]> {
  const params = new URLSearchParams({ cycle_id: cycleId, stage })
  return apiGet<PnmGroupMember[]>(`/api/groups/groupable?${params}`)
}

/** The caller's own note on a showcase group; '' when there is none. */
export async function getMyGroupNote(groupId: string): Promise<string> {
  return (await apiGet<{ notes: string }>(`/api/groups/${groupId}/note`)).notes
}

/** Save the caller's own note on a showcase group. Blank deletes it. */
export function saveMyGroupNote(groupId: string, notes: string): Promise<void> {
  return apiPut<void>(`/api/groups/${groupId}/note`, { notes })
}

export interface ApplicantGroupNotes {
  /** The applicant's showcase group, or null when they are in none. */
  group_label: string | null
  notes: { text: string; mine: boolean }[]
}

/** Notes on the showcase group an applicant is in: all for an admin, a member's own. */
export function listGroupNotes(applicationId: string): Promise<ApplicantGroupNotes> {
  return apiGet<ApplicantGroupNotes>(`/api/groups/notes?${new URLSearchParams({ application_id: applicationId })}`)
}
