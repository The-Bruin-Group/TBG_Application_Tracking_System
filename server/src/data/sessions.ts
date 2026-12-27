import type { z } from 'zod'
import type {
  Bindings,
  SessionCreateSchema,
  SessionOpenSchema,
  SessionUpdateSchema,
  SessionsQuerySchema,
} from '../types'
import type { Actor } from '../authz/actor'
import { HttpError, conflict, notFound } from '../authz/errors'
import { requireAdmin, requireSignedIn } from '../authz/policies'
import { applicantFacingStage } from './autoReject'
import { serviceClient } from './client'
import { GONE, findOwn } from './interviews'
import { refusal } from './refusal'

/**
 * When coffee chats and showcases run, and who picked which. Admins set the
 * sessions; applicants pick one while that kind is open. Who may pick what until
 * when is set_session_signup_for_actor's to decide, so the last spot can't go to
 * two people; mySession only works out which times are worth showing.
 */

type SessionStage = z.infer<typeof SessionsQuerySchema>['stage']
const CHANGE_NOTICE_MS = 24 * 60 * 60_000

type OpenColumn = 'coffee_chats_open' | 'makeups_open' | 'showcases_open'
type SessionCycle = { current_stage: string } & Record<OpenColumn, boolean>

/** The cycle's switch for a kind of session. session_signup_open in SQL is the same rule. */
const openColumn = (stage: string, isMakeup: boolean): OpenColumn =>
  isMakeup ? 'makeups_open' : stage === 'coffee_chat' ? 'coffee_chats_open' : 'showcases_open'

async function findSessionCycle(env: Bindings, cycleId: string) {
  const { data, error } = await serviceClient(env)
    .from('cycles')
    .select('current_stage, coffee_chats_open, makeups_open, showcases_open')
    .eq('id', cycleId)
    .maybeSingle()
  if (error) throw new Error(`cycle lookup failed: ${error.message}`)
  if (!data) throw notFound('cycle not found')
  return data as SessionCycle
}

async function requireRound(env: Bindings, cycleId: string, stage: SessionStage) {
  const cycle = await findSessionCycle(env, cycleId)
  if (cycle.current_stage !== stage) throw conflict('Sessions are set up during their own round.')
}

/** A round's sessions, who picked each, and who has yet to pick (admin). */
export async function sessionSchedule(env: Bindings, actor: Actor, cycleId: string, stage: SessionStage) {
  requireAdmin(actor)
  const db = serviceClient(env)
  const [cycle, sessions, people] = await Promise.all([
    findSessionCycle(env, cycleId),
    db
      .from('round_sessions')
      .select('id, is_makeup, starts_at, minutes, location, capacity, session_signups ( application_id, applications ( full_name, status ) )')
      .eq('cycle_id', cycleId)
      .eq('stage', stage)
      .order('starts_at')
      .order('location'),
    db.from('applications').select('id, full_name, email, status').eq('cycle_id', cycleId).eq('stage', stage).order('full_name'),
  ])
  if (sessions.error) throw new Error(`sessions read failed: ${sessions.error.message}`)
  if (people.error) throw new Error(`round applicants read failed: ${people.error.message}`)

  const rows = sessions.data as unknown as {
    id: string
    is_makeup: boolean
    starts_at: string
    minutes: number
    location: string
    capacity: number
    session_signups: { application_id: string; applications: { full_name: string; status: string } }[]
  }[]
  const signedUp = new Set(rows.flatMap((s) => s.session_signups.map((g) => g.application_id)))
  return {
    open: cycle[openColumn(stage, false)],
    makeups_open: stage === 'coffee_chat' && cycle.makeups_open,
    sessions: rows.map(({ session_signups, ...session }) => ({
      ...session,
      applicants: session_signups
        .map((g) => ({
          application_id: g.application_id,
          full_name: g.applications.full_name,
          rejected: g.applications.status === 'rejected',
        }))
        .sort((a, b) => a.full_name.localeCompare(b.full_name)),
    })),
    unsigned: (people.data ?? [])
      .filter((a) => !GONE.includes(a.status) && !signedUp.has(a.id))
      .map((a) => ({ application_id: a.id as string, full_name: a.full_name as string, email: a.email as string })),
  }
}

/** Add a session (admin). */
export async function addSession(env: Bindings, actor: Actor, input: z.infer<typeof SessionCreateSchema>) {
  requireAdmin(actor)
  await requireRound(env, input.cycle_id, input.stage)
  if (Date.parse(input.starts_at) <= Date.now()) throw new HttpError(422, 'A session must be in the future.')
  const { error } = await serviceClient(env).from('round_sessions').insert(input)
  if (error?.code === '23505') throw conflict('There is already a session at that time and place.')
  if (error) throw new Error(`session insert failed: ${error.message}`)
}

/**
 * Change a session's place or number of spots (admin). Not its time: people
 * picked it for the time, and nothing tells them it moved.
 */
export async function updateSession(
  env: Bindings,
  actor: Actor,
  sessionId: string,
  input: z.infer<typeof SessionUpdateSchema>,
) {
  requireAdmin(actor)
  const db = serviceClient(env)
  const { count, error: countError } = await db
    .from('session_signups')
    .select('application_id', { count: 'exact', head: true })
    .eq('session_id', sessionId)
  if (countError) throw new Error(`session sign-ups count failed: ${countError.message}`)
  if ((count ?? 0) > input.capacity) throw conflict(`${count} people have picked this session. Move some first.`)

  const { data, error } = await db.from('round_sessions').update(input).eq('id', sessionId).select('id')
  if (error?.code === '23505') throw conflict('There is already a session at that time and place.')
  if (error) throw new Error(`session update failed: ${error.message}`)
  if (!data?.length) throw notFound('Session not found')
}

/** Delete a session nobody has picked (admin). */
export async function deleteSession(env: Bindings, actor: Actor, sessionId: string) {
  requireAdmin(actor)
  const { error } = await serviceClient(env).from('round_sessions').delete().eq('id', sessionId)
  if (error?.code === '23503') throw conflict('Someone has picked this session, or it has groups. Clear those first.')
  if (error) throw new Error(`session delete failed: ${error.message}`)
}

/** Let applicants see and pick one kind of session, or stop them (admin). Sign-ups stay either way. */
export async function setSessionsOpen(env: Bindings, actor: Actor, input: z.infer<typeof SessionOpenSchema>) {
  requireAdmin(actor)
  if (input.open) await requireRound(env, input.cycle_id, input.stage)
  const { error } = await serviceClient(env)
    .from('cycles')
    .update({ [openColumn(input.stage, input.is_makeup)]: input.open })
    .eq('id', input.cycle_id)
  if (error) throw new Error(`session sign-up change failed: ${error.message}`)
}

async function signUp(env: Bindings, actor: Actor, applicationId: string, sessionId: string | null, self: boolean) {
  const { error } = await serviceClient(env).rpc('set_session_signup_for_actor', {
    p_application: applicationId,
    p_session: sessionId,
    p_actor: actor.id,
    p_self: self,
  })
  if (error) throw refusal('session sign-up', error)
}

/** Put anyone in a session, move them or take them out (admin). */
export async function setSessionSignup(env: Bindings, actor: Actor, applicationId: string, sessionId: string | null) {
  requireAdmin(actor)
  await signUp(env, actor, applicationId, sessionId, false)
}

/**
 * The caller's own session this round and the ones they could pick instead. Null
 * when their round has no sessions. Says nothing about who or how many others
 * have picked, nor that they have been decided on: until the cycle moves on,
 * they get what anyone undecided does.
 */
export async function mySession(env: Bindings, actor: Actor, cycleId: string) {
  requireSignedIn(actor)
  const [cycle, app] = await Promise.all([findSessionCycle(env, cycleId), findOwn(env, actor, cycleId)])
  if (!app || app.status === 'withdrawn') return null
  const stage = applicantFacingStage(app.stage, cycle.current_stage)
  if (stage !== cycle.current_stage) return null

  const db = serviceClient(env)
  const [sessions, attendance] = await Promise.all([
    db
      .from('round_sessions')
      .select('id, is_makeup, starts_at, minutes, location, capacity, session_signups ( application_id ), pnm_groups ( id )')
      .eq('cycle_id', cycleId)
      .eq('stage', stage)
      .order('starts_at')
      .order('location'),
    db.from('round_attendance').select('id').eq('application_id', app.id).eq('stage', stage).maybeSingle(),
  ])
  if (sessions.error) throw new Error(`sessions read failed: ${sessions.error.message}`)
  if (attendance.error) throw new Error(`check-in lookup failed: ${attendance.error.message}`)

  const rows = (sessions.data ?? []) as unknown as {
    id: string
    is_makeup: boolean
    starts_at: string
    minutes: number
    location: string
    capacity: number
    session_signups: { application_id: string }[]
    pnm_groups: { id: string }[]
  }[]
  if (rows.length === 0) return null

  const now = Date.now()
  // Once its groups are drawn, a session takes nobody new and lets nobody go.
  const isOpen = (s: (typeof rows)[number]) => s.pnm_groups.length === 0 && cycle[openColumn(stage, s.is_makeup)]
  const shown = ({ id, is_makeup, starts_at, minutes, location }: (typeof rows)[number]) =>
    ({ id, is_makeup, starts_at, minutes, location })
  const mine = rows.find((s) => s.session_signups.some((g) => g.application_id === app.id))
  const checkedIn = !!attendance.data
  const over = !!mine && Date.parse(mine.starts_at) + mine.minutes * 60_000 <= now
  // A make-up is the one way back after missing a regular session.
  const missed = !checkedIn && over && !mine.is_makeup
  const canChange = !checkedIn && !!mine && isOpen(mine) && Date.parse(mine.starts_at) - now >= CHANGE_NOTICE_MS
  const canPick = !checkedIn && (!mine || missed || canChange)
  return {
    stage: stage as SessionStage,
    open: cycle[openColumn(stage, false)] || (stage === 'coffee_chat' && cycle.makeups_open),
    signup: mine ? shown(mine) : null,
    checked_in: checkedIn,
    missed,
    can_change: canChange,
    sessions: rows
      .filter(
        (s) =>
          canPick &&
          s !== mine &&
          isOpen(s) &&
          (!missed || s.is_makeup) &&
          s.session_signups.length < s.capacity &&
          Date.parse(s.starts_at) > now,
      )
      .map(shown),
  }
}

/** Pick, change or drop the caller's own session. */
export async function setMySession(env: Bindings, actor: Actor, cycleId: string, sessionId: string | null) {
  requireSignedIn(actor)
  const app = await findOwn(env, actor, cycleId)
  if (!app) throw notFound('application not found for this cycle')
  await signUp(env, actor, app.id, sessionId, true)
}
