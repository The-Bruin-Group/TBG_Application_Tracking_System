import { useState, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  claimPnmGroupReviews,
  DEFAULT_GROUP_SIZE,
  generatePnmGroups,
  listGroupableApplicants,
  listPnmGroups,
  MAX_GROUP_SIZE,
  MIN_GROUP_SIZE,
  movePnmGroupMember,
  resetPnmGroups,
  type GroupPool,
  type PnmGroup,
  type PnmGroupMember,
} from '../api/groups'
import { listAttendance } from '../api/attendance'
import { useAsync } from '../components/useAsync'
import { Avatar, Button, Card, EmptyState, NumberField, Spinner } from '../components/ui'
import { CheckIcon } from '../components/icons'
import { MoveApplicantMenu } from '../components/groups/MoveApplicantMenu'
import type { MoveTargetGroup } from '../lib/groupMoves'
import { useCycle } from '../context/CycleContext'
import { useAuthedSession } from '../context/SessionContext'
import {
  GRADE_COHORT_LABELS,
  STAGE_LABELS,
  stageRevealsIdentity,
  type GradeCohort,
  type RoundPhase,
  type Stage,
} from '../types'

const GROUP_POOL_LABELS: Record<GroupPool, string> = {
  freshman: 'Freshman',
  sophomore_plus: 'Sophomore+',
  mixed: 'Mixed',
}

const GROUPABLE_STAGES: Stage[] = ['coffee_chat', 'group_showcase']

export default function Groups() {
  const { role, user } = useAuthedSession()
  const { cycle } = useCycle()
  const navigate = useNavigate()
  const stage = cycle?.current_stage ?? null
  const canGroup = stage ? GROUPABLE_STAGES.includes(stage) : false
  const [busyGroup, setBusyGroup] = useState<string | null>(null)
  const [generating, setGenerating] = useState(false)
  const [confirmingReset, setConfirmingReset] = useState(false)
  const [groupSize, setGroupSize] = useState(DEFAULT_GROUP_SIZE)
  const [message, setMessage] = useState<string | null>(null)
  const [movingAppId, setMovingAppId] = useState<string | null>(null)

  const { data: groups, loading, error, refetch } = useAsync<PnmGroup[]>(
    () => (cycle && stage && canGroup ? listPnmGroups(cycle.id, stage) : Promise.resolve([])),
    [cycle?.id, stage, canGroup],
  )

  const { data: attendance } = useAsync(
    () => (cycle && stage && canGroup ? listAttendance(cycle.id, stage) : Promise.resolve([])),
    [cycle?.id, stage, canGroup],
  )

  // Null until loaded, so an empty set never reads as "nobody came".
  const checkedInAppIds = useMemo(
    () => (attendance ? new Set(attendance.map((a) => a.application_id)) : null),
    [attendance],
  )

  // Everyone eligible for this round, so the page can surface the ones sitting
  // in no group at all — candidates who advanced after the draw. Admin-only:
  // members have no way to place anyone, so there is nothing to show them.
  const { data: groupable } = useAsync<PnmGroupMember[]>(
    () =>
      cycle && stage && canGroup && role === 'admin'
        ? listGroupableApplicants(cycle.id, stage)
        : Promise.resolve([]),
    [cycle?.id, stage, canGroup, role],
  )

  // Moves are a live-round correction, so they follow the same window as
  // claiming a group. Outside it the server rejects them anyway.
  const canMove = role === 'admin' && (cycle?.current_phase === 'setup' || cycle?.current_phase === 'grading')

  const moveTargets = useMemo<MoveTargetGroup[]>(
    () =>
      (groups ?? []).map((group) => ({
        id: group.id,
        label: group.label,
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

  async function handleGenerate() {
    if (!cycle || !stage) return
    setGenerating(true)
    setMessage(null)
    try {
      const result = await generatePnmGroups(cycle.id, stage, groupSize)
      setMessage(`Created ${result.groups_created} groups for ${result.applicants_assigned} applicants.`)
      await refetch()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Failed to generate groups.')
    } finally {
      setGenerating(false)
    }
  }

  // Regenerate = wipe this round's groups, then draw fresh. The only way to pull
  // newly-advanced candidates in, and it re-pools freshmen and sophomore+ cleanly
  // across the whole roster rather than stranding late arrivals in leftover groups.
  async function handleRegenerate() {
    if (!cycle || !stage) return
    setConfirmingReset(false)
    setGenerating(true)
    setMessage(null)
    try {
      await resetPnmGroups(cycle.id, stage)
      const result = await generatePnmGroups(cycle.id, stage, groupSize)
      setMessage(
        `Regenerated ${result.groups_created} groups for ${result.applicants_assigned} applicants.`,
      )
      await refetch()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Failed to regenerate groups.')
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
      await refetch()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Failed to move applicant.')
    } finally {
      setMovingAppId(null)
    }
  }

  async function handleChoose(group: PnmGroup) {
    setBusyGroup(group.id)
    setMessage(null)
    try {
      await claimPnmGroupReviews(group.id)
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
          hint="PNM groups are used during Coffee Chat and Group Showcase."
        />
      </Card>
    )
  }

  if (loading) {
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
            {STAGE_LABELS[stage]} Groups
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Groups target {groupSize} applicants and balance pool sizes evenly to ensure pure Freshman and Sophomore+ groups.
          </p>
        </div>
        {isAdmin && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
              Group size
              <NumberField
                min={MIN_GROUP_SIZE}
                max={MAX_GROUP_SIZE}
                value={groupSize}
                onChange={setGroupSize}
                disabled={generating}
                aria-label="Target group size"
                className="w-16 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 outline-none transition focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800"
              />
            </label>
            {groupRows.length === 0 ? (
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
                  onClick={() => setConfirmingReset(false)}
                  disabled={generating}
                >
                  Cancel
                </Button>
              </>
            ) : (
              <Button
                variant="secondary"
                onClick={() => setConfirmingReset(true)}
                disabled={generating}
              >
                Regenerate groups
              </Button>
            )}
          </div>
        )}
      </div>

      {confirmingReset && (
        <Card className="border-danger/30 bg-danger-bg/40 px-4 py-3">
          <p className="text-sm text-slate-700">
            This deletes the current {STAGE_LABELS[stage]} groups and reshuffles everyone,
            including candidates who advanced since they were last drawn. Members who claimed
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

      {canMove && groupRows.length > 0 && ungrouped.length > 0 && (
        <UnassignedCard
          applicants={ungrouped}
          stage={stage}
          moveTargets={moveTargets}
          movingAppId={movingAppId}
          onMove={handleMove}
        />
      )}

      {groupRows.length === 0 ? (
        <Card className="p-8">
          <EmptyState
            title="No groups yet"
            hint={
              isAdmin
                ? 'Generate groups once the applicants for this round are ready.'
                : 'Groups will appear here once an admin generates them.'
            }
          />
        </Card>
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-2">
          {groupRows.map((group) => (
            <GroupCard
              key={group.id}
              group={group}
              currentUserId={user.id}
              canChoose={role === 'member' || role === 'admin'}
              busy={busyGroup === group.id}
              onChoose={() => handleChoose(group)}
              checkedInAppIds={checkedInAppIds}
              phase={cycle?.current_phase}
              canMove={canMove}
              moveTargets={moveTargets}
              movingAppId={movingAppId}
              onMove={handleMove}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function GroupCard({
  group,
  currentUserId,
  canChoose,
  busy,
  onChoose,
  checkedInAppIds,
  phase,
  canMove,
  moveTargets,
  movingAppId,
  onMove,
}: {
  group: PnmGroup
  currentUserId: string
  canChoose: boolean
  busy: boolean
  onChoose: () => void
  checkedInAppIds: Set<string> | null
  /** Before grading, attendance is still filling in; from grading on it's a verdict. */
  phase?: RoundPhase
  canMove: boolean
  moveTargets: MoveTargetGroup[]
  movingAppId: string | null
  onMove: (applicationId: string, toGroupId: string) => void
}) {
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
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {group.members.length} / {group.capacity} applicants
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
        {canChoose && (
          <Button size="sm" variant={chosen ? 'secondary' : 'primary'} onClick={onChoose} disabled={busy}>
            {busy ? 'Opening...' : chosen ? 'Open group' : 'Choose group'}
          </Button>
        )}
      </div>

      <ul className="divide-y divide-slate-100">
        {group.members.map((member) => {

          return (
            <li
              key={member.application_id}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3"
            >
              <Avatar
                name={member.full_name}
                size="sm"
                headshotUrl={
                  stageRevealsIdentity(group.stage) ? member.headshot_url : undefined
                }
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-900">{member.full_name}</p>
                <p className="truncate text-xs text-slate-500">
                  {member.majors ?? 'Undeclared'} · Class of {member.grad_year}
                </p>
              </div>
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
                    decided={phase !== undefined && phase !== 'setup'}
                  />
                )}
                {canMove && (
                  <MoveApplicantMenu
                    applicantName={member.full_name}
                    applicantPool={member.pool}
                    currentGroupId={group.id}
                    groups={moveTargets}
                    busy={movingAppId === member.application_id}
                    onMove={(toGroupId) => onMove(member.application_id, toGroupId)}
                  />
                )}
              </div>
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
 * Applicants eligible for this round who are in no group — almost always
 * candidates who advanced after the draw. Before per-applicant moves existed,
 * the only way to seat them was a full regenerate, which wipes every host
 * claim for the round; now they can be placed one at a time.
 */
function UnassignedCard({
  applicants,
  stage,
  moveTargets,
  movingAppId,
  onMove,
}: {
  applicants: PnmGroupMember[]
  stage: Stage
  moveTargets: MoveTargetGroup[]
  movingAppId: string | null
  onMove: (applicationId: string, toGroupId: string) => void
}) {
  return (
    <Card className="overflow-hidden border-gold-300/60">
      <div className="border-b border-slate-200 bg-gold-50/50 px-5 py-4">
        <h2 className="text-base font-semibold text-slate-900">
          Not in a group ({applicants.length})
        </h2>
        <p className="mt-1 text-xs text-slate-600">
          Eligible for {STAGE_LABELS[stage]} but never drawn — usually candidates who advanced
          after groups were generated. Place them without reshuffling the round.
        </p>
      </div>

      <ul className="divide-y divide-slate-100">
        {applicants.map((applicant) => (
          <li
            key={applicant.application_id}
            className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3"
          >
            <Avatar
              name={applicant.full_name}
              size="sm"
              headshotUrl={stageRevealsIdentity(stage) ? applicant.headshot_url : undefined}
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
