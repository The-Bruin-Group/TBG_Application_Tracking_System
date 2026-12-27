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
import { usePersistedToggle } from '../components/usePersistedToggle'
import { ROSTER_HEADSHOTS_KEY } from '../lib/headshots'
import {
  Avatar,
  Button,
  Card,
  EmptyState,
  LoadError,
  LoadWarning,
  NumberField,
  ShowPhotosToggle,
  Spinner,
} from '../components/ui'
import { CheckIcon } from '../components/icons'
import { MakeupGroupDetails } from '../components/groups/MakeupGroupDetails'
import { MakeupGroupForm } from '../components/groups/MakeupGroupForm'
import { SessionDraw } from '../components/groups/SessionDraw'
import { isSessionStage } from '../api/sessions'
import { NewGroupForm } from '../components/groups/NewGroupForm'
import { MoveApplicantMenu } from '../components/groups/MoveApplicantMenu'
import { countSeatedNoShows, type MoveTargetGroup } from '../lib/groupMoves'
import { failedLoads } from '../lib/failedLoads'
import { confirmingNotes } from '../lib/confirmingNotes'
import { interviewDay, interviewShortTime, interviewTimeRange } from '../lib/interviews'
import { pageTitle } from '../lib/pageTitles'
import { planGroups } from '../lib/groupPlan'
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

const GROUPABLE_STAGES: Stage[] = ['coffee_chat', 'group_showcase']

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

  /**
   * Photos on the group lists, off by default and sharing the roster's key.
   *
   * Neither list here is virtualized, so one headshot per member is one
   * full-size upload per member (see lib/headshots.ts) — a whole round's cohort
   * across the group cards. stageRevealsIdentity decides whether a face may be
   * shown at all; this decides whether it is worth the bytes.
   *
   * Up here with the other hooks, not beside the render that uses it: this
   * component returns early for no cycle, no permission and still-loading, so
   * a hook below those runs on some renders and not others.
   */
  const [showPhotos, toggleShowPhotos] = usePersistedToggle(ROSTER_HEADSHOTS_KEY, () => false)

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
      setMessage(err instanceof Error ? err.message : 'Failed to generate groups.')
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
        `Regenerated ${result.groups_created} groups for ${result.applicants_assigned} applicants.`,
      )
      await refreshGroups()
    } catch (err) {
      const why = err instanceof Error ? err.message : 'Failed to regenerate groups.'
      setMessage(cleared ? `The old groups were deleted, but new ones weren’t drawn. Generate groups to try again. (${why})` : why)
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            {pageTitle('/groups', stage)}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {!isAdmin
              ? 'Choose a group to host it and grade its applicants.'
              : bySession
                ? 'Draw each session’s groups. A group made by hand meets in the session its people picked.'
                : 'Drawn groups keep Freshman and Sophomore+ apart, unless there are only one or two of either. You can also make groups by hand, then draw the rest.'}
          </p>
          {/* Only where identity is revealed: anywhere else the gates below hide
              photos regardless, and a control that changes nothing is worse
              than no control. Outside the admin block on purpose — members read
              this screen too. */}
          {stageRevealsIdentity(stage) && (
            <div className="mt-3">
              <ShowPhotosToggle checked={showPhotos} onToggle={toggleShowPhotos} />
            </div>
          )}
        </div>
        {isAdmin && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {!bySession && plan && cycle.current_phase === 'setup' && (
              <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
                Groups to generate
                <NumberField
                  min={plan.min}
                  max={plan.max}
                  value={plan.groups}
                  onChange={setWantedGroups}
                  disabled={generating}
                  className="w-16 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none transition focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800"
                />
              </label>
            )}
            {/* Disabled until attendance has loaded and someone is actually
                missing: before check-in opens this would empty the round, and
                the server refuses that case outright too. */}
            {groupRows.length > 0 && canMove && (
              <Button
                variant="secondary"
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
            {/* The draw only runs in setup. */}
            {!bySession && groupRows.length > 0 && ungrouped.length > 0 && cycle.current_phase === 'setup' && !confirmingReset && (
              <Button onClick={handleGenerate} disabled={generating}>
                {generating ? 'Generating...' : `Group the remaining ${ungrouped.length}`}
              </Button>
            )}
            {bySession ? null : groupRows.length === 0 ? (
              <Button onClick={handleGenerate} disabled={generating}>
                {generating ? 'Generating...' : 'Generate groups'}
              </Button>
            ) : confirmingReset ? (
              <>
                <Button variant="danger" size="sm" onClick={handleRegenerate} disabled={generating}>
                  {generating ? 'Regenerating…' : 'Confirm reshuffle'}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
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
                disabled={generating || cycle.current_phase !== 'setup'}
                title={
                  cycle.current_phase !== 'setup'
                    ? 'Groups can only be redrawn during setup'
                    : undefined
                }
              >
                Regenerate groups
              </Button>
            )}
            {!bySession && plan && cycle.current_phase === 'setup' && (
              <p className="w-full text-right text-xs text-slate-500">
                {plan.pools
                  .map(
                    (p) =>
                      `${p.groups} ${GROUP_POOL_LABELS[p.pool]} group${p.groups === 1 ? '' : 's'} of ${p.smallest === p.largest ? p.largest : `${p.smallest}–${p.largest}`}`,
                  )
                  .join(', ')}
              </p>
            )}
          </div>
        )}
      </div>

      {confirmingReset && (
        <Card className="border-danger/30 bg-danger-bg/40 px-4 py-3">
          <p className="text-sm text-slate-700">
            This deletes the current {STAGE_LABELS[stage]} groups and reshuffles everyone,
            including groups you made by hand and anyone in a make-up group. Members who claimed
            groups will need to re-claim, and their grading assignments are cleared —{' '}
            <span className="font-semibold">already-submitted grades are kept.</span>
          </p>
        </Card>
      )}

      {(message || error) && (
        <Card className="px-4 py-3">
          <p className="text-sm text-slate-700">{message ?? error}</p>
        </Card>
      )}

      {failedLoads([attendanceLoad]).length > 0 && (
        <LoadWarning onRetry={() => void attendanceLoad.refetch()}>Couldn’t load who has checked in.</LoadWarning>
      )}

      {isAdmin && bySession && (
        <SessionDraw
          sessions={sessions}
          groups={groupRows}
          groupable={groupable ?? []}
          checkedInAppIds={checkedInAppIds}
          canDraw={canMove}
          onDrawn={handleGroupsChanged}
        />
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
          showPhotos={showPhotos}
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

      {groupRows.length === 0 ? (
        <Card className="p-8">
          <EmptyState
            title="No groups yet"
            hint={
              isAdmin
                ? bySession
                  ? 'Draw each session’s groups above, once enough people have signed up.'
                  : 'Generate groups once the applicants for this round are ready.'
                : 'Groups will appear here once an admin generates them.'
            }
          />
        </Card>
      ) : (
        groupsBySession(groupRows).map((section) => (
          <section key={section.key} className="space-y-3">
            {section.title && (
              <h2 className="text-sm font-semibold text-slate-900">
                {section.title}
                {section.location && <span className="font-normal text-slate-500"> · {section.location}</span>}
              </h2>
            )}
            <div className="grid items-start gap-4 xl:grid-cols-2">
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
                  showPhotos={showPhotos}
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
          </section>
        ))
      )}
    </div>
  )
}

/** Groups under the session they meet in, in time order; ones with no session last, under no heading. */
function groupsBySession(groups: PnmGroup[]) {
  const sections = new Map<string, { key: string; title: string | null; location: string | null; groups: PnmGroup[] }>()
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
  showPhotos,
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
  /** Required, not optional: a photo per member is a full-size upload per
   * member, so a new caller has to decide rather than inherit a default. */
  showPhotos: boolean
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
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-slate-900">{group.label}</h2>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
              {GROUP_POOL_LABELS[group.pool]}
            </span>
            {group.is_makeup && (
              <span className="rounded-full bg-gold-100 px-2 py-0.5 text-[11px] font-semibold text-gold-700">
                Make-up
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {group.members.length} applicant{group.members.length === 1 ? '' : 's'}
            {checkedInAppIds && (
              <span className="tabular font-medium text-success-fg ml-1.5">
                ({checkedInCount} checked in)
              </span>
            )}
            {group.hosts.length > 0 && (
              <span className="ml-1.5 text-slate-500">
                · <span className="font-semibold text-slate-700">{group.hosts.length}</span> active grader{group.hosts.length === 1 ? '' : 's'}
              </span>
            )}
          </p>
        </div>
        <div className="flex gap-2">
          {canMove && group.members.length === 0 && (
            <Button size="sm" variant="danger" onClick={onDelete} disabled={deleting || busy}>
              {deleting ? 'Deleting…' : 'Delete group'}
            </Button>
          )}
          {canChoose && (
            <Button size="sm" variant={chosen ? 'secondary' : 'primary'} onClick={onChoose} disabled={busy || deleting}>
              {busy ? 'Opening...' : chosen ? 'Open group' : 'Choose group'}
            </Button>
          )}
        </div>
      </div>

      {group.is_makeup && !group.session_id && (
        <MakeupGroupDetails group={group} canEdit={canMove} onChanged={onMakeupChanged} />
      )}

      <ul className="divide-y divide-slate-100">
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
              <p className="truncate text-sm font-medium text-slate-900">{member.full_name}</p>
              <p className="truncate text-xs text-slate-500">
                {member.majors ?? 'Undeclared'} · Class of {member.grad_year}
              </p>
            </>
          )

          return (
            <li key={member.application_id} className="px-5 py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Avatar
                name={member.full_name}
                size="sm"
                headshotUrl={
                  stageRevealsIdentity(group.stage) && showPhotos
                    ? member.headshot_url
                    : undefined
                }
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
              <div className="flex w-full shrink-0 flex-wrap items-center gap-2 pl-11 sm:w-auto sm:pl-0">
                <span className="rounded-full bg-bruin-50 px-2 py-0.5 text-[11px] font-semibold text-bruin-700">
                  {GRADE_COHORT_LABELS[member.cohort as GradeCohort]}
                </span>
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
                <div className="mt-2 flex flex-wrap items-center justify-end gap-2 rounded-lg border border-warning/30 bg-warning-bg/60 px-3 py-2 sm:ml-11">
                  <p className="min-w-0 flex-1 text-xs text-slate-700">
                    <span className="font-semibold">{member.full_name}</span>{' '}
                    {upcoming ? 'hasn’t checked in yet.' : 'never checked in.'}
                    Take them out of {group.label}? They stay in the round, and can be placed
                    again if they turn up.
                  </p>
                  <Button
                    size="sm"
                    variant="secondary"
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

      {group.hosts.length > 0 && (
        <div className="border-t border-slate-200 bg-slate-50 px-5 py-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <span className="h-1.5 w-1.5 rounded-full bg-success animate-pulse" />
            <span>Actively grading</span>
          </div>
          <p className="mt-1 text-sm font-medium text-slate-700">
            {group.hosts.map((host) => host.full_name).join(', ')}
          </p>
        </div>
      )}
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
  showPhotos,
  moveTargets,
  movingAppId,
  onMove,
  onAddMakeup,
  children,
}: {
  applicants: PnmGroupMember[]
  stage: Stage
  /** Required for the same reason as GroupCard's: see that prop. */
  showPhotos: boolean
  moveTargets: MoveTargetGroup[]
  movingAppId: string | null
  onMove: (applicationId: string, toGroupId: string) => void
  /** Opens the make-up form; absent when it doesn't apply or is already open. */
  onAddMakeup?: () => void
  /** The open make-up form, above the list. */
  children?: ReactNode
}) {
  return (
    <Card className="overflow-hidden border-gold-300/60">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 bg-gold-50/50 px-5 py-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-slate-900">
            Not in a group ({applicants.length})
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            In {STAGE_LABELS[stage]} but not in a group yet, or taken out of one. Place them in a
            group without reshuffling the round.
          </p>
        </div>
        {onAddMakeup && (
          <Button size="sm" onClick={onAddMakeup}>
            Add make-up group
          </Button>
        )}
      </div>
      {children}

      <ul className="divide-y divide-slate-100">
        {applicants.map((applicant) => (
          <li
            key={applicant.application_id}
            className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3"
          >
            <Avatar
              name={applicant.full_name}
              size="sm"
              headshotUrl={
                stageRevealsIdentity(stage) && showPhotos ? applicant.headshot_url : undefined
              }
            />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-900">{applicant.full_name}</p>
              <p className="truncate text-xs text-slate-500">
                {applicant.majors ?? 'Undeclared'} · Class of {applicant.grad_year}
              </p>
            </div>
            <div className="flex w-full shrink-0 flex-wrap items-center gap-2 pl-11 sm:w-auto sm:pl-0">
              <span className="rounded-full bg-bruin-50 px-2 py-0.5 text-[11px] font-semibold text-bruin-700">
                {GRADE_COHORT_LABELS[applicant.cohort as GradeCohort]}
              </span>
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
            </div>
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
  if (checkedIn) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-success-bg px-2 py-0.5 text-[11px] font-semibold text-success-fg ring-1 ring-inset ring-success">
        <CheckIcon className="h-3 w-3" />
        {decided ? 'Present' : 'Checked in'}
      </span>
    )
  }
  if (decided) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-danger-bg px-2 py-0.5 text-[11px] font-semibold text-danger-fg ring-1 ring-inset ring-danger/40">
        <span className="h-1.5 w-1.5 rounded-full bg-danger" />
        Not Present
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">
      <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
      Not checked in
    </span>
  )
}
