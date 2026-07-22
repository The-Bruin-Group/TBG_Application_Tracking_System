import { useMemo, useState } from 'react'
import {
  advanceStage,
  listApplications,
  listReviews,
  listUsers,
  setStatus,
} from '../mock/api'
import type { Application, Review, Stage } from '../types'
import { STAGE_LABELS, STAGE_ORDER, overallScore } from '../types'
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
  const { data: apps, loading, refetch } = useAsync<Application[]>(listApplications, [])
  const { data: users } = useAsync(listUsers, [])
  const { data: allReviews } = useAsync<Review[]>(() => listReviews(), [])

  const [query, setQuery] = useState('')
  const [stageFilter, setStageFilter] = useState<StageFilter>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)

  /** Mean submitted score per applicant — the column admins actually sort on. */
  const scoreFor = useMemo(() => {
    const map = new Map<string, { mean: number; count: number }>()
    for (const app of apps ?? []) {
      const submitted = (allReviews ?? []).filter(
        (r) => r.application_id === app.id && r.submitted_at && r.stage === app.stage,
      )
      const means = submitted.map(overallScore).filter((n): n is number => n !== null)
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
                          {app.assigned_reviewer_ids.map((id) => (
                            <span
                              key={id}
                              className="ring-2 ring-white"
                              title={users?.find((u) => u.id === id)?.full_name}
                            >
                              <Avatar
                                name={users?.find((u) => u.id === id)?.full_name ?? '?'}
                                size="sm"
                              />
                            </span>
                          ))}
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
