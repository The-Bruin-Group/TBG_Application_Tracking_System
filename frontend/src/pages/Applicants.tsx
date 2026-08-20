import { useMemo, useState } from 'react'
import {
  advanceStage,
  listApplications,
  listUsers,
  setStatus,
} from '../api/applications'
import { getApplicationScores, type ApplicationScore } from '../api/scoring'
import { useCycle } from '../context/CycleContext'
import type { Application, Stage } from '../types'
import { COHORT_STAGES, STAGE_LABELS } from '../types'
import ApplicationDrawer from '../components/ApplicationDrawer'
import { useAsync } from '../components/useAsync'
import {
  Avatar,
  Card,
  EmptyState,
  RatingStars,
  SectionHeading,
  Spinner,
  StatusBadge,
} from '../components/ui'

type StageFilter = Stage | 'all'

/**
 * The full applicant table — search, filter, and the per-applicant drawer where
 * advance/accept/reject happen. Cycle-level state lives on /cycles; this screen
 * is about individuals.
 */
export default function Applicants() {
  const { cycle } = useCycle()
  const { data: apps, loading, refetch } = useAsync<Application[]>(
    () => (cycle ? listApplications(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )
  const { data: users } = useAsync(listUsers, [])
  const { data: scores } = useAsync<ApplicationScore[]>(
    () => (cycle ? getApplicationScores(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )

  const [query, setQuery] = useState('')
  const [stageFilter, setStageFilter] = useState<StageFilter>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)

  /** id → user, so reviewer avatars resolve without rescanning the roster per cell. */
  const userById = useMemo(() => new Map((users ?? []).map((u) => [u.id, u])), [users])

  /**
   * Mean score per applicant at their current round — the column admins sort on.
   * Read from the `application_scores` view rather than recomputed here, so a SQL
   * query, an export, and this table can never disagree about a number.
   */
  const scoreFor = useMemo(() => {
    const byApp = new Map<string, ApplicationScore[]>()
    for (const row of scores ?? []) {
      const list = byApp.get(row.application_id) ?? []
      list.push(row)
      byApp.set(row.application_id, list)
    }
    const map = new Map<string, { mean: number; count: number }>()
    for (const app of apps ?? []) {
      const row = (byApp.get(app.id) ?? []).find((s) => s.stage === app.stage)
      if (row && row.mean_score !== null && row.complete_reviews > 0) {
        map.set(app.id, { mean: row.mean_score, count: row.complete_reviews })
      }
    }
    return map
  }, [apps, scores])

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
      <SectionHeading
        title="Applicants"
        subtitle="Open anyone to see their scores and move them through the funnel"
      />

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, email, or major"
              className="w-64 max-w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm outline-none placeholder:text-slate-400 focus:border-bruin-500"
            />
            <select
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value as StageFilter)}
              className="rounded-md border border-slate-300 px-2.5 py-1.5 text-sm outline-none focus:border-bruin-500"
            >
              <option value="all">All rounds</option>
              {COHORT_STAGES.map((stage) => (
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
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-500">
                <tr>
                  <th className="px-4 py-[11px]">Applicant</th>
                  <th className="px-4 py-[11px]">Year / Major</th>
                  <th className="px-4 py-[11px]">Round</th>
                  <th className="px-4 py-[11px]">Status</th>
                  <th className="px-4 py-[11px]">Score</th>
                  <th className="px-4 py-[11px]">Reviewers</th>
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
                            <div className="text-[13px] font-semibold text-slate-800">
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
                        <div className="flex gap-1.5">
                          {app.assigned_reviewer_ids.map((id) => {
                            const name = userById.get(id)?.full_name
                            return (
                              <span key={id} title={name}>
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

/** Inline progress pill: shows position in the funnel, not just the label. */
function StagePill({ stage }: { stage: Stage }) {
  const index = COHORT_STAGES.indexOf(stage)
  return (
    <div className="flex items-center gap-2">
      <span className="flex gap-0.5" aria-hidden>
        {COHORT_STAGES.map((_, i) => (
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
