/**
 * Candidate headshot display policy.
 *
 * Headshots live in the Supabase `documents` bucket and reach the client as
 * signed URLs. Nothing resizes them: the object behind the URL is whatever the
 * applicant uploaded — up to 5MB — and an avatar object-covers the full image,
 * so a 28px circle still transfers every byte of a phone photo.
 *
 * That is why the list screens ask before loading them (ROSTER_HEADSHOTS_KEY).
 * A roster of 300 in full is most of a gigabyte of egress per scroll, which is
 * what took Supabase down on 2026-10-03. The screens that show one photo at a
 * time — the applicant drawer, the lightbox, the deliberation panel — load it
 * unconditionally, because there the photo is the point.
 *
 * Storage paths that were never signed (a pending import, or a signing failure)
 * return null so the caller falls back to initials rather than requesting an
 * object that is not there.
 */

/**
 * Per-browser preference for photos in the list screens (the roster and the
 * rankings tables). Shared between them on purpose: a staff member who turns
 * photos on has said what they want, not what they want on one screen.
 */
export const ROSTER_HEADSHOTS_KEY = 'tbg_roster_show_headshots'

export function headshotThumbUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  if (/^https?:\/\//i.test(trimmed)) return trimmed

  return null
}
