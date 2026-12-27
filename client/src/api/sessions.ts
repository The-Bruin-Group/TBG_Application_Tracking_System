import type { Stage } from '../types'
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from '../lib/api'
import type { InterviewTime } from './interviews'

/** Coffee chat, make-up and showcase sessions: set by admins, picked by applicants. */

/** The rounds that run in sessions. */
export type SessionStage = Extract<Stage, 'coffee_chat' | 'group_showcase'>

export const isSessionStage = (stage: Stage | null | undefined): stage is SessionStage =>
  stage === 'coffee_chat' || stage === 'group_showcase'

/** The session people are arriving for: the first that isn't over, or once all are, the last. */
export function sessionAtDoor(sessions: { id: string; starts_at: string; minutes: number }[], now: number): string | null {
  const next = sessions.find((s) => Date.parse(s.starts_at) + s.minutes * 60_000 > now)
  return (next ?? sessions.at(-1))?.id ?? null
}

export interface SessionTime extends InterviewTime {
  is_makeup: boolean
}

export interface RoundSession extends SessionTime {
  capacity: number
  /** `rejected`: decided, but not told, so they still hold the spot. */
  applicants: { application_id: string; full_name: string; rejected: boolean }[]
}

export interface SessionSchedule {
  open: boolean
  makeups_open: boolean
  sessions: RoundSession[]
  /** Active in the round with no session. */
  unsigned: { application_id: string; full_name: string; email: string }[]
}

/** The caller's own session, and the ones they could pick right now. */
export interface MySession {
  stage: SessionStage
  open: boolean
  signup: SessionTime | null
  checked_in: boolean
  /** Their regular session is over and they never checked in. */
  missed: boolean
  can_change: boolean
  sessions: SessionTime[]
}

export function getSessionSchedule(cycleId: string, stage: SessionStage): Promise<SessionSchedule> {
  return apiGet<SessionSchedule>(`/api/sessions?${new URLSearchParams({ cycle_id: cycleId, stage })}`)
}

export async function addSession(input: {
  cycle_id: string
  stage: SessionStage
  is_makeup: boolean
  starts_at: string
  minutes: number
  location: string
  capacity: number
}): Promise<void> {
  await apiPost('/api/sessions', input)
}

export function updateSession(sessionId: string, input: { location: string; capacity: number }): Promise<void> {
  return apiPatch<void>(`/api/sessions/${sessionId}`, input)
}

/** Refused once someone has picked it. */
export function deleteSession(sessionId: string): Promise<void> {
  return apiDelete<void>(`/api/sessions/${sessionId}`)
}

export function setSessionsOpen(input: {
  cycle_id: string
  stage: SessionStage
  is_makeup: boolean
  open: boolean
}): Promise<void> {
  return apiPut<void>('/api/sessions/open', input)
}

/** Place, move or (with null) take out an applicant, as an admin. */
export function setSessionSignup(applicationId: string, sessionId: string | null): Promise<void> {
  return apiPut<void>('/api/sessions/signup', { application_id: applicationId, session_id: sessionId })
}

/** Null when the caller's round has no sessions. */
export function getMySession(cycleId: string): Promise<MySession | null> {
  return apiGet<MySession | null>(`/api/sessions/mine?${new URLSearchParams({ cycle_id: cycleId })}`)
}

/** Pick, change or (with null) drop your own session. */
export function setMySession(cycleId: string, sessionId: string | null): Promise<void> {
  return apiPut<void>('/api/sessions/mine', { cycle_id: cycleId, session_id: sessionId })
}
