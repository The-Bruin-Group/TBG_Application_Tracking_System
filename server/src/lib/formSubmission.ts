import type { FormApplication } from '../data/intake'
import { driveFileIdFromUrl } from './drive'

/**
 * Reading a Google Form submission.
 *
 * The Apps Script posts each answer keyed by its question title, so fields are
 * found by keyword rather than by a fixed name — the form can be reworded
 * without a deploy. File upload answers arrive under a `file:` prefix carrying a
 * bare Drive file id; everything else is what the applicant typed.
 */

export type FormPayload = Record<string, unknown>

type DocumentAnswer = { fileId?: string; url?: string }

export type FormDocumentKind = 'resume' | 'name_blocked_resume' | 'headshot'

/** Keyword lookups over one submission. */
export interface FormReader {
  /** The first non-empty typed answer whose title contains any keyword. */
  value(keywords: string[]): string | undefined
  /** The answer to one of the cycle's own questions, by key or by its prompt. */
  answer(question: { key: string; prompt: string }): string | undefined
  /** A document question's file id or pasted link; each answer is claimed at most once. */
  document(keywords: string[]): DocumentAnswer | null
}

export function createFormReader(payload: FormPayload): FormReader {
  // Document questions matched so far. Every document question title contains
  // the word "resume", so without consuming matches the plain resume lookup can
  // re-match the name-blocked question (or vice versa, depending on the order
  // Apps Script happened to serialize the payload in) and one of the two
  // resumes goes missing.
  const consumed = new Set<string>()

  function value(keywords: string[]): string | undefined {
    for (const [key, val] of Object.entries(payload)) {
      // A bare Drive file id is never a meaningful value for a scalar field.
      if (key.toLowerCase().startsWith('file:')) continue
      const normKey = key.toLowerCase().trim()
      if (keywords.some((kw) => normKey.includes(kw))) {
        if (typeof val === 'string' && val.trim() !== '') return val.trim()
        if (typeof val === 'number') return String(val)
      }
    }
    return undefined
  }

  function answer(question: { key: string; prompt: string }): string | undefined {
    const direct = payload[question.key]
    if (typeof direct === 'string' && direct.trim() !== '') return direct.trim()
    const matched = value([question.key.toLowerCase(), question.prompt.toLowerCase().substring(0, 15)])
    return matched && matched.trim() !== '' ? matched.trim() : undefined
  }

  function document(keywords: string[]): DocumentAnswer | null {
    for (const [key, val] of Object.entries(payload)) {
      if (consumed.has(key)) continue
      const isFile = key.toLowerCase().startsWith('file:')
      const title = (isFile ? key.slice(5) : key).toLowerCase().trim()
      if (!keywords.some((kw) => title.includes(kw))) continue
      if (typeof val !== 'string' || val.trim() === '') continue
      consumed.add(key)
      return isFile ? { fileId: val.trim() } : { url: val.trim() }
    }
    return null
  }

  return { value, answer, document }
}

/**
 * The application fields a submission supplies, or why it can't be taken.
 * Email and a 9-digit UCLA UID are required; the rest fall back to defaults.
 */
export function readApplicant(
  form: FormReader,
  cycle: { year: number; season: string },
): { ok: true; applicant: FormApplication } | { ok: false; error: string } {
  const email = form.value(['email', 'e-mail'])?.toLowerCase()
  const uclaUid = form.value(['ucla id', 'uid', 'student id'])
  if (!email || !uclaUid) return { ok: false, error: 'Email and UCLA UID are required' }
  if (!/^[0-9]{9}$/.test(uclaUid)) return { ok: false, error: 'Invalid UCLA UID format (must be 9 digits)' }

  const gradYearMatch = form.value(['grad year', 'graduation', 'class of'])?.match(/[0-9]{4}/)
  const gradYear = gradYearMatch ? parseInt(gradYearMatch[0], 10) : cycle.year + 4
  const standing = readStanding(form.value(['standing', 'year in school']), gradYear - cycle.year)

  const gpaMatch = form.value(['gpa', 'grade point'])?.match(/[0-9]+\.?[0-9]*/)
  let gpa = gpaMatch ? parseFloat(gpaMatch[0]) : 3.5
  if (isNaN(gpa) || gpa < 0 || gpa > 4.3) gpa = 4.0

  return {
    ok: true,
    applicant: {
      first_name: form.value(['first name', 'first']) || email.split('@')[0],
      middle_name: form.value(['middle name', 'middle']) || null,
      last_name: form.value(['last name', 'last', 'surname']) || 'Applicant',
      email,
      phone: form.value(['phone', 'mobile', 'cell']) || null,
      ucla_uid: uclaUid,
      grad_year: gradYear,
      standing,
      majors: form.value(['major', 'field of study', 'course of study']) || 'Undeclared',
      minor: form.value(['minor']) || null,
      gpa,
      // A fall freshman has no college GPA yet.
      gpa_type: standing === 'freshman' && cycle.season === 'fall' ? 'high_school' : 'college',
    },
  }
}

/**
 * Standing from what the applicant said, else from years until graduation
 * (four or more away is a freshman).
 */
function readStanding(answer: string | undefined, yearsToGraduation: number): string {
  const said = answer?.toLowerCase() ?? ''
  if (said.includes('senior') || said.includes('4th')) return 'senior'
  if (said.includes('junior') || said.includes('3rd')) return 'junior'
  if (said.includes('sophomore') || said.includes('2nd')) return 'sophomore'
  if (yearsToGraduation >= 4) return 'freshman'
  if (yearsToGraduation === 3) return 'sophomore'
  if (yearsToGraduation === 2) return 'junior'
  return 'senior'
}

/**
 * The submission's documents, each with the Drive file to import. A pasted link
 * that isn't a Drive link keeps a null file id (recorded, not imported); an
 * answer that is neither an upload nor a link is not a document at all.
 */
export function readDocuments(form: FormReader): { kind: FormDocumentKind; fileId: string | null }[] {
  // Claimed blind first — see `consumed` in createFormReader.
  const answers: Record<FormDocumentKind, DocumentAnswer | null> = {
    name_blocked_resume: form.document(['blind', 'block', 'redact']),
    resume: form.document(['resume', 'cv']),
    headshot: form.document(['headshot', 'photo', 'picture']),
  }
  const documents: { kind: FormDocumentKind; fileId: string | null }[] = []
  for (const kind of ['resume', 'name_blocked_resume', 'headshot'] as const) {
    const doc = answers[kind]
    if (!doc) continue
    const isUrl = !!doc.url && /^https?:\/\//i.test(doc.url)
    if (!doc.fileId && !isUrl) continue
    documents.push({ kind, fileId: doc.fileId ?? driveFileIdFromUrl(doc.url) })
  }
  return documents
}
