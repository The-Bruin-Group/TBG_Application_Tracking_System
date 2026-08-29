import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  advanceStage,
  listApplications,
  listUsers,
  setStatus,
} from '../api/applications'
import { getApplicationScores, type ApplicationScore } from '../api/scoring'
import { listReferrals } from '../api/referrals'
import { useCycle } from '../context/CycleContext'
import { useSession } from '../context/SessionContext'
import type { Application, Referral, Stage } from '../types'
import { COHORT_STAGES, STAGE_LABELS } from '../types'
import ApplicationDrawer from '../components/ApplicationDrawer'
import ReferralCell from '../components/ReferralCell'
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
  const { role, user } = useSession()
  const { data: apps, loading, refetch } = useAsync<Application[]>(
    () => (cycle ? listApplications(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )
  const { data: users } = useAsync(listUsers, [])
  const { data: scores } = useAsync<ApplicationScore[]>(
    () => (cycle ? getApplicationScores(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )
  const { data: referrals, refetch: refetchReferrals } = useAsync<Referral[]>(
    () => (cycle ? listReferrals(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )

  // A `?stage=` param (e.g. from the dashboard's Stage Breakdown cards) preselects
  // the round filter; anything unrecognized falls back to showing all.
  const [searchParams] = useSearchParams()
  const [query, setQuery] = useState('')
  const [stageFilter, setStageFilter] = useState<StageFilter>(() => {
    const param = searchParams.get('stage')
    return param && (COHORT_STAGES as readonly string[]).includes(param)
      ? (param as Stage)
      : 'all'
  })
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

  /** Precompute referrals grouped by application and current user's referral for O(1) lookup. */
  const { referralsByApp, myReferral } = useMemo(() => {
    const map = new Map<string, Referral[]>()
    let mine: Referral | null = null
    for (const r of referrals ?? []) {
      const list = map.get(r.application_id) ?? []
      list.push(r)
      map.set(r.application_id, list)
      if (r.author_id === user?.id) {
        mine = r
      }
    }
    return { referralsByApp: map, myReferral: mine }
  }, [referrals, user?.id])

  const selected = (apps ?? []).find((a) => a.id === selectedId) ?? null

  /** Reviewers are an admin-facing concern; members don't see the assignment column. */
  const showReviewers = role === 'admin'

  /**
   * Referrals are only relevant while the cycle is in the application round —
   * once it advances to Coffee Chat they drop off the Applicants screen. Shown
   * to both admins and members.
   */
  const showReferrals = cycle?.current_stage === 'application'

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
        subtitle="Open anyone to see their scores, reviews, and move them through the funnel"
      />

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
            <select
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value as StageFilter)}
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800 transition cursor-pointer font-medium text-slate-700"
            >
              <option value="all">All rounds</option>
              {COHORT_STAGES.map((stage) => (
                <option key={stage} value={stage}>
                  {STAGE_LABELS[stage]}
                </option>
              ))}
            </select>
          </div>
          <span className="text-xs font-medium text-slate-500 tabular">
            {visible.length} of {apps?.length ?? 0} applicants
          </span>
        </div>

        {loading ? (
          <Spinner label="Loading applicants..." />
        ) : visible.length === 0 ? (
          <EmptyState
            title="No applicants match"
            hint="Try clearing the search or round filter."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-100 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-5 py-3.5">Applicant</th>
                  <th className="px-5 py-3.5">Year / Major</th>
                  <th className="px-5 py-3.5">Round</th>
                  <th className="px-5 py-3.5">Status</th>
                  <th className="px-5 py-3.5">Score</th>
                  {showReviewers && <th className="px-5 py-3.5">Reviewers</th>}
                  {showReferrals && <th className="px-5 py-3.5">Referrals</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visible.map((app) => {
                  const score = scoreFor.get(app.id)
                  return (
                    <tr
                      key={app.id}
                      onClick={() => setSelectedId(app.id)}
                      className="cursor-pointer transition-colors hover:bg-slate-50/80"
                    >
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <Avatar name={app.full_name} size="sm" headshotUrl={app.headshot_url} />
                          <div>
                            <div className="text-xs font-semibold text-slate-900">
                              {app.full_name}
                            </div>
                            <div className="text-[11px] text-slate-400">{app.email}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3.5 text-xs text-slate-600">
                        &rsquo;{String(app.grad_year).slice(2)} · {app.major}
                      </td>
                      <td className="px-5 py-3.5">
                        <StagePill stage={app.stage} />
                      </td>
                      <td className="px-5 py-3.5">
                        <StatusBadge status={app.status} />
                      </td>
                      <td className="px-5 py-3.5">
                        {score ? (
                          <div>
                            <RatingStars value={score.mean} />
                            <div className="text-[10px] text-slate-400 tabular mt-0.5">
                              {score.count} review{score.count === 1 ? '' : 's'}
                            </div>
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">Not scored</span>
                        )}
                      </td>
                      {showReviewers && (
                        <td className="px-5 py-3.5">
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
                      )}
                      {showReferrals && (
                        <td className="px-5 py-3.5">
                          {cycle && user && (
                            <ReferralCell
                              app={app}
                              cycleId={cycle.id}
                              currentUserId={user.id}
                              referrals={referrals ?? []}
                              forApp={referralsByApp.get(app.id) ?? []}
                              mine={myReferral}
                              onChanged={refetchReferrals}
                            />
                          )}
                        </td>
                      )}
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
          onAdvance={role === 'admin' ? handleAdvance : undefined}
          onDecide={role === 'admin' ? handleDecide : undefined}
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
            className={`h-1.5 w-3.5 rounded-full ${
              i <= index ? 'bg-bruin-800' : 'bg-slate-200'
            }`}
          />
        ))}
      </span>
      <span className="whitespace-nowrap text-xs font-medium text-slate-700">{STAGE_LABELS[stage]}</span>
    </div>
  )
}
