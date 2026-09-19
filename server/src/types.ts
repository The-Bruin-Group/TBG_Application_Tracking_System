import { z } from 'zod'
import type { Actor } from './authz/actor'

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
  ASSETS?: Fetcher
  // Producer binding for the doc-sync queue. Optional so the webhook degrades
  // to "row written, nothing enqueued" rather than throwing when the binding is
  // absent (local dev, tests) — the reconcile sweep re-enqueues those rows.
  DOC_SYNC?: Queue<DocSyncMessage>
  // Google OAuth for reading Form file uploads out of the owner's Drive. All
  // three are Worker secrets (`wrangler secret put`), never plain vars. The
  // refresh token belongs to the shared org Drive account, not an individual.
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  GOOGLE_REFRESH_TOKEN?: string
}

/**
 * One document to import, addressed by row rather than by value.
 *
 * The message deliberately carries no Drive id and no URL: the consumer re-reads
 * `documents` for the row, so a retry always acts on current state, and a queue
 * message can never go stale against the table. It also keeps messages far
 * inside the 128 KB limit no matter what the applicant uploaded.
 */
export interface DocSyncMessage {
  application_id: string
  kind: DocumentKind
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
export type HearAbout = z.infer<typeof HearAboutEnum>

export const GenderEnum = z.enum(['woman', 'man', 'nonbinary', 'self_described', 'undisclosed'])
export type Gender = z.infer<typeof GenderEnum>

export const RaceEthnicityEnum = z.enum([
  'asian',
  'black',
  'hispanic_latino',
  'mena',
  'native_american',
  'pacific_islander',
  'white',
  'undisclosed',
])
export type RaceEthnicity = z.infer<typeof RaceEthnicityEnum>

export const FirstGenEnum = z.enum(['yes', 'no', 'undisclosed'])
export type FirstGen = z.infer<typeof FirstGenEnum>

export const SchoolEnum = z.enum([
  'letters_science',
  'engineering',
  'arts_architecture',
  'music',
  'theater_film',
  'nursing',
  'undisclosed',
])
export type School = z.infer<typeof SchoolEnum>

export const DocumentKindEnum = z.enum(['resume', 'name_blocked_resume', 'headshot'])
export type DocumentKind = z.infer<typeof DocumentKindEnum>

export const StageEnum = z.enum(['application', 'coffee_chat', 'group_showcase', 'final_round', 'decision'])
export type Stage = z.infer<typeof StageEnum>

export const AttendanceStageEnum = z.enum(['coffee_chat', 'group_showcase'])
export type AttendanceStage = z.infer<typeof AttendanceStageEnum>

export const ApplicationStatusEnum = z.enum(['in_progress', 'advanced', 'accepted', 'rejected', 'withdrawn'])
export type ApplicationStatus = z.infer<typeof ApplicationStatusEnum>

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
export const CycleUpdateSchema = z
  .object({
    current_stage: StageEnum.optional(),
    current_phase: RoundPhaseEnum.optional(),
  })
  .refine((v) => v.current_stage !== undefined || v.current_phase !== undefined, {
    message: 'Nothing to change.',
  })
export type CycleUpdatePayload = z.infer<typeof CycleUpdateSchema>

export const WithdrawSchema = z.object({
  cycle_id: z.string().uuid(),
  reason: z.string().max(1000).nullable().optional(),
})

export const ContactInfoSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  phone: z.string().max(40).nullable().optional().transform((v) => (v?.trim() ? v.trim() : null)),
})

export const UploadUrlSchema = z.object({
  kind: DocumentKindEnum,
  ext: z.string().max(8).transform((v) => v.toLowerCase()),
  /** Omitted for a first submission: the file goes in the applicant's own folder. */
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
  score: z.number().int().min(1).max(5),
})

export const CycleStageQuerySchema = z.object({
  cycle_id: z.string().uuid(),
  stage: StageEnum,
})

export const CycleQuerySchema = z.object({ cycle_id: z.string().uuid() })

export const CycleOptionalQuerySchema = z.object({ cycle_id: z.string().uuid().optional() })

export const QuestionsSaveSchema = z.object({
  questions: z.array(z.record(z.string(), z.unknown())).max(200),
})

export const FieldConfigSchema = z.object({
  config: z.record(z.string(), z.unknown()),
})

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

export const StaffRoleEnum = z.enum(['admin', 'member'])
export type StaffRole = z.infer<typeof StaffRoleEnum>

export const PairwiseReasonEnum = z.enum(['resume', 'why_tbg', 'why_consulting', 'overall'])
export type PairwiseReason = z.infer<typeof PairwiseReasonEnum>

export const ApplicantPoolEnum = z.enum(['freshman', 'sophomore_plus'])
export type ApplicantPool = z.infer<typeof ApplicantPoolEnum>

// --- Request/Response Zod Schemas ---

export const ResponseInSchema = z.object({
  prompt_id: z.string().uuid(),
  prompt: z.string().max(2000).nullable().optional(),
  answer: z.string().max(20000).default(''),
})
export type ResponseIn = z.infer<typeof ResponseInSchema>

export const DemographicsInSchema = z.object({
  gender: GenderEnum.nullable().optional(),
  race_ethnicity: z.array(RaceEthnicityEnum).max(10).nullable().optional(),
  first_gen: FirstGenEnum.nullable().optional(),
  school: SchoolEnum.nullable().optional(),
})
export type DemographicsIn = z.infer<typeof DemographicsInSchema>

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
  gpa: z.number().min(0).max(4.30),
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
  demographics: DemographicsInSchema.nullable().optional(),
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
  gpa: z.number().min(0).max(4.30).optional(),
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
  demographics: DemographicsInSchema.nullable().optional(),
})
export type ApplicationUpdatePayload = z.infer<typeof ApplicationUpdateSchema>

export const ApplicationImportRowSchema = z.object({
  // Optional, for a historical import off a form that never asked for one. A
  // blank normalises to null rather than '': the column is nullable, its CHECK
  // passes on null, and its unique index is (cycle_id, ucla_uid) with NULLS
  // DISTINCT, so any number of rows may carry none. A UID that IS present must
  // still be a real one — an invented value is indistinguishable from a real
  // one and would link the row to whichever account happens to hold it.
  ucla_uid: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().regex(/^[0-9]{9}$/, 'Must be a 9-digit UCLA UID').nullish(),
  ).transform((v) => v ?? null),
  first_name: z.string().trim().min(1, 'First name is required'),
  middle_name: z.string().trim().nullable().optional(),
  last_name: z.string().trim().min(1, 'Last name is required'),
  email: z.string().trim().toLowerCase().email('Invalid email address'),
  phone: z.string().trim().nullable().optional(),
  grad_year: z.number().int().min(2000).max(2100),
  standing: StandingEnum.nullable().optional(),
  majors: z.string().trim().min(1, 'Major is required'),
  minor: z.string().trim().nullable().optional(),
  gpa: z.number().min(0).max(4.3).optional().default(4.0),
  gpa_type: GpaTypeEnum.nullable().optional(),
  responses: z.record(z.string(), z.string()).optional(),
  // Strictly required (non-nullable) documents
  resume_url: z.string().trim().min(1, 'Resume link is required'),
  name_blocked_resume_url: z.string().trim().min(1, 'Name-blocked resume link is required'),
  // Optional document
  headshot_url: z.string().trim().nullable().optional(),
})
export type ApplicationImportRow = z.infer<typeof ApplicationImportRowSchema>

export const ApplicationImportRequestSchema = z.object({
  cycle_id: z.string().uuid(),
  overwrite: z.boolean().default(false),
  rows: z.array(ApplicationImportRowSchema).min(1, 'At least one row is required'),
})
export type ApplicationImportRequest = z.infer<typeof ApplicationImportRequestSchema>

export interface ApplicationImportResult {
  ok: boolean
  total: number
  created: number
  updated: number
  skipped: number
  enqueued_documents: number
  errors: { row: number; ucla_uid?: string; email?: string; message: string }[]
}


/** The most one note field may hold. The grading screen's notes box enforces the same. */
export const NOTE_MAX_LENGTH = 5000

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
}).transform((data) => {
  const applicationId = data.applicationId || data.application_id
  if (!applicationId) throw new Error('Missing applicationId')
  const noteFields = data.note_fields || data.noteFields
  return {
    application_id: applicationId,
    reviewer_id: data.reviewer_id || data.reviewerId,
    stage: data.stage,
    scores: data.scores,
    note_fields: noteFields,
    submit: data.submit,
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
}).transform((data) => {
  const cycleId = data.cycleId || data.cycle_id
  if (!cycleId) throw new Error('Missing cycleId')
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
}).transform((data) => {
  const cycleId = data.cycleId || data.cycle_id
  const fromReviewerId = data.fromReviewerId || data.from_reviewer_id
  const targetReviewerIds = data.targetReviewerIds || data.target_reviewer_ids
  if (!cycleId || !fromReviewerId || !targetReviewerIds) {
    throw new Error('Missing cycleId, fromReviewerId, or targetReviewerIds')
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
}).transform((data) => {
  const winner = data.winnerApplicationId || data.winner_application_id
  if (!winner) throw new Error('Missing winnerApplicationId')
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
}).transform((data) => {
  const cycleId = data.cycleId || data.cycle_id
  const applicationId = data.applicationId || data.application_id
  if (!cycleId || !applicationId) throw new Error('Missing cycleId or applicationId')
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
}).transform((data) => {
  const applicationId = data.applicationId || data.application_id
  if (!applicationId) throw new Error('Missing applicationId')
  return {
    application_id: applicationId,
    stage: data.stage,
  }
})
export type AttendanceUndoPayload = z.infer<typeof AttendanceUndoSchema>

export const ReferralSaveSchema = z.object({
  cycleId: z.string().uuid().optional(),
  cycle_id: z.string().uuid().optional(),
  applicationId: z.string().uuid().optional(),
  application_id: z.string().uuid().optional(),
  body: z.string().min(1).max(5000).transform((v) => v.trim()),
}).transform((data) => {
  const cycleId = data.cycleId || data.cycle_id
  const applicationId = data.applicationId || data.application_id
  if (!cycleId || !applicationId) throw new Error('Missing cycleId or applicationId')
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
export const TeamInviteSchema = z.object({
  email: z.string().email().transform((v) => v.trim().toLowerCase()),
  role: StaffRoleEnum,
  firstName: z.string().max(100).optional(),
  first_name: z.string().max(100).optional(),
  lastName: z.string().max(100).optional(),
  last_name: z.string().max(100).optional(),
  fullName: z.string().max(200).optional(),
  full_name: z.string().max(200).optional(),
}).transform((data) => {
  const first = (data.first_name ?? data.firstName ?? '').trim()
  const last = (data.last_name ?? data.lastName ?? '').trim()
  const legacy = (data.full_name ?? data.fullName ?? '').trim().replace(/\s+/g, ' ')

  if (first || last) {
    return {
      email: data.email,
      role: data.role,
      first_name: first,
      last_name: last,
      full_name: [first, last].filter(Boolean).join(' ') || null,
    }
  }

  // Legacy single field: everything before the first space is the given name,
  // the rest is the surname, and a lone word has NO surname.
  const gap = legacy.indexOf(' ')
  return {
    email: data.email,
    role: data.role,
    first_name: gap === -1 ? legacy : legacy.slice(0, gap),
    last_name: gap === -1 ? '' : legacy.slice(gap + 1),
    full_name: legacy || null,
  }
})
export type TeamInvitePayload = z.infer<typeof TeamInviteSchema>

export const TeamSetRoleSchema = z.object({
  role: StaffRoleEnum,
})
export type TeamSetRolePayload = z.infer<typeof TeamSetRoleSchema>

export const DeliberationAdvanceSchema = z.object({
  appIds: z.array(z.string().uuid()).optional(),
  app_ids: z.array(z.string().uuid()).optional(),
  targetStage: StageEnum.optional(),
  target_stage: StageEnum.optional(),
}).transform((data) => {
  const appIds = data.appIds || data.app_ids
  const targetStage = data.targetStage || data.target_stage
  if (!appIds || !targetStage) throw new Error('Missing appIds or targetStage')
  return {
    app_ids: appIds,
    target_stage: targetStage,
  }
})
export type DeliberationAdvancePayload = z.infer<typeof DeliberationAdvanceSchema>

export const DeliberationStatusSchema = z.object({
  appIds: z.array(z.string().uuid()).optional(),
  app_ids: z.array(z.string().uuid()).optional(),
  status: ApplicationStatusEnum,
  note: z.string().max(5000).nullable().optional(),
}).transform((data) => {
  const appIds = data.appIds || data.app_ids
  if (!appIds) throw new Error('Missing appIds')
  return {
    app_ids: appIds,
    status: data.status,
    note: data.note || null,
  }
})
export type DeliberationStatusPayload = z.infer<typeof DeliberationStatusSchema>

export const DeliberationResetSchema = z.object({
  appId: z.string().uuid().optional(),
  app_id: z.string().uuid().optional(),
  stage: StageEnum,
}).transform((data) => {
  const appId = data.appId || data.app_id
  if (!appId) throw new Error('Missing appId')
  return {
    app_id: appId,
    stage: data.stage,
  }
})
export type DeliberationResetPayload = z.infer<typeof DeliberationResetSchema>

export const GenerateGroupsSchema = z.object({
  cycleId: z.string().uuid().optional(),
  cycle_id: z.string().uuid().optional(),
  stage: AttendanceStageEnum,
  size: z.number().int().min(2).max(12).default(5),
}).transform((data) => {
  const cycleId = data.cycleId || data.cycle_id
  if (!cycleId) throw new Error('Missing cycleId')
  return {
    cycle_id: cycleId,
    stage: data.stage,
    size: data.size,
  }
})
export type GenerateGroupsPayload = z.infer<typeof GenerateGroupsSchema>

export const ClaimGroupSchema = z.object({
  groupId: z.string().uuid().optional(),
  group_id: z.string().uuid().optional(),
}).transform((data) => {
  const groupId = data.groupId || data.group_id
  if (!groupId) throw new Error('Missing groupId')
  return {
    group_id: groupId,
  }
})
export type ClaimGroupPayload = z.infer<typeof ClaimGroupSchema>

export const ResetGroupsSchema = z.object({
  cycleId: z.string().uuid().optional(),
  cycle_id: z.string().uuid().optional(),
  stage: AttendanceStageEnum,
}).transform((data) => {
  const cycleId = data.cycleId || data.cycle_id
  if (!cycleId) throw new Error('Missing cycleId')
  return {
    cycle_id: cycleId,
    stage: data.stage,
  }
})
export type ResetGroupsPayload = z.infer<typeof ResetGroupsSchema>

export const MoveGroupMemberSchema = z.object({
  applicationId: z.string().uuid().optional(),
  application_id: z.string().uuid().optional(),
  toGroupId: z.string().uuid().optional(),
  to_group_id: z.string().uuid().optional(),
}).transform((data) => {
  const applicationId = data.applicationId || data.application_id
  if (!applicationId) throw new Error('Missing applicationId')
  const toGroupId = data.toGroupId || data.to_group_id
  if (!toGroupId) throw new Error('Missing toGroupId')
  return {
    application_id: applicationId,
    to_group_id: toGroupId,
  }
})
export type MoveGroupMemberPayload = z.infer<typeof MoveGroupMemberSchema>

export const NotifyCandidatesSchema = z.object({
  appIds: z.array(z.string().uuid()).max(2000).optional(),
  app_ids: z.array(z.string().uuid()).max(2000).optional(),
}).transform((data) => {
  const appIds = data.appIds || data.app_ids
  if (!appIds) throw new Error('Missing appIds')
  return {
    app_ids: appIds,
  }
})

const TemplateOverrideSchema = z.object({
  subject: z.string().min(1).max(500),
  html_body: z.string().min(1).max(100000),
  text_body: z.string().max(100000).optional(),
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
})
export type EmailTemplatePayload = z.infer<typeof EmailTemplateSchema>

