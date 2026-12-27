import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { checkIn, undoCheckIn, type AttendanceRecord } from '../api/attendance'
import { useCycle } from '../context/CycleContext'
import { useSession } from '../context/SessionContext'
import type { Application, Stage } from '../types'
import { roundLabel, stageRevealsIdentity } from '../types'
import { usePersistedToggle } from '../components/usePersistedToggle'
import { isSessionStage, sessionAtDoor } from '../api/sessions'
import { interviewShortTime } from '../lib/interviews'
import { applicationsQuery, attendanceQuery, groupsQuery, sessionScheduleQuery } from '../lib/queries'
import { ROSTER_HEADSHOTS_KEY } from '../lib/headshots'
import { pageTitle } from '../lib/pageTitles'
import { matchesPerson } from '../lib/personSearch'
import {
  Avatar,
  Button,
  Card,
  EmptyState,
  SectionHeading,
  formatDateTime,
  ShowPhotosToggle,
  Spinner,
  StageBadge,
} from '../components/ui'
import { CheckIcon, ClipboardIcon } from '../components/icons'

/**
 * Round-day check-in.
 *
 * Same shape as the Applicants table, narrowed to the people expected at the
 * in-person round and traded down to one job: confirm each candidate has
 * arrived. Every row carries the group the candidate was assigned to (so the
 * admin at the door can point them the right way) and a single check-in button
 * that records their arrival.
 *
 * Check-in only makes sense for the two rounds where candidates gather in
 * person — Coffee Chat and Group Showcase — which are exactly the stages that
 * have groups. Outside those, the screen says so rather than showing an empty
 * table.
 */
const CHECKIN_STAGES: Stage[] = ['coffee_chat', 'group_showcase']

export default function CheckIn() {
  const { role } = useSession()
  const queryClient = useQueryClient()
  const { cycle } = useCycle()
  const stage = cycle?.current_stage ?? null
  const active = stage ? CHECKIN_STAGES.includes(stage) : false

  // The shared roster read (lib/queries.ts), so arriving here from Applicants
  // or the ranked tables reuses the cohort they already loaded instead of
  // fetching every application and re-signing every headshot. Disabled outside
  // an in-person round rather than resolving an empty list, which under a
  // shared key would blank the roster for the screens that do want it.
  const { data: apps, isPending: appsLoading } = useQuery({
    ...applicationsQuery(cycle?.id),
    // Not merely an optimisation: resolving [] outside an in-person round would
    // write an empty roster into the key Applicants and the ranked tables read.
    enabled: !!cycle && active,
  })
  const roundOpen = !!cycle && active && !!stage
  const { data: groups } = useQuery({ ...groupsQuery(cycle?.id, stage), enabled: roundOpen })
  const attendanceKey = attendanceQuery(cycle?.id, stage).queryKey
  const { data: attendance } = useQuery({ ...attendanceQuery(cycle?.id, stage), enabled: roundOpen })

  // Where the round runs in sessions, the door list is one session's at a time.
  const { data: schedule } = useQuery({
    ...sessionScheduleQuery(cycle?.id, isSessionStage(stage) ? stage : null),
    enabled: roundOpen && role === 'admin',
  })
  const sessions = useMemo(() => schedule?.sessions ?? [], [schedule])
  // Null until the admin picks: the session on now, or the next one.
  const [pickedSession, setPickedSession] = useState<string | null>(null)
  const sessionId = pickedSession ?? sessionAtDoor(sessions, Date.now()) ?? 'all'
  const sessionByApp = useMemo(
    () => new Map(sessions.flatMap((s) => s.applicants.map((a) => [a.application_id, s] as const))),
    [sessions],
  )

  const [query, setQuery] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  /**
   * Presence, derived from the cached attendance rather than mirrored into
   * local state.
   *
   * A tap still updates the row instantly — the optimism now lives in the query
   * cache (see `toggle` below) instead of a second copy seeded by an effect.
   * That matters here specifically: this screen is used at a door, often on
   * event wifi, and React Query refetches on reconnect. A local mirror reseeded
   * from every fetch would let a dropped-and-restored connection revert a
   * check-in whose write was still in flight.
   */
  const present = useMemo(
    () => new Map((attendance ?? []).map((a) => [a.application_id, a.checked_in_at])),
    [attendance],
  )

  // application_id → assigned group, so the roster can name it in one lookup.
  const groupByApp = useMemo(() => {
    const map = new Map<string, { label: string; hosts: string[]; makeup: string | null }>()
    for (const group of groups ?? []) {
      for (const member of group.members) {
        map.set(member.application_id, {
          label: group.label,
          hosts: group.hosts.map((h) => h.full_name),
          makeup: group.is_makeup && !group.session_id
            ? [group.scheduled_at && formatDateTime(group.scheduled_at), group.location]
                .filter(Boolean)
                .join(' · ') || 'Time not set'
            : null,
        })
      }
    }
    return map
  }, [groups])

  // Only candidates who actually made it to this round belong on the list:
  // their current stage IS this round (so they cleared the earlier one), and
  // they're still in it. Rejected candidates move to the decision stage and so
  // fall out of `app.stage === stage` already; withdrawn ones linger on their
  // stage, so exclude them explicitly.
  const inRound = useMemo(
    () =>
      (apps ?? []).filter(
        (app) =>
          app.stage === stage &&
          app.status !== 'withdrawn' &&
          app.status !== 'rejected',
      ),
    [apps, stage],
  )

  const roster = useMemo(
    () => (sessionId === 'all' ? inRound : inRound.filter((app) => sessionByApp.get(app.id)?.id === sessionId)),
    [inRound, sessionId, sessionByApp],
  )

  const visible = useMemo(() => roster.filter((app) => matchesPerson(app, query)), [roster, query])

  const checkedInCount = useMemo(
    () => roster.filter((app) => present.has(app.id)).length,
    [roster, present],
  )

  const revealName = stage ? stageRevealsIdentity(stage) : false

  /**
   * Photos on the door list, off by default and sharing the roster's key.
   *
   * This table is the whole round's cohort and is not virtualized, so one
   * headshot per row is one full-size upload per candidate (see
   * lib/headshots.ts) — on every staff device at the door at once. The identity
   * gate above decides whether a face may be shown at all; this decides whether
   * it is worth the bytes, and the two compose.
   */
  const [showPhotos, toggleShowPhotos] = usePersistedToggle(ROSTER_HEADSHOTS_KEY, () => false)

  async function toggle(app: Application) {
    if (!cycle || !stage) return
    const wasPresent = present.has(app.id)
    setError(null)
    setBusyId(app.id)

    // Write the tap into the cache first, so the row flips before the round
    // trip. cancelQueries is the part that makes this safe on bad wifi: an
    // in-flight refetch would otherwise land afterwards and overwrite the tap
    // with a response that predates it.
    await queryClient.cancelQueries({ queryKey: attendanceKey })
    const confirmed = queryClient.getQueryData<AttendanceRecord[]>(attendanceKey)
    queryClient.setQueryData<AttendanceRecord[]>(attendanceKey, (rows = []) =>
      wasPresent
        ? rows.filter((a) => a.application_id !== app.id)
        : [...rows, { application_id: app.id, stage, checked_in_at: new Date().toISOString() }],
    )

    try {
      if (wasPresent) {
        await undoCheckIn({ applicationId: app.id, stage })
      } else {
        await checkIn({ cycleId: cycle.id, applicationId: app.id, stage })
      }
      // The server now owns the truth, including who recorded it and when.
      queryClient.invalidateQueries({ queryKey: attendanceKey })
    } catch (err) {
      // Back to exactly what the server last confirmed — unless there is no
      // confirmed copy, which happens when the tap beat the first fetch and
      // cancelQueries above aborted it. setQueryData(key, undefined) is a no-op
      // in React Query, so restoring that would silently leave the optimistic
      // row standing as the whole round's attendance, with nothing scheduled to
      // correct it: the write refreshed dataUpdatedAt, so the entry counts as
      // fresh for staleTime, and this app turns refetchOnWindowFocus off.
      if (confirmed) {
        queryClient.setQueryData(attendanceKey, confirmed)
      } else {
        queryClient.invalidateQueries({ queryKey: attendanceKey })
      }
      setError(err instanceof Error ? err.message : 'Could not update check-in. Try again.')
    } finally {
      setBusyId(null)
    }
  }

  if (role !== 'admin') {
    return (
      <Card className="p-8 text-center">
        <p className="font-display text-lg font-semibold text-slate-800">Admins only</p>
        <p className="mt-2 text-sm text-slate-500">Check-in is restricted to club administrators.</p>
      </Card>
    )
  }

  if (!cycle || !stage || !active) {
    return (
      <div className="space-y-6">
        <SectionHeading title="Check-In" />
        <EmptyState
          title="Check-in runs during Coffee Chat and Showcase & Final Round"
          hint={
            stage
              ? `This cycle is in ${roundLabel(stage)}. Check-in opens once the cycle reaches an in-person round.`
              : 'Select a cycle in an in-person round to start checking candidates in.'
          }
        />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <SectionHeading
        title={pageTitle('/check-in', stage)!}
      />

      {error && (
        <div className="rounded-xl border border-danger/30 bg-danger-bg px-4 py-3 text-sm text-danger-fg">
          {error}
        </div>
      )}

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-white px-5 py-4">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, email, or major..."
              className="w-72 max-w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs outline-none placeholder:text-slate-400 focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800 transition"
            />
            <StageBadge stage={stage} />
            {sessions.length > 0 && (
              <select
                aria-label="Session"
                value={sessionId}
                onChange={(e) => setPickedSession(e.target.value)}
                className="max-w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 outline-none focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800"
              >
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {[interviewShortTime(s.starts_at), s.is_makeup && 'Make-up', s.location].filter(Boolean).join(' · ')}
                  </option>
                ))}
                <option value="all">Everyone in the round</option>
              </select>
            )}
          </div>
          <div className="flex items-center gap-3">
            {/* Only where identity is revealed: anywhere else the gate below
                hides photos regardless, and a control that changes nothing is
                worse than no control. */}
            {revealName && (
              <ShowPhotosToggle
                checked={showPhotos}
                onToggle={toggleShowPhotos}
                count={visible.filter((app) => app.headshot_url).length}
              />
            )}
            <span className="text-xs font-medium text-slate-500 tabular">
              {checkedInCount} of {roster.length} checked in
            </span>
          </div>
        </div>

        {appsLoading ? (
          <Spinner label="Loading roster..." />
        ) : roster.length === 0 ? (
          <EmptyState
            title={inRound.length > 0 ? 'Nobody has signed up for this session' : 'No candidates in this round'}
            hint={
              inRound.length > 0
                ? 'Pick another session, or everyone in the round, above.'
                : "Once applicants advance into this round, they'll appear here to check in."
            }
          />
        ) : visible.length === 0 ? (
          <EmptyState title="No candidates match" hint="Try clearing the search." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-100 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-5 py-3.5">Candidate</th>
                  <th className="px-5 py-3.5">Year / Major</th>
                  <th className="px-5 py-3.5">Group</th>
                  <th className="px-5 py-3.5 text-right">Check-in</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visible.map((app) => {
                  const group = groupByApp.get(app.id)
                  const session = sessionByApp.get(app.id)
                  const checkedInAt = present.get(app.id)
                  const isPresent = checkedInAt !== undefined
                  const busy = busyId === app.id

                  return (
                    <tr key={app.id} className="transition-colors hover:bg-slate-50/60">
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <Avatar
                            name={app.full_name}
                            size="sm"
                            headshotUrl={revealName && showPhotos ? app.headshot_url : undefined}
                          />
                          <div>
                            <div className="text-xs font-semibold text-slate-900">{app.full_name}</div>
                            <div className="text-[11px] text-slate-400">{app.email}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3.5 text-xs text-slate-600">
                        &rsquo;{String(app.grad_year).slice(2)} · {app.major}
                      </td>
                      <td className="px-5 py-3.5">
                        {group ? (
                          <div>
                            <span className="inline-flex items-center rounded-full bg-bruin-50 px-2.5 py-1 text-[11px] font-semibold text-bruin-700 ring-1 ring-inset ring-bruin-100">
                              {group.label}
                            </span>
                            {group.makeup && (
                              <div className="mt-1 text-[11px] font-medium text-gold-700">
                                {group.makeup}
                              </div>
                            )}
                            {group.hosts.length > 0 && (
                              <div className="mt-1 text-[11px] text-slate-400">
                                with {group.hosts.join(', ')}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">Unassigned</span>
                        )}
                        {sessions.length > 0 && sessionId === 'all' && (
                          <div className="mt-1 text-[11px] text-slate-500">
                            {session ? interviewShortTime(session.starts_at) : 'No session picked'}
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center justify-end gap-2">
                          {isPresent ? (
                            <>
                              <span className="inline-flex items-center gap-1.5 rounded-full bg-success-bg px-2.5 py-1 text-[11px] font-semibold text-success-fg ring-1 ring-inset ring-success">
                                <CheckIcon className="h-3.5 w-3.5" />
                                Checked in
                              </span>
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={busy}
                                onClick={() => toggle(app)}
                              >
                                Undo
                              </Button>
                            </>
                          ) : (
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={busy}
                              onClick={() => toggle(app)}
                            >
                              <CheckIcon className="h-4 w-4" />
                              Check in
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {roster.length > 0 && (
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <ClipboardIcon className="h-4 w-4" />
          Tap Check in as each candidate arrives — arrivals are saved for every admin to see.
        </div>
      )}
    </div>
  )
}
