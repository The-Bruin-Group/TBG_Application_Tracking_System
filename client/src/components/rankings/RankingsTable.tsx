import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { Application, GradeCohort } from '../../types'
import { APPLICANT_POOL_LABELS, GRADE_COHORT_LABELS } from '../../types'
import type { ApplicationScore, RankingRow } from '../../api/scoring'
import { Avatar, Card, EmptyState, RatingStars, Spinner, StatusBadge } from '../ui'
import { CoverageBadge } from './PairwiseCoverageSummary'

export function ApplicationRankingsTable({
  applicationRows,
  targetCoverage,
  assignedCounts,
  cohortSelect,
  loading,
}: {
  applicationRows: { ranking: RankingRow; app: Application }[]
  targetCoverage: number
  assignedCounts?: Map<string, number> | null
  cohortSelect: ReactNode
  loading: boolean
}) {
  return (
    <Card>
      <div className="border-b border-slate-200 px-6 py-4 flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Ranked Application Pool
          </h2>
          <p className="text-xs text-slate-500">
            Bradley-Terry continuous strength estimate calculated server-side in Postgres.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {cohortSelect}
          <Link
            to="/deliberation?stage=application"
            className="text-xs font-semibold text-bruin-600 hover:text-bruin-800 underline"
          >
            Open in Deliberation Room &rarr;
          </Link>
        </div>
      </div>

      {loading ? (
        <Spinner label="Loading rankings" />
      ) : applicationRows.length === 0 ? (
        <EmptyState
          title="No ranked candidates yet"
          hint="Submitted pairwise comparisons from the Compare screen will automatically populate this table."
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Rank</th>
                <th className="px-4 py-2.5">Applicant</th>
                <th className="px-4 py-2.5">Cohort</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">BT Score</th>
                <th className="px-4 py-2.5 text-right">W-L</th>
                <th className="px-4 py-2.5 text-right">Coverage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {applicationRows.map(({ ranking, app }, index) => (
                <tr key={ranking.application_id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-slate-100 px-2 tabular text-sm font-semibold text-slate-700">
                      {index + 1}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <Avatar name={app.full_name} size="sm" headshotUrl={app.headshot_url} />
                      <div>
                        <div className="font-semibold text-slate-800">
                          {app.full_name}
                        </div>
                        <div className="text-xs text-slate-500">
                          &rsquo;{String(app.grad_year).slice(2)} · {app.major}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    {GRADE_COHORT_LABELS[app.cohort as GradeCohort]}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge status={app.status} />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="tabular text-sm font-semibold text-slate-900">
                      {(ranking.score * 100).toFixed(1)}
                    </div>
                    <div className="text-[11px] text-slate-400">BT strength</div>
                  </td>
                  <td className="px-4 py-3 text-right tabular text-slate-600">
                    {ranking.wins}-{ranking.losses}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <CoverageBadge
                      assigned={assignedCounts?.get(ranking.application_id) ?? 0}
                      judged={ranking.comparison_count}
                      target={targetCoverage}
                      uncertainty={ranking.uncertainty}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

export function CoffeeChatRankingsTable({
  coffeeChatRows,
  cohortSelect,
  loading,
}: {
  coffeeChatRows: { app: Application; score: ApplicationScore | null; mean: number | null }[]
  cohortSelect: ReactNode
  loading: boolean
}) {
  return (
    <Card>
      <div className="border-b border-slate-200 px-6 py-4 flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Coffee Chat Candidate Consensus
          </h2>
          <p className="text-xs text-slate-500">
            Ranked by overall mean rubric score submitted by club interviewers.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {cohortSelect}
          <Link
            to="/deliberation?stage=coffee_chat"
            className="text-xs font-semibold text-bruin-600 hover:text-bruin-800 underline"
          >
            Open in Deliberation Room &rarr;
          </Link>
        </div>
      </div>

      {loading ? (
        <Spinner label="Loading coffee chat scores" />
      ) : coffeeChatRows.length === 0 ? (
        <EmptyState
          title="No coffee chat candidates yet"
          hint="Advance candidates from Application Review to populate this round."
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Rank</th>
                <th className="px-4 py-2.5">Applicant</th>
                <th className="px-4 py-2.5">Pool</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Consensus Score</th>
                <th className="px-4 py-2.5 text-right">Reviews</th>
                <th className="px-4 py-2.5 text-right">Score Range</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {coffeeChatRows.map(({ app, score, mean }, idx) => (
                <tr key={app.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-slate-100 px-2 tabular text-sm font-semibold text-slate-700">
                      {idx + 1}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <Avatar name={app.full_name} size="sm" headshotUrl={app.headshot_url} />
                      <div>
                        <div className="font-semibold text-slate-800">
                          {app.full_name}
                        </div>
                        <div className="text-xs text-slate-500">
                          &rsquo;{String(app.grad_year).slice(2)} · {app.major}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    {app.pool ? APPLICANT_POOL_LABELS[app.pool] : '—'}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge status={app.status} />
                  </td>
                  <td className="px-4 py-3 text-right">
                    {mean !== null ? (
                      <div>
                        <div className="tabular text-sm font-bold text-emerald-600">
                          {mean.toFixed(2)}
                        </div>
                        <RatingStars value={mean} />
                      </div>
                    ) : (
                      <span className="text-xs text-slate-400">Not scored</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right tabular text-slate-600">
                    {score?.complete_reviews ?? 0}
                  </td>
                  <td className="px-4 py-3 text-right tabular text-xs text-slate-500">
                    {score && score.low_score !== null && score.high_score !== null
                      ? `${score.low_score.toFixed(1)} – ${score.high_score.toFixed(1)}`
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

export function FinalRoundRankingsTable({
  finalRoundRows,
  targetClassSize,
  cohortSelect,
  loading,
}: {
  finalRoundRows: { app: Application; mean: number | null; totalReviews: number }[]
  targetClassSize: number
  cohortSelect: ReactNode
  loading: boolean
}) {
  return (
    <Card>
      <div className="border-b border-slate-200 px-6 py-4 flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Combined Final Round & Showcase Leaderboard
          </h2>
          <p className="text-xs text-slate-500">
            Aggregated average across Group Showcase case interviews and Final Round evaluations.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {cohortSelect}
          <Link
            to="/deliberation?stage=group_showcase"
            className="text-xs font-semibold text-bruin-600 hover:text-bruin-800 underline"
          >
            Open in Deliberation Room &rarr;
          </Link>
        </div>
      </div>

      {loading ? (
        <Spinner label="Loading final round scores" />
      ) : finalRoundRows.length === 0 ? (
        <EmptyState
          title="No finalists in this cohort yet"
          hint="Advance candidates from Coffee Chats to begin Final Round & Group Showcase evaluation."
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Rank</th>
                <th className="px-4 py-2.5">Applicant</th>
                <th className="px-4 py-2.5">Pool</th>
                <th className="px-4 py-2.5">Decision</th>
                <th className="px-4 py-2.5 text-right">Combined Mean</th>
                <th className="px-4 py-2.5 text-right">Total Reviews</th>
                <th className="px-4 py-2.5 text-right">Class Cutoff</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {finalRoundRows.map(({ app, mean, totalReviews }, idx) => {
                const withinTarget = idx < targetClassSize
                return (
                  <tr key={app.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-slate-100 px-2 tabular text-sm font-semibold text-slate-700">
                        {idx + 1}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={app.full_name} size="sm" headshotUrl={app.headshot_url} />
                        <div>
                          <div className="font-semibold text-slate-800">
                            {app.full_name}
                          </div>
                          <div className="text-xs text-slate-500">
                            &rsquo;{String(app.grad_year).slice(2)} · {app.major}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {app.pool ? APPLICANT_POOL_LABELS[app.pool] : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={app.status} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      {mean !== null ? (
                        <div>
                          <div className="tabular text-sm font-bold text-emerald-600">
                            {mean.toFixed(2)}
                          </div>
                          <RatingStars value={mean} />
                        </div>
                      ) : (
                        <span className="text-xs text-slate-400">Not scored</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right tabular text-slate-600">
                      {totalReviews}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {withinTarget ? (
                        <span className="inline-flex items-center rounded-full bg-success-bg px-2.5 py-0.5 text-xs font-semibold text-success-fg">
                          Top {targetClassSize}
                        </span>
                      ) : (
                        <span className="text-xs text-slate-400">Below target</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
