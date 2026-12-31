/**
 * Headshot thumbnails: a small square JPEG beside each headshot, for the
 * avatars in lists. A headshot itself can be megabytes, and a list has hundreds.
 *
 * The path is worked out from the headshot's, so no row records it, and whoever
 * may see the headshot may see its thumbnail. One may be missing (the browser
 * could not make it, or the photo is from before thumbnails); signing leaves
 * it out and the avatar shows initials. scripts/backfill-headshots.mjs makes
 * the missing ones, and names them the same way.
 */
const HEADSHOT = /headshot\.[a-z]+$/

/** `{folder}/headshot.png` -> `{folder}/headshot-thumb.jpg`; a draft's keeps its `draft-`. */
export const thumbPath = (headshotPath: string) => headshotPath.replace(HEADSHOT, 'headshot-thumb.jpg')

/** These paths, plus the thumbnail of every headshot among them. */
export const withThumbs = (paths: string[]) => paths.flatMap((p) => (HEADSHOT.test(p) ? [p, thumbPath(p)] : [p]))
