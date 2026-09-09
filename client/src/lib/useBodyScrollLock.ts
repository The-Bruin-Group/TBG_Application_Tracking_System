import { useEffect } from 'react'

/**
 * Freezes the page behind an overlay.
 *
 * Without this a drawer scrolls the document under itself the moment a touch
 * gesture reaches the backdrop, which on a phone reads as the whole app sliding
 * away beneath the panel you are trying to use.
 *
 * Locks are refcounted because overlays stack: the applicant drawer can open the
 * queue panel over itself, and the inner one closing must not hand scrolling
 * back while the outer one is still up. Only the first lock records the original
 * style, and only the last release restores it.
 *
 * Compensating for the scrollbar's width keeps the page from shifting sideways
 * as it locks. That width is zero on the overlay-scrollbar platforms this app is
 * mostly used on, so the padding is usually a no-op — it matters on Windows.
 */

let lockCount = 0
let restore: { overflow: string; paddingRight: string } | null = null

function acquire() {
  lockCount += 1
  if (lockCount > 1) return

  const { body } = document
  restore = {
    overflow: body.style.overflow,
    paddingRight: body.style.paddingRight,
  }

  const gutter = window.innerWidth - document.documentElement.clientWidth
  body.style.overflow = 'hidden'
  if (gutter > 0) {
    const current = parseFloat(window.getComputedStyle(body).paddingRight) || 0
    body.style.paddingRight = `${current + gutter}px`
  }
}

function release() {
  lockCount = Math.max(0, lockCount - 1)
  if (lockCount > 0 || !restore) return

  document.body.style.overflow = restore.overflow
  document.body.style.paddingRight = restore.paddingRight
  restore = null
}

export function useBodyScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return
    acquire()
    return release
  }, [active])
}
