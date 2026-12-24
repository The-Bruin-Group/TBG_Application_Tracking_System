import { apiGet, apiPut } from '../lib/api'
import type { SignupStage } from '../lib/roundSignups'

/** Which rounds staff have signed up to take part in (#183). */

export interface RoundSignup {
  stage: SignupStage
  user_id: string
  full_name: string
}

/** Everyone signed up for each round of a cycle, by name. Active staff only. */
export async function listRoundSignups(cycleId: string): Promise<RoundSignup[]> {
  return apiGet<RoundSignup[]>(`/api/round-signups?cycle_id=${encodeURIComponent(cycleId)}`)
}

/** Sign up or withdraw: yourself, or (admins) the accounts in `userIds`. */
export async function setRoundSignup(input: {
  cycleId: string
  stage: SignupStage
  signedUp: boolean
  userIds?: string[]
}): Promise<void> {
  await apiPut('/api/round-signups', {
    cycle_id: input.cycleId,
    stage: input.stage,
    signed_up: input.signedUp,
    user_ids: input.userIds,
  })
}
