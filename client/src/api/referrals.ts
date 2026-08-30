import { supabase } from '../lib/supabase'
import type { Referral } from '../types'

/**
 * Referrals — a staff member's written endorsement of one candidate.
 *
 * Each staff member (admin or club member) gets exactly one referral per cycle;
 * that cap lives in the database as a unique (cycle_id, author_id) constraint,
 * so this client never has to be the one enforcing it. RLS lets every staff
 * member read all referrals but write only their own.
 */

/** Shape of a `referrals` row joined to its author's name. */
type ReferralRow = {
  id: string
  cycle_id: string
  application_id: string
  author_id: string
  body: string
  created_at: string
  author: { full_name: string } | { full_name: string }[] | null
}

function toReferral(row: ReferralRow): Referral {
  // PostgREST embeds a to-one relation as an object, but its types allow an
  // array — normalize either into a name.
  const author = Array.isArray(row.author) ? row.author[0] : row.author
  return {
    id: row.id,
    cycle_id: row.cycle_id,
    application_id: row.application_id,
    author_id: row.author_id,
    author_name: author?.full_name ?? 'Unknown',
    body: row.body,
    created_at: row.created_at,
  }
}

/** Every referral written in a cycle, newest first, with author names resolved. */
export async function listReferrals(cycleId: string): Promise<Referral[]> {
  const { data, error } = await supabase
    .from('referrals')
    .select('id, cycle_id, application_id, author_id, body, created_at, author:users(full_name)')
    .eq('cycle_id', cycleId)
    .order('created_at', { ascending: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as ReferralRow[]).map(toReferral)
}

import { apiPut, apiDelete } from '../lib/api'

/**
 * Writes the signed-in member's referral for a candidate. Upserts on
 * (cycle_id, author_id): editing keeps the same row, and the unique constraint
 * still blocks a second candidate unless the existing one is removed first.
 */
export async function saveReferral(input: {
  cycleId: string
  applicationId: string
  body: string
}): Promise<Referral> {
  const json = await apiPut<ReferralRow>('/api/referrals', input)
  return {
    id: json.id,
    cycle_id: json.cycle_id,
    application_id: json.application_id,
    author_id: json.author_id,
    author_name: '', // Optimistic/not needed right away
    body: json.body,
    created_at: json.created_at,
  }
}

export async function deleteReferral(referralId: string): Promise<void> {
  await apiDelete(`/api/referrals/${referralId}`)
}
