import { supabase } from '../lib/supabase'
import type { ApplicantPool, Stage, Standing } from '../types'

export type GroupPool = ApplicantPool | 'mixed'

export interface PnmGroupMember {
  application_id: string
  full_name: string
  pool: ApplicantPool
  standing?: Standing | null
  status: string
  grad_year: number
  majors: string | null
  /** Raw headshot URL (Drive link); the Avatar thumbnails it. */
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
  const { data, error } = await supabase
    .from('pnm_groups')
    .select(`
      id,
      cycle_id,
      stage,
      label,
      pool,
      capacity,
      scheduled_at,
      location,
      pnm_group_members (
        application_id,
        applications (
          id,
          full_name,
          pool,
          standing,
          status,
          grad_year,
          majors,
          documents ( kind, storage_path )
        )
      ),
      pnm_group_hosts (
        member_id,
        users (
          full_name,
          email
        )
      )
    `)
    .eq('cycle_id', cycleId)
    .eq('stage', stage)
    .order('label', { ascending: true })

  if (error) throw new Error(error.message)

  return ((data ?? []) as any[]).map((row): PnmGroup => ({
    id: row.id,
    cycle_id: row.cycle_id,
    stage: row.stage as Stage,
    label: row.label,
    pool: row.pool as GroupPool,
    capacity: row.capacity,
    scheduled_at: row.scheduled_at ?? null,
    location: row.location ?? null,
    members: (row.pnm_group_members ?? []).map((member: any) => {
      const app = member.applications ?? {}
      const headshot = (app.documents ?? []).find((d: any) => d.kind === 'headshot')
      return {
        application_id: member.application_id,
        full_name: app.full_name ?? 'Applicant',
        pool: app.pool as ApplicantPool,
        standing: app.standing ?? null,
        status: app.status ?? 'in_progress',
        grad_year: app.grad_year ?? 0,
        majors: app.majors ?? null,
        headshot_url: headshot?.storage_path ?? undefined,
      }
    }),
    hosts: (row.pnm_group_hosts ?? []).map((host: any) => {
      const user = host.users ?? {}
      return {
        member_id: host.member_id,
        full_name: user.full_name ?? 'Member',
        email: user.email ?? '',
      }
    }),
  }))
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
  const { data, error } = await supabase.rpc('generate_pnm_groups', {
    p_cycle: cycleId,
    p_stage: stage,
    p_size: size,
  })

  if (error) throw new Error(error.message)
  return data as GenerateGroupsResult
}

export async function claimPnmGroupReviews(groupId: string): Promise<ClaimGroupResult> {
  const { data, error } = await supabase.rpc('claim_pnm_group_reviews', {
    p_group: groupId,
  })

  if (error) throw new Error(error.message)
  return data as ClaimGroupResult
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
  const { data, error } = await supabase.rpc('reset_pnm_groups', {
    p_cycle: cycleId,
    p_stage: stage,
  })

  if (error) throw new Error(error.message)
  return data as ResetGroupsResult
}
