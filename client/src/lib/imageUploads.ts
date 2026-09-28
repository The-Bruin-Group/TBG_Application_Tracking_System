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
