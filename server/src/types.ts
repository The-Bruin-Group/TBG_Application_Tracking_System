import { z } from 'zod'
import type { Actor } from './authz/actor'

/**
 * Refuse a body that lacks a field either of its two spellings could have given.
 * Throwing inside a transform escapes safeParse and becomes a 500.
 */
function missing(ctx: z.RefinementCtx, fields: Record<string, unknown>): never {
  for (const [field, value] of Object.entries(fields)) {
    if (!value) ctx.addIssue({ code: 'custom', path: [field], message: 'Required' })
  }
  return z.NEVER
}

export interface Fetcher {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
}

// Cloudflare Workers environment bindings
export interface Bindings {
  SUPABASE_URL?: string
  SUPABASE_ANON_KEY?: string
  SUPABASE_JWT_SECRET?: string
  // Service-role key — full DB/storage access, bypasses RLS. Set as a Worker
  // secret (`wrangler secret put SUPABASE_SERVICE_ROLE_KEY`), never a plain var.
  // Since stage 1 it is the key for every database and storage call: the Worker
  // authorizes the request (authz/policies.ts), then data/ runs it with this
  // key. It never leaves the Worker — not in a response, a log, or a signed URL.
  // /health counts the Worker unready without it.
  SUPABASE_SERVICE_ROLE_KEY?: string
  ALLOWED_ORIGINS?: string
  RESEND_API_KEY?: string
  /** The commit this Worker was deployed from, set by the deploy workflow. */
  DEPLOY_VERSION?: string
  ASSETS?: Fetcher
  /** Requests per account (middleware/rateLimit.ts). Set in wrangler.jsonc. */
  API_LIMIT?: RateLimit
  /** Emails and uploads per account. */
  COSTLY_LIMIT?: RateLimit
}

export interface User {
  id: string
  /**
   * The raw Postgres role claim ('authenticated' / 'anon'), not the app role —
   * that comes from public.users on every request (authz/actor.ts).
   */
  role?: string
  email?: string
  aud?: string
  exp?: number
}

export interface Variables {
  user: User
  token: string
  /** Set by actorMiddleware (authz/actor) — the users-table view of `user`. */
  actor: Actor
}

export interface AppContext {
  Bindings: Bindings
  Variables: Variables
}

// --- Enum types and schemas matching db/schema.sql ---

export const StandingEnum = z.enum(['freshman', 'sophomore', 'junior', 'senior'])
export type Standing = z.infer<typeof StandingEnum>

export const GpaTypeEnum = z.enum(['high_school', 'college'])
export type GpaType = z.infer<typeof GpaTypeEnum>

export const HearAboutEnum = z.enum(['friend', 'tbg_event', 'eaf', 'social_media', 'other'])


export const DocumentKindEnum = z.enum(['resume', 'name_blocked_resume', 'headshot'])
export type DocumentKind = z.infer<typeof DocumentKindEnum>

export const StageEnum = z.enum(['application', 'coffee_chat', 'group_showcase', 'final_round', 'decision'])
export type Stage = z.infer<typeof StageEnum>

export const AttendanceStageEnum = z.enum(['coffee_chat', 'group_showcase'])

// 'advanced' was a fifth value that nothing ever wrote — advancing moves the stage
// and resets status to 'in_progress'. Removed in migration 20260921000100.
export const ApplicationStatusEnum = z.enum(['in_progress', 'accepted', 'rejected', 'withdrawn'])

/**
 * The statuses a deliberation decision may set. Deliberately narrower than
 * ApplicationStatusEnum, which describes what the column can *hold* rather than
 * what a caller may *ask for* — the two are not the same question, and reusing
 * one enum for both quietly promoted every storable value into a valid input.
 *
 * Postgres already encodes this distinction: apply_candidate_transition
 * computes `v_decided := p_status in ('accepted', 'rejected')` and moves a
 * group-showcase candidate to the decision round only for those two. The other
 * two statuses have no coherent meaning here:
 *
 *   in_progress  belongs to /reset, which also puts the candidate at a stage;
 *                setting it here would un-decide someone and strand their round
 *   withdrawn    belongs to the candidate's own withdrawal, which checks for an
 *                already-withdrawn application and records the applicant as actor
 *
 * No client has ever sent either; this stops the endpoint accepting them on a
 * direct call. (It also refused 'advanced', until that value left the enum.)
 */
export const DecisionStatusEnum = z.enum(['accepted', 'rejected'])

export const RoleEnum = z.enum(['admin', 'member', 'applicant'])
export type Role = z.infer<typeof RoleEnum>

export const SeasonEnum = z.enum(['fall', 'winter', 'spring'])
export const RoundPhaseEnum = z.enum(['setup', 'grading', 'deliberation', 'closed'])

export const CycleCreateSchema = z.object({
  name: z.string().max(200),
  season: SeasonEnum,
  year: z.number().int().min(2000).max(2100),
  applications_open_at: z.string().datetime({ offset: true }),
  applications_close_at: z.string().datetime({ offset: true }),
  decisions_release_at: z.string().datetime({ offset: true }).nullable().optional(),
  activate: z.boolean().default(false),
  copy_questions_from: z.string().uuid().nullable().optional(),
})
export type CycleCreatePayload = z.infer<typeof CycleCreateSchema>

/** The two round controls an admin changes on a live cycle; nothing else is writable here. */
/**
 * The updated_at a page loaded, sent back so a save can tell whether it is out
 * of date. Null: there was nothing saved yet. Left out by a tab from before this
 * check, which then saves as it always did.
 */
const SeenVersion = z.string().datetime({ offset: true }).nullable().optional()

export const CycleUpdateSchema = z
  .object({
    current_stage: StageEnum.optional(),
    current_phase: RoundPhaseEnum.optional(),
    /** Where the page showed the cycle. Refused if it has moved since. */
    seen: z.object({ current_stage: StageEnum, current_phase: RoundPhaseEnum }).optional(),
  })
  .refine((v) => v.current_stage !== undefined || v.current_phase !== undefined, {
    message: 'Nothing to change.',
  })
export type CycleUpdatePayload = z.infer<typeof CycleUpdateSchema>

export const WithdrawSchema = z.object({
  cycle_id: z.string().uuid(),
  reason: z.string().max(1000).nullable().optional(),
})

/** Two applications that turned out to be different people (#178). */
export const DuplicateDismissSchema = z.object({
  application_ids: z.tuple([z.string().uuid().toLowerCase(), z.string().uuid().toLowerCase()]),
})

/** Two applications from one person: which stays and which is withdrawn (#178). */
export const DuplicateKeepSchema = z.object({
  keep_id: z.string().uuid().toLowerCase(),
  withdraw_id: z.string().uuid().toLowerCase(),
})

export const ContactInfoSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  phone: z.string().max(40).nullable().optional().transform((v) => (v?.trim() ? v.trim() : null)),
})

export const UploadUrlSchema = z.object({
  kind: DocumentKindEnum,
  ext: z.string().max(8).transform((v) => v.toLowerCase()),
  /** Omitted for a first submission: the file waits as a draft in the applicant's own folder. */
  application_id: z.string().uuid().optional(),
})
export type UploadUrlPayload = z.infer<typeof UploadUrlSchema>

export const SignedUrlsSchema = z.object({
  paths: z.array(z.string().max(300)).max(500),
})

export const GradingQueueQuerySchema = z.object({
  cycle_id: z.string().uuid(),
  stage: StageEnum,
  group_id: z.string().uuid().optional(),
})

export const PairwiseQueueQuerySchema = z.object({
  cycle_id: z.string().uuid(),
  /** Admins only: one reviewer's queue. Ignored for members, who always get their own. */
  reviewer_id: z.string().uuid().optional(),
})

export const DeliberationVoteSchema = z.object({
  application_id: z.string().uuid(),
  stage: StageEnum,
  /** null removes the caller's vote. Required, so leaving it out never does. */
  vote: z.enum(['yes', 'no']).nullable(),
})

/** PUT /api/deliberation/candidates/:id/flag — set or clear a round's flag (#165). */
export const DeliberationFlagSchema = z.object({
  stage: StageEnum,
  flagged: z.boolean(),
})

export const CycleStageQuerySchema = z.object({
  cycle_id: z.string().uuid(),
  stage: StageEnum,
})

export const CycleQuerySchema = z.object({ cycle_id: z.string().uuid() })


export const QuestionTypeEnum = z.enum(['text', 'short_text', 'multiple_choice', 'checkbox', 'dropdown', 'link', 'date'])

/** The whole application form, as the builder saves it. lib/formLayout.ts checks that it hangs together. */
export const FormSaveSchema = z.object({
  steps: z.array(z.object({
    id: z.string().regex(/^[a-z0-9_-]{1,40}$/i),
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500),
    fields: z.array(z.string().max(80)).max(200),
  })).min(1).max(20),
  /** Help text for standard fields, by field name. */
  help: z.record(z.string().max(40), z.string().trim().max(500)),
  questions: z.array(z.object({
    key: z.string().regex(/^[a-z0-9_]{1,60}$/),
    prompt: z.string().trim().min(1).max(2000),
    help_text: z.string().trim().max(1000).nullable(),
    type: QuestionTypeEnum,
    // One line each: a checkbox answer is stored as its options, one per line.
    options: z.array(z.string().trim().min(1).max(300).regex(/^[^\n]*$/)).max(100),
    is_required: z.boolean(),
    blind_visible: z.boolean(),
    word_limit: z.number().int().min(1).max(5000).nullable(),
  })).max(100),
  /** The `version` the page loaded. Left out by a tab from before this check, which saves as it did. */
  seen_version: z.string().max(100).optional(),
})
export type FormSavePayload = z.infer<typeof FormSaveSchema>

export const NameSchema = z.object({
  first_name: z.string().max(200),
  last_name: z.string().max(200).default(''),
})

export const TeamQuerySchema = z.object({
  cycle_id: z.string().uuid().optional(),
  stage: StageEnum.optional(),
})

export const AvatarExtSchema = z.object({ ext: z.string().max(8) })

export const StageQuerySchema = z.object({ stage: StageEnum.optional() })

export const PairwiseReasonEnum = z.enum(['resume', 'why_tbg', 'why_consulting', 'overall'])

export const ApplicantPoolEnum = z.enum(['freshman', 'sophomore_plus'])
export type ApplicantPool = z.infer<typeof ApplicantPoolEnum>

// --- Request/Response Zod Schemas ---

export const ResponseInSchema = z.object({
  prompt_id: z.string().uuid(),
  prompt: z.string().max(2000).nullable().optional(),
  answer: z.string().max(20000).default(''),
})


export const ApplicationSubmissionSchema = z.object({
  id: z.string().uuid().nullable().optional(),
  cycle_id: z.string().uuid(),
  applicant_id: z.string().uuid(),
  first_name: z.string().min(1).max(100).transform((v) => v.trim()),
  middle_name: z.string().max(100).nullable().optional().transform((v) => (v ? v.trim() : null)),
  last_name: z.string().min(1).max(100).transform((v) => v.trim()),
  email: z.string().email().max(254).transform((v) => v.trim().toLowerCase()),
  phone: z.string().max(40).nullable().optional().transform((v) => (v ? v.trim() : null)),
  grad_year: z.number().int().min(2000).max(2100),
  standing: StandingEnum,
  majors: z.string().min(1).max(200).transform((v) => v.trim()),
  minor: z.string().max(200).nullable().optional().transform((v) => (v ? v.trim() : null)),
  // Null when the cycle's form has GPA switched off: "not reported", never 0.
  gpa: z.number().min(0).max(4.00).nullable().default(null),
  gpa_type: GpaTypeEnum,
  hear_about: z.array(HearAboutEnum).max(10).default([]),
  additional_comments: z.string().max(5000).nullable().optional(),
  responses: z.array(ResponseInSchema).max(100).default([]),
  resume_filename: z.string().max(255).nullable().optional(),
  resume_url: z.string().max(1024).nullable().optional(),
  resume_byte_size: z.number().int().positive().nullable().optional(),
  name_blocked_resume_filename: z.string().max(255).nullable().optional(),
  name_blocked_resume_url: z.string().max(1024).nullable().optional(),
  name_blocked_resume_byte_size: z.number().int().positive().nullable().optional(),
  headshot_filename: z.string().max(255).nullable().optional(),
  headshot_url: z.string().max(1024).nullable().optional(),
  headshot_byte_size: z.number().int().positive().nullable().optional(),
})
export type ApplicationSubmissionPayload = z.infer<typeof ApplicationSubmissionSchema>

export const ApplicationUpdateSchema = z.object({
  first_name: z.string().min(1).max(100).transform((v) => v.trim()).optional(),
  middle_name: z.string().max(100).nullable().optional().transform((v) => (v ? v.trim() : null)),
  last_name: z.string().min(1).max(100).transform((v) => v.trim()).optional(),
  email: z.string().email().max(254).transform((v) => v.trim().toLowerCase()).optional(),
  phone: z.string().max(40).nullable().optional().transform((v) => (v ? v.trim() : null)),
  grad_year: z.number().int().min(2000).max(2100).optional(),
  standing: StandingEnum.optional(),
  majors: z.string().min(1).max(200).transform((v) => v.trim()).optional(),
  minor: z.string().max(200).nullable().optional().transform((v) => (v ? v.trim() : null)),
  // Nullable as well as optional, and the two mean different things here:
  // omitting `gpa` leaves the stored value alone (see `pick` in data/shape),
  // while sending null clears it to "not reported".
  gpa: z.number().min(0).max(4.00).nullable().optional(),
  gpa_type: GpaTypeEnum.optional(),
  hear_about: z.array(HearAboutEnum).max(10).optional(),
  additional_comments: z.string().max(5000).nullable().optional(),
  responses: z.array(ResponseInSchema).max(100).optional(),
  resume_filename: z.string().max(255).nullable().optional(),
  resume_url: z.string().max(1024).nullable().optional(),
  resume_byte_size: z.number().int().positive().nullable().optional(),
  name_blocked_resume_filename: z.string().max(255).nullable().optional(),
  name_blocked_resume_url: z.string().max(1024).nullable().optional(),
  name_blocked_resume_byte_size: z.number().int().positive().nullable().optional(),
  headshot_filename: z.string().max(255).nullable().optional(),
  headshot_url: z.string().max(1024).nullable().optional(),
  headshot_byte_size: z.number().int().positive().nullable().optional(),
  /** The `version` the page loaded. Left out by a tab from before this check, which saves as it did. */
  seen_version: z.string().max(100).optional(),
})
export type ApplicationUpdatePayload = z.infer<typeof ApplicationUpdateSchema>

/** The most one note field may hold. The grading screen's notes box enforces the same. */
export const NOTE_MAX_LENGTH = 20000

export const GroupNoteSaveSchema = z.object({ notes: z.string().max(NOTE_MAX_LENGTH) })
export const GroupNotesQuerySchema = z.object({ application_id: z.string().uuid() })

/** Add interview times (admin). One location and length for all of `starts_at`. */
export const InterviewSlotsSchema = z.object({
  cycle_id: z.string().uuid(),
  starts_at: z.array(z.string().datetime({ offset: true })).min(1).max(100),
  minutes: z.number().int().min(5).max(240),
  location: z.string().trim().max(200),
  capacity: z.number().int().min(1).max(50),
})
export const InterviewOpenSchema = z.object({ cycle_id: z.string().uuid(), open: z.boolean() })
/** No slot cancels. */
export const InterviewBookingSchema = z.object({
  application_id: z.string().uuid(),
  slot_id: z.string().uuid().nullable(),
})
/** `slot_id` is the time the caller saw. `user_id` is for admins; everyone else changes only their own. */
export const InterviewerSchema = z.object({
  application_id: z.string().uuid(),
  slot_id: z.string().uuid(),
  user_id: z.string().uuid().optional(),
  on: z.boolean(),
})
export const MyInterviewSchema = z.object({
  cycle_id: z.string().uuid(),
  slot_id: z.string().uuid().nullable(),
})

/** The rounds that run in sessions, and the two kinds of session. Only coffee chats have make-ups. */
export const SessionStageEnum = z.enum(['coffee_chat', 'group_showcase'])
const SessionKindSchema = z.object({
  cycle_id: z.string().uuid(),
  stage: SessionStageEnum,
  is_makeup: z.boolean(),
})
const COFFEE_CHAT_ONLY = { message: 'Only coffee chats have make-ups.' }
const makeupFits = (v: { stage: string; is_makeup: boolean }) => !v.is_makeup || v.stage === 'coffee_chat'
const SessionLocation = z.string().trim().max(200)
export const SessionsQuerySchema = z.object({ cycle_id: z.string().uuid(), stage: SessionStageEnum })
export const SessionCreateSchema = SessionKindSchema.extend({
  starts_at: z.string().datetime({ offset: true }),
  minutes: z.number().int().min(5).max(480),
  location: SessionLocation,
}).refine(makeupFits, COFFEE_CHAT_ONLY)
export const SessionUpdateSchema = z.object({ location: SessionLocation })
export const SessionOpenSchema = SessionKindSchema.extend({ open: z.boolean() }).refine(makeupFits, COFFEE_CHAT_ONLY)
/** No session takes them out. */
export const SessionSignupSchema = z.object({
  application_id: z.string().uuid(),
  session_id: z.string().uuid().nullable(),
})
export const MySessionSchema = z.object({
  cycle_id: z.string().uuid(),
  session_id: z.string().uuid().nullable(),
})

export const ReviewSaveSchema = z.object({
  applicationId: z.string().uuid().optional(),
  application_id: z.string().uuid().optional(),
  reviewerId: z.string().uuid().optional(),
  reviewer_id: z.string().uuid().optional(),
  stage: StageEnum,
  scores: z.record(z.string().max(100), z.number().int().min(1).max(5).nullable()).default({}),
  noteFields: z.record(z.string().max(100), z.string().max(NOTE_MAX_LENGTH)).default({}),
  note_fields: z.record(z.string().max(100), z.string().max(NOTE_MAX_LENGTH)).optional(),
  submit: z.boolean().default(false),
  seen_updated_at: SeenVersion,
}).transform((data, ctx) => {
  const applicationId = data.applicationId || data.application_id
  if (!applicationId) return missing(ctx, { applicationId })
  const noteFields = data.note_fields || data.noteFields
  return {
    application_id: applicationId,
    reviewer_id: data.reviewer_id || data.reviewerId,
    stage: data.stage,
    scores: data.scores,
    note_fields: noteFields,
    submit: data.submit,
    seen_updated_at: data.seen_updated_at,
  }
})
export type ReviewSavePayload = z.infer<typeof ReviewSaveSchema>

export const PairwiseAssignmentCreateSchema = z.object({
  cycle_id: z.string().uuid(),
  reviewer_id: z.string().uuid(),
  pool: ApplicantPoolEnum,
  application_a_id: z.string().uuid(),
  application_b_id: z.string().uuid(),
}).refine((data) => data.application_a_id !== data.application_b_id, {
  message: 'application_a_id and application_b_id cannot be the same',
})

/**
 * The most comparisons Generate may give one reviewer in a cycle, finished or
 * not (#164). The client's planner keeps to it too (REVIEWER_COMPARISON_CAP in
 * client/src/lib/pairwiseMatching.ts — a test holds the two equal); this copy
 * is the one a stale tab or a hand-made request cannot get past. Rebalance and
 * reassign deliberately do not check it: moving a dropped reviewer's queue is
 * allowed to push the others over.
 */
export const REVIEWER_COMPARISON_CAP = 80

export const PairwiseAssignmentsSchema = z.object({
  assignments: z.array(PairwiseAssignmentCreateSchema),
})
export type PairwiseAssignmentsPayload = z.infer<typeof PairwiseAssignmentsSchema>

export const PairwiseRebalanceSchema = z.object({
  reassignments: z.array(
    z.object({
      id: z.string().uuid(),
      reviewer_id: z.string().uuid(),
    }),
  ),
})
export type PairwiseRebalancePayload = z.infer<typeof PairwiseRebalanceSchema>

export const PairwisePruneSchema = z.object({
  cycleId: z.string().uuid().optional(),
  cycle_id: z.string().uuid().optional(),
  targetCoverage: z.number().int().min(1).max(20).optional(),
  target_coverage: z.number().int().min(1).max(20).optional(),
}).transform((data, ctx) => {
  const cycleId = data.cycleId || data.cycle_id
  if (!cycleId) return missing(ctx, { cycleId })
  const target = data.targetCoverage ?? data.target_coverage ?? 3
  return {
    cycle_id: cycleId,
    target_coverage: target,
  }
})
export type PairwisePrunePayload = z.infer<typeof PairwisePruneSchema>

export const PairwiseReassignReviewerSchema = z.object({
  cycleId: z.string().uuid().optional(),
  cycle_id: z.string().uuid().optional(),
  fromReviewerId: z.string().uuid().optional(),
  from_reviewer_id: z.string().uuid().optional(),
  targetReviewerIds: z.array(z.string().uuid()).min(1).optional(),
  target_reviewer_ids: z.array(z.string().uuid()).min(1).optional(),
}).transform((data, ctx) => {
  const cycleId = data.cycleId || data.cycle_id
  const fromReviewerId = data.fromReviewerId || data.from_reviewer_id
  const targetReviewerIds = data.targetReviewerIds || data.target_reviewer_ids
  if (!cycleId || !fromReviewerId || !targetReviewerIds) {
    return missing(ctx, { cycleId, fromReviewerId, targetReviewerIds })
  }
  return {
    cycle_id: cycleId,
    from_reviewer_id: fromReviewerId,
    target_reviewer_ids: targetReviewerIds,
  }
})
export type PairwiseReassignReviewerPayload = z.infer<typeof PairwiseReassignReviewerSchema>

export const PairwiseSubmitSchema = z.object({
  winnerApplicationId: z.string().uuid().optional(),
  winner_application_id: z.string().uuid().optional(),
  reasonTags: z.array(PairwiseReasonEnum).max(10).default([]),
  reason_tags: z.array(PairwiseReasonEnum).max(10).optional(),
  notes: z.string().max(5000).default(''),
}).transform((data, ctx) => {
  const winner = data.winnerApplicationId || data.winner_application_id
  if (!winner) return missing(ctx, { winnerApplicationId: winner })
  return {
    winner_application_id: winner,
    reason_tags: data.reason_tags || data.reasonTags,
    notes: data.notes,
  }
})
export type PairwiseSubmitPayload = z.infer<typeof PairwiseSubmitSchema>

export const AttendanceCheckInSchema = z.object({
  cycleId: z.string().uuid().optional(),
  cycle_id: z.string().uuid().optional(),
  applicationId: z.string().uuid().optional(),
  application_id: z.string().uuid().optional(),
  stage: AttendanceStageEnum,
}).transform((data, ctx) => {
  const cycleId = data.cycleId || data.cycle_id
  const applicationId = data.applicationId || data.application_id
  if (!cycleId || !applicationId) return missing(ctx, { cycleId, applicationId })
  return {
    cycle_id: cycleId,
    application_id: applicationId,
    stage: data.stage,
  }
})
export type AttendanceCheckInPayload = z.infer<typeof AttendanceCheckInSchema>

export const AttendanceUndoSchema = z.object({
  applicationId: z.string().uuid().optional(),
  application_id: z.string().uuid().optional(),
  stage: AttendanceStageEnum,
}).transform((data, ctx) => {
  const applicationId = data.applicationId || data.application_id
  if (!applicationId) return missing(ctx, { applicationId })
  return {
    application_id: applicationId,
    stage: data.stage,
  }
})
export type AttendanceUndoPayload = z.infer<typeof AttendanceUndoSchema>

/** The rounds that need people, in order. Decision has nothing to sign up for. */
export const SIGNUP_STAGES = ['application', 'coffee_chat', 'group_showcase', 'final_round'] as const
export type SignupStage = (typeof SIGNUP_STAGES)[number]

export const RoundSignupSchema = z.object({
  cycle_id: z.string().uuid(),
  stage: z.enum(SIGNUP_STAGES),
  signed_up: z.boolean(),
  /** Admins only; left out, it is the caller. */
  user_ids: z.array(z.string().uuid()).min(1).max(500).optional(),
})
export type RoundSignupPayload = z.infer<typeof RoundSignupSchema>

export const ReferralSaveSchema = z.object({
  cycleId: z.string().uuid().optional(),
  cycle_id: z.string().uuid().optional(),
  applicationId: z.string().uuid().optional(),
  application_id: z.string().uuid().optional(),
  body: z.string().min(1).max(5000).transform((v) => v.trim()),
}).transform((data, ctx) => {
  const cycleId = data.cycleId || data.cycle_id
  const applicationId = data.applicationId || data.application_id
  if (!cycleId || !applicationId) return missing(ctx, { cycleId, applicationId })
  return {
    cycle_id: cycleId,
    application_id: applicationId,
    body: data.body,
  }
})
export type ReferralSavePayload = z.infer<typeof ReferralSaveSchema>

// The invite collects first and last name separately. A single `full_name` used
// to be split apart at signup, which mangled mononyms ('Cher' became
// 'Cher Cher') — so the two halves now travel independently and are never
// inferred. fullName/full_name stay accepted for older clients and are split
// only as a fallback.
export const TeamSetRoleSchema = z.object({
  // 'applicant' takes club access away.
  role: RoleEnum,
})

// Search term for promoting an existing account to staff. Bounded so it cannot
// be used to scan the whole user table, and trimmed before the min-length check.
export const TeamUserSearchSchema = z.object({
  q: z.string().trim().min(2).max(100),
})

/**
 * Where each candidate stood on the admin's screen, by application id. Anyone who
 * has changed since is left alone. Required, so that a page loaded before it was
 * asked for is refused rather than allowed to undo someone else's decision.
 */
const SeenSchema = z
  .record(z.string().uuid(), z.object({ stage: StageEnum, status: ApplicationStatusEnum }))
  .transform((seen) => Object.fromEntries(Object.entries(seen).map(([id, s]) => [id, `${s.stage}/${s.status}`])))

export const DeliberationAdvanceSchema = z.object({
  appIds: z.array(z.string().uuid()).optional(),
  app_ids: z.array(z.string().uuid()).optional(),
  targetStage: StageEnum.optional(),
  target_stage: StageEnum.optional(),
  // The round the admin was looking at. Required, so that a page loaded before
  // it was asked for is refused rather than allowed to skip someone past a round.
  from_stage: StageEnum,
  seen: SeenSchema,
}).transform((data, ctx) => {
  const appIds = data.appIds || data.app_ids
  const targetStage = data.targetStage || data.target_stage
  if (!appIds || !targetStage) return missing(ctx, { appIds, targetStage })
  return {
    app_ids: appIds,
    target_stage: targetStage,
    from_stage: data.from_stage,
    seen: data.seen,
  }
})
export type DeliberationAdvancePayload = z.infer<typeof DeliberationAdvanceSchema>

/** One candidate's advance: the round it is from decides the round it is to. */
export const CandidateAdvanceSchema = z.object({ from_stage: StageEnum, seen: SeenSchema })

export const DeliberationStatusSchema = z.object({
  appIds: z.array(z.string().uuid()).optional(),
  app_ids: z.array(z.string().uuid()).optional(),
  status: DecisionStatusEnum,
  // The round being decided, which is the one a rejection is recorded in.
  round: StageEnum,
  seen: SeenSchema,
  note: z.string().max(5000).nullable().optional(),
}).transform((data, ctx) => {
  const appIds = data.appIds || data.app_ids
  if (!appIds) return missing(ctx, { appIds })
  return {
    app_ids: appIds,
    status: data.status,
    round: data.round,
    seen: data.seen,
    note: data.note || null,
  }
})
export type DeliberationStatusPayload = z.infer<typeof DeliberationStatusSchema>

export const DeliberationResetSchema = z.object({
  appId: z.string().uuid().optional(),
  app_id: z.string().uuid().optional(),
  stage: StageEnum,
  restore_withdrawn: z.boolean().optional(),
  seen: SeenSchema,
}).transform((data, ctx) => {
  const appId = data.appId || data.app_id
  if (!appId) return missing(ctx, { appId })
  return {
    app_id: appId,
    stage: data.stage,
    restore_withdrawn: data.restore_withdrawn ?? false,
    seen: data.seen,
  }
})
export type DeliberationResetPayload = z.infer<typeof DeliberationResetSchema>

export const GenerateGroupsSchema = z.object({
  cycleId: z.string().uuid().optional(),
  cycle_id: z.string().uuid().optional(),
  stage: AttendanceStageEnum,
  // Left out, the database draws about one group per five people.
  groups: z.number().int().min(1).max(1000).optional(),
}).transform((data, ctx) => {
  const cycleId = data.cycleId || data.cycle_id
  if (!cycleId) return missing(ctx, { cycleId })
  return {
    cycle_id: cycleId,
    stage: data.stage,
    groups: data.groups,
  }
})
export type GenerateGroupsPayload = z.infer<typeof GenerateGroupsSchema>

/** `redraw` starts the session over; `delete_notes` agrees to lose its group notes. */
export const DrawSessionSchema = z.object({
  session_id: z.string().uuid(),
  groups: z.number().int().min(1).max(1000).optional(),
  redraw: z.boolean().default(false),
  delete_notes: z.boolean().default(false),
})
export type DrawSessionPayload = z.infer<typeof DrawSessionSchema>

export const ClaimGroupSchema = z.object({
  groupId: z.string().uuid().optional(),
  group_id: z.string().uuid().optional(),
}).transform((data, ctx) => {
  const groupId = data.groupId || data.group_id
  if (!groupId) return missing(ctx, { groupId })
  return {
    group_id: groupId,
  }
})
export type ClaimGroupPayload = z.infer<typeof ClaimGroupSchema>

export const ResetGroupsSchema = z.object({
  cycleId: z.string().uuid().optional(),
  cycle_id: z.string().uuid().optional(),
  stage: AttendanceStageEnum,
  delete_notes: z.boolean().default(false),
}).transform((data, ctx) => {
  const cycleId = data.cycleId || data.cycle_id
  if (!cycleId) return missing(ctx, { cycleId })
  return {
    cycle_id: cycleId,
    stage: data.stage,
    delete_notes: data.delete_notes,
  }
})
export type ResetGroupsPayload = z.infer<typeof ResetGroupsSchema>

export const MoveGroupMemberSchema = z.object({
  applicationId: z.string().uuid().optional(),
  application_id: z.string().uuid().optional(),
  toGroupId: z.string().uuid().optional(),
  to_group_id: z.string().uuid().optional(),
}).transform((data, ctx) => {
  const applicationId = data.applicationId || data.application_id
  if (!applicationId) return missing(ctx, { applicationId })
  const toGroupId = data.toGroupId || data.to_group_id
  if (!toGroupId) return missing(ctx, { toGroupId })
  return {
    application_id: applicationId,
    to_group_id: toGroupId,
  }
})
export type MoveGroupMemberPayload = z.infer<typeof MoveGroupMemberSchema>

/**
 * Removal and the swap take the stage explicitly: a move derives it from the
 * target group, but these have no target group to derive it from.
 */
export const RemoveGroupMemberSchema = z.object({
  applicationId: z.string().uuid().optional(),
  application_id: z.string().uuid().optional(),
  stage: AttendanceStageEnum,
}).transform((data, ctx) => {
  const applicationId = data.applicationId || data.application_id
  if (!applicationId) return missing(ctx, { applicationId })
  return {
    application_id: applicationId,
    stage: data.stage,
  }
})
export type RemoveGroupMemberPayload = z.infer<typeof RemoveGroupMemberSchema>

export const SwapGroupMembersSchema = z.object({
  applicationAId: z.string().uuid().optional(),
  application_a_id: z.string().uuid().optional(),
  applicationBId: z.string().uuid().optional(),
  application_b_id: z.string().uuid().optional(),
  stage: AttendanceStageEnum,
}).transform((data, ctx) => {
  const a = data.applicationAId || data.application_a_id
  if (!a) return missing(ctx, { applicationAId: a })
  const b = data.applicationBId || data.application_b_id
  if (!b) return missing(ctx, { applicationBId: b })
  return {
    application_a_id: a,
    application_b_id: b,
    stage: data.stage,
  }
})
export type SwapGroupMembersPayload = z.infer<typeof SwapGroupMembersSchema>

export const ClearNotCheckedInSchema = z.object({
  cycleId: z.string().uuid().optional(),
  cycle_id: z.string().uuid().optional(),
  stage: AttendanceStageEnum,
}).transform((data, ctx) => {
  const cycleId = data.cycleId || data.cycle_id
  if (!cycleId) return missing(ctx, { cycleId })
  return {
    cycle_id: cycleId,
    stage: data.stage,
  }
})
export type ClearNotCheckedInPayload = z.infer<typeof ClearNotCheckedInSchema>

export const CreateGroupSchema = z.object({
  cycle_id: z.string().uuid(),
  stage: AttendanceStageEnum,
  application_ids: z.array(z.string().uuid()).min(1).max(12),
})
export type CreateGroupPayload = z.infer<typeof CreateGroupSchema>

/** When and where a make-up meets. Both can wait until it's arranged. */
const MakeupDetails = {
  scheduled_at: z.string().datetime({ offset: true }).nullable(),
  location: z.string().trim().max(200).nullable(),
}

/**
 * Coffee chats only for now (#175). The database function takes either in-person
 * round, so offering Group Showcase make-ups means widening this and the
 * client's MAKEUP_STAGES.
 */
export const CreateMakeupGroupSchema = z.object({
  cycle_id: z.string().uuid(),
  stage: z.literal('coffee_chat'),
  application_ids: z.array(z.string().uuid()).min(1).max(12),
  ...MakeupDetails,
})
export type CreateMakeupGroupPayload = z.infer<typeof CreateMakeupGroupSchema>

export const UpdateMakeupGroupSchema = z.object(MakeupDetails)
export type UpdateMakeupGroupPayload = z.infer<typeof UpdateMakeupGroupSchema>

const TemplateOverrideSchema = z.object({
  subject: z.string().min(1).max(500),
  html_body: z.string().min(1).max(100000),
  text_body: z.string().max(100000).nullish(),
})

export const NotifyRoundCandidatesSchema = z.object({
  cycle_id: z.string().uuid().optional(),
  cycleId: z.string().uuid().optional(),
  stage: z.enum(['application', 'coffee_chat', 'group_showcase', 'final_round', 'decision']),
  advancing_app_ids: z.array(z.string().uuid()).max(2000).default([]),
  advancingAppIds: z.array(z.string().uuid()).max(2000).optional(),
  rejected_app_ids: z.array(z.string().uuid()).max(2000).default([]),
  rejectedAppIds: z.array(z.string().uuid()).max(2000).optional(),
  advancing_template_override: TemplateOverrideSchema.optional(),
  advancingTemplateOverride: TemplateOverrideSchema.optional(),
  rejected_template_override: TemplateOverrideSchema.optional(),
  rejectedTemplateOverride: TemplateOverrideSchema.optional(),
  skip_already_notified: z.boolean().default(true),
  skipAlreadyNotified: z.boolean().optional(),
}).refine((data) => {
  const adv = new Set(data.advancing_app_ids.length > 0 ? data.advancing_app_ids : (data.advancingAppIds || []))
  const rej = data.rejected_app_ids.length > 0 ? data.rejected_app_ids : (data.rejectedAppIds || [])
  return !rej.some((id) => adv.has(id))
}, {
  message: 'An application cannot be in both advancing and rejected lists',
}).transform((data) => ({
  cycle_id: data.cycle_id || data.cycleId,
  stage: data.stage,
  advancing_app_ids: data.advancing_app_ids.length > 0 ? data.advancing_app_ids : (data.advancingAppIds || []),
  rejected_app_ids: data.rejected_app_ids.length > 0 ? data.rejected_app_ids : (data.rejectedAppIds || []),
  advancing_template_override: data.advancing_template_override || data.advancingTemplateOverride,
  rejected_template_override: data.rejected_template_override || data.rejectedTemplateOverride,
  skip_already_notified: data.skipAlreadyNotified !== undefined ? data.skipAlreadyNotified : data.skip_already_notified,
}))
export type NotifyRoundCandidatesPayload = z.infer<typeof NotifyRoundCandidatesSchema>

export const EmailTemplateSchema = z.object({
  id: z.string().uuid().optional(),
  cycle_id: z.string().uuid().nullable().optional(),
  template_type: z.string().min(1).max(100),
  subject: z.string().min(1).max(500),
  html_body: z.string().min(1).max(100000),
  text_body: z.string().max(100000).optional(),
  seen_updated_at: SeenVersion,
})
export type EmailTemplatePayload = z.infer<typeof EmailTemplateSchema>

