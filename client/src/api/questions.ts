import { apiGet, apiPut } from '../lib/api'
import type { FormPayload } from '../lib/formEditor'
import type { Cycle, FormLayout } from '../types'
import type { Question } from './applications'

export interface SavedQuestion extends Question {
  is_scored: boolean
  /** Whether a name-blind reviewer may read the answer. Not is_scored. */
  blind_visible: boolean
  /** Set once an answered question is taken off the form. Its answers are kept. */
  archived_at: string | null
  /** Someone has answered it, so its type and existing options are fixed. */
  answered: boolean
}

/** The application form as the builder edits it. */
export interface SavedForm {
  /** Sent back with a save, which is refused if the form has changed since. */
  version: string
  layout: FormLayout | null
  field_config: Cycle['field_config']
  /** How many people have applied. */
  applications: number
  questions: SavedQuestion[]
}

export const getApplicationForm = (cycleId: string) => apiGet<SavedForm>(`/api/cycles/${cycleId}/form`)

/** Save the whole form at once. Answers with the form as saved. */
export const saveApplicationForm = (cycleId: string, form: FormPayload & { seen_version: string }) =>
  apiPut<SavedForm>(`/api/cycles/${cycleId}/form`, form)
