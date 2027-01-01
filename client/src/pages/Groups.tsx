import { useState, useMemo, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  claimPnmGroupReviews,
  clearNotCheckedInPnmMembers,
  deletePnmGroup,
  generatePnmGroups,
  movePnmGroupMember,
  removePnmGroupMember,
  resetPnmGroups,
  swapPnmGroupMembers,
  type PnmGroup,
  type PnmGroupMember,
} from '../api/groups'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { attendanceQuery, groupableQuery, groupsQuery, sessionScheduleQuery } from '../lib/queries'
import {
  Avatar,
  Button,
  Card,
  EmptyState,
  LoadError,
  LoadWarning,
  SectionHeading,
  Spinner,
  Tag,
} from '../components/ui'
import { ActionMessage } from '../components/ActionMessage'
import { MakeupGroupDetails } from '../components/groups/MakeupGroupDetails'
import { MakeupGroupForm } from '../components/groups/MakeupGroupForm'
import { GroupCount, SessionDraw } from '../components/groups/SessionDraw'
import { isSessionStage, type RoundSession } from '../api/sessions'
import { NewGroupForm } from '../components/groups/NewGroupForm'
import { MoveApplicantMenu } from '../components/groups/MoveApplicantMenu'
import { countSeatedNoShows, type MoveTargetGroup } from '../lib/groupMoves'
import { failedLoads } from '../lib/failedLoads'
import { confirmingNotes } from '../lib/confirmingNotes'
import { interviewDay, interviewShortTime, interviewTimeRange } from '../lib/interviews'
import { pageTitle } from '../lib/pageTitles'
import { planGroups, planSummary } from '../lib/groupPlan'
import { checkInTimes, isUpcomingGroup, MAKEUP_STAGES } from '../lib/makeups'
import { useCycle } from '../context/CycleContext'
import { useAuthedSession } from '../context/SessionContext'
import {
  GRADE_COHORT_LABELS,
  GROUP_POOL_LABELS,
  STAGE_LABELS,
  stageRevealsIdentity,
  type GradeCohort,
  type RoundPhase,
  type Stage,
} from '../types'
import { people } from '../lib/people'

const GROUPABLE_STAGES: Stage[] = ['coffee_chat', 'group_showcase']

const aboutMember = (m: PnmGroupMember) =>
  `${GRADE_COHORT_LABELS[m.cohort as GradeCohort]} · ${m.majors ?? 'Undeclared'} · ${m.grad_year}`

export default function Groups() {
  const { role, user } = useAuthedSession()
  const { cycle } = useCycle()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const stage = cycle?.current_stage ?? null
  const canGroup = stage ? GROUPABLE_STAGES.includes(stage) : false
  const [busyGroup, setBusyGroup] = useState<string | null>(null)
  const [generating, setGenerating] = useState(false)
  const [confirmingReset, setConfirmingReset] = useState(false)
  // Null until the admin picks a count; planGroups supplies the starting one.
  const [wantedGroups, setWantedGroups] = useState<number | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [movingAppId, setMovingAppId] = useState<string | null>(null)
  const [addingMakeup, setAddingMakeup] = useState(false)
  const [addingGroup, setAddingGroup] = useState(false)
  const [deletingGroupId, setDeletingGroupId] = useState<string | null>(null)

  // Shared with check-in and the grading sheet (lib/queries.ts) — the three
  // screens open at once on a round day. Disabled rather than resolving [] when
  // this screen cannot group, so it never writes an empty answer into a key the
  // others read.
  const groupsEnabled = !!cycle && !!stage && canGroup
  const groupsLoad = useQuery({ ...groupsQuery(cycle?.id, stage), enabled: groupsEnabled })
  const { data: groups, error: groupsError, refetch } = groupsLoad
  // The banner below renders this as text; useQuery hands back an Error where
  // useAsync handed back a message.
  const error = groupsError instanceof Error ? groupsError.message : null

  const attendanceLoad = useQuery({
    ...attendanceQuery(cycle?.id, stage),
    enabled: groupsEnabled,
  })
  const { data: attendance } = attendanceLoad

  // Null until loaded, so an empty set never reads as "nobody came".
  const checkedInAppIds = useMemo(
    () => (attendance ? new Set(attendance.map((a) => a.application_id)) : null),
    [attendance],
  )
  const checkIns = useMemo(() => (attendance ? checkInTimes(attendance) : null), [attendance])

  // Everyone eligible for this round, so the page can surface the ones sitting
  // in no group at all — candidates who advanced after the draw. Admin-only:
  // members have no way to place anyone, so there is nothing to show them.
  //
  // Cached (lib/queries.ts), so a round day of bouncing between this screen,
  // check-in and grading doesn't refetch the round's whole eligible cohort on
  // every visit. Disabled for members rather than resolving [], so the key only
  // ever holds an admin's answer.
  const groupableLoad = useQuery({
    ...groupableQuery(cycle?.id, stage),
    enabled: groupsEnabled && role === 'admin',
  })
  const { data: groupable } = groupableLoad

  // A round with sessions is drawn one session at a time, from who signed up.
  const scheduleLoad = useQuery({
    ...sessionScheduleQuery(cycle?.id, isSessionStage(stage) ? stage : null),
    enabled: groupsEnabled && role === 'admin',
  })
  const { data: schedule } = scheduleLoad
  // What decides which controls are offered: without the groups a drawn round
  // looks undrawn, and without the sessions it looks like it has none.
  const roundLoads = role === 'admin' ? [groupsLoad, groupableLoad, scheduleLoad] : [groupsLoad]
  const sessions = schedule?.sessions ?? []
  const bySession = sessions.length > 0

  // Moves are a live-round correction, so they follow the same window as
  // claiming a group. Outside it the server rejects them anyway.
  const canMove = role === 'admin' && (cycle?.current_phase === 'setup' || cycle?.current_phase === 'grading')

  const moveTargets = useMemo<MoveTargetGroup[]>(
    () =>
      (groups ?? []).map((group) => ({
        id: group.id,
        label: group.session_id ? `${group.label} · ${interviewShortTime(group.scheduled_at!)}` : group.label,
        pool: group.pool,
        capacity: group.capacity,
        // Identities, not just pools: the picker offers a swap with a named
        // member, which is the only way into a group that has no seat left.
        members: group.members.map((m) => ({
          application_id: m.application_id,
          full_name: m.full_name,
          pool: m.pool,
        })),
      })),
    [groups],
  )

  const groupableById = useMemo(() => new Map((groupable ?? []).map((p) => [p.application_id, p])), [groupable])

  const groupedAppIds = useMemo(
    () => new Set((groups ?? []).flatMap((g) => g.members.map((m) => m.application_id))),
    [groups],
  )

  const ungrouped = useMemo(
    () => (groupable ?? []).filter((app) => !groupedAppIds.has(app.application_id)),
    [groupable, groupedAppIds],
  )

  // The draw takes whoever is ungrouped; a reshuffle takes everyone.
  const plan = useMemo(
    () => planGroups(confirmingReset ? (groupable ?? []) : ungrouped, wantedGroups),
    [confirmingReset, groupable, ungrouped, wantedGroups],
  )

  // Whoever signed up for a session that hasn't been drawn is waiting for that,
  // not left over from it.
  const awaitingDraw = useMemo(() => {
    const drawn = new Set((groups ?? []).map((g) => g.session_id))
    return new Set(
      (schedule?.sessions ?? []).filter((s) => !drawn.has(s.id)).flatMap((s) => s.applicants.map((a) => a.application_id)),
    )
  }, [groups, schedule])
  const unassigned = ungrouped.filter((app) => !awaitingDraw.has(app.application_id))

  // Ungrouped alone isn't "missed": someone checked in can be between groups.
  const missedUngrouped = useMemo(
    () => ungrouped.filter((app) => checkedInAppIds && !checkedInAppIds.has(app.application_id)),
    [ungrouped, checkedInAppIds],
  )

  // Null until attendance loads — the same guard as checkedInAppIds. An empty
  // set would read as "nobody came" and make the sweep offer to empty the round.
  const seatedNoShowCount = useMemo(
    () => countSeatedNoShows(groups ?? [], checkIns),
    [groups, checkIns],
  )

  // Every group change can move someone in or out of a make-up, which
  // deliberation and the missed list read under a key of their own.
  async function refreshGroups() {
    queryClient.invalidateQueries({ queryKey: ['makeup', cycle?.id] })
    queryClient.invalidateQueries({ queryKey: sessionScheduleQuery(cycle?.id, isSessionStage(stage) ? stage : null).queryKey })
    await refetch()
  }

  async function handleGroupsChanged(note: string) {
    setAddingMakeup(false)
    setAddingGroup(false)
    setWantedGroups(null)
    setMessage(note)
    await refreshGroups()
  }

  async function handleDeleteGroup(group: PnmGroup) {
    setDeletingGroupId(group.id)
    try {
      if (!(await confirmingNotes((deleteNotes) => deletePnmGroup(group.id, deleteNotes)))) return
      await handleGroupsChanged(`Deleted ${group.label}.`)
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Failed to delete the group.')
    } finally {
      setDeletingGroupId(null)
    }
  }

  // Draws whoever has no group yet, so it finishes a round started by hand too.
  async function handleGenerate() {
    if (!cycle || !stage) return
    setGenerating(true)
    setMessage(null)
    try {
      const result = await generatePnmGroups(cycle.id, stage, plan?.groups)
      setMessage(
        `Created ${result.groups_created} group${result.groups_created === 1 ? '' : 's'} for ${result.applicants_assigned} applicant${result.applicants_assigned === 1 ? '' : 's'}.`,
      )
      setWantedGroups(null)
      await refreshGroups()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not draw the groups.')
    } finally {
      setGenerating(false)
    }
  }

  // Regenerate = wipe this round's groups, hand-made ones included, then draw
  // everyone fresh.
  async function handleRegenerate() {
    if (!cycle || !stage) return
    const count = plan?.groups
    setConfirmingReset(false)
    setWantedGroups(null)
    setGenerating(true)
    setMessage(null)
    let cleared = false
    try {
      if (!(await confirmingNotes((deleteNotes) => resetPnmGroups(cycle.id, stage, deleteNotes)))) return
      cleared = true
      const result = await generatePnmGroups(cycle.id, stage, count)
      setMessage(
        `Drew ${result.groups_created} groups again for ${result.applicants_assigned} applicants.`,
      )
      await refreshGroups()
    } catch (err) {
      const why = err instanceof Error ? err.message : 'Could not draw the groups again.'
      setMessage(cleared ? `The old groups were deleted, but new ones weren’t drawn. Draw groups to try again. (${why})` : why)
      // The reset can have gone through even if its answer was lost.
      await refreshGroups()
    } finally {
      setGenerating(false)
    }
  }

  async function handleMove(applicationId: string, toGroupId: string) {
    setMovingAppId(applicationId)
    setMessage(null)
    try {
      const result = await movePnmGroupMember(applicationId, toGroupId)
      const target = (groups ?? []).find((g) => g.id === toGroupId)
      const parts = [`Moved to ${target?.label ?? 'the selected group'}.`]
      if (result.to_group_pool === 'mixed' && target?.pool !== 'mixed') {
        parts.push('That group now holds both pools and is marked Mixed.')
      }
      if (result.assignments_removed > 0 || result.assignments_created > 0) {
        parts.push(
          `Grading assignments updated (${result.assignments_removed} cleared, ${result.assignments_created} added).`,
        )
      }
      setMessage(parts.join(' '))
      await refreshGroups()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Failed to move applicant.')
    } finally {
      setMovingAppId(null)
    }
  }

  // Trading two applicants rather than moving one: both groups stay the size they
  // were, so it works even into a group at the maximum.
  async function handleSwap(applicationId: string, partnerApplicationId: string) {
    if (!stage) return
    setMovingAppId(applicationId)
    setMessage(null)
    try {
      const result = await swapPnmGroupMembers(applicationId, partnerApplicationId, stage)
      const parts = ['Swapped the two applicants.']
      if (result.a_from_group_pool === 'mixed' || result.b_from_group_pool === 'mixed') {
        parts.push('One or both groups now hold both pools and are marked Mixed.')
      }
      if (result.assignments_removed > 0 || result.assignments_created > 0) {
        parts.push(
          `Grading assignments updated (${result.assignments_removed} cleared, ${result.assignments_created} added).`,
        )
      }
      setMessage(parts.join(' '))
      await refreshGroups()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Failed to swap applicants.')
    } finally {
      setMovingAppId(null)
    }
  }

  // Out of the group, into the not-checked-in list. They keep their place in
  // the round, so checking in late and being re-seated is an ordinary move.
  async function handleRemoveNoShow(applicationId: string, applicantName: string) {
    if (!stage) return
    setMovingAppId(applicationId)
    setMessage(null)
    try {
      const result = await removePnmGroupMember(applicationId, stage)
      setMessage(
        result.removed
          ? `Moved ${applicantName} out of their group (${result.assignments_removed} grading assignment${result.assignments_removed === 1 ? '' : 's'} cleared).`
          : `${applicantName} was already out of a group.`,
      )
      await refreshGroups()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Failed to remove the applicant.')
    } finally {
      setMovingAppId(null)
    }
  }

  async function handleClearNoShows() {
    if (!cycle || !stage || !seatedNoShowCount) return
    if (
      !window.confirm(
        `Move ${seatedNoShowCount} applicant${seatedNoShowCount === 1 ? '' : 's'} with no check-in out of their groups? They stay in the round and can be placed again if they turn up.`,
      )
    ) {
      return
    }
    setGenerating(true)
    setMessage(null)
    try {
      const result = await clearNotCheckedInPnmMembers(cycle.id, stage)
      setMessage(
        `Moved ${result.removed} applicant${result.removed === 1 ? '' : 's'} out of their groups.`,
      )
      await refreshGroups()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Failed to clear the no-shows.')
    } finally {
      setGenerating(false)
    }
  }

  async function handleChoose(group: PnmGroup) {
    setBusyGroup(group.id)
    setMessage(null)
    try {
      await claimPnmGroupReviews(group.id)
      // Grading opens next, and both read who is hosting what.
      void queryClient.invalidateQueries({ queryKey: groupsQuery(cycle?.id, stage).queryKey })
      void queryClient.invalidateQueries({ queryKey: ['grading-queue', cycle?.id] })
      navigate(`/grade?group=${group.id}`)
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Failed to choose group.')
    } finally {
      setBusyGroup(null)
    }
  }

  if (!cycle || !stage) {
    return (
      <Card className="p-8">
        <Spinner label="Loading groups" />
      </Card>
    )
  }

  if (!canGroup) {
    return (
      <Card className="p-8">
        <EmptyState
          title="Groups are not active for this round"
          hint="Groups are used during Coffee Chat and Showcase & Final Round."
        />
      </Card>
    )
  }

  const failed = failedLoads(roundLoads)
  if (failed.length > 0) {
    return (
      <Card>
        <LoadError title="Couldn't load the groups" onRetry={() => failed.forEach((load) => void load.refetch())} />
      </Card>
    )
  }

  if (roundLoads.some((load) => load.isPending)) {
    return (
      <Card className="p-8">
        <Spinner label="Loading groups" />
      </Card>
    )
  }

  const groupRows = groups ?? []
  const isAdmin = role === 'admin'
  const inSetup = cycle.current_phase === 'setup'
  const seated = groupRows.reduce((n, g) => n + g.members.length, 0)
  const undrawn = sessions.filter((s) => s.applicants.length > 0 && !groupRows.some((g) => g.session_id === s.id)).length
  const grouped = `${people(seated)} in ${groupRows.length} group${groupRows.length === 1 ? '' : 's'}`

  return (
    <div className="space-y-6">
      <SectionHeading
        title={pageTitle('/groups', stage)!}
        subtitle={
          !isAdmin
            ? 'Host a group to score its applicants.'
            : undrawn > 0
              ? `${grouped}, ${undrawn} session${undrawn === 1 ? '' : 's'} still to draw`
              : grouped
        }
        action={
          isAdmin && (
            <div className="flex flex-wrap items-center gap-2 sm:justify-end">
              {/* Disabled until attendance has loaded and someone is actually
                  missing: before check-in opens this would empty the round, and
                  the server refuses that case outright too. */}
              {groupRows.length > 0 && canMove && (
                <Button
                  variant="ghost"
                  onClick={handleClearNoShows}
                  disabled={generating || !seatedNoShowCount}
                  title={
                    seatedNoShowCount === null
                      ? 'Waiting for check-in data'
                      : seatedNoShowCount === 0
                        ? 'Everyone in a group has checked in'
                        : undefined
                  }
                >
                  {seatedNoShowCount
                    ? `Clear ${seatedNoShowCount} no-show${seatedNoShowCount === 1 ? '' : 's'}`
                    : 'Clear no-shows'}
                </Button>
              )}
              {canMove && ungrouped.length > 0 && !addingGroup && (
                <Button variant="secondary" onClick={() => setAddingGroup(true)} disabled={generating}>
                  New group
                </Button>
              )}
              {!bySession && plan && inSetup && <GroupCount plan={plan} onChange={setWantedGroups} disabled={generating} />}
              {/* The draw only runs in setup. */}
              {!bySession && groupRows.length > 0 && ungrouped.length > 0 && inSetup && !confirmingReset && (
                <Button onClick={handleGenerate} disabled={generating}>
                  {generating ? 'Drawing…' : `Group the remaining ${ungrouped.length}`}
                </Button>
              )}
              {bySession ? null : groupRows.length === 0 ? (
                <Button onClick={handleGenerate} disabled={generating}>
                  {generating ? 'Drawing…' : 'Draw groups'}
                </Button>
              ) : confirmingReset ? (
                <>
                  <Button variant="danger" onClick={handleRegenerate} disabled={generating}>
                    {generating ? 'Drawing…' : 'Delete and draw again'}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setConfirmingReset(false)
                      setWantedGroups(null)
                    }}
                    disabled={generating}
                  >
                    Cancel
                  </Button>
                </>
              ) : (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setConfirmingReset(true)
                    setWantedGroups(null)
                  }}
                  // The draw itself only runs in setup, so past it this would
                  // delete every group and then fail to replace them.
                  disabled={generating || !inSetup}
                  title={inSetup ? undefined : 'Groups can only be redrawn during setup'}
                >
                  Draw again
                </Button>
              )}
            </div>
          )
        }
      />

      {isAdmin && !bySession && plan && inSetup && <p className="text-sm text-slate-600">{planSummary(plan)}</p>}

      {confirmingReset && (
        <p className="rounded-xl bg-danger-bg px-5 py-3 text-sm text-danger-fg">
          This deletes the current {STAGE_LABELS[stage]} groups and reshuffles everyone, including groups you made by hand
          and anyone in a make-up group. Members who host groups will need to host again, and their grading assignments are
          cleared. <span className="font-semibold">Grades already submitted are kept.</span>
        </p>
      )}

      {(message || error) && <ActionMessage text={message ?? error!} failed={!message} />}

      {failedLoads([attendanceLoad]).length > 0 && (
        <LoadWarning onRetry={() => void attendanceLoad.refetch()}>Couldn’t load who has checked in.</LoadWarning>
      )}

      {addingGroup && canMove && ungrouped.length > 0 && (
        <NewGroupForm
          key={stage}
          cycleId={cycle.id}
          stage={stage}
          applicants={ungrouped}
          onCreated={handleGroupsChanged}
          onCancel={() => setAddingGroup(false)}
        />
      )}

      {canMove && groupRows.length > 0 && unassigned.length > 0 && (
        <UnassignedCard
          applicants={unassigned}
          stage={stage}
          moveTargets={moveTargets}
          movingAppId={movingAppId}
          onMove={handleMove}
          onAddMakeup={
            !bySession && MAKEUP_STAGES.includes(stage) && missedUngrouped.length > 0 && !addingMakeup
              ? () => setAddingMakeup(true)
              : undefined
          }
        >
          {addingMakeup && (
            <MakeupGroupForm
              cycleId={cycle.id}
              stage={stage}
              applicants={missedUngrouped}
              onCreated={handleGroupsChanged}
              onCancel={() => setAddingMakeup(false)}
            />
          )}
        </UnassignedCard>
      )}

      {groupRows.length === 0 && !(isAdmin && bySession) && (
        <Card>
          <EmptyState
            title="No groups yet"
            hint={
              isAdmin
                ? 'Draw groups once the applicants for this round are ready.'
                : 'Groups will appear here once an admin draws them.'
            }
          />
        </Card>
      )}

      {groupsBySession(groupRows, isAdmin ? sessions : []).map((section) => (
        <section key={section.key} className="space-y-4">
          {section.session ? (
            <SessionDraw
              session={section.session}
              groups={section.groups}
              people={section.session.applicants.flatMap((a) => groupableById.get(a.application_id) ?? [])}
              checkedInAppIds={checkedInAppIds}
              canDraw={canMove}
              onDrawn={handleGroupsChanged}
            />
          ) : (
            section.title && (
              <div>
                <h2 className="text-xl font-semibold text-slate-900">{section.title}</h2>
                {section.location && <p className="text-sm wrap-anywhere text-slate-700">{section.location}</p>}
              </div>
            )
          )}
          {section.groups.length > 0 && (
            <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
              {section.groups.map((group) => (
                <GroupCard
                  key={group.id}
                  group={group}
                  currentUserId={user.id}
                  canChoose={role === 'member' || role === 'admin'}
                  busy={busyGroup === group.id}
                  onChoose={() => handleChoose(group)}
                  checkedInAppIds={checkedInAppIds}
                  upcoming={checkIns !== null && isUpcomingGroup(group, checkIns, groupRows)}
                  phase={cycle?.current_phase}
                  canMove={canMove}
                  moveTargets={moveTargets}
                  movingAppId={movingAppId}
                  onMove={handleMove}
                  onSwap={handleSwap}
                  onRemoveNoShow={handleRemoveNoShow}
                  deleting={deletingGroupId === group.id}
                  onDelete={() => handleDeleteGroup(group)}
                  onMakeupChanged={handleGroupsChanged}
                />
              ))}
            </div>
          )}
        </section>
      ))}

      {isAdmin && (
        <p className="text-sm text-slate-600">
          Freshmen stay apart from everyone else, unless there are only one or two of either.
          {bySession && ' Once a session is drawn, applicants can’t join or leave it themselves. A group made by hand meets in the session its people picked.'}
        </p>
      )}
    </div>
  )
}

interface GroupSection {
  key: string
  title: string | null
  location: string | null
  groups: PnmGroup[]
  /** Set for admins, who draw from the heading. */
  session?: RoundSession
}

/** Groups under the session they meet in, in time order; ones with no session last, under no heading. */
function groupsBySession(groups: PnmGroup[], sessions: RoundSession[]) {
  // An admin's sessions are listed before they have groups, since that is where they are drawn.
  const sections = new Map<string, GroupSection>(
    sessions.map((session) => [session.id, { key: session.id, title: null, location: null, groups: [], session }]),
  )
  for (const group of groups) {
    const key = group.session_id ?? 'none'
    const section = sections.get(key) ?? {
      key,
      title: group.session_id
        ? `${interviewDay(group.scheduled_at!)}, ${interviewTimeRange(group.scheduled_at!, group.minutes!)}`
        : null,
      location: group.session_id ? group.location : null,
      groups: [],
    }
    section.groups.push(group)
    sections.set(key, section)
  }
  return [...sections.values()]
}

function GroupCard({
  group,
  currentUserId,
  canChoose,
  busy,
  onChoose,
  checkedInAppIds,
  upcoming,
  phase,
  canMove,
  moveTargets,
  movingAppId,
  onMove,
  onSwap,
  onRemoveNoShow,
  deleting,
  onDelete,
  onMakeupChanged,
}: {
  group: PnmGroup
  currentUserId: string
  canChoose: boolean
  busy: boolean
  onChoose: () => void
  checkedInAppIds: Set<string> | null
  /** A session or make-up that hasn't met: absence isn't a verdict on its people yet. */
  upcoming: boolean
  /** Before grading, attendance is still filling in; from grading on it's a verdict. */
  phase?: RoundPhase
  canMove: boolean
  moveTargets: MoveTargetGroup[]
  movingAppId: string | null
  onMove: (applicationId: string, toGroupId: string) => void
  onSwap: (applicationId: string, partnerApplicationId: string) => void
  onRemoveNoShow: (applicationId: string, applicantName: string) => void
  deleting: boolean
  /** Offered once the group is empty. */
  onDelete: () => void
  onMakeupChanged: (message: string) => void
}) {
  const [confirmingRemoveId, setConfirmingRemoveId] = useState<string | null>(null)
  const chosen = group.hosts.some((host) => host.member_id === currentUserId)
  const checkedInCount = group.members.filter((m) =>
    checkedInAppIds?.has(m.application_id),
  ).length

  return (
    <Card className="px-7 py-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex flex-wrap items-center gap-2 text-xl font-semibold text-slate-900">
            {group.label}
            {group.is_makeup && <Tag>Make-up</Tag>}
          </h3>
          <p className="text-sm text-slate-700">
            {GROUP_POOL_LABELS[group.pool]} · {group.members.length} applicant{group.members.length === 1 ? '' : 's'}
            {checkedInAppIds && `, ${checkedInCount} checked in`}
          </p>
        </div>
        <div className="flex gap-2">
          {canMove && group.members.length === 0 && (
            <Button size="sm" variant="dangerOutline" onClick={onDelete} disabled={deleting || busy}>
              {deleting ? 'Deleting…' : 'Delete group'}
            </Button>
          )}
          {canChoose && (
            <Button size="sm" variant={chosen ? 'primary' : 'secondary'} onClick={onChoose} disabled={busy || deleting}>
              {busy ? 'Opening…' : chosen ? 'Open group' : 'Host this group'}
            </Button>
          )}
        </div>
      </div>

      {group.is_makeup && !group.session_id && (
        <MakeupGroupDetails group={group} canEdit={canMove} onChanged={onMakeupChanged} />
      )}

      <ul className="mt-2 divide-y divide-slate-100">
        {group.members.map((member) => {
          // Clicking the person opens their actions. Offered only for someone
          // who has NOT checked in, and only once attendance has loaded —
          // otherwise the row would invite pulling out applicants who are
          // standing in the room.
          const removable =
            canMove && checkedInAppIds !== null && !checkedInAppIds.has(member.application_id)
          const confirming = confirmingRemoveId === member.application_id

          const details = (
            <>
              <p className="truncate text-sm font-semibold text-slate-900">{member.full_name}</p>
              <p className="text-sm text-slate-600">{aboutMember(member)}</p>
            </>
          )

          return (
            <li key={member.application_id} className="py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Avatar
                name={member.full_name}
                headshotUrl={stageRevealsIdentity(group.stage) ? member.headshot_thumb_url : undefined}
              />
              {removable ? (
                <button
                  type="button"
                  onClick={() =>
                    setConfirmingRemoveId(confirming ? null : member.application_id)
                  }
                  aria-expanded={confirming}
                  // The visible text is the name alone, which tells a screen
                  // reader nothing about what clicking does.
                  aria-label={`${member.full_name} is not checked in — remove from ${group.label}`}
                  className={`-mx-1 min-w-0 flex-1 rounded-md px-1 py-0.5 text-left transition cursor-pointer ${
                    confirming ? 'bg-warning-bg' : 'hover:bg-slate-100'
                  }`}
                >
                  {details}
                </button>
              ) : (
                <div className="min-w-0 flex-1">{details}</div>
              )}
              {/* Below `sm` this cluster is wider than the row it sits in, so it
                  wraps to its own line, indented past the avatar to stay read as
                  part of the same person. It only rides alongside the name once
                  there is room for it. */}
              <div className="flex w-full shrink-0 flex-wrap items-center gap-2 pl-12 sm:w-auto sm:pl-0">
                {checkedInAppIds && (
                  <AttendanceBadge
                    checkedIn={checkedInAppIds.has(member.application_id)}
                    decided={phase !== undefined && phase !== 'setup' && !upcoming}
                  />
                )}
                {canMove && (
                  <MoveApplicantMenu
                    applicantName={member.full_name}
                    applicantPool={member.pool}
                    applicationId={member.application_id}
                    currentGroupId={group.id}
                    groups={moveTargets}
                    busy={movingAppId === member.application_id}
                    onMove={(toGroupId) => onMove(member.application_id, toGroupId)}
                    onSwap={(partnerId) => onSwap(member.application_id, partnerId)}
                  />
                )}
              </div>
              </div>

              {confirming && (
                <div className="mt-2 flex flex-wrap items-center justify-end gap-2 rounded-xl bg-warning-bg px-4 py-3 sm:ml-12">
                  <p className="min-w-0 flex-1 text-sm text-slate-900">
                    <span className="font-semibold">{member.full_name}</span>{' '}
                    {upcoming ? 'hasn’t checked in yet.' : 'never checked in.'}
                    Take them out of {group.label}? They stay in the round, and can be placed
                    again if they turn up.
                  </p>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirmingRemoveId(null)}
                    disabled={movingAppId === member.application_id}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      setConfirmingRemoveId(null)
                      onRemoveNoShow(member.application_id, member.full_name)
                    }}
                    disabled={movingAppId === member.application_id}
                  >
                    {movingAppId === member.application_id ? 'Removing…' : 'Remove from group'}
                  </Button>
                </div>
              )}
            </li>
          )
        })}
      </ul>

      <p className="mt-3 text-sm text-slate-600">
        {group.hosts.length === 0
          ? 'No hosts yet'
          : `Hosts: ${group.hosts.map((host) => (host.member_id === currentUserId ? 'you' : host.full_name)).join(', ')}`}
      </p>
    </Card>
  )
}

/**
 * The unassigned pool: applicants eligible for this round who are in no
 * group. Removal is what puts them here, so this list needs no state of its own
 * — pnm_group_members is unique on (stage, application_id), and the page
 * already derives it as groupable minus grouped.
 *
 * Anyone who turns up after being pulled out is re-seated from here with an
 * ordinary move, which is why the destination picker stays on every row.
 */
function UnassignedCard({
  applicants,
  stage,
  moveTargets,
  movingAppId,
  onMove,
  onAddMakeup,
  children,
}: {
  applicants: PnmGroupMember[]
  stage: Stage
  /** Required for the same reason as GroupCard's: see that prop. */
  moveTargets: MoveTargetGroup[]
  movingAppId: string | null
  onMove: (applicationId: string, toGroupId: string) => void
  /** Opens the make-up form; absent when it doesn't apply or is already open. */
  onAddMakeup?: () => void
  /** The open make-up form, above the list. */
  children?: ReactNode
}) {
  return (
    <Card className="px-7 py-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-xl font-semibold text-slate-900">
            {people(applicants.length)} {applicants.length === 1 ? 'isn’t' : 'aren’t'} in a group
          </h2>
          <p className="text-sm text-slate-700">
            They’re in {STAGE_LABELS[stage]}. Placing them won’t reshuffle anyone else.
          </p>
        </div>
        {onAddMakeup && (
          <Button variant="secondary" size="sm" onClick={onAddMakeup}>
            Add make-up group
          </Button>
        )}
      </div>
      {children}

      <ul className="mt-2 divide-y divide-slate-100">
        {applicants.map((applicant) => (
          <li key={applicant.application_id} className="flex items-center gap-3 py-3">
            <Avatar
              name={applicant.full_name}
              headshotUrl={stageRevealsIdentity(stage) ? applicant.headshot_thumb_url : undefined}
            />
            <div className="min-w-0 flex-1 text-sm">
              <p className="truncate font-semibold text-slate-900">{applicant.full_name}</p>
              <p className="text-slate-600">{aboutMember(applicant)}</p>
            </div>
            <MoveApplicantMenu
              applicantName={applicant.full_name}
              applicantPool={applicant.pool}
              applicationId={applicant.application_id}
              currentGroupId={null}
              groups={moveTargets}
              busy={movingAppId === applicant.application_id}
              onMove={(toGroupId) => onMove(applicant.application_id, toGroupId)}
              label="Place"
            />
          </li>
        ))}
      </ul>
    </Card>
  )
}

/**
 * A member's attendance. During setup check-in is still filling in, so absence
 * is neutral ("Not checked in"). From grading on it's the record of who came:
 * green Present, red Not Present — and it stays that way through deliberation.
 */
function AttendanceBadge({ checkedIn, decided }: { checkedIn: boolean; decided: boolean }) {
  if (checkedIn) return <Tag tone="good">{decided ? 'Present' : 'Checked in'}</Tag>
  return decided ? <Tag tone="bad">Not present</Tag> : <span className="text-xs text-slate-600">Not checked in</span>
}
