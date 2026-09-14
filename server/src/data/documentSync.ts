import type { Bindings, DocSyncMessage } from '../types'
import { serviceClient } from './client'

/**
 * The documents-table and Storage side of the Drive import: the doc-sync queue
 * consumer (queue/docSync.ts) and the reconcile sweep (queue/reconcile.ts).
 *
 * No actor here — these run from a queue and a cron trigger, not a request, and
 * only ever touch rows the webhook or the import already wrote. They live in
 * data/ because they hold the service key, which nothing outside data/ may.
 */

export interface SyncTarget {
  storage_path: string
  source_file_id: string | null
  content_type: string
  sync_status: string
  sync_attempts: number | null
}

/** The documents row a queue message is about, or null if it is gone. */
export async function findSyncTarget(env: Bindings, msg: DocSyncMessage): Promise<SyncTarget | null> {
  const { data, error } = await serviceClient(env)
    .from('documents')
    .select('storage_path, source_file_id, content_type, sync_status, sync_attempts')
    .eq('application_id', msg.application_id)
    .eq('kind', msg.kind)
    .maybeSingle()
  if (error) throw new Error(`sync target lookup failed: ${error.message}`)
  return data as SyncTarget | null
}

async function updateSyncRow(env: Bindings, msg: DocSyncMessage, fields: Record<string, unknown>) {
  const { error } = await serviceClient(env)
    .from('documents')
    .update(fields)
    .eq('application_id', msg.application_id)
    .eq('kind', msg.kind)
  if (error) console.error('doc-sync: could not record the outcome', msg, error.message)
}

/** A transient failure: count the attempt, keep the row 'pending'. */
export function recordSyncRetry(env: Bindings, msg: DocSyncMessage, attempts: number, reason: string) {
  return updateSyncRow(env, msg, { sync_attempts: attempts + 1, sync_error: reason })
}

/** A failure retrying cannot fix. */
export function recordSyncFailure(env: Bindings, msg: DocSyncMessage, attempts: number, reason: string) {
  return updateSyncRow(env, msg, { sync_status: 'failed', sync_attempts: attempts + 1, sync_error: reason })
}

/** The bytes are in the bucket. */
export function recordSyncReady(
  env: Bindings,
  msg: DocSyncMessage,
  attempts: number,
  landed: { byteSize: number; contentType: string },
) {
  return updateSyncRow(env, msg, {
    sync_status: 'ready',
    byte_size: landed.byteSize,
    content_type: landed.contentType,
    sync_attempts: attempts + 1,
    sync_error: null,
    synced_at: new Date().toISOString(),
  })
}

/**
 * Write an object into the documents bucket, overwriting what is there.
 *
 * A raw Storage API call rather than supabase-js's upload, so a Drive response
 * body can stream straight through when its length is known. Returns the
 * Storage response for the caller to judge.
 */
export function uploadDocumentObject(
  env: Bindings,
  storagePath: string,
  body: BodyInit,
  contentType: string,
  contentLength: string | null,
): Promise<Response> {
  const url = (env.SUPABASE_URL || '').trim().replace(/\/+$/, '')
  return fetch(`${url}/storage/v1/object/documents/${storagePath}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${(env.SUPABASE_SERVICE_ROLE_KEY || '').trim()}`,
      'Content-Type': contentType,
      'x-upsert': 'true',
      ...(contentLength ? { 'Content-Length': contentLength } : {}),
    },
    body,
  })
}

// ---------------------------------------------------------------------------
// The reconcile sweep
// ---------------------------------------------------------------------------

/** Mark 'failed' every stale pending import that has used its whole budget. */
export async function retireExhaustedImports(env: Bindings, maxAttempts: number, cutoff: string) {
  const { error } = await serviceClient(env)
    .from('documents')
    .update({ sync_status: 'failed', sync_error: `gave up after ${maxAttempts} import attempts` })
    .eq('sync_status', 'pending')
    .gte('sync_attempts', maxAttempts)
    .lt('uploaded_at', cutoff)
  if (error) console.error('doc-sync sweep: could not retire exhausted rows', error.message)
}

export interface StalledImport {
  id: string
  application_id: string
  kind: DocSyncMessage['kind']
  sync_attempts: number | null
}

/**
 * Pending Drive imports older than `cutoff` with budget left, oldest first. A
 * row with no Drive origin (a pasted non-Drive link, a portal upload) has
 * nothing to fetch, so re-sending it would loop on work the consumer can only ack.
 */
export async function findStalledImports(
  env: Bindings,
  maxAttempts: number,
  cutoff: string,
  limit: number,
): Promise<StalledImport[] | null> {
  const { data, error } = await serviceClient(env)
    .from('documents')
    .select('id, application_id, kind, sync_attempts')
    .eq('sync_status', 'pending')
    .lt('sync_attempts', maxAttempts)
    .lt('uploaded_at', cutoff)
    .not('source_file_id', 'is', null)
    .order('uploaded_at', { ascending: true })
    .limit(limit)
  if (error) {
    console.error('doc-sync sweep: scan failed', error.message)
    return null
  }
  return (data ?? []) as StalledImport[]
}

/**
 * Charge one attempt to each re-enqueued row.
 *
 * Rows that shared an attempt count get the same new value, so they are updated
 * together, 100 ids per request to keep the URL short: at most
 * (attempt budget + rows / 100) requests instead of one per row. A sweep of
 * 500 rows used to fire 500 updates, ten times the 50 subrequests a free-plan
 * cron invocation is allowed.
 */
export async function chargeReenqueued(env: Bindings, rows: StalledImport[]) {
  const byAttempts = new Map<number, string[]>()
  for (const row of rows) {
    const attempts = row.sync_attempts ?? 0
    byAttempts.set(attempts, [...(byAttempts.get(attempts) ?? []), row.id])
  }

  const updates: { attempts: number; ids: string[] }[] = []
  for (const [attempts, ids] of byAttempts) {
    for (let i = 0; i < ids.length; i += CHARGE_CHUNK) {
      updates.push({ attempts, ids: ids.slice(i, i + CHARGE_CHUNK) })
    }
  }

  const db = serviceClient(env)
  await Promise.all(
    updates.map(async ({ attempts, ids }) => {
      const { error } = await db.from('documents').update({ sync_attempts: attempts + 1 }).in('id', ids)
      if (error) console.error('doc-sync sweep: could not charge attempts', error.message)
    }),
  )
}

const CHARGE_CHUNK = 100
