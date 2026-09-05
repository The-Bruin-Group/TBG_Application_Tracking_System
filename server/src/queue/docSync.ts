import type { SupabaseClient } from '@supabase/supabase-js'
import type { Bindings, DocSyncMessage } from '../types'
import { getSupabaseServiceClient } from '../lib/supabase'
import { driveAccessToken, driveDownloadUrl } from '../lib/drive'

/** Consecutive 404s from Drive, across batches. See the note in handleDocSync. */
let consecutive404s = 0

/** Test seam: isolates cannot be torn down between cases, module state can. */
export function resetDocSyncState(): void {
  consecutive404s = 0
}

/** How long a run of 404s must get before we stop believing them. */
const NOT_FOUND_STREAK_LIMIT = 5

/** Records a transient failure and leaves the row 'pending' for another attempt. */
async function bump(
  db: SupabaseClient,
  msg: DocSyncMessage,
  attempts: number,
  reason: string,
): Promise<void> {
  await db
    .from('documents')
    .update({ sync_attempts: attempts + 1, sync_error: reason })
    .eq('application_id', msg.application_id)
    .eq('kind', msg.kind)
}

/** Records a failure that retrying cannot fix. */
async function fail(
  db: SupabaseClient,
  msg: DocSyncMessage,
  attempts: number,
  reason: string,
): Promise<void> {
  await db
    .from('documents')
    .update({ sync_status: 'failed', sync_attempts: attempts + 1, sync_error: reason })
    .eq('application_id', msg.application_id)
    .eq('kind', msg.kind)
}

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
  const db = getSupabaseServiceClient(env)

  for (const message of batch.messages) {
    const body = message.body

    try {
      const { data: row } = await db
        .from('documents')
        .select('storage_path, source_file_id, content_type, sync_status, sync_attempts')
        .eq('application_id', body.application_id)
        .eq('kind', body.kind)
        .single()

      // The row is the source of truth. If it is gone, or was never a Drive
      // import, or already holds bytes, there is nothing for this message to do.
      if (!row || !row.source_file_id || row.sync_status === 'ready') {
        message.ack()
        continue
      }

      const attempts = row.sync_attempts ?? 0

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
          await bump(db, body, attempts, 'drive 404 streak — access problem, not a missing file')
          message.retry({ delaySeconds: 900 })
          continue
        }
        await fail(db, body, attempts, 'file not found in Drive')
        message.ack()
        continue
      }
      consecutive404s = 0

      if (!source.ok) {
        // 401/403 are the token going stale mid-batch or a quota rejection —
        // both worth waiting out rather than failing the document.
        const delay = source.status === 401 || source.status === 403 ? 300 : 2 ** message.attempts * 15
        await bump(db, body, attempts, `drive ${source.status}`)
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

      const uploaded = await fetch(
        `${(env.SUPABASE_URL || '').trim().replace(/\/+$/, '')}` +
          `/storage/v1/object/documents/${row.storage_path}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${(env.SUPABASE_SERVICE_ROLE_KEY || '').trim()}`,
            'Content-Type': contentType,
            'x-upsert': 'true',
            ...(contentLength ? { 'Content-Length': contentLength } : {}),
          },
          body: payload,
        },
      )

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
          await fail(db, body, attempts, `storage rejected (${uploaded.status}): ${detail}`)
          message.ack()
          continue
        }
        await bump(db, body, attempts, `storage ${uploaded.status}: ${detail}`)
        message.retry({ delaySeconds: 60 })
        continue
      }

      await db
        .from('documents')
        .update({
          sync_status: 'ready',
          byte_size: byteSize,
          content_type: contentType,
          sync_attempts: attempts + 1,
          sync_error: null,
          synced_at: new Date().toISOString(),
        })
        .eq('application_id', body.application_id)
        .eq('kind', body.kind)

      message.ack()
    } catch (err) {
      // Includes a failed token mint, which is what a revoked refresh token
      // looks like from here. Retry — the row stays 'pending' either way, and
      // the sweep is the backstop if this message runs out of attempts.
      console.error('doc-sync: unexpected failure, retrying', body, err)
      message.retry({ delaySeconds: 120 })
    }
  }
}
