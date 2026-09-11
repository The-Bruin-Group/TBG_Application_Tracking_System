import type { DocumentKind, Stage } from '../types'
import type { Actor } from './actor'
import { forbidden, unauthorized } from './errors'

/**
 * Who may do what — the TypeScript successor to the RLS policies.
 *
 * Everything here is a pure function of the actor and the rows involved, with
 * no database access, so each rule is unit-tested across every role and round
 * (see __tests__/authz.test.ts). Data functions load the rows once and then ask
 * these; routes never query without going through one.
 *
 * The *Facts types are the minimum each rule reads, so a caller can pass a
 * partial row (e.g. `select('applicant_id')`) without fetching the whole thing.
 */

export interface CycleFacts {
  current_stage: Stage
  applications_close_at: string | null
}

export interface ApplicationFacts {
  applicant_id: string | null
}

export interface DocumentFacts {
  kind: DocumentKind
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

export const isAdmin = (actor: Actor): boolean => actor.isActive && actor.role === 'admin'

export const isStaff = (actor: Actor): boolean =>
  actor.isActive && (actor.role === 'admin' || actor.role === 'member')

export function requireSignedIn(actor: Actor | null | undefined): Actor {
  if (!actor) throw unauthorized()
  return actor
}

export function requireStaff(actor: Actor | null | undefined): Actor {
  const a = requireSignedIn(actor)
  if (!isStaff(a)) throw forbidden('staff only')
  return a
}

export function requireAdmin(actor: Actor | null | undefined): Actor {
  const a = requireSignedIn(actor)
  if (!isAdmin(a)) throw forbidden('admin only')
  return a
}

// ---------------------------------------------------------------------------
// Applicant ownership
// ---------------------------------------------------------------------------

/**
 * The applicant this application belongs to. Deliberately no isActive check:
 * the RLS policies it replaces never had one, so a deactivated applicant can
 * still read their own application.
 */
export const ownsApplication = (actor: Actor, app: ApplicationFacts): boolean =>
  app.applicant_id !== null && app.applicant_id === actor.id

/** Applicants edit their own application, answers and uploads until the deadline. */
export function applicantCanEdit(
  actor: Actor,
  app: ApplicationFacts,
  cycle: CycleFacts,
  now: Date = new Date(),
): boolean {
  if (!ownsApplication(actor, app)) return false
  return cycle.applications_close_at === null || now <= new Date(cycle.applications_close_at)
}

export const canEditApplication = (
  actor: Actor,
  app: ApplicationFacts,
  cycle: CycleFacts,
  now: Date = new Date(),
): boolean => isAdmin(actor) || applicantCanEdit(actor, app, cycle, now)

// ---------------------------------------------------------------------------
// Name blinding
// ---------------------------------------------------------------------------

/**
 * Whether a staff member may see applicant identity (names, email, phone) for an
 * application in `cycle` — ALWAYS the cycle that application belongs to, never
 * the live one. The resume round is decided by name-blind comparison; from the
 * coffee chat onward staff meet candidates in person.
 *
 * Applies to the grading and deliberation surfaces only. The Applicants screen
 * shows names to members by design and does not consult this.
 */
export function namesVisible(actor: Actor, cycle: CycleFacts): boolean {
  if (isAdmin(actor)) return true
  return isStaff(actor) && cycle.current_stage !== 'application'
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

/**
 * Whether `actor` may open `doc`, a document on application `app` in `cycle`
 * (the application's own cycle).
 *
 * The agreed rules:
 *
 *   document              admin   member, resume round   member, coffee chat on   applicant
 *   name_blocked_resume     ✓            ✓                        ✓                own only
 *   resume (with name)      ✓            ✗                        ✓                own only
 *   headshot                ✓            ✓                        ✓                own only
 *
 * "Resume round" is cycle.current_stage === 'application'. An inactive staff
 * account is not staff (see isStaff). Ownership follows ownsApplication.
 */
export function documentVisibleTo(
  actor: Actor,
  doc: DocumentFacts,
  app: ApplicationFacts,
  cycle: CycleFacts,
): boolean {
  // An applicant always sees their own uploads, in every round.
  if (ownsApplication(actor, app)) return true

  // Anyone else must be active staff; admins are staff too.
  if (!isStaff(actor)) return false

  switch (doc.kind) {
    case 'name_blocked_resume':
    case 'headshot':
      return true
    case 'resume':
      // The named resume carries the applicant's identity, so it follows the
      // same blinding rule as their name.
      return namesVisible(actor, cycle)
    default: {
      // A new document kind fails to compile here until someone decides who may
      // see it — and at runtime it is denied, never shown by default.
      const unhandled: never = doc.kind
      void unhandled
      return false
    }
  }
}
