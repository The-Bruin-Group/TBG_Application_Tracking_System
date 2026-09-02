import { supabase } from '../lib/supabase'
import type { ApplicantPool, ReviewerProgress, Stage } from '../types'

/**
 * Scoring reads.
 *
 * Nothing in here computes a score. Every number is produced by Postgres —
 * `review_scores`, `application_scores`, `application_rankings()`,
 * `reviewer_progress()` — so a SQL query, an export, and the UI cannot disagree
 * about who ranks where. These functions only fetch and type the results.
 */

export interface ReviewScore {
  review_id: string
  application_id: string
  reviewer_id: string
  stage: Stage
  submitted_at: string | null
  overall_score: number | null
  scored_count: number
  category_count: number
  is_complete: boolean
}

export interface ApplicationScore {
  application_id: string
  cycle_id: string
  stage: Stage
  complete_reviews: number
  total_reviews: number
  mean_score: number | null
  low_score: number | null
  high_score: number | null
}

export interface RankingRow {
  application_id: string
  pool: ApplicantPool
  rank: number
  score: number
  wins: number
  losses: number
  comparison_count: number
  uncertainty: number
}

export interface ReviewerProgressRow {
  reviewer_id: string
  full_name: string
  email: string
  role: 'admin' | 'member' | 'applicant'
  assigned: number
  complete: number
  in_progress: number
  not_started: number
  mean_score: number | null
  last_activity_at: string | null
}

export interface PairwiseProgressRow {
  reviewer_id: string
  full_name: string
  email: string
  role: 'admin' | 'member' | 'applicant'
  assigned: number
  submitted: number
  open: number
  last_activity_at: string | null
}

export interface PairwiseReviewerProgress {
  reviewer: {
    id: string
    full_name: string
    email: string
    role: 'admin' | 'member' | 'applicant'
  }
  assigned: number
  submitted: number
  open: number
  last_activity_at: string | null
}

export interface RoundCategory {
  stage: Stage
  key: string
  label: string
  position: number
}

export interface RubricBand {
  stage: Stage
  category_key: string | null
  score: number
  title: string
  detail: string
}

export interface FunnelRow {
  stage: Stage
  reached: number
  active: number
  rejected: number
}

/** Postgres returns numerics as strings to avoid precision loss in JSON. */
const num = (v: unknown): number | null =>
  v === null || v === undefined ? null : Number(v)

export async function getReviewScores(filter?: {
  applicationId?: string
  reviewerId?: string
  stage?: Stage
}): Promise<ReviewScore[]> {
  let query = supabase.from('review_scores').select('*')
  if (filter?.applicationId) query = query.eq('application_id', filter.applicationId)
  if (filter?.reviewerId) query = query.eq('reviewer_id', filter.reviewerId)
  if (filter?.stage) query = query.eq('stage', filter.stage)

  const { data, error } = await query
  if (error) throw new Error(error.message)
  return (data ?? []).map((r) => ({ ...r, overall_score: num(r.overall_score) }) as ReviewScore)
}

export async function getApplicationScores(
  cycleId: string,
  stage?: Stage,
): Promise<ApplicationScore[]> {
  let query = supabase.from('application_scores').select('*').eq('cycle_id', cycleId)
  if (stage) query = query.eq('stage', stage)

  const { data, error } = await query
  if (error) throw new Error(error.message)
  return (data ?? []).map(
    (r) =>
      ({
        ...r,
        mean_score: num(r.mean_score),
        low_score: num(r.low_score),
        high_score: num(r.high_score),
      }) as ApplicationScore,
  )
}

/** Bradley-Terry strength within a pool, computed server-side. */
export async function getApplicationRankings(
  cycleId: string,
  pool?: ApplicantPool,
): Promise<RankingRow[]> {
  const { data, error } = await supabase.rpc('application_rankings', {
    p_cycle: cycleId,
    p_pool: pool ?? null,
  })
  if (error) throw new Error(error.message)
  return (data ?? []).map(
    (r: RankingRow) =>
      ({
        ...r,
        score: Number(r.score),
        uncertainty: Number(r.uncertainty),
      }) as RankingRow,
  )
}

/**
 * Returned in the existing `ReviewerProgress` shape — nested `reviewer` and all —
 * so the scoreboard needed only its import swapped, not a rewrite.
 */
export async function getReviewerProgress(cycleId: string): Promise<ReviewerProgress[]> {
  const { data, error } = await supabase.rpc('reviewer_progress', { p_cycle: cycleId })
  if (error) throw new Error(error.message)

  return ((data ?? []) as ReviewerProgressRow[]).map((r) => ({
    reviewer: {
      id: r.reviewer_id,
      full_name: r.full_name,
      email: r.email,
      role: r.role,
    },
    assigned: r.assigned,
    complete: r.complete,
    in_progress: r.in_progress,
    not_started: r.not_started,
    mean_score: num(r.mean_score),
    last_activity_at: r.last_activity_at,
  }))
}

/**
 * Per-reviewer progress for the resume round, where evaluation is pairwise
 * comparison rather than 1-5 scoring. Assigned vs. submitted comparisons, no
 * mean score — see pairwise_reviewer_progress() in the schema. Pass `pool` to
 * scope the counts to one pool (omit for the whole cycle).
 */
export async function getPairwiseReviewerProgress(
  cycleId: string,
  pool?: ApplicantPool,
): Promise<PairwiseReviewerProgress[]> {
  const { data, error } = await supabase.rpc('pairwise_reviewer_progress', {
    p_cycle: cycleId,
    p_pool: pool ?? null,
  })
  if (error) throw new Error(error.message)

  return ((data ?? []) as PairwiseProgressRow[]).map((r) => ({
    reviewer: {
      id: r.reviewer_id,
      full_name: r.full_name,
      email: r.email,
      role: r.role,
    },
    assigned: r.assigned,
    submitted: r.submitted,
    open: r.open,
    last_activity_at: r.last_activity_at,
  }))
}

export async function getFunnelCounts(cycleId: string): Promise<FunnelRow[]> {
  const { data, error } = await supabase.rpc('funnel_counts', { p_cycle: cycleId })
  if (error) throw new Error(error.message)
  return (data ?? []) as FunnelRow[]
}

/** What this round scores, and what each 1-5 is supposed to mean. */
export async function getRoundCategories(
  cycleId: string,
  stage?: Stage,
): Promise<RoundCategory[]> {
  let query = supabase
    .from('round_categories')
    .select('stage, key, label, position')
    .eq('cycle_id', cycleId)
    .order('position')
  if (stage) query = query.eq('stage', stage)

  const { data, error } = await query
  if (error) throw new Error(error.message)
  return (data ?? []) as RoundCategory[]
}

export async function getRubricBands(cycleId: string, stage?: Stage): Promise<RubricBand[]> {
  let query = supabase
    .from('rubric_bands')
    .select('stage, category_key, score, title, detail')
    .eq('cycle_id', cycleId)
    .order('score', { ascending: false })
  if (stage) query = query.eq('stage', stage)

  const { data, error } = await query
  if (error) throw new Error(error.message)
  return (data ?? []) as RubricBand[]
}

/** One candidate's round score, plain and reviewer-bias-adjusted. */
export interface AdjustedScore {
  application_id: string
  raw_mean: number | null
  adjusted_mean: number | null
  adjustment: number | null
  n_reviews: number
}

/**
 * Reviewer-bias-adjusted round scores from the two-way additive model
 * (see migration 028). Staff-only; computed in Postgres so the UI and an export
 * can never disagree.
 */
export async function getAdjustedScores(
  cycleId: string,
  stage: Stage,
): Promise<AdjustedScore[]> {
  const { data, error } = await supabase.rpc('application_scores_adjusted', {
    p_cycle: cycleId,
    p_stage: stage,
  })
  if (error) throw new Error(error.message)
  return ((data ?? []) as AdjustedScore[]).map((r) => ({
    ...r,
    raw_mean: num(r.raw_mean),
    adjusted_mean: num(r.adjusted_mean),
    adjustment: num(r.adjustment),
  }))
}

/** Aggregated note text per candidate for a round — the word-cloud corpus. */
export interface RoundNote {
  application_id: string
  notes: string
}

/**
 * Every candidate's submitted note text for a round, one row each. The drawer
 * uses the target candidate's row as the document and the rest as the TF-IDF
 * corpus. Staff-only (security-definer), since a member can otherwise read only
 * their own reviews.
 */
export async function getRoundReviewNotes(
  cycleId: string,
  stage: Stage,
): Promise<RoundNote[]> {
  const { data, error } = await supabase.rpc('round_review_notes', {
    p_cycle: cycleId,
    p_stage: stage,
  })
  if (error) throw new Error(error.message)
  return (data ?? []) as RoundNote[]
}
