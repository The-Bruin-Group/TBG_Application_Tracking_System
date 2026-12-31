/**
 * What an uploaded photo may be, for both applicant headshots (the `documents`
 * bucket) and staff profile photos (`avatars`).
 *
 * The two buckets accept the same three formats, so the list lives here rather
 * than once per validator — they drifted from the bucket once already, when
 * webp was allowed everywhere in the client but not by `documents` itself.
 *
 * Kept in step with UPLOAD_EXTENSIONS.headshot (server/src/authz/policies.ts)
 * and the buckets' allowed_mime_types (db/schema.sql). Storage refuses anything
 * outside its own list at the PUT, after the Worker has already signed the URL,
 * so a mismatch here surfaces as a bare upload failure.
 */

export const IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'] as const
export const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp'] as const

/** The `accept` attribute for a photo input. Excluding HEIC is load-bearing: */
/** iOS Safari transcodes a HEIC to JPEG on selection when it is left out. */
export const IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp'

// Apple's still and burst variants. A browser often reports an empty type for
// these, so the extension is the signal that actually fires.
const HEIC_EXTS = ['heic', 'heif']
const HEIC_TYPES = ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence']

/**
 * The reason a photo cannot be uploaded, or null if it can.
 *
 * HEIC is checked first and answered on its own terms. It is the common failure
 * — an iPhone shoots it by default — and no browser can display it, so there is
 * nothing to convert on our side; what the applicant needs is the setting to
 * change, not the list of formats they missed.
 */
export function imageFormatError(file: File): string | null {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
  const type = file.type.toLowerCase()

  if (HEIC_EXTS.includes(ext) || HEIC_TYPES.includes(type)) {
    return 'iPhone .HEIC photos cannot be displayed in a browser. Re-save the photo as JPG — on an iPhone, Settings → Camera → Formats → Most Compatible.'
  }

  // Accept on either signal, but never on the ABSENCE of both: some browsers
  // report an empty type for a drag-and-dropped file, and guarding the whole
  // check behind `file.type &&` would wave those through on any extension.
  const typeAllowed = type ? IMAGE_TYPES.includes(type as (typeof IMAGE_TYPES)[number]) : false
  const extAllowed = IMAGE_EXTS.includes(ext as (typeof IMAGE_EXTS)[number])
  if (!typeAllowed && !extAllowed) {
    return 'Choose a JPG, PNG, or WEBP image.'
  }
  return null
}

/** The longest edge of a stored headshot. The lightbox shows no more than this. */
const PHOTO_EDGE = 1600
/** A list thumbnail's side: avatars are up to 36px, so sharp on any phone screen. */
const THUMB_EDGE = 160
/** The longest edge of a staff profile photo, which is only ever shown small. */
const AVATAR_EDGE = 512

/** `width` x `height` scaled so the longer edge is at most `edge`. Never enlarges. */
export function fitWithin(width: number, height: number, edge: number) {
  const scale = Math.min(1, edge / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** The largest centred square of a `width` x `height` photo: what a round avatar shows of it. */
export function centreSquare(width: number, height: number) {
  const side = Math.min(width, height)
  return { x: (width - side) / 2, y: (height - side) / 2, side }
}

/** Runs `read` with the photo decoded and turned the right way up; null if the browser can't read it. */
async function withPhoto<T>(file: File, read: (img: HTMLImageElement) => Promise<T>): Promise<T | null> {
  const url = URL.createObjectURL(file)
  try {
    // An <img>, because it applies the phone's rotation tag when drawn.
    const img = new Image()
    img.src = url
    await img.decode()
    return await read(img)
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Part of the photo, drawn at a new size as a JPEG. */
function drawJpeg(
  img: HTMLImageElement,
  from: { x: number; y: number; width: number; height: number },
  to: { width: number; height: number },
): Promise<Blob | null> {
  const canvas = document.createElement('canvas')
  canvas.width = to.width
  canvas.height = to.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return Promise.resolve(null)
  // JPEG has no transparency; without this a clear background turns black.
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, to.width, to.height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, from.x, from.y, from.width, from.height, 0, 0, to.width, to.height)
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82))
}

/** The photo scaled down to `edge`, or the file as it is when that would not make it smaller. */
async function shrink(img: HTMLImageElement, file: File, edge: number): Promise<File> {
  const { naturalWidth: width, naturalHeight: height } = img
  if (Math.max(width, height) <= edge) return file
  const blob = await drawJpeg(img, { x: 0, y: 0, width, height }, fitWithin(width, height, edge))
  if (!blob || blob.size >= file.size) return file
  return new File([blob], file.name.replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg' })
}

/**
 * A headshot ready to upload, with its thumbnail. A photo this browser can't
 * redraw is uploaded as it is, with no thumbnail: lists then show initials.
 */
export async function prepareHeadshot(file: File): Promise<{ photo: File; thumb: Blob | null }> {
  const made = await withPhoto(file, async (img) => {
    const { x, y, side } = centreSquare(img.naturalWidth, img.naturalHeight)
    const [photo, thumb] = await Promise.all([
      shrink(img, file, PHOTO_EDGE),
      drawJpeg(img, { x, y, width: side, height: side }, { width: THUMB_EDGE, height: THUMB_EDGE }),
    ])
    return { photo, thumb }
  })
  return made ?? { photo: file, thumb: null }
}

/** A staff profile photo, scaled down for upload; as it is if this browser can't redraw it. */
export async function prepareAvatar(file: File): Promise<File> {
  return (await withPhoto(file, (img) => shrink(img, file, AVATAR_EDGE))) ?? file
}
