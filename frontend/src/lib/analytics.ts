import { inject, track } from '@vercel/analytics'

// Initialize Vercel Web Analytics globally across all pages and route changes
if (typeof window !== 'undefined') {
  try {
    inject({ mode: 'auto' })
  } catch {
    // Graceful no-op in non-production environments
  }
}

/**
 * Tracks custom recruitment events to Vercel Web Analytics.
 * Gracefully no-ops in environments where Vercel Analytics is disabled or offline.
 */
export function trackEvent(
  name: string,
  properties?: Record<string, string | number | boolean | null>,
) {
  try {
    track(name, properties)
  } catch {
    // Graceful no-op
  }
}

/**
 * Pre-defined semantic analytics tracking functions across ATS workflows
 */
export const analytics = {
  pageView: (pageName: string, meta?: Record<string, string | number | boolean | null>) =>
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
