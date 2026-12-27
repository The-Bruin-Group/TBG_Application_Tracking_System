import { apiDelete, apiGet, apiPost, apiPut } from '../lib/api'

/** Final Round interview times: set by admins, booked by applicants. */

export interface InterviewTime {
  id: string
  starts_at: string
  minutes: number
  location: string
}

export interface Interviewer {
  user_id: string
  full_name: string
}

export interface InterviewSlot extends InterviewTime {
  /** How many interviews run at once. */
  capacity: number
  applicants: { application_id: string; full_name: string; interviewers: Interviewer[] }[]
}

export interface InterviewSchedule {
  open: boolean
  /** Fewest and most interviewers per interview. */
  min: number
  max: number
  slots: InterviewSlot[]
  unbooked: { application_id: string; full_name: string }[]
}

/** One applicant's booked interview, for staff to pick up. */
export interface BookedInterview {
  application_id: string
  full_name: string
  slot_id: string
  starts_at: string
  minutes: number
  location: string
  interviewers: Interviewer[]
}

export interface BookedInterviews {
  min: number
  max: number
  interviews: BookedInterview[]
}

/** The caller's own interview, and the times they could take while sign-up is open. */
export interface MyInterview {
  open: boolean
  booking: InterviewTime | null
  slots: InterviewTime[]
}

const cycleParam = (cycleId: string) => new URLSearchParams({ cycle_id: cycleId })

export function getInterviewSchedule(cycleId: string): Promise<InterviewSchedule> {
  return apiGet<InterviewSchedule>(`/api/interviews?${cycleParam(cycleId)}`)
}

export async function addInterviewSlots(input: {
  cycle_id: string
  starts_at: string[]
  minutes: number
  location: string
  capacity: number
}): Promise<void> {
  await apiPost('/api/interviews/slots', input)
}

/** Refused once someone has booked it. */
export function deleteInterviewSlot(slotId: string): Promise<void> {
  return apiDelete<void>(`/api/interviews/slots/${slotId}`)
}

export function setInterviewsOpen(cycleId: string, open: boolean): Promise<void> {
  return apiPut<void>('/api/interviews/open', { cycle_id: cycleId, open })
}

/** Book, move or (with null) cancel an applicant's interview, as an admin. */
export function setInterviewBooking(applicationId: string, slotId: string | null): Promise<void> {
  return apiPut<void>('/api/interviews/booking', { application_id: applicationId, slot_id: slotId })
}

export function getBookedInterviews(cycleId: string): Promise<BookedInterviews> {
  return apiGet<BookedInterviews>(`/api/interviews/booked?${cycleParam(cycleId)}`)
}

/**
 * Pick up or drop an interview: your own, or as an admin anyone's. `slot_id` is
 * the time on screen, so one that has moved since is refused.
 */
export function setInterviewer(input: {
  application_id: string
  slot_id: string
  user_id?: string
  on: boolean
}): Promise<void> {
  return apiPut<void>('/api/interviews/interviewers', input)
}

export function setInterviewerLimits(cycleId: string, min: number, max: number): Promise<void> {
  return apiPut<void>('/api/interviews/limits', { cycle_id: cycleId, min, max })
}

export function getMyInterview(cycleId: string): Promise<MyInterview> {
  return apiGet<MyInterview>(`/api/interviews/mine?${cycleParam(cycleId)}`)
}

/** Book, move or (with null) cancel your own interview. */
export function setMyInterview(cycleId: string, slotId: string | null): Promise<void> {
  return apiPut<void>('/api/interviews/mine', { cycle_id: cycleId, slot_id: slotId })
}
