import type { z } from 'zod'
import type { Bindings, InterviewSlotsSchema } from '../types'
import type { Actor } from '../authz/actor'
import { HttpError, conflict, notFound } from '../authz/errors'
import { requireAdmin, requireSignedIn } from '../authz/policies'
import { serviceClient } from './client'
import { refusal } from './refusal'

/**
 * Final Round interview times and who booked them. Admins set the times;
 * applicants book their own while sign-up is open. Who may book what until when
 * is set_interview_booking_for_actor's to decide, so the last place in a slot
 * can't go to two people.
 */

/** Showcase and final round are one cohort, so candidates sit at either. */
const FINAL_COHORT = ['group_showcase', 'final_round']
const GONE = ['withdrawn', 'rejected']

async function findCycle(env: Bindings, cycleId: string) {
  const { data, error } = await serviceClient(env)
    .from('cycles')
    .select('current_stage, interviews_open')
    .eq('id', cycleId)
    .maybeSingle()
  if (error) throw new Error(`cycle lookup failed: ${error.message}`)
  if (!data) throw notFound('cycle not found')
  return data as { current_stage: string; interviews_open: boolean }
}

function requireFinalRound(cycle: { current_stage: string }) {
  if (cycle.current_stage !== 'final_round') throw conflict('Interviews are set up during the final round.')
}

/** Every time, who booked it, and who has yet to book (admin). */
export async function interviewSchedule(env: Bindings, actor: Actor, cycleId: string) {
  requireAdmin(actor)
  const db = serviceClient(env)
  const [cycle, slots, people] = await Promise.all([
    findCycle(env, cycleId),
    db
      .from('interview_slots')
      .select('id, starts_at, minutes, location, capacity, interview_bookings ( application_id, applications ( full_name ) )')
      .eq('cycle_id', cycleId)
      .order('starts_at')
      .order('location'),
    db
      .from('applications')
      .select('id, full_name, status')
      .eq('cycle_id', cycleId)
      .in('stage', FINAL_COHORT)
      .order('full_name'),
  ])
  if (slots.error) throw new Error(`interview slots read failed: ${slots.error.message}`)
  if (people.error) throw new Error(`final round applicants read failed: ${people.error.message}`)

  const rows = slots.data as unknown as {
    id: string
    starts_at: string
    minutes: number
    location: string
    capacity: number
    interview_bookings: { application_id: string; applications: { full_name: string } }[]
  }[]
  const booked = new Set(rows.flatMap((s) => s.interview_bookings.map((b) => b.application_id)))
  return {
    open: cycle.interviews_open,
    slots: rows.map(({ interview_bookings, ...slot }) => ({
      ...slot,
      applicants: interview_bookings.map((b) => ({ application_id: b.application_id, full_name: b.applications.full_name })),
    })),
    unbooked: (people.data ?? [])
      .filter((a) => !GONE.includes(a.status) && !booked.has(a.id))
      .map((a) => ({ application_id: a.id as string, full_name: a.full_name as string })),
  }
}

/** Add times, all or none (admin). */
export async function addInterviewSlots(env: Bindings, actor: Actor, input: z.infer<typeof InterviewSlotsSchema>) {
  requireAdmin(actor)
  requireFinalRound(await findCycle(env, input.cycle_id))
  if (input.starts_at.some((t) => Date.parse(t) <= Date.now())) {
    throw new HttpError(422, 'Interview times must be in the future.')
  }
  const { starts_at, ...shared } = input
  const { error } = await serviceClient(env)
    .from('interview_slots')
    .insert(starts_at.map((t) => ({ ...shared, starts_at: t })))
  if (error?.code === '23505') throw conflict('Some of these times already exist at this location.')
  if (error) throw new Error(`interview slots insert failed: ${error.message}`)
}

/** Delete a time nobody has booked (admin). */
export async function deleteInterviewSlot(env: Bindings, actor: Actor, slotId: string) {
  requireAdmin(actor)
  const { error } = await serviceClient(env).from('interview_slots').delete().eq('id', slotId)
  if (error?.code === '23503') throw conflict('Someone has booked this time. Move them first.')
  if (error) throw new Error(`interview slot delete failed: ${error.message}`)
}

/** Let applicants see and book the times, or stop them (admin). Bookings stay either way. */
export async function setInterviewsOpen(env: Bindings, actor: Actor, cycleId: string, open: boolean) {
  requireAdmin(actor)
  if (open) requireFinalRound(await findCycle(env, cycleId))
  const { error } = await serviceClient(env).from('cycles').update({ interviews_open: open }).eq('id', cycleId)
  if (error) throw new Error(`interview sign-up change failed: ${error.message}`)
}

async function book(env: Bindings, actor: Actor, applicationId: string, slotId: string | null, self: boolean) {
  const { error } = await serviceClient(env).rpc('set_interview_booking_for_actor', {
    p_application: applicationId,
    p_slot: slotId,
    p_actor: actor.id,
    p_self: self,
  })
  if (error) throw refusal('interview booking', error)
}

/** Book, move or cancel anyone's interview (admin). */
export async function setInterviewBooking(env: Bindings, actor: Actor, applicationId: string, slotId: string | null) {
  requireAdmin(actor)
  await book(env, actor, applicationId, slotId, false)
}

async function findOwn(env: Bindings, actor: Actor, cycleId: string) {
  const { data, error } = await serviceClient(env)
    .from('applications')
    .select('id, stage, status')
    .eq('cycle_id', cycleId)
    .eq('applicant_id', actor.id)
    .maybeSingle()
  if (error) throw new Error(`application lookup failed: ${error.message}`)
  return data as { id: string; stage: string; status: string } | null
}

/**
 * The caller's own interview and, while sign-up is open, the times they could
 * take. Says nothing about who or how many others are booked.
 */
export async function myInterview(env: Bindings, actor: Actor, cycleId: string) {
  requireSignedIn(actor)
  const none = { open: false, booking: null, slots: [] }
  const [cycle, app] = await Promise.all([findCycle(env, cycleId), findOwn(env, actor, cycleId)])
  if (!app || GONE.includes(app.status) || !FINAL_COHORT.includes(app.stage) || cycle.current_stage !== 'final_round') {
    return none
  }

  const { data, error } = await serviceClient(env)
    .from('interview_slots')
    .select('id, starts_at, minutes, location, capacity, interview_bookings ( application_id )')
    .eq('cycle_id', cycleId)
    .order('starts_at')
    .order('location')
  if (error) throw new Error(`interview slots read failed: ${error.message}`)

  const rows = (data ?? []) as unknown as {
    id: string
    starts_at: string
    minutes: number
    location: string
    capacity: number
    interview_bookings: { application_id: string }[]
  }[]
  const shown = ({ id, starts_at, minutes, location }: (typeof rows)[number]) => ({ id, starts_at, minutes, location })
  const mine = rows.find((s) => s.interview_bookings.some((b) => b.application_id === app.id))
  return {
    open: cycle.interviews_open,
    booking: mine ? shown(mine) : null,
    slots: cycle.interviews_open
      ? rows
          .filter((s) => s !== mine && s.interview_bookings.length < s.capacity && Date.parse(s.starts_at) > Date.now())
          .map(shown)
      : [],
  }
}

/** Book, move or cancel the caller's own interview. */
export async function setMyInterview(env: Bindings, actor: Actor, cycleId: string, slotId: string | null) {
  requireSignedIn(actor)
  const app = await findOwn(env, actor, cycleId)
  if (!app) throw notFound('application not found for this cycle')
  await book(env, actor, app.id, slotId, true)
}
