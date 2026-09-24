import { apiPut } from '../lib/api'
import type { Question } from './applications'

export type { Question }
export { getQuestions } from './applications'

/**
 * One prompt as the Application Designer edits it. `id` is present for prompts
 * that already exist (so the server updates them in place and keeps their scores
 * and answers); it is absent for prompts the admin just added. Array order is the
 * display order — the server renumbers `position` to match.
 */
export interface QuestionDraft {
  id?: string
  key?: string
  prompt: string
  help_text?: string | null
  is_scored: boolean
  is_required: boolean
  /** Whether a name-blind reviewer may read the answer. Not is_scored. */
  blind_visible: boolean
  word_limit?: number | null
  type: 'text' | 'multiple_choice' | 'checkbox' | 'dropdown'
  options: string[]
}

/**
 * Save the full ordered prompt set for a cycle in one atomic call. Prompts the
 * admin removed from the list are deleted server-side (which also removes any
 * answers to them), new prompts are inserted, and the rest are updated in place.
 * Admin-only, enforced by RLS and the RPC.
 */
export async function saveCycleQuestions(
  cycleId: string,
  questions: QuestionDraft[],
): Promise<Question[]> {
  const payload = questions.map((q) => ({
    id: q.id ?? null,
    key: q.key ?? null,
    prompt: q.prompt,
    help_text: q.help_text ?? null,
    is_scored: q.is_scored,
    is_required: q.is_required,
    blind_visible: q.blind_visible,
    word_limit: q.word_limit ?? null,
    type: q.type,
    options: q.options,
  }))

  return apiPut<Question[]>(`/api/cycles/${cycleId}/questions`, { questions: payload })
}

export async function updateCycleFieldConfig(cycleId: string, config: Record<string, any>): Promise<void> {
  await apiPut(`/api/cycles/${cycleId}/field-config`, { config })
}
