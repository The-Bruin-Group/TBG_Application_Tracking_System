import { useState, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  claimPnmGroupReviews,
  DEFAULT_GROUP_SIZE,
  generatePnmGroups,
  listPnmGroups,
  MAX_GROUP_SIZE,
  MIN_GROUP_SIZE,
  resetPnmGroups,
  type GroupPool,
  type PnmGroup,
} from '../api/groups'
import { listAttendance } from '../api/attendance'
import { useAsync } from '../components/useAsync'
import { Avatar, Button, Card, EmptyState, Spinner } from '../components/ui'
import { CheckIcon } from '../components/icons'
import { useCycle } from '../context/CycleContext'
import { useAuthedSession } from '../context/SessionContext'
import {
  GRADE_COHORT_LABELS,
  STAGE_LABELS,
  deriveGradeCohort,
  stageRevealsIdentity,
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

  const { data: groups, loading, error, refetch } = useAsync<PnmGroup[]>(
    () => (cycle && stage && canGroup ? listPnmGroups(cycle.id, stage) : Promise.resolve([])),
    [cycle?.id, stage, canGroup],
  )

  const { data: attendance } = useAsync(
    () => (cycle && stage && canGroup ? listAttendance(cycle.id, stage) : Promise.resolve([])),
    [cycle?.id, stage, canGroup],
  )

  const checkedInAppIds = useMemo(
    () => new Set((attendance ?? []).map((a) => a.application_id)),
    [attendance],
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
              <input
                type="number"
                min={MIN_GROUP_SIZE}
                max={MAX_GROUP_SIZE}
                value={groupSize}
                onChange={(e) => {
                  const n = Number(e.target.value)
                  if (Number.isNaN(n)) return
                  setGroupSize(Math.max(MIN_GROUP_SIZE, Math.min(MAX_GROUP_SIZE, Math.round(n))))
                }}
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
        <div className="grid gap-4 xl:grid-cols-2">
          {groupRows.map((group) => (
            <GroupCard
              key={group.id}
              group={group}
              currentUserId={user.id}
              canChoose={role === 'member' || role === 'admin'}
              busy={busyGroup === group.id}
              onChoose={() => handleChoose(group)}
              checkedInAppIds={checkedInAppIds}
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
}: {
  group: PnmGroup
  currentUserId: string
  canChoose: boolean
  busy: boolean
  onChoose: () => void
  checkedInAppIds: Set<string>
}) {
  const chosen = group.hosts.some((host) => host.member_id === currentUserId)
  const checkedInCount = group.members.filter((m) =>
    checkedInAppIds.has(m.application_id),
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
            <span className="tabular font-medium text-emerald-700 ml-1.5">
              ({checkedInCount} checked in)
            </span>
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
          const isCheckedIn = checkedInAppIds.has(member.application_id)

          return (
            <li key={member.application_id} className="flex items-center gap-3 px-5 py-3">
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
              <div className="flex shrink-0 items-center gap-2">
                <span className="rounded-full bg-bruin-50 px-2 py-0.5 text-[11px] font-semibold text-bruin-700">
                  {GRADE_COHORT_LABELS[deriveGradeCohort(member.standing, member.grad_year)]}
                </span>
                {isCheckedIn ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200">
                    <CheckIcon className="h-3 w-3" />
                    Checked in
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">
                    <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
                    Not checked in
                  </span>
                )}
              </div>
            </li>
          )
        })}
      </ul>

      {group.hosts.length > 0 && (
        <div className="border-t border-slate-200 bg-slate-50 px-5 py-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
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
