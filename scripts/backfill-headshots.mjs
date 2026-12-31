// Downscales photos already in Storage, and makes the thumbnails they lack.
//
// The browser now does both on upload. A headshot from before that is stored at
// whatever resolution the phone produced, commonly 4000px and several megabytes,
// and the screens that show one photo at a time (the lightbox, the deliberation
// panel) transfer all of it. That is what exhausted the Supabase egress quota on
// 2026-10-03.
//
// This caps the long edge and re-encodes, in place:
//
//   - The storage path never changes, and neither does the format. A JPEG stays
//     a JPEG, a PNG stays a PNG. Changing the format would change the path
//     (`{folder}/{kind}.{ext}`, see server/src/data/documents.ts) and orphan the
//     old object, which is a bigger job than this one — it needs the documents
//     row rewritten and the stale object removed. Capping resolution is where
//     most of the saving is anyway: 4032x3024 to a 1600px long edge is a ~6x
//     pixel reduction in any codec.
//
//   - EXIF orientation is baked into the pixels before the resize (sharp's
//     .rotate() with no argument). A phone photo is often stored landscape with
//     a tag telling the renderer to turn it; an <img> honors that tag, a canvas
//     or codec re-encode does not. Skip this and some headshots come out
//     sideways, which nobody notices until a deliberation meeting.
//
//   - Idempotent. An image already within the cap is left alone, so a run that
//     is interrupted can simply be run again, and a second full run is a no-op.
//
//   - Never touches a resume. `resume` and `name_blocked_resume` are PDFs and
//     are the documents reviewers read to make decisions; this only ever reads
//     rows whose kind is `headshot`.
//
//   - Adds the missing thumbnails. Lists show `{folder}/headshot-thumb.jpg`, a
//     small square that the browser makes on upload (client/src/lib/imageUploads.ts).
//     Photos from before that, or from a browser that couldn't, have none and show
//     as initials. One that exists is left alone: replacing a photo deletes it.
//
// Dry run unless --apply is passed. Serial by default: there is no deadline
// here, and hammering Storage with concurrent writes against a live app is not
// worth the minutes saved.
//
//   SUPABASE_URL=https://<ref>.supabase.co \
//   SUPABASE_SERVICE_ROLE_KEY=<service key> \
//   node scripts/backfill-headshots.mjs              # report only
//   node scripts/backfill-headshots.mjs --apply      # write
//   node scripts/backfill-headshots.mjs --bucket=avatars --apply
//
// Flags: --apply, --bucket=documents|avatars, --limit=N, --max-edge=N,
//        --quality=N, --yes (skip the confirmation pause)

import sharp from 'sharp'
import { createInterface } from 'node:readline/promises'

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

const APPLY = args.includes('--apply')
const ASSUME_YES = args.includes('--yes')
const BUCKET = flag('bucket', 'documents')
const LIMIT = Number(flag('limit', '0')) || 0
const MAX_EDGE = Number(flag('max-edge', BUCKET === 'avatars' ? '512' : '1600'))
const QUALITY = Number(flag('quality', '82'))
/** The same side and name as the browser's and the Worker's (server/src/data/thumbnails.ts). */
const THUMB_EDGE = 160
const thumbPath = (path) => path.replace(/headshot\.[a-z]+$/, 'headshot-thumb.jpg')

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '')
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || ''

// No defaults for either: this writes to whatever project it is pointed at, so
// it should never be able to guess which one.
if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error('[backfill] SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must both be set.')
  process.exit(2)
}
if (BUCKET !== 'documents' && BUCKET !== 'avatars') {
  console.error(`[backfill] --bucket must be documents or avatars, got "${BUCKET}".`)
  process.exit(2)
}
if (!Number.isFinite(MAX_EDGE) || MAX_EDGE < 64) {
  console.error(`[backfill] --max-edge must be a number of at least 64, got "${MAX_EDGE}".`)
  process.exit(2)
}

const headers = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` }
const mb = (bytes) => `${(bytes / 1048576).toFixed(2)}MB`

/** The objects to consider, as { path, rowId, recordedSize }. */
async function listTargets() {
  if (BUCKET === 'avatars') {
    // Staff photos hang off the user row rather than the documents table.
    const url = `${SUPABASE_URL}/rest/v1/users?select=id,avatar_path&avatar_path=not.is.null`
    const resp = await fetch(url, { headers })
    if (!resp.ok) throw new Error(`users read failed: ${resp.status} ${await resp.text()}`)
    return (await resp.json()).map((r) => ({ path: r.avatar_path, rowId: r.id, recordedSize: null }))
  }

  // sync_status=ready is the only state with bytes behind it; a pending import
  // has a row and a path but nothing to download yet.
  const url =
    `${SUPABASE_URL}/rest/v1/documents` +
    `?select=id,storage_path,byte_size&kind=eq.headshot&sync_status=eq.ready&order=byte_size.desc`
  const resp = await fetch(url, { headers })
  if (!resp.ok) throw new Error(`documents read failed: ${resp.status} ${await resp.text()}`)
  return (await resp.json()).map((r) => ({
    path: r.storage_path,
    rowId: r.id,
    recordedSize: r.byte_size,
  }))
}

async function download(path) {
  const resp = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${encodeURI(path)}`, { headers })
  if (!resp.ok) throw new Error(`download ${resp.status}`)
  return Buffer.from(await resp.arrayBuffer())
}

async function exists(path) {
  const resp = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${encodeURI(path)}`, { method: 'HEAD', headers })
  if (resp.ok) return true
  // Storage answers a missing object with either.
  if (resp.status === 400 || resp.status === 404) return false
  throw new Error(`thumbnail check ${resp.status}`)
}

/** The thumbnail this photo lacks, or null. The middle square, as a round avatar crops it. */
async function missingThumb(path, original) {
  if (BUCKET !== 'documents' || (await exists(thumbPath(path)))) return null
  return sharp(original)
    .rotate()
    .resize({ width: THUMB_EDGE, height: THUMB_EDGE, fit: 'cover' })
    .flatten({ background: '#fff' })
    .jpeg({ quality: QUALITY })
    .toBuffer()
}

async function upload(path, body, contentType) {
  // x-upsert overwrites the object at the same path, which is the whole point:
  // every signed URL and every documents row already points here.
  const resp = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${encodeURI(path)}`, {
    method: 'POST',
    headers: {
      ...headers,
      'content-type': contentType,
      'cache-control': 'max-age=3600',
      'x-upsert': 'true',
    },
    body,
  })
  if (!resp.ok) throw new Error(`upload ${resp.status} ${await resp.text()}`)
}

/** Keeps documents.byte_size honest, so the reporting query agrees with reality. */
async function recordSize(rowId, bytes) {
  if (BUCKET === 'avatars') return // no size column for staff photos
  const resp = await fetch(`${SUPABASE_URL}/rest/v1/documents?id=eq.${rowId}`, {
    method: 'PATCH',
    headers: { ...headers, 'content-type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify({ byte_size: bytes }),
  })
  if (!resp.ok) throw new Error(`byte_size update ${resp.status} ${await resp.text()}`)
}

/**
 * The resized bytes, or null to leave the object alone.
 *
 * Returns null for anything already within the cap, anything that is not a
 * still image we can re-encode, and — importantly — anything that did not get
 * smaller. Re-encoding is lossy, so trading quality for no saving is worse than
 * doing nothing.
 */
async function shrink(original) {
  const meta = await sharp(original).metadata()
  const format = meta.format
  if (!['jpeg', 'png', 'webp'].includes(format)) return { skip: `format ${format}` }

  const longEdge = Math.max(meta.width ?? 0, meta.height ?? 0)
  if (!longEdge) return { skip: 'no dimensions' }
  if (longEdge <= MAX_EDGE) return { skip: `already ${meta.width}x${meta.height}` }

  const pipeline = sharp(original)
    // No argument: apply the EXIF orientation rather than a fixed angle.
    .rotate()
    .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
    // Keep the colour profile. sharp strips metadata by default, and an iPhone
    // photo is usually Display P3 — without its profile a browser reads those
    // values as sRGB, which shifts the colour visibly and unflatteringly on a
    // face. keepIccProfile rather than withMetadata on purpose: it keeps the
    // colour and nothing else, where withMetadata would also carry the EXIF
    // block whose orientation tag we have just finished baking into the pixels.
    .keepIccProfile()

  const encoded =
    format === 'png'
      ? await pipeline.png({ compressionLevel: 9 }).toBuffer()
      : format === 'webp'
        ? await pipeline.webp({ quality: QUALITY }).toBuffer()
        : await pipeline.jpeg({ quality: QUALITY, mozjpeg: true }).toBuffer()

  if (encoded.length >= original.length) {
    return { skip: `no saving (${mb(original.length)} -> ${mb(encoded.length)})` }
  }

  // Read the output back before trusting it: this is about to overwrite the
  // only copy, and a truncated encode would be silent otherwise.
  const check = await sharp(encoded).metadata()
  if (!check.width || !check.height) return { skip: 'result did not decode' }

  return {
    body: encoded,
    contentType: format === 'jpeg' ? 'image/jpeg' : `image/${format}`,
    from: `${meta.width}x${meta.height}`,
    to: `${check.width}x${check.height}`,
  }
}

const targets = await listTargets()
const queue = LIMIT ? targets.slice(0, LIMIT) : targets

console.log(`[backfill] project ${SUPABASE_URL}`)
console.log(`[backfill] bucket ${BUCKET} · ${queue.length} candidate object(s) · long edge ${MAX_EDGE}px`)
console.log(`[backfill] mode ${APPLY ? 'APPLY — objects will be overwritten and thumbnails added' : 'dry run — nothing is written'}`)

if (APPLY && !ASSUME_YES) {
  // The pause is the point: this rewrites live objects that reviewers may be
  // reading right now.
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await rl.question(`[backfill] overwrite ${queue.length} object(s) in ${BUCKET}? type "yes": `)
  rl.close()
  if (answer.trim() !== 'yes') {
    console.log('[backfill] aborted.')
    process.exit(1)
  }
}

let before = 0
let after = 0
let changed = 0
let skipped = 0
let thumbs = 0
const failures = []

for (const [i, target] of queue.entries()) {
  const label = `${i + 1}/${queue.length} ${target.path}`
  try {
    const original = await download(target.path)

    const thumb = await missingThumb(target.path, original)
    if (thumb) {
      if (APPLY) await upload(thumbPath(target.path), thumb, 'image/jpeg')
      thumbs++
      console.log(`[backfill] ${APPLY ? 'made ' : 'would make'} thumbnail ${label} — ${(thumb.length / 1024).toFixed(1)}KB`)
    }

    const result = await shrink(original)

    if (result.skip) {
      skipped++
      before += original.length
      after += original.length
      console.log(`[backfill] skip  ${label} — ${result.skip}`)
      continue
    }

    before += original.length
    after += result.body.length
    changed++

    if (APPLY) {
      await upload(target.path, result.body, result.contentType)
      await recordSize(target.rowId, result.body.length)
    }

    const verb = APPLY ? 'wrote' : 'would'
    console.log(
      `[backfill] ${verb} ${label} — ${result.from} ${mb(original.length)} -> ` +
        `${result.to} ${mb(result.body.length)} ` +
        `(-${Math.round((1 - result.body.length / original.length) * 100)}%)`,
    )
  } catch (err) {
    failures.push({ path: target.path, why: err instanceof Error ? err.message : String(err) })
    console.error(`[backfill] FAIL  ${label} — ${err instanceof Error ? err.message : err}`)
  }
}

console.log('')
console.log(`[backfill] ${changed} ${APPLY ? 'rewritten' : 'would be rewritten'}, ${skipped} left alone, ${failures.length} failed`)
console.log(`[backfill] ${mb(before)} -> ${mb(after)} (${before ? Math.round((1 - after / before) * 100) : 0}% smaller)`)
if (BUCKET === 'documents') console.log(`[backfill] ${thumbs} thumbnail(s) ${APPLY ? 'made' : 'would be made'}`)
if (!APPLY && (changed || thumbs)) console.log('[backfill] re-run with --apply to write these.')

// A failure is worth a non-zero exit — but the run still processed everything
// it could, so the report above is complete either way.
if (failures.length) {
  console.error(`[backfill] failures:`)
  for (const f of failures) console.error(`  ${f.path}: ${f.why}`)
  process.exit(1)
}
