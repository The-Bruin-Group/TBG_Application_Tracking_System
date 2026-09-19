import type { Bindings, DocSyncMessage } from '../types'
import { DriveAuthError, driveAccessToken, driveConfigured, driveDownloadUrl } from '../lib/drive'
import {
  findSyncTarget,
  recordSyncFailure,
  recordSyncReady,
  recordSyncRetry,
  uploadDocumentObject,
} from '../data/documentSync'

/** Consecutive 404s from Drive, across batches. See the note in handleDocSync. */
let consecutive404s = 0

/** Test seam: isolates cannot be torn down between cases, module state can. */
export function resetDocSyncState(): void {
  consecutive404s = 0
}

/** How long a run of 404s must get before we stop believing them. */
const NOT_FOUND_STREAK_LIMIT = 5

/**
 * Consumer for the `doc-sync` queue: pulls a Google Form upload out of the
 * shared account's Drive and writes the bytes into the Supabase `documents`
 * bucket, then flips the row to 'ready'.
 *
 * Delivery is at-least-once, which costs nothing here: the object path is
 * deterministic and the upload upserts, so a duplicate rewrites identical bytes.
 */
export async function handleDocSync(
  batch: MessageBatch<DocSyncMessage>,
  env: Bindings,
): Promise<void> {
  // Without the OAuth secrets no message can succeed, and retrying only spends
  // queue operations until each lands in the DLQ. Ack the lot: the rows stay
  // 'pending', and the reconcile sweep — which also waits on the secrets —
  // re-sends them once they are set.
  if (!driveConfigured(env)) {
    console.error(
      `doc-sync: Google OAuth secrets not set, dropping ${batch.messages.length} message(s); ` +
        'rows stay pending for the sweep',
    )
    batch.ackAll()
    return
  }

  const messages = batch.messages
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]
    const body = message.body
    // Set once the row is read, so a failure after that point can be charged
    // against its attempt budget.
    let attempts: number | null = null

    try {
      const row = await findSyncTarget(env, body)

      // The row is the source of truth. If it is gone, or was never a Drive
      // import, or already holds bytes, there is nothing for this message to do.
      if (!row || !row.source_file_id || row.sync_status === 'ready') {
        message.ack()
        continue
      }

      attempts = row.sync_attempts ?? 0

      const source = await fetch(driveDownloadUrl(row.source_file_id), {
        headers: { Authorization: `Bearer ${await driveAccessToken(env)}` },
      })

      // Drive answers 404 — not 403 — for a file we are not authorised to read;
      // it hides existence rather than confirming it. So a revoked OAuth grant
      // is indistinguishable, per-message, from every applicant deleting their
      // upload at the same instant. Treating a run of them as permanent would
      // mark an entire cycle failed and ack every message, leaving nothing to
      // retry. An isolated 404 is genuinely a deleted file; a streak is us.
      if (source.status === 404) {
        consecutive404s += 1
        if (consecutive404s >= NOT_FOUND_STREAK_LIMIT) {
          console.error(
            `doc-sync: ${consecutive404s} consecutive 404s from Drive — check the OAuth grant ` +
              'and that the file-responses folder is still shared',
          )
          await recordSyncRetry(env, body, attempts, 'drive 404 streak — access problem, not a missing file')
          message.retry({ delaySeconds: 900 })
          continue
        }
        await recordSyncFailure(env, body, attempts, 'file not found in Drive')
        message.ack()
        continue
      }
      consecutive404s = 0

      if (!source.ok) {
        // 401/403 are the token going stale mid-batch or a quota rejection —
        // both worth waiting out rather than failing the document.
        const delay = source.status === 401 || source.status === 403 ? 300 : 2 ** message.attempts * 15
        await recordSyncRetry(env, body, attempts, `drive ${source.status}`)
        message.retry({ delaySeconds: Math.min(delay, 3600) })
        continue
      }

      // Content-Length is what lets the body stream straight through to Storage,
      // which Supabase requires for a streamed upload. Without it we have to
      // buffer — fine for one file, which is why it is the fallback and not the
      // default: a batch of ten buffered 10 MB PDFs would crowd the Worker's
      // 128 MB ceiling.
      const contentLength = source.headers.get('content-length')
      const payload: BodyInit = contentLength
        ? (source.body as ReadableStream)
        : await source.arrayBuffer()
      const byteSize = contentLength
        ? Number(contentLength)
        : (payload as ArrayBuffer).byteLength

      // Drive sniffs content server-side, so its Content-Type beats the guess
      // the webhook made from the question title — a headshot is as likely to
      // be a PNG as a JPEG.
      const contentType =
        source.headers.get('content-type')?.split(';')[0].trim() || row.content_type

      const uploaded = await uploadDocumentObject(env, row.storage_path, payload, contentType, contentLength)

      if (!uploaded.ok) {
        const detail = (await uploaded.text()).slice(0, 300)
        // A 4xx from Storage is a decision, not a hiccup — the bucket's MIME
        // allowlist or its 10 MiB size limit rejecting the file. Retrying that
        // four more times only delays the moment someone can read the reason.
        //
        // 408 and 429 are the exceptions: they are 4xx by number but transient
        // by meaning, and failing a document permanently because Storage was
        // briefly rate-limiting us would lose it for no reason.
        const transient =
          uploaded.status >= 500 || uploaded.status === 408 || uploaded.status === 429
        if (!transient) {
          await recordSyncFailure(env, body, attempts, `storage rejected (${uploaded.status}): ${detail}`)
          message.ack()
          continue
        }
        await recordSyncRetry(env, body, attempts, `storage ${uploaded.status}: ${detail}`)
        message.retry({ delaySeconds: 60 })
        continue
      }

      await recordSyncReady(env, body, attempts, { byteSize, contentType })

      message.ack()
    } catch (err) {
      // Google refused the token, or could not be reached — a revoked or
      // mismatched refresh token, usually. That is the account's problem, not
      // this document's, and every message after this one would hit it too.
      // Retrying spends queue operations on each until they land in the DLQ, so
      // ack this message and the rest of the batch, charge nothing, and leave
      // the rows 'pending'. The sweep checks the token before it re-sends, so
      // nothing more is queued until the credential works again.
      if (err instanceof DriveAuthError) {
        const dropped = messages.length - i
        console.error(
          `doc-sync: Google token unavailable, dropping ${dropped} message(s); rows stay pending for the sweep`,
          err.message,
        )
        for (const rest of messages.slice(i)) rest.ack()
        return
      }

      // Anything else is charged, so a row that keeps throwing runs out of
      // budget instead of being re-driven by the sweep forever.
      console.error('doc-sync: unexpected failure, retrying', body, err)
      if (attempts !== null) {
        await recordSyncRetry(env, body, attempts, `unexpected: ${String(err).slice(0, 200)}`)
      }
      message.retry({ delaySeconds: 120 })
    }
  }
}
