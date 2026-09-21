import type { ApplicantPool, GradeCohort, Stage, Standing } from '../types'
import { apiGet, apiPost } from '../lib/api'

export type GroupPool = ApplicantPool | 'mixed'

export interface PnmGroupMember {
  application_id: string
  full_name: string
  pool: ApplicantPool
  cohort: GradeCohort
  standing?: Standing | null
  status: string
  grad_year: number
  majors: string | null
  /** Signed headshot URL from the Worker; absent while importing or not uploaded. */
  headshot_url?: string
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

/** Allowed target group sizes, mirroring the DB check in generate_pnm_groups. */
export const MIN_GROUP_SIZE = 2
export const MAX_GROUP_SIZE = 12
export const DEFAULT_GROUP_SIZE = 5


export async function generatePnmGroups(
  cycleId: string,
  stage: Stage,
  size: number = DEFAULT_GROUP_SIZE,
): Promise<GenerateGroupsResult> {
  return await apiPost<GenerateGroupsResult>('/api/groups/generate', {
    cycleId,
    stage,
    size,
  })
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
 * Clear a round's groups so they can be regenerated from scratch. generate is
 * one-shot, so this is the only way to reshuffle after more candidates advance.
 * Wipes the groups, their host claims, and this stage's grading assignments;
 * submitted grades are kept.
 */
export async function resetPnmGroups(
  cycleId: string,
  stage: Stage,
): Promise<ResetGroupsResult> {
  return await apiPost<ResetGroupsResult>('/api/groups/reset', {
    cycleId,
    stage,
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

/**
 * Everyone eligible for this round's groups, grouped or not. The page subtracts
 * the ids already in a group to find the applicants who advanced after the draw
 * and are currently sitting in no group at all.
 *
 * Eligibility mirrors generate_pnm_groups: this cycle, this stage, not withdrawn.
 */
export async function listGroupableApplicants(
  cycleId: string,
  stage: Stage,
): Promise<PnmGroupMember[]> {
  const params = new URLSearchParams({ cycle_id: cycleId, stage })
  return apiGet<PnmGroupMember[]>(`/api/groups/groupable?${params}`)
}
