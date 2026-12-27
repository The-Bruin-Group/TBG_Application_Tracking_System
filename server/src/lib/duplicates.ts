/**
 * Spotting one person behind two applications in a cycle (#178).
 *
 * Email already has to be unique within a cycle, so what is left is someone
 * applying from two addresses. These are hints for an admin, never proof:
 * nothing here blocks, links or merges anything.
 */

/** Why two applications look alike, strongest first. The order is the ranking. */
export const DUPLICATE_REASONS = ['ucla_username', 'email', 'phone', 'name'] as const
export type DuplicateReason = (typeof DUPLICATE_REASONS)[number]

export interface DuplicateCandidate {
  id: string
  first_name: string | null
  last_name: string | null
  phone: string | null
  /** The address on the application, which the applicant can edit. */
  email: string | null
  /** The address they sign in with; null for an imported application. */
  account_email: string | null
}

/**
 * The two UCLA domains hand out the same username to the same person, so
 * jbruin@ucla.edu and jbruin@g.ucla.edu are one key. Any other address only
 * ever matches itself.
 */
function emailKey(email: string | null): { reason: DuplicateReason; value: string } | null {
  const address = email?.trim().toLowerCase()
  if (!address) return null
  const ucla = /^([^@]+)@(?:g\.)?ucla\.edu$/.exec(address)
  return ucla ? { reason: 'ucla_username', value: ucla[1] } : { reason: 'email', value: address }
}

/** Digits only, without a leading US 1. Null for too few digits, or filler like 0000000000. */
function phoneKey(phone: string | null): string | null {
  const digits = (phone ?? '').replace(/\D/g, '')
  const local = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits
  return local.length < 10 || /^(\d)\1*$/.test(local) ? null : local
}

/** First and last name without case, accents or punctuation. The middle name is left out: people give it once and not again. */
function nameKey(first: string | null, last: string | null): string | null {
  const plain = (s: string | null) =>
    (s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  const [f, l] = [plain(first), plain(last)]
  return f && l ? `${f} ${l}` : null
}

/** The one spelling of an unordered pair, matching the table's a < b rule. */
export const orderedPair = (x: string, y: string): [string, string] => (x < y ? [x, y] : [y, x])

/** Every pair sharing at least one key, strongest reason first. */
export function findDuplicatePairs(apps: DuplicateCandidate[]): { ids: [string, string]; reasons: DuplicateReason[] }[] {
  const buckets = new Map<string, { reason: DuplicateReason; ids: Set<string> }>()
  const add = (reason: DuplicateReason, value: string, id: string) => {
    const key = `${reason}:${value}`
    const bucket = buckets.get(key) ?? { reason, ids: new Set<string>() }
    bucket.ids.add(id)
    buckets.set(key, bucket)
  }
  for (const app of apps) {
    for (const key of [emailKey(app.email), emailKey(app.account_email)]) {
      if (key) add(key.reason, key.value, app.id)
    }
    const phone = phoneKey(app.phone)
    if (phone) add('phone', phone, app.id)
    const name = nameKey(app.first_name, app.last_name)
    if (name) add('name', name, app.id)
  }

  const pairs = new Map<string, { ids: [string, string]; reasons: Set<DuplicateReason> }>()
  for (const { reason, ids } of buckets.values()) {
    const list = [...ids]
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const pair = orderedPair(list[i], list[j])
        const entry = pairs.get(pair.join()) ?? { ids: pair, reasons: new Set<DuplicateReason>() }
        entry.reasons.add(reason)
        pairs.set(pair.join(), entry)
      }
    }
  }

  const strength = (r: DuplicateReason) => DUPLICATE_REASONS.indexOf(r)
  return [...pairs.values()]
    .map(({ ids, reasons }) => ({ ids, reasons: [...reasons].sort((a, b) => strength(a) - strength(b)) }))
    .sort((a, b) => strength(a.reasons[0]) - strength(b.reasons[0]) || b.reasons.length - a.reasons.length)
}
