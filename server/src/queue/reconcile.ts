import type { Bindings } from '../types'

/**
 * Cron sweep that re-enqueues stalled document imports.
 *
 * This is what makes the queue safe to treat as a fast path rather than the
 * source of truth. A Worker cannot write a `documents` row and enqueue its
 * message in one transaction, so a failed `sendBatch` leaves a row 'pending'
 * with nothing coming for it. The sweep finds those rows and re-sends.
 *
 * Not yet implemented — the scan lands in a later slice. A no-op run is
 * harmless: the cron fires, finds nothing to do, and exits.
 */
export async function handleReconcile(
  _controller: ScheduledController,
  _env: Bindings,
): Promise<void> {
  // Intentionally empty until the sweep is implemented.
}
