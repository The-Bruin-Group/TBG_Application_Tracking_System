import type { Bindings, DocSyncMessage } from '../types'
import { getSupabaseServiceClient } from '../lib/supabase'

/**
 * How long a row may sit un-imported before the sweep assumes its message is
 * gone. Comfortably longer than the consumer's own retry ladder, so the sweep
 * does not race a message that is still working through it.
 */
const STALL_MINUTES = 30

/**
 * Attempt budget shared by the consumer (which bumps on every transient
 * failure) and this sweep (which bumps on every re-enqueue). It is what stops a
 * permanently broken import — a missing OAuth secret, say — from being re-sent
 * every fifteen minutes forever and quietly eating the queue's operation quota.
 * Set high enough to absorb both bumping the same counter.
 */
const MAX_ATTEMPTS = 10

/** Queues caps a sendBatch at 100 messages. */
const SEND_CHUNK = 100

/** Rows to sweep per run. Drains a full cycle's backlog in well under an hour. */
const SCAN_LIMIT = 500

/**
 * Cron sweep that re-enqueues stalled document imports.
 *
 * This is what lets the queue be a fast path rather than the source of truth. A
 * Worker cannot write a `documents` row and enqueue its message in one
 * transaction, so a `sendBatch` that fails after the rows commit leaves them
 * 'pending' with nothing coming for them — invisible until a reviewer opens an
 * empty resume. Same for a message that exhausted its retries into the DLQ.
 *
 * Only 'pending' rows are swept. A 'failed' row has already been given a verdict
 * by the consumer and carries a reason a human should read; re-driving those
 * automatically would just relitigate a decision every fifteen minutes.
 *
 * Known simplification: staleness is measured from `uploaded_at`, not from the
 * last attempt, so during a long Drive outage the sweep re-sends rows that are
 * still working through the consumer's retry ladder. The consumer is idempotent
 * so this is wasteful rather than wrong, and MAX_ATTEMPTS bounds it.
 */
export async function handleReconcile(
  _controller: ScheduledController,
  env: Bindings,
): Promise<void> {
  if (!env.DOC_SYNC) {
    console.error('doc-sync sweep: DOC_SYNC binding missing, skipping')
    return
  }

  const db = getSupabaseServiceClient(env)
  const cutoff = new Date(Date.now() - STALL_MINUTES * 60_000).toISOString()

  // Anything that has burned the whole budget and is still pending is not going
  // to import on its own. Mark it failed so it shows up on the sync page with a
  // reason, rather than sitting in a state the sweep silently ignores.
  const { error: giveUpError } = await db
    .from('documents')
    .update({
      sync_status: 'failed',
      sync_error: `gave up after ${MAX_ATTEMPTS} import attempts`,
    })
    .eq('sync_status', 'pending')
    .gte('sync_attempts', MAX_ATTEMPTS)
    .lt('uploaded_at', cutoff)

  if (giveUpError) {
    console.error('doc-sync sweep: could not retire exhausted rows', giveUpError)
  }

  const { data: stalled, error } = await db
    .from('documents')
    .select('application_id, kind, sync_attempts')
    .eq('sync_status', 'pending')
    .lt('sync_attempts', MAX_ATTEMPTS)
    .lt('uploaded_at', cutoff)
    // A row with no Drive origin has nothing to fetch — a pasted non-Drive link,
    // or a direct portal upload. Re-sending those would loop forever on work the
    // consumer can only ack.
    .not('source_file_id', 'is', null)
    .order('uploaded_at', { ascending: true })
    .limit(SCAN_LIMIT)

  if (error) {
    console.error('doc-sync sweep: scan failed', error)
    return
  }
  if (!stalled || stalled.length === 0) return

  const messages: DocSyncMessage[] = stalled.map((row) => ({
    application_id: row.application_id,
    kind: row.kind,
  }))

  let sent = 0
  for (let i = 0; i < messages.length; i += SEND_CHUNK) {
    const chunk = messages.slice(i, i + SEND_CHUNK)
    try {
      await env.DOC_SYNC.sendBatch(chunk.map((body) => ({ body })))
      sent += chunk.length
    } catch (err) {
      // Leave the rest for the next run rather than half-charging attempts for
      // sends that never happened.
      console.error('doc-sync sweep: re-enqueue failed, will retry next run', err)
      break
    }
  }

  if (sent === 0) return

  // Charge the re-enqueue against the budget. Without this a row whose import
  // can never succeed is re-sent every fifteen minutes indefinitely.
  await Promise.all(
    stalled.slice(0, sent).map((row) =>
      db
        .from('documents')
        .update({ sync_attempts: (row.sync_attempts ?? 0) + 1 })
        .eq('application_id', row.application_id)
        .eq('kind', row.kind),
    ),
  )

  console.log(`doc-sync sweep: re-enqueued ${sent} stalled document(s)`)
}
