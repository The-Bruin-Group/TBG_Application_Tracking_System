/**
 * Provider-agnostic analytics and telemetry module for TBG ATS.
 *
 * Cloudflare Pages automatically injects Cloudflare Web Analytics at the edge
 * if enabled in the Cloudflare Dashboard (Pages -> Settings -> Web Analytics).
 * This module provides semantic application event tracking that safely logs in
 * development and gracefully no-ops in production when no custom telemetry
 * collector is attached.
 */

export type AnalyticsProperties = Record<string, string | number | boolean | null | undefined>

/**
 * Tracks custom recruitment events.
 * Safely forwards to any global analytics handlers or logs during dev.
 */
export function trackEvent(name: string, properties?: AnalyticsProperties) {
  try {
    if (typeof window !== 'undefined') {
      // If a custom analytics collector or beacon is attached to window
      const win = window as unknown as {
        __tbg_analytics_track?: (name: string, props?: AnalyticsProperties) => void
      }
      if (typeof win.__tbg_analytics_track === 'function') {
        win.__tbg_analytics_track(name, properties)
      } else if (import.meta.env.DEV) {
        // Log telemetry events in local development for observability
        // eslint-disable-next-line no-console
        console.debug(`[Analytics] ${name}`, properties ?? {})
      }
    }
  } catch {
    // Graceful no-op
  }
}

/**
 * Pre-defined semantic analytics tracking functions across ATS workflows
 */
export const analytics = {
  pageView: (pageName: string, meta?: AnalyticsProperties) =>
    trackEvent('page_view', { page: pageName, ...meta }),

  submitComparison: (meta: { pool?: string; is_tie?: boolean }) =>
    trackEvent('submit_comparison', meta),

  submitReview: (meta: { stage: string; score?: number }) =>
    trackEvent('submit_review', meta),

  advanceCandidate: (meta: { stage: string; candidate_id?: string }) =>
    trackEvent('advance_candidate', meta),

  rejectCandidate: (meta: { stage: string; candidate_id?: string }) =>
    trackEvent('reject_candidate', meta),

  batchAdvance: (meta: { stage: string; count: number }) =>
    trackEvent('batch_advance', meta),

  submitApplication: (meta: { pool?: string; grad_year?: number }) =>
    trackEvent('submit_application', meta),

  importApplicants: (meta: { count: number; cycle_id?: string }) =>
    trackEvent('import_applicants', meta),
}
