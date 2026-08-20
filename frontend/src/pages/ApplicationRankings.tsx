import { useMemo, useState } from 'react'
import {
  generatePairwiseAssignments,
  getPairwiseSummary,
} from '../api/pairwise'
import { listApplications } from '../api/applications'
import { getApplicationRankings, type RankingRow } from '../api/scoring'
import { useCycle } from '../context/CycleContext'
import type {
  ApplicantPool,
  Application,
  PairwiseAssignmentSummary,
} from '../types'
import { APPLICANT_POOL_LABELS } from '../types'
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
 * Admin ranking view for the application (resume) round.
 *
 * Displays Bradley-Terry algorithm strength scores computed server-side in Postgres,
 * alongside graph connectivity metrics and a balanced assignment generator.
 */
export default function ApplicationRankings() {
  const { cycle } = useCycle()

  const { data: apps, loading: appsLoading } = useAsync<Application[]>(
    () => (cycle ? listApplications(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )

  const {
    data: rankings,
    loading: rankingsLoading,
    refetch: refetchRankings,
  } = useAsync<RankingRow[]>(
    () => (cycle ? getApplicationRankings(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )

  const [poolFilter, setPoolFilter] = useState<PoolFilter>('all')
  const [targetCoverage, setTargetCoverage] = useState(3)
  const [generating, setGenerating] = useState(false)
  const [lastSummary, setLastSummary] = useState<PairwiseAssignmentSummary | null>(null)
  const [genError, setGenError] = useState<string | null>(null)

  const {
    data: assignmentSummary,
    loading: summaryLoading,
    refetch: refetchSummary,
  } = useAsync<PairwiseAssignmentSummary>(
    () => (cycle ? getPairwiseSummary(cycle.id, poolFilter, targetCoverage) : Promise.resolve(null as any)),
    [cycle?.id, poolFilter, targetCoverage],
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
      .filter((row): row is { ranking: RankingRow; app: Application } =>
        row.app !== null,
      )
  }, [rankings, appById, poolFilter])

  const loading = appsLoading || rankingsLoading

  async function handleGenerateAssignments() {
    if (!cycle) return
    setGenerating(true)
    setGenError(null)
    try {
      const summary = await generatePairwiseAssignments({
        cycleId: cycle.id,
        pool: poolFilter,
        targetComparisonsPerApplicant: targetCoverage,
      })
      setLastSummary(summary)
      refetchRankings()
      refetchSummary()
    } catch (err) {
      setGenError(err instanceof Error ? err.message : 'Failed to generate assignments.')
    } finally {
      setGenerating(false)
    }
  }

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Application rankings"
        subtitle={
          cycle
            ? `Pairwise application results by pool (${cycle.name}).`
            : 'Pairwise application results.'
        }
        action={
          <select
            value={poolFilter}
            onChange={(event) => setPoolFilter(event.target.value as PoolFilter)}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-bruin-500"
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

      {/* Assignment Generator Panel */}
      <Card className="px-6 py-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Pairwise Assignment Generator
            </h2>
            <p className="mt-0.5 text-sm text-slate-500">
              Creates balanced candidate pairs within each pool and assigns them to active members.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
              <span>Target coverage:</span>
              <input
                type="number"
                min={1}
                max={10}
                value={targetCoverage}
                onChange={(event) => setTargetCoverage(Math.max(1, Number(event.target.value)))}
                className="w-16 rounded-md border border-slate-300 px-2 py-1.5 text-sm outline-none focus:border-bruin-500"
              />
            </label>
            <Button onClick={handleGenerateAssignments} disabled={generating || !cycle}>
              {generating ? 'Generating…' : 'Generate assignments'}
            </Button>
          </div>
        </div>

        {genError && (
          <div className="mt-4 rounded-lg border border-danger/30 bg-danger-bg p-3 text-sm text-danger-fg">
            {genError}
          </div>
        )}

        <div className="mt-5 grid gap-5 lg:grid-cols-[1fr_2fr]">
          <div className="flex flex-col justify-center rounded-lg border border-slate-200 p-4">
            {summaryLoading || !assignmentSummary ? (
              <Spinner label="Loading graph coverage" />
            ) : (
              <div className="grid grid-cols-3 gap-3 text-center">
                <MiniStat label="Total pairs" value={assignmentSummary.total} />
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
                ✓ Created {lastSummary.created} new comparison
                {lastSummary.created === 1 ? '' : 's'}.
              </p>
            )}
            {assignmentSummary && assignmentSummary.connected_components > 1 && (
              <p className="mt-3 text-center text-xs leading-relaxed text-warning-fg">
                Pair graph is fragmented ({assignmentSummary.connected_components} separate components). Generate more assignments to unify rankings across the pool.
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
                {(!assignmentSummary?.reviewer_load || assignmentSummary.reviewer_load.length === 0) ? (
                  <tr>
                    <td colSpan={4} className="px-3 py-4 text-center text-sm text-slate-400">
                      No active reviewers found.
                    </td>
                  </tr>
                ) : (
                  assignmentSummary.reviewer_load.map((row) => (
                    <tr key={row.reviewer.id}>
                      <td className="px-3 py-2 font-medium text-slate-800">
                        {row.reviewer.full_name}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular text-slate-600">
                        {row.assigned}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular text-slate-600">
                        {row.open}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular text-emerald-600">
                        {row.submitted}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </Card>

      {/* Rankings Table */}
      <Card>
        <div className="border-b border-slate-200 px-6 py-4">
          <h2 className="text-sm font-semibold text-slate-900">
            Ranked Candidate Pool
          </h2>
          <p className="text-xs text-slate-500">
            Bradley-Terry continuous strength estimate calculated server-side in Postgres.
          </p>
        </div>

        {loading ? (
          <Spinner label="Loading rankings" />
        ) : rows.length === 0 ? (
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
                  <th className="px-4 py-2.5">Pool</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">BT Score</th>
                  <th className="px-4 py-2.5 text-right">W-L</th>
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
                      {APPLICANT_POOL_LABELS[ranking.pool as ApplicantPool]}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={app.status} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="font-mono text-sm font-semibold tabular text-slate-900">
                        {(ranking.score * 100).toFixed(1)}
                      </div>
                      <div className="text-[11px] text-slate-400">BT strength</div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular text-slate-600">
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
      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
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
      title={`Uncertainty: ±${uncertainty.toFixed(2)}`}
    >
      <span className="tabular">{count}</span> comparison{count === 1 ? '' : 's'}
    </span>
  )
}
