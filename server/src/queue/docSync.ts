import type { Bindings, DocSyncMessage } from '../types'

/**
 * Consumer for the `doc-sync` queue: fetches a Google Form upload out of Drive
 * and writes the bytes into the Supabase `documents` bucket.
 *
 * Not yet implemented — the Drive fetch and Storage upload land in a later
 * slice. Nothing enqueues messages until the webhook becomes a producer, so in
 * practice this cannot fire yet. If it somehow does, retrying is the only safe
 * response: acking would discard a document with no record that it was lost,
 * and `documents.sync_status` would sit at 'pending' forever with nothing left
 * in the queue to move it.
 */
export async function handleDocSync(
  batch: MessageBatch<DocSyncMessage>,
  _env: Bindings,
): Promise<void> {
  for (const msg of batch.messages) {
    console.error(
      'doc-sync: consumer not implemented, retrying rather than dropping',
      msg.body,
    )
    msg.retry({ delaySeconds: 900 })
  }
}
