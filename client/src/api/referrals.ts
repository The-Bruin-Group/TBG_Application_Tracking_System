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

/**
 * Writes the signed-in member's referral for a candidate. Upserts on
 * (cycle_id, author_id): editing keeps the same row, and the unique constraint
 * still blocks a second candidate unless the existing one is removed first.
 */
export async function saveReferral(input: {
  cycleId: string
  applicationId: string
  authorId: string
  body: string
}): Promise<Referral> {
  const { data, error } = await supabase
    .from('referrals')
    .upsert(
      {
        cycle_id: input.cycleId,
        application_id: input.applicationId,
        author_id: input.authorId,
        body: input.body.trim(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'cycle_id,author_id' },
    )
    .select('id, cycle_id, application_id, author_id, body, created_at, author:users(full_name)')
    .single()
  if (error) throw new Error(error.message)
  return toReferral(data as ReferralRow)
}

/** Removes a referral, freeing up the author's one slot for the cycle. */
export async function deleteReferral(id: string): Promise<void> {
  const { error } = await supabase.from('referrals').delete().eq('id', id)
  if (error) throw new Error(error.message)
}
