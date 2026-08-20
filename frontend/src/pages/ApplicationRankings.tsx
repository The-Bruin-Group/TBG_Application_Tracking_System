import { useMemo, useState } from 'react'
import {
  generatePairwiseAssignments,
  getPairwiseAssignmentSummary,
  listApplications,
} from '../mock/api'
import type {
  ApplicantPool,
  Application,
  CalibratedRanking,
  PairwiseAssignmentSummary,
} from '../types'
import { APPLICANT_POOL_LABELS } from '../types'
import { getApplicationRankings } from '../api/scoring'
import { useCycle } from '../context/CycleContext'
import { useAsync } from '../components/useAsync'
import {
  Avatar,
  Button,
  Card,
  EmptyState,
  SectionHeading,
  Spinner,
  StatusBadge,
} from '../components/ui'

type PoolFilter = ApplicantPool | 'all'

/**
 * Admin ranking view for the application round.
 *
 * The score is a small Bradley-Terry estimate over submitted pairwise choices.
 * The future backend can replace the implementation without reshaping this screen.
 */
export default function ApplicationRankings() {
  const { cycle } = useCycle()
  const { data: apps, loading: appsLoading } = useAsync<Application[]>(
    listApplications,
    [],
  )
  const {
    data: rankings,
    loading: rankingsLoading,
    refetch: refetchRankings,
  } = useAsync<CalibratedRanking[]>(
    () => (cycle ? getApplicationRankings(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )

  const [poolFilter, setPoolFilter] = useState<PoolFilter>('all')
  const [targetCoverage, setTargetCoverage] = useState(3)
  const [generating, setGenerating] = useState(false)
  const [lastSummary, setLastSummary] = useState<PairwiseAssignmentSummary | null>(null)
  const {
    data: assignmentSummary,
    loading: summaryLoading,
    refetch: refetchSummary,
  } = useAsync<PairwiseAssignmentSummary>(
    () => getPairwiseAssignmentSummary(poolFilter, targetCoverage),
    [poolFilter, targetCoverage],
  )

  const appById = useMemo(
    () => new Map((apps ?? []).map((app) => [app.id, app])),
    [apps],
  )

  const rows = useMemo(() => {
    return (rankings ?? [])
      .filter((ranking) => poolFilter === 'all' || ranking.pool === poolFilter)
      .map((ranking) => ({
        ranking,
        app: appById.get(ranking.application_id) ?? null,
      }))
      .filter((row): row is { ranking: CalibratedRanking; app: Application } =>
        row.app !== null,
      )
  }, [rankings, appById, poolFilter])

  const loading = appsLoading || rankingsLoading

  async function generateAssignments() {
    setGenerating(true)
    const summary = await generatePairwiseAssignments({
      pool: poolFilter,
      target_comparisons_per_applicant: targetCoverage,
    })
    setLastSummary(summary)
    setGenerating(false)
    refetchRankings()
    refetchSummary()
  }

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Application rankings"
        subtitle="Pairwise application results by freshman and sophomore+ pool"
        action={
          <select
            value={poolFilter}
            onChange={(event) => setPoolFilter(event.target.value as PoolFilter)}
            className="rounded-md border border-slate-300 px-2.5 py-1.5 text-sm outline-none focus:border-bruin-500"
          >
            <option value="all">All pools</option>
            <option value="freshman">Freshman</option>
            <option value="sophomore_plus">Sophomore+</option>
          </select>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <Metric label="Ranked applicants" value={rows.length} />
        <Metric
          label="Comparisons submitted"
          value={rows.reduce((sum, row) => sum + row.ranking.comparison_count, 0) / 2}
        />
        <Metric
          label="Needs coverage"
          value={rows.filter((row) => row.ranking.comparison_count < 2).length}
        />
      </div>

      <Card className="px-5 py-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Assignment generator
            </h2>
            <p className="mt-0.5 text-sm text-slate-500">
              Creates same-pool pairs and gives each new comparison to the member with
              the lightest queue.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
              Target
              <input
                type="number"
                min={1}
                max={10}
                value={targetCoverage}
                onChange={(event) => setTargetCoverage(Number(event.target.value))}
                className="w-16 rounded-md border border-slate-300 px-2 py-1.5 text-sm outline-none focus:border-bruin-500"
              />
            </label>
            <Button onClick={generateAssignments} disabled={generating}>
              {generating ? 'Generating…' : 'Generate assignments'}
            </Button>
          </div>
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_2fr]">
          <div className="rounded-lg border border-slate-200 px-4 py-3">
            {summaryLoading || !assignmentSummary ? (
              <Spinner label="Loading assignment coverage" />
            ) : (
              <div className="grid grid-cols-3 gap-3 text-center">
                <MiniStat label="Total" value={assignmentSummary.total} />
                <MiniStat
                  label="Components"
                  value={assignmentSummary.connected_components}
                  warn={assignmentSummary.connected_components > 1}
                />
                <MiniStat
                  label="Low coverage"
                  value={assignmentSummary.low_coverage_applicant_ids.length}
                  warn={assignmentSummary.low_coverage_applicant_ids.length > 0}
                />
              </div>
            )}
            {lastSummary && (
              <p className="mt-3 text-center text-sm font-medium text-success-fg">
                Created {lastSummary.created} new comparison
                {lastSummary.created === 1 ? '' : 's'}.
              </p>
            )}
            {assignmentSummary && assignmentSummary.connected_components > 1 && (
              <p className="mt-3 text-center text-xs leading-relaxed text-warning-fg">
                Pair graph is split. Generate more assignments before relying on rank
                across the whole pool.
              </p>
            )}
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-500">
                <tr>
                  <th className="px-3 py-2">Reviewer</th>
                  <th className="px-3 py-2 text-right">Assigned</th>
                  <th className="px-3 py-2 text-right">Open</th>
                  <th className="px-3 py-2 text-right">Submitted</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(assignmentSummary?.reviewer_load ?? []).map((row) => (
                  <tr key={row.reviewer.id}>
                    <td className="px-3 py-2 font-semibold text-slate-800">
                      {row.reviewer.full_name}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular text-slate-600">
                      {row.assigned}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular text-slate-600">
                      {row.open}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular text-slate-600">
                      {row.submitted}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Card>

      <Card>
        <div className="border-b border-slate-200 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Ranked application pool
          </h2>
          <p className="text-xs text-slate-500">
            Score is a Bradley-Terry strength estimate within each pool.
          </p>
        </div>

        {loading ? (
          <Spinner label="Loading rankings" />
        ) : rows.length === 0 ? (
          <EmptyState
            title="No ranked applicants yet"
            hint="Submitted pairwise comparisons will populate this table."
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
                  <th className="px-4 py-2.5 text-right">Score</th>
                  <th className="px-4 py-2.5 text-right">Record</th>
                  <th className="px-4 py-2.5 text-right">Coverage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map(({ ranking, app }) => (
                  <tr key={ranking.application_id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-full bg-slate-100 px-2 font-mono text-sm font-semibold tabular text-slate-700">
                        {ranking.rank}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={app.full_name} size="sm" />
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
                      {APPLICANT_POOL_LABELS[ranking.pool]}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={app.status} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="font-mono text-sm font-semibold tabular text-slate-900">
                        {(ranking.score * 100).toFixed(1)}
                      </div>
                      <div className="text-[11px] text-slate-400">BT score</div>
                    </td>
                    <td className="px-4 py-3 text-right text-slate-600">
                      {ranking.wins}-{ranking.losses}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <CoverageBadge
                        count={ranking.comparison_count}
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
    </div>
  )
}

function MiniStat({
  label,
  value,
  warn = false,
}: {
  label: string
  value: number
  warn?: boolean
}) {
  return (
    <div>
      <div className={`font-mono text-2xl font-semibold tabular ${warn ? 'text-warning-fg' : 'text-slate-900'}`}>
        {value}
      </div>
      <div className="text-[11px] uppercase tracking-wide text-slate-500">
        {label}
      </div>
    </div>
  )
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <Card className="px-5 py-4">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
        {label}
      </div>
      <div className="mt-1 font-mono text-3xl font-semibold tabular text-slate-900">
        {Number.isInteger(value) ? value : value.toFixed(0)}
      </div>
    </Card>
  )
}

function CoverageBadge({
  count,
  uncertainty,
}: {
  count: number
  uncertainty: number
}) {
  const lowCoverage = count < 2
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${
        lowCoverage
          ? 'border-warning/30 bg-warning-bg text-warning-fg'
          : 'border-success/30 bg-success-bg text-success-fg'
      }`}
      title={`Uncertainty ${uncertainty.toFixed(2)}`}
    >
      <span className="tabular">{count}</span> comparison{count === 1 ? '' : 's'}
    </span>
  )
}
