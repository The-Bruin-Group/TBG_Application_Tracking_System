/**
 * Shared domain types.
 * Fields are snake_case on purpose: these mirror the database columns and
 * Cloudflare Worker Hono API models, ensuring seamless type alignment without key remapping.
 */

export type Role = 'admin' | 'member' | 'applicant'

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  member: 'Club member',
  applicant: 'Applicant',
}

/** Ordered stages of the recruitment funnel. */
export type Stage =
  | 'application'
  | 'coffee_chat'
  | 'group_showcase'
  | 'final_round'
  | 'decision'

/**
 * Every event, in order: an applicant attends a Group Showcase and then a Final
 * Round interview, each with its own rubric, reviews and staff sign-up. The two
 * are one round of the cycle, so for rounds use COHORT_STAGES.
 */
export const STAGE_ORDER: Stage[] = [
  'application',
  'coffee_chat',
  'group_showcase',
  'final_round',
  'decision',
]

/**
 * The rounds: what a cycle runs and where a candidate stands. Group Showcase and
 * Final Round are one gate here -- nobody is cut between them, so they share a
 * round, represented by `group_showcase`. Neither an application nor a cycle is
 * ever at `final_round`. Use this for the cycle controls and the applicant
 * funnel: stage filters, the advance action, per-stage occupancy, and "reached
 * each stage" counts.
 */
export const COHORT_STAGES: Stage[] = [
  'application',
  'coffee_chat',
  'group_showcase',
  'decision',
]

export const STAGE_LABELS: Record<Stage, string> = {
  application: 'Application',
  coffee_chat: 'Coffee Chat',
  group_showcase: 'Group Showcase',
  final_round: 'Final Round',
  decision: 'Decision',
}

/** The name of a cycle's round, where Showcase and Final Round are one. */
export const roundLabel = (stage: Stage): string =>
  stage === 'group_showcase' || stage === 'final_round' ? 'Showcase & Final Round' : STAGE_LABELS[stage]

/**
 * Whether someone got through `round` by advancing. Nobody advances out of
 * Showcase & Final Round: they are accepted or rejected, and either one moves them
 * to Decision, so there it is their status that says which.
 */
export function advancedFrom(app: { stage: Stage }, round: Stage): boolean {
  const place = (s: Stage) => COHORT_STAGES.indexOf(s === 'final_round' ? 'group_showcase' : s)
  return place(round) < place('group_showcase') && place(app.stage) > place(round)
}

/**
 * Whether a stage reveals candidate identity. The application round is
 * name-blind; every later round (coffee chat onward) reveals names — and, per
 * the headshot rules, faces in the candidate avatar. See Avatar.
 */
export function stageRevealsIdentity(stage: Stage): boolean {
  return stage !== 'application'
}

/** The rounds reviewers score in person, with a rubric. */
export const LIVE_ROUNDS: Stage[] = ['coffee_chat', 'group_showcase', 'final_round']

export function isLiveRound(stage: Stage | null): boolean {
  return stage !== null && LIVE_ROUNDS.includes(stage)
}

/**
 * Where the "review now" style shortcuts should land for a given round.
 *
 * Grading is not one screen. The application round is pairwise (`/compare`).
 * Coffee chat and group showcase are graded a group at a time on `/grade`,
 * which opens the group you host or, if you host none, lists the groups to
 * choose from — for admins and members alike. The final round grades off one
 * shared queue. Once the cycle reaches the decision round there is nothing
 * left to grade -- admins deliberate, members only have the roster.
 */
export function reviewRouteForStage(stage: Stage, role: Role): string {
  switch (stage) {
    case 'application':
      return '/compare'
    case 'coffee_chat':
    case 'group_showcase':
    case 'final_round':
      return '/grade'
    case 'decision':
      return role === 'admin' ? '/deliberation' : '/applicants'
  }
}

/** Where an applicant stands inside their current stage. */
export type ApplicationStatus =
  | 'in_progress'
  | 'accepted'
  | 'rejected'
  | 'withdrawn'

/**
 * The subset a deliberation decision may set. Mirrors the server's
 * DecisionStatusEnum, which is what /api/deliberation/status now accepts — the
 * other two statuses reach the column by their own routes (advance and reset
 * write `in_progress`, the candidate's own withdrawal writes `withdrawn`).
 * Narrowing the call signatures means an invalid decision fails to compile
 * rather than coming back as a 400.
 */
export type DecisionStatus = Extract<ApplicationStatus, 'accepted' | 'rejected'>

export interface User {
  id: string
  /** Generated in Postgres from first + last; read-only here. */
  full_name: string
  first_name?: string
  last_name?: string
  email: string
  role: Role
  ucla_uid?: string
  /** Object name in the private `avatars` bucket; sign it before display. */
  avatar_path?: string | null
}

/**
 * A staff member's written endorsement of a single candidate. Each staff member
 * (admin or club member) gets exactly one referral per cycle. Surfaced on the
 * Applicants screen during the application round.
 */
export interface Referral {
  id: string
  cycle_id: string
  application_id: string
  author_id: string
  /** Resolved from `users` for display — who wrote the referral. */
  author_name: string
  body: string
  created_at: string
}

// ---------------------------------------------------------------------------
// Application pools
// ---------------------------------------------------------------------------

/**
 * Application-stage comparisons are ranked inside pools so freshmen are not
 * judged on the same experience baseline as sophomores, juniors, and seniors.
 */
export type ApplicantPool = 'freshman' | 'sophomore_plus'

/** What a coffee chat or showcase group holds: one pool, or both. */
export type GroupPool = ApplicantPool | 'mixed'

export const GROUP_POOL_LABELS: Record<GroupPool, string> = {
  freshman: 'Freshman',
  sophomore_plus: 'Sophomore+',
  mixed: 'Mixed',
}

/**
 * Granular academic cohort levels for accurate peer-to-peer resume comparisons.
 */
export type GradeCohort =
  | 'freshman'
  | 'sophomore'
  | 'junior'
  | 'junior_transfer'
  | 'senior'

export const GRADE_COHORT_LABELS: Record<GradeCohort, string> = {
  freshman: 'Freshman',
  sophomore: 'Sophomore',
  junior: 'Junior',
  junior_transfer: 'Junior Transfer',
  senior: 'Senior',
}

// ---------------------------------------------------------------------------
// Applications
// ---------------------------------------------------------------------------

/** One written prompt + answer. Scores key off `prompt_id`, never the text. */
export interface EssayResponse {
  prompt_id: string
  prompt: string
  answer: string
}

/** Academic standing — driven by how many years the applicant has been at UCLA. */
export type Standing = 'freshman' | 'sophomore' | 'junior' | 'senior'

export const STANDING_LABELS: Record<Standing, string> = {
  freshman: '0 – 1 Years (Freshman)',
  sophomore: '1 – 2 Years (Sophomore)',
  junior: '2 – 3 Years (Junior)',
  senior: '3 – 4+ Years (Senior)',
}

export type DocumentKind = 'resume' | 'name_blocked_resume' | 'headshot'

/** Mirrors the `document_sync_status` enum in db/schema.sql. */
export type DocumentSyncStatus = 'pending' | 'ready' | 'failed'

/** Whether a reported GPA is from high school or college. */
export type GpaType = 'high_school' | 'college'

/** Where an applicant first heard about The Bruin Group. Multi-select on the form. */
export type HearAbout = 'friend' | 'tbg_event' | 'eaf' | 'social_media' | 'other'

export const HEAR_ABOUT_LABELS: Record<HearAbout, string> = {
  friend: 'Friend or current member',
  tbg_event: 'TBG Professional Event',
  eaf: 'Enormous Activity Fair',
  social_media: 'Social media',
  other: 'Other',
}

export interface Application {
  id: string
  applicant_id: string
  ucla_uid?: string
  full_name: string
  first_name?: string
  middle_name?: string
  last_name?: string
  email: string
  phone?: string
  /** Graduation year, e.g. 2028. */
  grad_year: number
  standing?: Standing
  cohort?: GradeCohort
  pool?: ApplicantPool
  major: string
  majors?: string
  minor?: string
  /** Null when the applicant reported no GPA. Never coerce it — 0 is a real GPA. */
  gpa: number | null
  /** Whether `gpa` is a high-school or college GPA — a freshman in a fall cycle reports HS. */
  gpa_type?: GpaType
  hear_about?: HearAbout[]
  resume_filename?: string
  name_blocked_resume_filename?: string
  name_blocked_resume_url?: string
  headshot_filename?: string
  /** The photo itself, for showing one at a time. Lists use the thumbnail (lib/headshots.ts). */
  /** What the applicant's own form sends back, so a save from an out-of-date page is refused. */
  version?: string
  headshot_url?: string
  headshot_thumb_url?: string
  /**
   * Whether each document's file is in the bucket. Only an old spreadsheet
   * import can be anything but 'ready': its file was never copied across, which
   * is distinct from the document never having been provided.
   */
  resume_sync_status?: DocumentSyncStatus
  name_blocked_resume_sync_status?: DocumentSyncStatus
  /**
   * Grading queue only: whether `resume_url` is the name-blocked resume. The
   * Worker picks the one resume a grader may see, so the screen never chooses.
   */
  resume_is_name_blocked?: boolean
  submitted_at: string
  stage: Stage
  status: ApplicationStatus
  resume_url: string
  responses: EssayResponse[]
  /** Member ids responsible for reviewing this application. */
  assigned_reviewer_ids: string[]
  /**
   * Admins' roster only: rejected at intake as a junior or senior (#171) and
   * still rejected. Lets an admin check the list before decisions go out.
   */
  auto_rejected?: boolean
  /** Admins' roster only: in the cycle's current round, undecided, with no reviewer assigned for it. */
  needs_reviewer?: boolean
  /** Admins' roster only: why the applicant said they withdrew, if they said. */
  withdrawal_reason?: string
}

// ---------------------------------------------------------------------------
// Grading
// ---------------------------------------------------------------------------

/**
 * The reviewer-safe application payload for name-blind pairwise comparison.
 * It deliberately omits name, email, phone, regular resume, and headshot. The backend must enforce this boundary.
 */
export interface PairwiseApplicationSummary {
  id: string
  display_code: string
  applicant_pool: ApplicantPool
  standing?: Standing
  cohort: GradeCohort
  grad_year: number
  major: string
  /** Null when the applicant reported no GPA. */
  gpa: number | null
  name_blocked_resume_url: string
  name_blocked_resume_sync_status?: DocumentSyncStatus
  responses: EssayResponse[]
  submitted_at: string
}

export type PairwiseComparisonReason =
  | 'resume'
  | 'why_tbg'
  | 'why_consulting'
  | 'overall'

/**
 * One assigned name-blind comparison. The reviewer chooses which application is
 * stronger; calibrated ranking can then be computed from many overlapping,
 * incomplete comparisons without every member reading every file.
 */
export interface PairwiseComparison {
  id: string
  reviewer_id: string
  stage: 'application'
  pool: ApplicantPool
  application_a_id: string
  application_b_id: string
  winner_application_id: string | null
  reason_tags: PairwiseComparisonReason[]
  notes: string
  submitted_at: string | null
}

export interface PairwiseComparisonQueueItem {
  comparison: PairwiseComparison
  application_a: PairwiseApplicationSummary
  application_b: PairwiseApplicationSummary
}

export interface PairwiseAssignmentReviewerLoad {
  reviewer: User
  assigned: number
  submitted: number
  open: number
}

export interface PairwiseAssignmentSummary {
  pool: ApplicantPool | 'all'
  target_comparisons_per_applicant: number
  created: number
  /** Rows whose reviewer changed in the last rebalance pass (0 for generation). */
  moved?: number
  total: number
  submitted: number
  open: number
  total_applicants: number
  /** Groups within a pool that no comparison links to the rest of it. */
  disconnected_groups: number
  disconnected_applicant_ids: string[]
  low_coverage_applicant_ids: string[]
  reviewer_load: PairwiseAssignmentReviewerLoad[]
}

/**
 * One reviewer's pass over one application, at one round.
 *
 * `scores` is keyed by category id — and the categories depend on the round: a
 * resume screen scores the resume and each written response, while an interview
 * round scores things like structure and communication. The category set for a
 * stage lives in `ROUND_CONFIG`, so this type stays round-agnostic.
 */
export interface Review {
  id: string
  application_id: string
  reviewer_id: string
  stage: Stage
  /** category id → 1–5, null until that category is scored. */
  scores: Record<string, number | null>
  /**
   * Free-text notes keyed by note-field id. Every interview round has the one
   * `notes` field (coffee chat and group showcase had three prompts until
   * migration 20260915000000 merged them); the field set for a stage lives in
   * `ROUND_CONFIG.noteFields`.
   */
  note_fields: Record<string, string>
  /** Only on the caller's own reviews. */
  updated_at?: string
  submitted_at: string | null
}

/** The most one note field may hold. Mirrors the server's `NOTE_MAX_LENGTH`. */
export const NOTE_MAX_LENGTH = 20000

/**
 * How much room is left before the counter turns amber.
 *
 * A flat remainder rather than a fraction of the cap: the warning is there to
 * say "wrap up", and how much is left is what tells you that. At 10% of 20,000
 * the amber stretch would be the last 2,000 characters, roughly 300 words of
 * being warned about nothing.
 */
export const NOTE_WARN_REMAINING = 500

/**
 * Live preview only — NOT the authority.
 *
 * Scoring moved into Postgres (`review_scores.overall_score`). This exists so the
 * grading screen can echo an average back as the reviewer clicks, before
 * anything is saved. Every persisted or displayed-elsewhere score must come from
 * the database, or two screens will eventually disagree.
 *
 * @see client/src/api/scoring.ts
 */
export function overallScore(review: Review): number | null {
  const parts = Object.values(review.scores).filter(
    (n): n is number => typeof n === 'number',
  )
  if (parts.length === 0) return null
  return parts.reduce((sum, n) => sum + n, 0) / parts.length
}

/**
 * Live preview only — NOT the authority. See `overallScore` above; the real
 * answer is `review_scores.is_complete`, which reads the round's categories from
 * `round_categories` rather than from a list passed in by a caller.
 */
export function isComplete(review: Review, categoryIds: string[]): boolean {
  if (categoryIds.length === 0) return false
  return categoryIds.every((id) => typeof review.scores[id] === 'number')
}

/** One band of a scoring rubric — what a given score is supposed to mean. */
export interface RubricBand {
  score: number
  title: string
  detail: string
}

/** One thing a reviewer scores in a given round. */
export interface GradeCategory {
  id: string
  label: string
}

/** One free-text note box shown on the grading surface for a round. */
export interface NoteField {
  id: string
  label: string
  placeholder?: string
}

export interface RoundConfig {
  title: string
  surface: 'application' | 'interview' | 'notes' | 'none'
  categories: GradeCategory[]
  guidance: RubricBand[]
  noteFields: NoteField[]
}

/** A deliberation vote (#198). Not voting is how someone abstains. */
export type VoteChoice = 'yes' | 'no'

export const VOTE_LABELS: Record<VoteChoice, string> = { yes: 'Yes', no: 'No' }

/** Generic 1–5 guidance shown on live interview rounds. */
export const INTERVIEW_RUBRIC: RubricBand[] = [
  { score: 5, title: 'High', detail: '' },
  { score: 4, title: 'High Maybe', detail: '' },
  { score: 3, title: 'Maybe', detail: '' },
  { score: 2, title: 'Low Maybe', detail: '' },
  { score: 1, title: 'Low', detail: '' },
]

/**
 * What each round grades by default. Single source of truth for rubric categories and note fields.
 */
export const ROUND_CONFIG: Record<Stage, RoundConfig> = {
  application: {
    // Round 1 evaluates candidates via pairwise comparisons (/compare), not rubric scoring.
    title: 'Resume screen',
    surface: 'none',
    categories: [],
    guidance: [],
    noteFields: [],
  },
  coffee_chat: {
    title: 'Coffee chat',
    surface: 'notes',
    categories: [
      { id: 'overall', label: 'Overall Rating' },
    ],
    guidance: INTERVIEW_RUBRIC,
    noteFields: [
      { id: 'notes', label: 'Notes', placeholder: 'Your notes' },
    ],
  },
  group_showcase: {
    title: 'Group showcase',
    surface: 'notes',
    categories: [
      { id: 'overall', label: 'Overall Rating' },
    ],
    guidance: INTERVIEW_RUBRIC,
    noteFields: [
      { id: 'notes', label: 'Notes', placeholder: 'Your notes' },
    ],
  },
  final_round: {
    title: 'Final round',
    surface: 'interview',
    categories: [
      { id: 'resume_walkthrough', label: 'Walk Me Through Your Resume' },
      { id: 'behavioral', label: 'Behavioral' },
      { id: 'case', label: 'Case' },
    ],
    guidance: INTERVIEW_RUBRIC,
    noteFields: [{ id: 'notes', label: 'Notes', placeholder: 'Your notes' }],
  },
  decision: {
    title: 'Decision',
    surface: 'none',
    categories: [
      { id: 'overall', label: 'Overall Rating' },
    ],
    guidance: [],
    noteFields: [{ id: 'notes', label: 'Notes' }],
  },
}

/**
 * The categories to show for one saved review. Usually the round's current
 * ones, but a round's categories can change between cycles (Final Round went
 * from one "Overall Rating" to three sections), so a review scored under the
 * old set falls back to the keys it actually carries rather than showing a
 * row of blanks.
 */
export function reviewCategories(stage: Stage, scores: Record<string, number | null>): GradeCategory[] {
  const configured = ROUND_CONFIG[stage]?.categories ?? []
  if (configured.some((c) => c.id in scores)) return configured
  return Object.keys(scores).map((id) => ({
    id,
    label: id === 'overall' ? 'Overall Rating' : id,
  }))
}

/** One entry in the applicant-facing status timeline. */
export interface TimelineEvent {
  stage: Stage
  state: 'complete' | 'current' | 'upcoming'
  occurred_at: string | null
  detail: string | null
}

// ---------------------------------------------------------------------------
// Cycle
// ---------------------------------------------------------------------------

/**
 * One recruitment cycle. `current_stage` is the round the club as a whole is
 * running — deliberately distinct from any individual applicant's `stage`.
 * Advancing it is an admin action; see `advanceCycle` in the API.
 */
export type Season = 'fall' | 'winter' | 'spring'

export const SEASON_LABELS: Record<Season, string> = {
  fall: 'Fall',
  winter: 'Winter',
  spring: 'Spring',
}

export type RoundPhase = 'setup' | 'grading' | 'deliberation' | 'closed'

export const ROUND_PHASE_LABELS: Record<RoundPhase, string> = {
  setup: 'Setup',
  grading: 'Grading',
  deliberation: 'Deliberation',
  closed: 'Closed',
}

export interface FormStep {
  id: string
  title: string
  description: string
  fields: string[]
}

export interface FormLayout {
  steps: FormStep[]
  /** Help text an admin changed on a standard field, by field name. */
  help?: Record<string, string>
}

export interface Cycle {
  id: string
  name: string
  /** Which term this cycle runs in — decides whether freshmen report HS or college GPA. */
  season: Season
  /** Academic year the cycle belongs to. Unique together with `season`. */
  year: number
  /**
   * The one cycle the club is currently running. Exactly one at a time, enforced
   * by a partial unique index — distinct from whichever cycle an admin happens
   * to be looking at.
   */
  is_active: boolean
  current_stage: Stage
  current_phase: RoundPhase
  applications_open_at: string
  applications_close_at: string
  round_started_at: string
  round_ends_at: string
  decisions_release_at: string
  field_config?: Record<string, any>
  /** The application form's steps. Null means the standard ones (lib/formLayout.ts). */
  form_layout?: FormLayout | null
}

/** Where a stage sits relative to the cycle's current round. */
export type StageState = 'complete' | 'active' | 'draft'

export function stageState(stage: Stage, current: Stage): StageState {
  const delta = STAGE_ORDER.indexOf(stage) - STAGE_ORDER.indexOf(current)
  return delta < 0 ? 'complete' : delta === 0 ? 'active' : 'draft'
}
