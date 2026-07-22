import { useMemo, useState } from 'react'
import {
  advanceStage,
  getCycle,
  getFunnelCounts,
  listApplications,
  listReviews,
  listUsers,
  setStatus,
} from '../mock/api'
import { PROMPT_IDS } from '../mock/data'
import type { Application, Review, Stage } from '../types'
import { STAGE_LABELS, STAGE_ORDER, isComplete, overallScore } from '../types'
import ApplicationDrawer from '../components/ApplicationDrawer'
import { useAsync } from '../components/useAsync'
import {
  Avatar,
  Card,
  EmptyState,
  RatingStars,
  Spinner,
  StatusBadge,
  formatDate,
} from '../components/ui'

type StageFilter = Stage | 'all'

/**
 * Screen 1: where the club is right now. Leads with the active round and the
 * work still blocking it, then the full applicant table underneath.
 */
export default function RoundOverview() {
  const { data: cycle } = useAsync(getCycle, [])
  const { data: apps, loading, refetch } = useAsync<Application[]>(listApplications, [])
  const { data: users } = useAsync(listUsers, [])
  const { data: funnel } = useAsync(getFunnelCounts, [])
  const { data: allReviews } = useAsync<Review[]>(() => listReviews(), [])

  const [query, setQuery] = useState('')
  const [stageFilter, setStageFilter] = useState<StageFilter>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)

  /** id → user, so reviewer avatars resolve without rescanning the roster per cell. */
  const userById = useMemo(() => new Map((users ?? []).map((u) => [u.id, u])), [users])

  /** Applicants sitting in the active round, and how much grading is left on them. */
  const roundStats = useMemo(() => {
    if (!cycle || !apps || !allReviews) return null

    const inRound = apps.filter(
      (a) => a.stage === cycle.current_stage && a.status === 'in_progress',
    )

    let expected = 0
    let done = 0
    for (const app of inRound) {
      expected += app.assigned_reviewer_ids.length
      for (const reviewerId of app.assigned_reviewer_ids) {
        const review = allReviews.find(
          (r) =>
            r.application_id === app.id &&
            r.reviewer_id === reviewerId &&
            r.stage === app.stage,
        )
        if (review?.submitted_at && isComplete(review, PROMPT_IDS)) done += 1
      }
    }

    return { inRound, expected, done }
  }, [cycle, apps, allReviews])

  /** Mean submitted score per applicant — the column admins actually sort on. */
  const scoreFor = useMemo(() => {
    const map = new Map<string, { mean: number; count: number }>()
    for (const app of apps ?? []) {
      const submitted = (allReviews ?? []).filter(
        (r) => r.application_id === app.id && r.submitted_at && r.stage === app.stage,
      )
      const means = submitted
        .map(overallScore)
        .filter((n): n is number => n !== null)
      if (means.length) {
        map.set(app.id, {
          mean: means.reduce((a, b) => a + b, 0) / means.length,
          count: means.length,
        })
      }
    }
    return map
  }, [apps, allReviews])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (apps ?? []).filter((app) => {
      if (stageFilter !== 'all' && app.stage !== stageFilter) return false
      if (!q) return true
      return (
        app.full_name.toLowerCase().includes(q) ||
        app.email.toLowerCase().includes(q) ||
        app.major.toLowerCase().includes(q)
      )
    })
  }, [apps, query, stageFilter])

  const selected = (apps ?? []).find((a) => a.id === selectedId) ?? null

  async function handleAdvance(id: string) {
    await advanceStage(id)
    refetch()
  }

  async function handleDecide(id: string, status: 'accepted' | 'rejected') {
    await setStatus(id, status)
    refetch()
  }

  return (
    <div className="space-y-6">
      {/* Current round banner */}
      {cycle && (
        <Card className="overflow-hidden">
          <div className="bg-gradient-to-r from-bruin-800 to-bruin-600 px-6 py-5 text-white">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <div className="text-xs font-medium uppercase tracking-wide text-bruin-100">
                  {cycle.name} · current round
                </div>
                <div className="mt-1 text-3xl font-semibold">
                  {STAGE_LABELS[cycle.current_stage]}
                </div>
                <div className="mt-1 text-sm text-bruin-100">
                  Round runs {formatDate(cycle.round_started_at)} –{' '}
                  {formatDate(cycle.round_ends_at)} · decisions release{' '}
                  {formatDate(cycle.decisions_release_at)}
                </div>
              </div>

              {roundStats && (
                <div className="flex gap-6">
                  <HeroStat
                    value={roundStats.inRound.length}
                    label="in this round"
                  />
                  <HeroStat
                    value={`${roundStats.done}/${roundStats.expected}`}
                    label="reviews submitted"
                  />
                  <HeroStat
                    value={cycle.target_class_size}
                    label="target class size"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Funnel: how many reached each stage */}
          <div className="px-6 py-5">
            <div className="flex items-baseline justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Funnel</h3>
              <span className="text-xs text-slate-500">
                applicants who reached each round
              </span>
            </div>
            <div className="mt-3 space-y-2">
              {STAGE_ORDER.map((stage) => {
                const count = funnel?.[stage] ?? 0
                const top = funnel?.applied || 1
                const isCurrent = stage === cycle.current_stage
                return (
                  <div key={stage} className="flex items-center gap-3">
                    <span className="w-40 shrink-0 text-sm text-slate-600">
                      {STAGE_LABELS[stage]}
                      {isCurrent && (
                        <span className="ml-1.5 text-[10px] font-semibold uppercase text-gold-700">
                          now
                        </span>
                      )}
                    </span>
                    <span className="flex h-6 flex-1 items-center">
                      <span
                        className={`h-6 rounded-r-sm ${
                          isCurrent ? 'bg-bruin-500' : 'bg-bruin-200'
                        }`}
                        style={{ width: `${Math.max((count / top) * 100, 1.5)}%` }}
                      />
                      <span className="ml-2 text-sm font-medium text-slate-700">
                        {count}
                      </span>
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        </Card>
      )}

      {/* Applicant table */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, email, or major"
              className="w-64 max-w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm outline-none placeholder:text-slate-400 focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
            />
            <select
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value as StageFilter)}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm outline-none focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500"
            >
              <option value="all">All rounds</option>
              {STAGE_ORDER.map((stage) => (
                <option key={stage} value={stage}>
                  {STAGE_LABELS[stage]}
                </option>
              ))}
            </select>
          </div>
          <span className="text-sm text-slate-500">
            {visible.length} of {apps?.length ?? 0} applicants
          </span>
        </div>

        {loading ? (
          <Spinner label="Loading applicants" />
        ) : visible.length === 0 ? (
          <EmptyState
            title="No applicants match"
            hint="Try clearing the search or round filter."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Applicant</th>
                  <th className="px-4 py-2.5 font-medium">Year / Major</th>
                  <th className="px-4 py-2.5 font-medium">Round</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Score</th>
                  <th className="px-4 py-2.5 font-medium">Reviewers</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visible.map((app) => {
                  const score = scoreFor.get(app.id)
                  return (
                    <tr
                      key={app.id}
                      onClick={() => setSelectedId(app.id)}
                      className="cursor-pointer hover:bg-slate-50"
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <Avatar name={app.full_name} size="sm" />
                          <div>
                            <div className="font-medium text-slate-900">
                              {app.full_name}
                            </div>
                            <div className="text-xs text-slate-500">{app.email}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        &rsquo;{String(app.grad_year).slice(2)} · {app.major}
                      </td>
                      <td className="px-4 py-3">
                        <StagePill stage={app.stage} />
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={app.status} />
                      </td>
                      <td className="px-4 py-3">
                        {score ? (
                          <div>
                            <RatingStars value={score.mean} />
                            <div className="text-[11px] text-slate-400">
                              {score.count} review{score.count === 1 ? '' : 's'}
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">Not scored</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex -space-x-1.5">
                          {app.assigned_reviewer_ids.map((id) => {
                            const name = userById.get(id)?.full_name
                            return (
                              <span key={id} className="ring-2 ring-white" title={name}>
                                <Avatar name={name ?? '?'} size="sm" />
                              </span>
                            )
                          })}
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

      {selected && users && (
        <ApplicationDrawer
          application={selected}
          users={users}
          onClose={() => setSelectedId(null)}
          onAdvance={handleAdvance}
          onDecide={handleDecide}
        />
      )}
    </div>
  )
}

function HeroStat({ value, label }: { value: string | number; label: string }) {
  return (
    <div>
      <div className="text-2xl font-semibold">{value}</div>
      <div className="text-xs text-bruin-100">{label}</div>
    </div>
  )
}

/** Inline progress pill: shows position in the funnel, not just the label. */
function StagePill({ stage }: { stage: Stage }) {
  const index = STAGE_ORDER.indexOf(stage)
  return (
    <div className="flex items-center gap-2">
      <span className="flex gap-0.5" aria-hidden>
        {STAGE_ORDER.map((_, i) => (
          <span
            key={i}
            className={`h-1.5 w-4 rounded-full ${
              i <= index ? 'bg-bruin-500' : 'bg-slate-200'
            }`}
          />
        ))}
      </span>
      <span className="whitespace-nowrap text-slate-700">{STAGE_LABELS[stage]}</span>
    </div>
  )
}
