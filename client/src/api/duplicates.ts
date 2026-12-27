import type { ApplicationStatus, Stage, Standing } from '../types'
import { apiGet, apiPost } from '../lib/api'

/** Why two applications look alike. The Worker sends them strongest first. */
export type DuplicateReason = 'ucla_username' | 'email' | 'phone' | 'name'

export interface DuplicateApplication {
  id: string
  full_name: string
  email: string
  /** The address they sign in with; null for an imported application. */
  account_email: string | null
  phone: string | null
  standing: Standing
  grad_year: number
  majors: string
  stage: Stage
  status: ApplicationStatus
  submitted_at: string | null
  decision_notified_at: string | null
}

export interface DuplicatePair {
  reasons: DuplicateReason[]
  applications: [DuplicateApplication, DuplicateApplication]
}

/** Applications in a cycle that look like the same person (admin). */
export const listDuplicates = (cycleId: string) =>
  apiGet<DuplicatePair[]>(`/api/applications/duplicates?cycle_id=${encodeURIComponent(cycleId)}`)

/** Mark a pair as two different people, hiding it for every admin. */
export const dismissDuplicate = (ids: [string, string]) =>
  apiPost<void>('/api/applications/duplicates/dismiss', { application_ids: ids })

/** Keep one application and withdraw the other. */
export const keepOneDuplicate = (keepId: string, withdrawId: string) =>
  apiPost<void>('/api/applications/duplicates/keep', { keep_id: keepId, withdraw_id: withdrawId })
