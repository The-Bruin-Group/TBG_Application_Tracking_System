import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { handleDocSync, resetDocSyncState } from '../queue/docSync'
import { resetDriveTokenCache } from '../lib/drive'

// ---------------------------------------------------------------------------
// The consumer talks to three services over fetch: Google's token endpoint,
// Drive, and Supabase (PostgREST for the row, the Storage REST API for the
// bytes). We replace globalThis.fetch with a stub for all three and record what
// the handler would have written, so the tests pin error classification — which
// failures are permanent, which are worth retrying — without a network.
// ---------------------------------------------------------------------------

const ENV = {
  SUPABASE_URL: 'https://stub.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  SUPABASE_ANON_KEY: 'anon-key',
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_REFRESH_TOKEN: 'refresh-token',
}

const ROW = {
  storage_path: 'app-1/resume.pdf',
  source_file_id: 'drive-file-1',
  content_type: 'application/pdf',
  sync_status: 'pending',
  sync_attempts: 0,
}

interface Captured {
  updates: any[]
  uploads: { path: string; contentType: string | null; contentLength: string | null }[]
  tokenMints: number
  driveGets: string[]
  /** `files.get?fields=thumbnailLink` lookups — the rendition metadata call. */
  metadataGets: string[]
  /** Fetches of the rendition URL itself. */
  renditionGets: string[]
  /** Whether the original (undisplayable) body was cancelled rather than read. */
  originalCancelled: boolean
}

const realFetch = globalThis.fetch
let captured: Captured

/** What each stubbed service should answer for one test. */
interface StubOptions {
  row?: Record<string, unknown> | null
  driveStatus?: number
  driveBody?: string
  driveContentType?: string
  /** Omit Content-Length to drive the buffering fallback. */
  omitContentLength?: boolean
  storageStatus?: number
  storageBody?: string
  tokenStatus?: number
  /** The token request throws instead of answering, as on a network failure. */
  tokenUnreachable?: boolean
  /** What `fields=thumbnailLink` answers with; null means Drive has no preview. */
  thumbnailLink?: string | null
  metadataStatus?: number
  renditionStatus?: number
  renditionBody?: string
}

function installStub(opts: StubOptions = {}) {
  captured = {
    updates: [],
    uploads: [],
    tokenMints: 0,
    driveGets: [],
    metadataGets: [],
    renditionGets: [],
    originalCancelled: false,
  }

  /** A body that records being cancelled, so "never downloaded" is testable. */
  const cancellableBody = (text: string) =>
    new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode(text))
        controller.close()
      },
      cancel() {
        captured.originalCancelled = true
      },
    })

  const {
    row = ROW,
    driveStatus = 200,
    driveBody = '%PDF-1.7 stub bytes',
    driveContentType = 'application/pdf',
    omitContentLength = false,
    storageStatus = 200,
    storageBody = '{}',
    tokenStatus = 200,
    tokenUnreachable = false,
    thumbnailLink = 'https://lh3.googleusercontent.com/drive-storage/AJQW-stub=s220',
    metadataStatus = 200,
    renditionStatus = 200,
    renditionBody = '\xff\xd8\xff stub jpeg bytes',
  } = opts

  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()

    if (url.includes('oauth2.googleapis.com/token')) {
      captured.tokenMints += 1
      if (tokenUnreachable) throw new TypeError('network connection lost')
      if (tokenStatus !== 200) return new Response('invalid_grant', { status: tokenStatus })
      return Response.json({ access_token: 'access-token', expires_in: 3600 })
    }

    // Before the media branch: both are drive/v3/files URLs, and this one is
    // distinguished only by its `fields` query.
    if (url.includes('fields=thumbnailLink')) {
      captured.metadataGets.push(url)
      if (metadataStatus !== 200) return new Response('meta error', { status: metadataStatus })
      return Response.json(thumbnailLink ? { thumbnailLink } : {})
    }

    if (url.includes('lh3.googleusercontent.com')) {
      captured.renditionGets.push(url)
      if (renditionStatus !== 200) {
        return new Response('rendition error', { status: renditionStatus })
      }
      return new Response(renditionBody, {
        status: 200,
        headers: {
          'content-type': 'image/jpeg',
          'content-length': String(renditionBody.length),
        },
      })
    }

    if (url.includes('googleapis.com/drive/v3/files')) {
      captured.driveGets.push(url)
      if (driveStatus !== 200) return new Response('drive error', { status: driveStatus })
      const headers: Record<string, string> = { 'content-type': driveContentType }
      if (!omitContentLength) headers['content-length'] = String(driveBody.length)
      return new Response(cancellableBody(driveBody), { status: 200, headers })
    }

    if (url.includes('/storage/v1/object/documents/')) {
      const h = init?.headers as Record<string, string>
      captured.uploads.push({
        path: url.split('/storage/v1/object/documents/')[1],
        contentType: h?.['Content-Type'] ?? null,
        contentLength: h?.['Content-Length'] ?? null,
      })
      return new Response(storageBody, { status: storageStatus })
    }

    if (url.includes('/rest/v1/documents')) {
      if (method === 'PATCH') {
        captured.updates.push(JSON.parse(init!.body as string))
        return Response.json([])
      }
      if (row === null) {
        return Response.json({ code: 'PGRST116', message: 'no rows' }, { status: 406 })
      }
      return Response.json(row)
    }

    throw new Error(`unexpected fetch in test: ${url}`)
  }) as typeof fetch
}

/** One message, recording what the handler decided to do with it. */
function message(attempts = 1, kind: DocKind = 'resume') {
  const outcome = { acked: false, retried: false, delaySeconds: undefined as number | undefined }
  return {
    outcome,
    msg: {
      body: { application_id: 'app-1', kind },
      attempts,
      ack: () => {
        outcome.acked = true
      },
      retry: (opts?: { delaySeconds?: number }) => {
        outcome.retried = true
        outcome.delaySeconds = opts?.delaySeconds
      },
    },
  }
}

type DocKind = 'resume' | 'name_blocked_resume' | 'headshot'

/** The row the webhook writes for a headshot: `.jpg` path, guessed JPEG type. */
const HEADSHOT_ROW = {
  storage_path: 'app-1/headshot.jpg',
  source_file_id: 'drive-file-1',
  content_type: 'image/jpeg',
  sync_status: 'pending',
  sync_attempts: 0,
}

async function run(
  count = 1,
  attempts = 1,
  env: Record<string, string> = ENV,
  kind: DocKind = 'resume',
) {
  const built = Array.from({ length: count }, () => message(attempts, kind))
  let ackedAll = false
  const batch = {
    messages: built.map((b) => b.msg),
    ackAll: () => {
      ackedAll = true
      for (const b of built) b.outcome.acked = true
    },
  }
  await handleDocSync(batch as any, env as any)
  return Object.assign(built.map((b) => b.outcome), { ackedAll })
}

describe('doc-sync queue consumer', () => {
  beforeEach(() => {
    resetDocSyncState()
    resetDriveTokenCache()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('downloads the file, uploads it, and marks the row ready', async () => {
    installStub()
    const [outcome] = await run()

    assert.equal(outcome.acked, true)
    assert.equal(captured.uploads.length, 1)
    assert.equal(captured.uploads[0].path, 'app-1/resume.pdf')

    const update = captured.updates.at(-1)
    assert.equal(update.sync_status, 'ready')
    assert.equal(update.byte_size, '%PDF-1.7 stub bytes'.length)
    assert.equal(update.sync_error, null)
    assert.ok(update.synced_at)
  })

  it('takes the content type from Drive, not the webhook guess', async () => {
    // The webhook writes image/jpeg for every headshot; plenty arrive as PNG.
    installStub({
      row: { ...ROW, storage_path: 'app-1/headshot.jpg', content_type: 'image/jpeg' },
      driveContentType: 'image/png',
    })
    await run()

    assert.equal(captured.uploads[0].contentType, 'image/png')
    assert.equal(captured.updates.at(-1).content_type, 'image/png')
  })

  it('forwards Content-Length so the body can stream', async () => {
    installStub()
    await run()
    assert.equal(captured.uploads[0].contentLength, String('%PDF-1.7 stub bytes'.length))
  })

  it('buffers when Drive sends no Content-Length', async () => {
    installStub({ omitContentLength: true })
    const [outcome] = await run()

    assert.equal(outcome.acked, true)
    assert.equal(captured.uploads[0].contentLength, null)
    assert.equal(captured.updates.at(-1).byte_size, '%PDF-1.7 stub bytes'.length)
  })

  it('mints one token for a whole batch', async () => {
    installStub()
    await run(5)
    assert.equal(captured.tokenMints, 1)
    assert.equal(captured.driveGets.length, 5)
  })

  it('acks without re-downloading a row that is already ready', async () => {
    installStub({ row: { ...ROW, sync_status: 'ready' } })
    const [outcome] = await run()

    assert.equal(outcome.acked, true)
    assert.equal(captured.driveGets.length, 0)
    assert.equal(captured.updates.length, 0)
  })

  it('acks a row that has no Drive origin', async () => {
    installStub({ row: { ...ROW, source_file_id: null } })
    const [outcome] = await run()

    assert.equal(outcome.acked, true)
    assert.equal(captured.driveGets.length, 0)
  })

  it('fails an isolated 404 permanently — the applicant deleted their upload', async () => {
    installStub({ driveStatus: 404 })
    const [outcome] = await run()

    assert.equal(outcome.acked, true)
    assert.equal(outcome.retried, false)
    assert.equal(captured.updates.at(-1).sync_status, 'failed')
    assert.match(captured.updates.at(-1).sync_error, /not found/)
  })

  it('stops failing 404s once they look like an access problem, not deletions', async () => {
    installStub({ driveStatus: 404 })
    const outcomes = await run(6)

    // The first four are believable as deleted files and fail permanently.
    for (const o of outcomes.slice(0, 4)) {
      assert.equal(o.acked, true, 'early 404s should fail permanently')
    }
    // From the fifth the streak is the tell: retry instead, so a revoked grant
    // cannot mark an entire cycle failed and drain the queue in minutes.
    for (const o of outcomes.slice(4)) {
      assert.equal(o.retried, true, 'a 404 streak should retry, not fail')
      assert.equal(o.acked, false)
      assert.equal(o.delaySeconds, 900)
    }
    assert.ok(
      captured.updates.slice(4).every((u) => u.sync_status !== 'failed'),
      'streaked 404s must not mark the row failed',
    )
  })

  it('resets the 404 streak after a success', async () => {
    installStub({ driveStatus: 404 })
    await run(4)
    installStub() // same isolate, streak state persists across batches
    await run(1)
    installStub({ driveStatus: 404 })
    const [outcome] = await run(1)

    assert.equal(outcome.acked, true, 'a lone 404 after a success is a deleted file again')
    assert.equal(captured.updates.at(-1).sync_status, 'failed')
  })

  it('retries a Drive 429 and records the attempt', async () => {
    installStub({ driveStatus: 429 })
    const [outcome] = await run(1, 3)

    assert.equal(outcome.retried, true)
    assert.equal(outcome.delaySeconds, 2 ** 3 * 15)
    const update = captured.updates.at(-1)
    assert.equal(update.sync_attempts, 1)
    assert.equal(update.sync_status, undefined, 'a transient failure leaves the row pending')
  })

  it('waits longer on a Drive 403 than on a generic error', async () => {
    installStub({ driveStatus: 403 })
    const [outcome] = await run()
    assert.equal(outcome.delaySeconds, 300)
  })

  it('fails permanently when Storage rejects the file', async () => {
    // What a HEIC headshot or an oversized PDF looks like: the bucket's MIME
    // allowlist and 10 MiB limit answer 400, and no amount of retrying helps.
    installStub({ storageStatus: 400, storageBody: 'mime type image/heic is not supported' })
    const [outcome] = await run()

    assert.equal(outcome.acked, true)
    const update = captured.updates.at(-1)
    assert.equal(update.sync_status, 'failed')
    assert.match(update.sync_error, /image\/heic/)
  })

  it('retries a Storage 429 instead of failing the document', async () => {
    // 4xx by number, transient by meaning. Failing permanently here would lose a
    // resume because Storage was briefly rate-limiting us.
    installStub({ storageStatus: 429, storageBody: 'too many requests' })
    const [outcome] = await run()

    assert.equal(outcome.retried, true)
    assert.equal(outcome.acked, false)
    assert.equal(captured.updates.at(-1).sync_status, undefined)
  })

  it('retries when Storage is having a bad day', async () => {
    installStub({ storageStatus: 503, storageBody: 'upstream unavailable' })
    const [outcome] = await run()

    assert.equal(outcome.retried, true)
    assert.equal(outcome.delaySeconds, 60)
    assert.equal(captured.updates.at(-1).sync_status, undefined)
  })

  it('acks the rest of the batch, uncharged, when Google refuses the token', async () => {
    // Retrying a dead credential only spends queue operations until each message
    // lands in the DLQ. The rows stay pending; the sweep re-sends them once the
    // token works, and checks that first.
    installStub({ tokenStatus: 400 })
    const outcomes = await run(3)

    assert.ok(outcomes.every((o) => o.acked && !o.retried), 'no retries into the DLQ')
    assert.equal(captured.tokenMints, 1, 'the first refusal stops the batch')
    assert.equal(captured.driveGets.length, 0)
    assert.equal(captured.updates.length, 0, 'a credential problem is not the document\'s fault')
  })

  it('treats an unreachable token endpoint as an account problem too', async () => {
    installStub({ tokenUnreachable: true })
    const outcomes = await run(2)

    assert.ok(outcomes.every((o) => o.acked && !o.retried))
    assert.equal(captured.updates.length, 0, 'not charged to each row in turn')
  })

  it('acks the whole batch without touching anything while the Drive secrets are unset', async () => {
    installStub()
    const outcomes = await run(3, 1, { ...ENV, ...{ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', GOOGLE_REFRESH_TOKEN: '' } })

    assert.equal(outcomes.ackedAll, true)
    assert.ok(outcomes.every((o) => o.acked && !o.retried), 'no retries into the DLQ')
    assert.equal(captured.tokenMints, 0)
    assert.equal(captured.driveGets.length, 0)
    assert.equal(captured.updates.length, 0, 'rows keep their budget for when the secrets arrive')
  })

  // -------------------------------------------------------------------------
  // Undisplayable image formats: Drive's JPEG rendition
  // -------------------------------------------------------------------------

  it('lands Drive\'s JPEG rendition for a HEIC headshot', async () => {
    installStub({ row: HEADSHOT_ROW, driveContentType: 'image/heif' })
    const [outcome] = await run(1, 1, ENV, 'headshot')

    assert.equal(captured.metadataGets.length, 1, 'should ask Drive for a rendition')
    assert.equal(captured.renditionGets.length, 1, 'should fetch the rendition')
    assert.equal(captured.uploads.length, 1)
    assert.equal(
      captured.uploads[0].contentType,
      'image/jpeg',
      'the bytes stored must be the JPEG, not the HEIF',
    )
    assert.equal(captured.updates.at(-1).sync_status, 'ready')
    assert.equal(captured.updates.at(-1).content_type, 'image/jpeg')
    assert.equal(outcome.acked, true)
  })

  it('sizes the rendition up from Drive\'s 220px default', async () => {
    installStub({ row: HEADSHOT_ROW, driveContentType: 'image/heif' })
    await run(1, 1, ENV, 'headshot')

    // =s220 is unusable at display size; the rewrite is the whole point.
    assert.ok(captured.renditionGets[0].endsWith('=s2000'), captured.renditionGets[0])
    assert.ok(!captured.renditionGets[0].includes('=s220&'))
  })

  it('downloads the rendition instead of the original, which it cancels', async () => {
    installStub({ row: HEADSHOT_ROW, driveContentType: 'image/heif' })
    await run(1, 1, ENV, 'headshot')

    assert.equal(captured.originalCancelled, true, 'the HEIF body should never transfer')
  })

  it('waits for a rendition Drive has not generated yet', async () => {
    // A file uploaded seconds ago can reach the consumer first. Absence of a
    // preview is not proof there will never be one.
    installStub({ row: HEADSHOT_ROW, driveContentType: 'image/heif', thumbnailLink: null })
    const [outcome] = await run(1, 1, ENV, 'headshot')

    assert.equal(outcome.retried, true, 'a missing rendition is transient at first')
    assert.equal(outcome.acked, false)
    assert.equal(outcome.delaySeconds, 300)
    assert.notEqual(captured.updates.at(-1).sync_status, 'failed')
  })

  it('gives up on a previewless file once it has had its chances', async () => {
    installStub({
      row: { ...HEADSHOT_ROW, sync_attempts: 3 },
      driveContentType: 'image/heif',
      thumbnailLink: null,
    })
    const [outcome] = await run(1, 1, ENV, 'headshot')

    assert.equal(outcome.acked, true)
    assert.equal(outcome.retried, false)
    assert.equal(captured.updates.at(-1).sync_status, 'failed')
    assert.match(captured.updates.at(-1).sync_error, /re-upload as JPEG or PNG/)
  })

  it('retries a rendition fetch that fails transiently', async () => {
    installStub({ row: HEADSHOT_ROW, driveContentType: 'image/heif', renditionStatus: 503 })
    const [outcome] = await run(1, 1, ENV, 'headshot')

    assert.equal(outcome.retried, true)
    assert.equal(outcome.delaySeconds, 60)
    assert.match(captured.updates.at(-1).sync_error, /rendition 503/)
  })

  it('never renders a resume as a JPEG, whatever Drive served', async () => {
    // The storage path ends `.pdf`; a JPEG written there would be a 'ready' row
    // that PdfViewer fails on silently.
    installStub({ driveContentType: 'image/heif', storageStatus: 400 })
    const [outcome] = await run(1, 1, ENV, 'resume')

    assert.equal(captured.metadataGets.length, 0, 'a resume must never be thumbnailed')
    assert.equal(captured.renditionGets.length, 0)
    assert.equal(captured.updates.at(-1).sync_status, 'failed')
    assert.equal(outcome.acked, true)
  })

  it('leaves a headshot Storage already accepts on the plain path', async () => {
    installStub({ row: HEADSHOT_ROW, driveContentType: 'image/webp' })
    await run(1, 1, ENV, 'headshot')

    assert.equal(captured.metadataGets.length, 0, 'webp needs no rendition')
    assert.equal(captured.uploads[0].contentType, 'image/webp')
    assert.equal(captured.updates.at(-1).sync_status, 'ready')
  })

  it('charges an unexpected failure to the row so it cannot loop forever', async () => {
    installStub()
    const failing = globalThis.fetch
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url
      if (url.includes('/storage/v1/object/documents/')) throw new TypeError('network connection lost')
      return failing(input, init)
    }) as typeof fetch

    const [outcome] = await run()
    assert.equal(outcome.retried, true)
    assert.equal(captured.updates.length, 1)
    assert.equal(captured.updates[0].sync_attempts, 1)
    assert.match(captured.updates[0].sync_error, /^unexpected: /)
  })
})
