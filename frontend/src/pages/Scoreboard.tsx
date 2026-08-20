import { useMemo } from 'react'
import { getReviewerProgress } from '../api/scoring'
import { useCycle } from '../context/CycleContext'
import type { ReviewerProgress } from '../types'
import { useAsync } from '../components/useAsync'
import {
  Avatar,
  Card,
  ProgressBar,
  SectionHeading,
  Spinner,
  formatDate,
} from '../components/ui'

/**
 * The grader scoreboard. Two questions it has to answer at a glance — who is
 * holding up the round, and whose scale is out of step with everyone else's.
 */
export default function Scoreboard() {
  const { cycle } = useCycle()
  const { data, loading, error } = useAsync<ReviewerProgress[]>(
    () => (cycle ? getReviewerProgress(cycle.id) : Promise.resolve([])),
    [cycle?.id],
  )

  const totals = useMemo(() => {
    const rows = data ?? []
    return {
      assigned: rows.reduce((sum, r) => sum + r.assigned, 0),
      complete: rows.reduce((sum, r) => sum + r.complete, 0),
      inProgress: rows.reduce((sum, r) => sum + r.in_progress, 0),
      notStarted: rows.reduce((sum, r) => sum + r.not_started, 0),
    }
  }, [data])

  /** Club-wide mean, the yardstick each reviewer's average is compared against. */
  const clubMean = useMemo(() => {
    const scores = (data ?? [])
      .filter((r) => r.mean_score !== null)
      .map((r) => r.mean_score as number)
    return scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null
  }, [data])

  const sorted = useMemo(() => {
    // Furthest behind first — this screen exists to find the blockers.
    return [...(data ?? [])].sort((a, b) => {
      const aLeft = a.in_progress + a.not_started
      const bLeft = b.in_progress + b.not_started
      if (aLeft !== bLeft) return bLeft - aLeft
      return a.reviewer.full_name.localeCompare(b.reviewer.full_name)
    })
  }, [data])

  const pctComplete = totals.assigned
    ? Math.round((totals.complete / totals.assigned) * 100)
    : 0

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Scoreboard"
        subtitle="Where every grader stands, and how their scale compares to the club's"
      />

      <Card className="px-5 py-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="font-mono text-3xl font-semibold tabular text-slate-900">{pctComplete}%</div>
            <div className="text-sm text-slate-500">
              {totals.complete} of {totals.assigned} assigned reviews submitted
            </div>
          </div>
          <div className="flex gap-5 text-sm">
            <Legend className="bg-success" label="Complete" value={totals.complete} />
            <Legend className="bg-warning" label="Draft" value={totals.inProgress} />
            <Legend className="bg-slate-300" label="Not started" value={totals.notStarted} />
          </div>
        </div>
        <div className="mt-3">
          <ProgressBar
            total={totals.assigned}
            segments={[
              { value: totals.complete, className: 'bg-success', label: 'Complete' },
              { value: totals.inProgress, className: 'bg-warning', label: 'Draft' },
              { value: totals.notStarted, className: 'bg-slate-300', label: 'Not started' },
            ]}
          />
        </div>
      </Card>

      <Card>
        {loading ? (
          <Spinner label="Loading progress" />
        ) : error ? (
          <p className="text-sm text-danger-fg">Could not load grader progress: {error}</p>
        ) : sorted.length === 0 ? (
          <p className="text-sm text-slate-600">
            No reviewers have been assigned work in this round yet.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {sorted.map((row) => (
              <ReviewerRow key={row.reviewer.id} row={row} clubMean={clubMean} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}

function ReviewerRow({
  row,
  clubMean,
}: {
  row: ReviewerProgress
  clubMean: number | null
}) {
  const outstanding = row.in_progress + row.not_started
  const pct = row.assigned ? Math.round((row.complete / row.assigned) * 100) : 0

  /** Flag graders more than half a point off the club mean — calibration signal. */
  const drift =
    row.mean_score !== null && clubMean !== null ? row.mean_score - clubMean : null
  const driftFlag = drift !== null && Math.abs(drift) >= 0.5

  return (
    <li className="grid gap-4 px-5 py-4 lg:grid-cols-[16rem_1fr_10rem]">
      <div className="flex items-center gap-3">
        <Avatar name={row.reviewer.full_name} />
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-slate-800">
            {row.reviewer.full_name}
            {row.reviewer.role === 'admin' && (
              <span className="ml-2 rounded bg-bruin-100 px-1.5 py-0.5 text-[11px] font-medium text-bruin-700">
                Admin
              </span>
            )}
          </div>
          <div className="truncate text-xs text-slate-500">
            {row.last_activity_at
              ? `Last submitted ${formatDate(row.last_activity_at)}`
              : 'No reviews submitted yet'}
          </div>
        </div>
      </div>

      <div className="flex flex-col justify-center gap-1.5">
        <div className="flex items-baseline justify-between text-xs">
          <span className="text-slate-500">
            {row.complete} of {row.assigned} complete
          </span>
          <span
            className={outstanding > 0 ? 'font-medium text-warning-fg' : 'text-success-fg'}
          >
            {outstanding > 0 ? `${outstanding} outstanding` : 'Caught up'}
          </span>
        </div>
        <ProgressBar
          total={row.assigned}
          segments={[
            { value: row.complete, className: 'bg-success', label: 'Complete' },
            { value: row.in_progress, className: 'bg-warning', label: 'Draft' },
            { value: row.not_started, className: 'bg-slate-300', label: 'Not started' },
          ]}
        />
        <div className="text-[11px] text-slate-400">{pct}%</div>
      </div>

      <div className="flex flex-col justify-center text-right">
        <div className="font-mono text-lg font-semibold tabular text-slate-900">
          {row.mean_score === null ? '—' : row.mean_score.toFixed(2)}
        </div>
        <div className="text-[11px] uppercase tracking-wide text-slate-500">
          mean score
        </div>
        {driftFlag && (
          <div
            className={`mt-0.5 text-[11px] font-medium ${
              drift! > 0 ? 'text-bruin-600' : 'text-danger-fg'
            }`}
          >
            {drift! > 0 ? '+' : ''}
            {drift!.toFixed(2)} vs club · {drift! > 0 ? 'lenient' : 'harsh'}
          </div>
        )}
      </div>
    </li>
  )
}

function Legend({
  className,
  label,
  value,
}: {
  className: string
  label: string
  value: number
}) {
  return (
    <span className="flex items-center gap-1.5 text-slate-600">
      <span className={`h-2.5 w-2.5 rounded-sm ${className}`} aria-hidden />
      {label}
      <span className="font-medium text-slate-900">{value}</span>
    </span>
  )
}
