/**
 * Shared domain types.
 *
 * Fields are snake_case on purpose: these mirror the Pydantic response models
 * the FastAPI backend will return, so swapping the mock API for real fetch
 * calls needs no key remapping.
 */

export type Role = 'admin' | 'member' | 'applicant'

/** Ordered stages of the recruitment funnel. */
export type Stage =
  | 'application'
  | 'coffee_chat'
  | 'group_showcase'
  | 'final_round'
  | 'decision'

/**
 * Every phase the cycle runs, in order. This is the *event* axis: the club runs
 * a Group Showcase and then a Final Round, and an applicant attends both.
 */
export const STAGE_ORDER: Stage[] = [
  'application',
  'coffee_chat',
  'group_showcase',
  'final_round',
  'decision',
]

/**
 * The *cohort* axis: which round a candidate belongs to. Group Showcase and
 * Final Round are one gate here -- nobody is cut between them, so they share a
 * cohort, represented by `group_showcase`. An application never sits at
 * `final_round`. Use this for the applicant funnel: stage filters, the advance
 * action, per-stage occupancy, and "reached each stage" counts.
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

/**
 * Whether a stage reveals candidate identity. The application round is
 * name-blind; every later round (coffee chat onward) reveals names — and, per
 * the headshot rules, faces in the candidate avatar. See Avatar.
 */
export function stageRevealsIdentity(stage: Stage): boolean {
  return stage !== 'application'
}

/** Where an applicant stands inside their current stage. */
export type ApplicationStatus =
  | 'in_progress'
  | 'advanced'
  | 'accepted'
  | 'rejected'
  | 'withdrawn'

export interface User {
  id: string
  full_name: string
  email: string
  role: Role
  ucla_uid?: string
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
// Demographics
// ---------------------------------------------------------------------------

/**
 * Self-reported and optional. This data exists for aggregate reporting only —
 * it is deliberately kept off the grading screen and out of every reviewer-facing
 * payload so it cannot influence a score. The backend should enforce that with a
 * separate admin-only endpoint rather than trusting the client.
 */
export type Gender = 'woman' | 'man' | 'nonbinary' | 'self_described' | 'undisclosed'

export const GENDER_LABELS: Record<Gender, string> = {
  woman: 'Woman',
  man: 'Man',
  nonbinary: 'Nonbinary',
  self_described: 'Self-described',
  undisclosed: 'Prefer not to say',
}

export type RaceEthnicity =
  | 'asian'
  | 'black'
  | 'hispanic_latino'
  | 'mena'
  | 'native_american'
  | 'pacific_islander'
  | 'white'
  | 'undisclosed'

export const RACE_LABELS: Record<RaceEthnicity, string> = {
  asian: 'Asian',
  black: 'Black or African American',
  hispanic_latino: 'Hispanic or Latino',
  mena: 'Middle Eastern or North African',
  native_american: 'Native American or Alaska Native',
  pacific_islander: 'Native Hawaiian or Pacific Islander',
  white: 'White',
  undisclosed: 'Prefer not to say',
}

export type School =
  | 'letters_science'
  | 'engineering'
  | 'arts_architecture'
  | 'music'
  | 'theater_film'
  | 'nursing'
  | 'undisclosed'

export const SCHOOL_LABELS: Record<School, string> = {
  letters_science: 'Letters & Science',
  engineering: 'Samueli Engineering',
  arts_architecture: 'Arts & Architecture',
  music: 'Herb Alpert Music',
  theater_film: 'Theater, Film & TV',
  nursing: 'Nursing',
  undisclosed: 'Prefer not to say',
}

export type FirstGen = 'yes' | 'no' | 'undisclosed'

export const FIRST_GEN_LABELS: Record<FirstGen, string> = {
  yes: 'First-generation',
  no: 'Not first-generation',
  undisclosed: 'Prefer not to say',
}

export interface Demographics {
  gender: Gender
  /** Multi-select; `['undisclosed']` when they declined. */
  race_ethnicity: RaceEthnicity[]
  first_gen: FirstGen
  school: School
}

// ---------------------------------------------------------------------------
// Application pools
// ---------------------------------------------------------------------------

/**
 * Application-stage comparisons are ranked inside pools so freshmen are not
 * judged on the same experience baseline as sophomores, juniors, and seniors.
 */
export type ApplicantPool = 'freshman' | 'sophomore_plus'

export const APPLICANT_POOL_LABELS: Record<ApplicantPool, string> = {
  freshman: 'Freshman',
  sophomore_plus: 'Sophomore+',
}
export const POOL_LABELS = APPLICANT_POOL_LABELS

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

export function deriveGradeCohort(
  standing: Standing | string | null | undefined,
  gradYear: number | null | undefined,
  referenceYear: number,
): GradeCohort {
  if (standing === 'junior_transfer') return 'junior_transfer'
  if (standing === 'freshman') {
    // If attended 0-1 years at UCLA but graduating within 2 years, they are a Junior Transfer
    if (gradYear && gradYear <= referenceYear + 2) {
      return 'junior_transfer'
    }
    return 'freshman'
  }
  if (standing === 'sophomore') return 'sophomore'
  if (standing === 'junior') return 'junior'
  if (standing === 'senior') return 'senior'

  // Fallback if standing was not recorded
  if (gradYear) {
    const diff = gradYear - referenceYear
    if (diff >= 4) return 'freshman'
    if (diff === 3) return 'sophomore'
    if (diff === 2) return 'junior'
    return 'senior'
  }

  return 'freshman'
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

/** Whether a reported GPA is from high school or college. */
export type GpaType = 'high_school' | 'college'

export const GPA_TYPE_LABELS: Record<GpaType, string> = {
  high_school: 'High School GPA',
  college: 'College GPA',
}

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
  gpa: number
  /** Whether `gpa` is a high-school or college GPA — a freshman in a fall cycle reports HS. */
  gpa_type?: GpaType
  hear_about?: HearAbout[]
  resume_filename?: string
  name_blocked_resume_filename?: string
  name_blocked_resume_url?: string
  headshot_filename?: string
  /** Raw headshot URL (usually a Google Drive link). The Avatar derives a small
   *  thumbnail from it — the full image is never streamed. */
  headshot_url?: string
  submitted_at: string
  decision_notified_at?: string
  stage: Stage
  status: ApplicationStatus
  resume_url: string
  responses: EssayResponse[]
  /** Member ids responsible for reviewing this application. */
  assigned_reviewer_ids: string[]
  additional_comments?: string
  /**
   * Present only on admin-scoped responses. The reviewer-facing endpoints must
   * omit this entirely — see the note on `Demographics`.
   */
  demographics?: Demographics
}

// ---------------------------------------------------------------------------
// Grading
// ---------------------------------------------------------------------------

/**
 * The reviewer-safe application payload for name-blind pairwise comparison.
 * It deliberately omits name, email, phone, regular resume, headshot, and
 * demographics. The backend must enforce this boundary.
 */
export interface PairwiseApplicationSummary {
  id: string
  display_code: string
  applicant_pool: ApplicantPool
  standing?: Standing
  cohort: GradeCohort
  grad_year: number
  major: string
  gpa: number
  name_blocked_resume_url: string
  responses: EssayResponse[]
  submitted_at: string
}

export type PairwiseComparisonReason =
  | 'resume'
  | 'why_tbg'
  | 'why_consulting'
  | 'overall'

export const PAIRWISE_REASON_LABELS: Record<PairwiseComparisonReason, string> = {
  resume: 'Stronger resume',
  why_tbg: 'Stronger Why TBG',
  why_consulting: 'Stronger Why Consulting',
  overall: 'Stronger overall',
}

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
  connected_components: number
  largest_component_size: number
  disconnected_applicant_ids: string[]
  low_coverage_applicant_ids: string[]
  reviewer_load: PairwiseAssignmentReviewerLoad[]
}

/**
 * Admin-facing application ranking row. `score` is a pool-relative
 * Bradley-Terry strength estimate. Uncertainty lets admins see which candidates
 * need more comparisons.
 */
export interface CalibratedRanking {
  application_id: string
  pool: ApplicantPool
  rank: number
  score: number
  wins: number
  losses: number
  comparison_count: number
  uncertainty: number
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
   * Free-text notes keyed by note-field id. Which fields exist depends on the
   * round — a coffee chat has several prompts, most rounds have one — and the
   * field set for a stage lives in `ROUND_CONFIG.noteFields`.
   */
  note_fields: Record<string, string>
  submitted_at: string | null
}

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

/** Generic 1–5 guidance shown on live interview rounds. */
export const INTERVIEW_RUBRIC: RubricBand[] = [
  { score: 5, title: 'High', detail: 'Among the best you have seen this cycle. No reservations.' },
  { score: 4, title: 'High Maybe', detail: 'Clearly above bar. A minor gap at most.' },
  { score: 3, title: 'Maybe', detail: 'Fine, but nothing that separates them from the pool.' },
  { score: 2, title: 'Low Maybe', detail: 'A real concern you can name specifically.' },
  { score: 1, title: 'Low', detail: 'Would not move forward under any read.' },
]

/**
 * What each round grades by default. Single source of truth for rubric categories and note fields.
 */
export const ROUND_CONFIG: Record<Stage, RoundConfig> = {
  application: {
    title: 'Resume screen',
    surface: 'application',
    categories: [
      { id: 'resume', label: 'Resume' },
      { id: 'why_tbg', label: 'Why The Bruin Group?' },
      { id: 'why_consulting', label: 'Why Consulting?' },
    ],
    guidance: [],
    noteFields: [
      {
        id: 'notes',
        label: 'Notes',
        placeholder:
          'Strengths, flags, notable context — specific enough that someone who wasn’t there can follow your reasoning.',
      },
    ],
  },
  coffee_chat: {
    title: 'Coffee chat',
    surface: 'notes',
    categories: [
      { id: 'cc_motivation', label: 'Motivation & fit' },
      { id: 'cc_communication', label: 'Communication' },
      { id: 'cc_curiosity', label: 'Curiosity & questions' },
    ],
    guidance: INTERVIEW_RUBRIC,
    noteFields: [
      { id: 'cc_topics', label: 'What you talked about', placeholder: 'Topics, questions they raised, how the conversation went.' },
      { id: 'cc_impressions', label: 'Impressions & fit', placeholder: 'Motivation, communication, curiosity — your read on them.' },
      { id: 'cc_flags', label: 'Concerns / follow-ups', placeholder: 'Anything to probe in the group round, or reservations.' },
    ],
  },
  group_showcase: {
    title: 'Group showcase',
    surface: 'notes',
    categories: [
      { id: 'gi_collaboration', label: 'Collaboration' },
      { id: 'gi_problem_solving', label: 'Problem-solving' },
      { id: 'gi_communication', label: 'Communication' },
      { id: 'gi_leadership', label: 'Leadership' },
    ],
    guidance: INTERVIEW_RUBRIC,
    noteFields: [
      { id: 'gi_contribution', label: 'What they did in the group', placeholder: 'The role they took, how they contributed, moments they drove or held back.' },
      { id: 'gi_impressions', label: 'Impressions', placeholder: 'Collaboration, problem-solving, communication, leadership — your read on them.' },
      { id: 'gi_flags', label: 'Concerns / follow-ups', placeholder: 'Anything to probe in the final round, or reservations.' },
    ],
  },
  final_round: {
    title: 'Final round',
    surface: 'interview',
    categories: [
      { id: 'fi_structure', label: 'Structure' },
      { id: 'fi_analysis', label: 'Analysis' },
      { id: 'fi_business', label: 'Business sense' },
      { id: 'fi_communication', label: 'Communication' },
    ],
    guidance: INTERVIEW_RUBRIC,
    noteFields: [{ id: 'notes', label: 'Notes', placeholder: 'What stood out in the case.' }],
  },
  decision: {
    title: 'Decision',
    surface: 'none',
    categories: [
      { id: 'fi_structure', label: 'Structure' },
      { id: 'fi_analysis', label: 'Analysis' },
      { id: 'fi_business', label: 'Business sense' },
      { id: 'fi_communication', label: 'Communication' },
    ],
    guidance: [],
    noteFields: [{ id: 'notes', label: 'Notes' }],
  },
}

/** Score-key list for a round — what `isComplete` checks against. */
export function categoryIdsFor(stage: Stage): string[] {
  return ROUND_CONFIG[stage].categories.map((c) => c.id)
}

/** A scheduled coffee chat or interview slot. */
export interface InterviewSlot {
  id: string
  application_id: string
  stage: Stage
  scheduled_at: string
  location: string
  interviewer_names: string[]
  duration_mins?: number
}

/** One entry in the applicant-facing status timeline. */
export interface TimelineEvent {
  stage: Stage
  state: 'complete' | 'current' | 'upcoming'
  occurred_at: string | null
  detail: string | null
}

// ---------------------------------------------------------------------------
// Aggregates
// ---------------------------------------------------------------------------

/** One demographic dimension, counted per stage. Built by the API, not the UI. */
export interface DemographicBreakdown {
  dimension: string
  /** Category key → display label, in the order they should be stacked. */
  categories: { key: string; label: string }[]
  /** stage → category key → count of applicants who reached that stage. */
  by_stage: Record<Stage, Record<string, number>>
}

/** A reviewer's grading progress, for the admin progress screen. */
export interface ReviewerProgress {
  reviewer: User
  assigned: number
  complete: number
  in_progress: number
  not_started: number
  /** Mean overall score this reviewer gives — surfaces harsh/lenient graders. */
  mean_score: number | null
  last_activity_at: string | null
}

/** A club account plus the workload attached to it, for the team screen. */
export interface TeamMember {
  user: User
  assigned: number
  submitted: number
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
  target_class_size: number
  field_config?: Record<string, any>
}

/** Where a stage sits relative to the cycle's current round. */
export type StageState = 'complete' | 'active' | 'draft'

export function stageState(stage: Stage, current: Stage): StageState {
  const delta = STAGE_ORDER.indexOf(stage) - STAGE_ORDER.indexOf(current)
  return delta < 0 ? 'complete' : delta === 0 ? 'active' : 'draft'
}

/** One row of the admin home "needs attention" list. */
export interface AttentionItem {
  key: string
  title: string
  detail: string
  count: number
  tone: 'warn' | 'ok'
  /** Where clicking it should take you. */
  to: string
}

/** Everything the admin home screen renders, computed server-side. */
export interface AdminOverview {
  cycle: Cycle
  applicants: number
  in_round: number
  reviewed: number
  awaiting_review: number
  undecided: number
  graders_total: number
  graders_active: number
  graders_behind: number
  graders_not_started: number
  total_reviews: number
  attention: AttentionItem[]
}
