import type { Bindings, DocSyncMessage } from '../types'
import { DriveAuthError, driveAccessToken, driveConfigured } from '../lib/drive'
import { chargeReenqueued, findStalledImports, retireExhaustedImports } from '../data/documentSync'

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
  // Every row re-sent now would fail on the token mint and be charged an
  // attempt for nothing. Leave them pending; the first sweep after the secrets
  // are set picks them all up with their budgets intact.
  if (!driveConfigured(env)) {
    console.error('doc-sync sweep: Google OAuth secrets not set, skipping')
    return
  }

  const cutoff = new Date(Date.now() - STALL_MINUTES * 60_000).toISOString()

  // Anything that has burned the whole budget and is still pending is not going
  // to import on its own. Mark it failed so it shows up on the sync page with a
  // reason, rather than sitting in a state the sweep silently ignores.
  await retireExhaustedImports(env, MAX_ATTEMPTS, cutoff)

  const stalled = await findStalledImports(env, MAX_ATTEMPTS, cutoff, SCAN_LIMIT)
  if (!stalled || stalled.length === 0) return

  // Secrets that are present but refused — a revoked grant, a refresh token
  // minted for a different client, an External app left in Testing — pass the
  // check above and only show up when we ask for a token. Ask once, here, before
  // anything is sent: otherwise every row is re-sent to fail, charged an attempt
  // each sweep, and retired as failed after ten. Checked only when there is
  // something to send, so an idle sweep never calls Google.
  try {
    await driveAccessToken(env)
  } catch (err) {
    if (!(err instanceof DriveAuthError)) throw err
    console.error(
      `doc-sync sweep: Google token unavailable, leaving ${stalled.length} row(s) pending`,
      err.message,
    )
    return
  }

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
  await chargeReenqueued(env, stalled.slice(0, sent))

  console.log(`doc-sync sweep: re-enqueued ${sent} stalled document(s)`)
}
