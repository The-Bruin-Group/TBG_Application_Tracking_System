import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  advanceStage,
  listApplications,
  listUsers,
} from '../api/applications'
import {
  getAdjustedScores,
  getApplicationRankings,
  getApplicationScores,
  type AdjustedScore,
  type ApplicationScore,
  type RankingRow,
} from '../api/scoring'
import { listReferrals } from '../api/referrals'
import { useCycle } from '../context/CycleContext'
import { useSession } from '../context/SessionContext'
import type { Application, Referral, Stage } from '../types'
import { COHORT_STAGES, STAGE_LABELS } from '../types'
import ApplicationDrawer from '../components/ApplicationDrawer'
import ReferralCell from '../components/ReferralCell'
import { useQuery } from '@tanstack/react-query'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useRef } from 'react'
import {
  Avatar,
  Card,
  EmptyState,
  RatingStars,
  SectionHeading,
  Skeleton,
  StatusBadge,
} from '../components/ui'

type StageFilter = Stage | 'all'

const REVIEW_ROUNDS: Stage[] = ['coffee_chat', 'group_showcase', 'final_round']

/**
 * Stages where a candidate's assigned reviewers are worth showing. Reviewers are
 * assigned from the group showcase onward, so the application and coffee-chat
 * rounds have none to show.
 */
const REVIEWER_STAGES: Stage[] = ['group_showcase', 'final_round', 'decision']
const reviewersVisibleFor = (stage: Stage) => REVIEWER_STAGES.includes(stage)

/**
 * The full applicant table — search, filter, and the per-applicant drawer where
 * advance/accept/reject happen. Cycle-level state lives on /cycles; this screen
 * is about individuals.
 */
export default function Applicants() {
  const { cycle } = useCycle()
  const { role, user } = useSession()
  const { data: apps, isLoading: loading, refetch } = useQuery<Application[]>({
    queryKey: ['applications', cycle?.id],
    queryFn: () => (cycle ? listApplications(cycle.id) : Promise.resolve([])),
    enabled: !!cycle,
  })
  const { data: users } = useQuery<any[]>({
    queryKey: ['users'],
    queryFn: listUsers,
  })
  const isAdmin = role === 'admin'
  const { data: scores } = useQuery<ApplicationScore[]>({
    queryKey: ['scores', cycle?.id],
    queryFn: () => (cycle ? getApplicationScores(cycle.id) : Promise.resolve([])),
    enabled: !!cycle,
  })
  // Bradley-Terry strength for the application round (both pools).
  const { data: rankings } = useQuery<RankingRow[]>({
    queryKey: ['rankings', cycle?.id],
    queryFn: () => (cycle ? getApplicationRankings(cycle.id) : Promise.resolve([])),
    enabled: !!cycle,
  })
  // Bias-adjusted scores for the review rounds — admin-only, since only admins
  // see the raw/adjusted split in the roster's Score column.
  const { data: adjustedRows } = useQuery<(AdjustedScore & { stage: Stage })[]>({
    queryKey: ['adjusted-scores', cycle?.id],
    queryFn: () =>
      cycle && isAdmin
        ? Promise.all(
            REVIEW_ROUNDS.map((s) =>
              getAdjustedScores(cycle.id, s).then((rows) =>
                rows.map((r) => ({ ...r, stage: s })),
              ),
            ),
          ).then((all) => all.flat())
        : Promise.resolve([]),
    enabled: !!cycle && isAdmin,
  })
  const { data: referrals, refetch: refetchReferrals } = useQuery<Referral[]>({
    queryKey: ['referrals', cycle?.id],
    queryFn: () => (cycle ? listReferrals(cycle.id) : Promise.resolve([])),
    enabled: !!cycle,
  })

  // A `?stage=` param (e.g. from the dashboard's Stage Breakdown cards) preselects
  // the round filter; anything unrecognized falls back to showing all.
  const [searchParams, setSearchParams] = useSearchParams()
  const [query, setQuery] = useState('')
  
  const stageFilter: StageFilter = (() => {
    const param = searchParams.get('stage')
    return param && (COHORT_STAGES as readonly string[]).includes(param)
      ? (param as Stage)
      : 'all'
  })()

  const setStageFilter = (stage: StageFilter) => {
    setSearchParams(prev => {
      if (stage === 'all') {
        prev.delete('stage')
      } else {
        prev.set('stage', stage)
      }
      return prev
    })
  }
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const parentRef = useRef<HTMLDivElement>(null)

  /** id → user, so reviewer avatars resolve without rescanning the roster per cell. */
  const userById = useMemo(() => new Map((users ?? []).map((u) => [u.id, u])), [users])

  /**
   * Every number below comes from Postgres (the `application_scores` view,
   * `application_rankings()`, `application_scores_adjusted()`), not the browser,
   * so a SQL query, an export, and this table can never disagree.
   */
  // (application_id + stage) → mean / complete count.
  const meanByStage = useMemo(() => {
    const map = new Map<string, { mean: number; count: number }>()
    for (const row of scores ?? []) {
      if (row.mean_score !== null && row.complete_reviews > 0) {
        map.set(`${row.application_id}:${row.stage}`, {
          mean: row.mean_score,
          count: row.complete_reviews,
        })
      }
    }
    return map
  }, [scores])
  // application_id → Bradley-Terry strength + rank.
  const btByApp = useMemo(
    () => new Map((rankings ?? []).map((r) => [r.application_id, r])),
    [rankings],
  )
  // (application_id + stage) → bias-adjusted score.
  const adjustedByStage = useMemo(
    () => new Map((adjustedRows ?? []).map((r) => [`${r.application_id}:${r.stage}`, r])),
    [adjustedRows],
  )

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (apps ?? []).filter((app) => {
      // Filtering by round is an admin-only control.
      if (isAdmin && stageFilter !== 'all' && app.stage !== stageFilter) return false
      // Club members only see applicants in the current round of the active cycle.
      if (!isAdmin && cycle && app.stage !== cycle.current_stage) return false
      if (!q) return true
      return (
        app.full_name.toLowerCase().includes(q) ||
        app.email.toLowerCase().includes(q) ||
        app.major.toLowerCase().includes(q)
      )
    })
  }, [apps, query, stageFilter, isAdmin, cycle])

  const totalInScope = useMemo(() => {
    if (isAdmin) return apps?.length ?? 0
    if (!cycle) return 0
    return (apps ?? []).filter((a) => a.stage === cycle.current_stage).length
  }, [apps, isAdmin, cycle])

  /** Precompute referrals grouped by application and current user's referral for O(1) lookup. */
  const referralsByApp = useMemo(() => {
    const map = new Map<string, Referral[]>()
    for (const r of referrals ?? []) {
      const list = map.get(r.application_id) ?? []
      list.push(r)
      map.set(r.application_id, list)
    }
    return map
  }, [referrals])

  const selected = (apps ?? []).find((a) => a.id === selectedId) ?? null

  /**
   * Reviewers are assigned in the interview rounds, so the assignment column is
   * meaningless during the application and coffee-chat rounds — it shows only for
   * candidates at or past the group showcase. Admin-facing; members never see it.
   */
  const showReviewers =
    role === 'admin' && stageFilter !== 'all' && reviewersVisibleFor(stageFilter as Stage)

  /**
   * Referrals belong to the application round: a candidate keeps a referral only
   * while they're in it. The column shows while any visible candidate is still in
   * the application stage, and each cell renders only for those candidates.
   */
  const showReferrals = !isAdmin ? cycle?.current_stage === 'application' : stageFilter === 'application'

  const showScore = !(isAdmin && stageFilter === 'all')

  /**
   * Applicant / Year+Major / Round always render; the rest are conditional. Rows
   * that span the whole table (the empty state, and the virtualizer's spacers)
   * need the real count — a hardcoded span leaves them wider than the header.
   */
  const columnCount =
    3 + [isAdmin, showScore, showReviewers, showReferrals].filter(Boolean).length

  const rowVirtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 61,
    overscan: 5,
  })

  async function handleAdvance(id: string) {
    await advanceStage(id)
    refetch()
  }

  const notScored = <span className="text-xs text-slate-400">Not scored</span>
  const starsWithCount = (mean: number, count: number) => (
    <div>
      <RatingStars value={mean} />
      <div className="mt-0.5 text-[10px] tabular text-slate-400">
        {count} review{count === 1 ? '' : 's'}
      </div>
    </div>
  )

  /**
   * The score is keyed to each candidate's own round for everyone. The
   * application round shows only the Bradley-Terry comparison strength; review and
   * decision rounds show a 1–5 star scale — admins with the raw average +
   * bias-adjusted detail, members the mean.
   */
  function renderScore(app: Application) {
    const stage = app.stage
    if (stage === 'application') {
      const bt = btByApp.get(app.id)
      if (!bt) return notScored
      return (
        <div>
          <div className="text-sm font-semibold tabular text-slate-800">
            {bt.score.toFixed(2)}
          </div>
          <div className="mt-0.5 text-[10px] tabular text-slate-400">BT strength</div>
        </div>
      )
    }
    if (isAdmin && REVIEW_ROUNDS.includes(stage)) {
      const adj = adjustedByStage.get(`${app.id}:${stage}`)
      if (adj && adj.raw_mean !== null) {
        return (
          <div>
            <RatingStars value={adj.raw_mean} />
            <div className="mt-0.5 text-[10px] tabular text-slate-400">
              {adj.adjusted_mean !== null && <>adj {adj.adjusted_mean.toFixed(1)} · </>}
              {adj.n_reviews} review{adj.n_reviews === 1 ? '' : 's'}
            </div>
          </div>
        )
      }
    }
    const m = meanByStage.get(`${app.id}:${stage}`)
    return m ? starsWithCount(m.mean, m.count) : notScored
  }

  return (
    <div className="space-y-6">
      <SectionHeading title="Applicants" />

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-white px-5 py-4">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, email, or major"
              className="w-72 max-w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs outline-none placeholder:text-slate-400 focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800 transition"
            />
            {/* Filtering by round is admin-only; members only see the current cycle round. */}
            {isAdmin && (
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
            )}
          </div>
          <span className="text-xs font-medium text-slate-500 tabular">
            {visible.length} of {totalInScope} applicants
          </span>
        </div>

        {/* The skeleton placeholders are aria-hidden, so without this the table
            reads as simply empty while it loads — the announcement the Spinner
            used to provide through its visible label. */}
        {loading && (
          <p role="status" className="sr-only">
            Loading applicants…
          </p>
        )}

        <div
          className="overflow-x-auto overflow-y-auto max-h-[800px]"
          ref={parentRef}
          aria-busy={loading}
        >
          <div className="hidden md:block">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 z-10 border-b border-slate-100 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-5 py-3.5">Applicant</th>
                  <th className="px-5 py-3.5">Year / Major</th>
                  <th className="px-5 py-3.5">Round</th>
                  {isAdmin && <th className="px-5 py-3.5">Status</th>}
                  {showScore && <th className="px-5 py-3.5">Score</th>}
                  {showReviewers && <th className="px-5 py-3.5">Reviewers</th>}
                  {showReferrals && <th className="px-5 py-3.5">Referrals</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  Array.from({ length: 15 }).map((_, i) => (
                    <tr key={i}>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <Skeleton className="h-8 w-8 rounded-full shrink-0" />
                          <div className="space-y-1.5 flex-1">
                            <Skeleton className="h-4 w-32" />
                            <Skeleton className="h-3 w-24" />
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <Skeleton className="h-4 w-24" />
                      </td>
                      <td className="px-5 py-3.5">
                        <Skeleton className="h-5 w-16 rounded-full" />
                      </td>
                      {isAdmin && (
                        <td className="px-5 py-3.5">
                          <Skeleton className="h-5 w-20 rounded-full" />
                        </td>
                      )}
                      {showScore && (
                        <td className="px-5 py-3.5">
                          <Skeleton className="h-4 w-16" />
                        </td>
                      )}
                      {showReviewers && (
                        <td className="px-5 py-3.5">
                          <div className="flex -space-x-1.5">
                            <Skeleton className="h-6 w-6 rounded-full" />
                            <Skeleton className="h-6 w-6 rounded-full" />
                          </div>
                        </td>
                      )}
                      {showReferrals && (
                        <td className="px-5 py-3.5">
                          <Skeleton className="h-4 w-12" />
                        </td>
                      )}
                    </tr>
                  ))
                ) : visible.length === 0 ? (
                  <tr>
                    <td colSpan={columnCount} className="p-0 border-b-0">
                      <EmptyState
                        title="No applicants match"
                        hint={
                          isAdmin
                            ? 'Try clearing the search or round filter.'
                            : 'Try clearing your search query.'
                        }
                      />
                    </td>
                  </tr>
                ) : (
                  <>

                  {rowVirtualizer.getVirtualItems().length > 0 && (
                    <tr>
                      <td style={{ height: `${rowVirtualizer.getVirtualItems()[0].start}px` }} colSpan={columnCount} />
                    </tr>
                  )}
                  {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                    const app = visible[virtualRow.index]
                    return (
                      <tr
                        key={app.id}
                        data-index={virtualRow.index}
                        ref={rowVirtualizer.measureElement}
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
                        {isAdmin && (
                          <td className="px-5 py-3.5">
                            <StatusBadge status={app.status} />
                          </td>
                        )}
                        {showScore && <td className="px-5 py-3.5">{renderScore(app)}</td>}
                        {showReviewers && (
                          <td className="px-5 py-3.5">
                            {reviewersVisibleFor(app.stage) && (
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
                            )}
                          </td>
                        )}
                        {showReferrals && (
                          <td className="px-5 py-3.5">
                            {app.stage === 'application' && cycle && user && (
                              <ReferralCell
                                app={app}
                                cycleId={cycle.id}
                                currentUserId={user.id}
                                referrals={referrals ?? []}
                                forApp={referralsByApp.get(app.id) ?? []}
                                onChanged={refetchReferrals}
                              />
                            )}
                          </td>
                        )}
                      </tr>
                    )
                  })}
                  {rowVirtualizer.getVirtualItems().length > 0 && (
                    <tr>
                      <td style={{ height: `${rowVirtualizer.getTotalSize() - rowVirtualizer.getVirtualItems()[rowVirtualizer.getVirtualItems().length - 1].end}px` }} colSpan={columnCount} />
                    </tr>
                  )}
                  </>
                )}
                </tbody>
              </table>
            </div>
            <ul className="block md:hidden divide-y divide-slate-100">
              {loading ? (
                Array.from({ length: 8 }).map((_, i) => (
                  <li key={i} className="bg-white px-5 py-4">
                    <div className="flex items-center gap-3">
                      <Skeleton className="h-10 w-10 rounded-full shrink-0" />
                      <div className="min-w-0 flex-1 space-y-2">
                        <Skeleton className="h-4 w-32" />
                        <Skeleton className="h-3 w-40" />
                        <Skeleton className="h-5 w-24 rounded-full" />
                      </div>
                    </div>
                  </li>
                ))
              ) : visible.map((app) => (
                <li
                  key={app.id}
                  onClick={() => setSelectedId(app.id)}
                  className="cursor-pointer bg-white px-5 py-4 transition-colors hover:bg-slate-50"
                >
                  <div className="flex items-center gap-3">
                    <Avatar name={app.full_name} size="md" headshotUrl={app.headshot_url} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold text-slate-900">
                        {app.full_name}
                      </div>
                      <div className="mt-0.5 truncate text-xs text-slate-500">
                        &rsquo;{String(app.grad_year).slice(2)} · {app.major}
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <StagePill stage={app.stage} />
                      </div>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
      </Card>

      {selected && users && (
        <ApplicationDrawer
          application={selected}
          users={users}
          onClose={() => setSelectedId(null)}
          onAdvance={role === 'admin' ? handleAdvance : undefined}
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
