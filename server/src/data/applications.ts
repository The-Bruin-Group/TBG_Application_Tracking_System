import type { Bindings, Stage } from '../types'
import type { RoundPhase } from '../authz/phase'
import { notFound } from '../authz/errors'
import { serviceClient } from './client'

/**
 * An application plus the cycle facts every policy needs about it.
 *
 * Most authorization questions are "this actor, this application, in this
 * application's cycle": who owns it, which round names are blind in, which
 * phase edits are open in, whether the deadline has passed. Loading both in one
 * embedded select means each data function asks the database once and then
 * runs as many policy checks as it likes against the result.
 */
export interface ApplicationContext {
  id: string
  applicant_id: string | null
  cycle_id: string
  cycle: {
    current_stage: Stage
    current_phase: RoundPhase
    applications_close_at: string | null
  }
}

export async function findApplicationContext(
  env: Bindings,
  applicationId: string,
): Promise<ApplicationContext> {
  const { data, error } = await serviceClient(env)
    .from('applications')
    .select('id, applicant_id, cycle_id, cycle:cycles(current_stage, current_phase, applications_close_at)')
    .eq('id', applicationId)
    .maybeSingle()

  if (error) throw new Error(`application lookup failed: ${error.message}`)
  if (!data) throw notFound('application not found')
  return data as unknown as ApplicationContext
}
