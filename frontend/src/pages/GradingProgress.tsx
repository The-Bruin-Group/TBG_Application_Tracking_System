import { useMemo } from 'react'
import { getPairwiseAssignmentSummary } from '../mock/api'
import type { PairwiseAssignmentReviewerLoad, PairwiseAssignmentSummary } from '../types'
import { useAsync } from '../components/useAsync'
import {
  Avatar,
  Card,
  EmptyState,
  ProgressBar,
  SectionHeading,
  Spinner,
  formatDate,
} from '../components/ui'

/**
 * Club Grading Progress. The application round is graded through name-blind
 * pairwise comparisons, so a grader's progress is simply how many of their
 * assigned comparisons they have submitted — no absolute scores, and nothing
 * to calibrate against a club mean.
 */
export default function GradingProgress() {
  const { data, loading } = useAsync<PairwiseAssignmentSummary>(
    () => getPairwiseAssignmentSummary('all'),
    [],
  )

  const rows = useMemo(() => data?.reviewer_load ?? [], [data])

  const totals = useMemo(() => {
    return rows.reduce(
      (acc, r) => ({
        assigned: acc.assigned + r.assigned,
        submitted: acc.submitted + r.submitted,
        open: acc.open + r.open,
      }),
      { assigned: 0, submitted: 0, open: 0 },
    )
  }, [rows])

  const sorted = useMemo(() => {
    // Most outstanding first — this screen exists to find who is holding up the round.
    return [...rows].sort((a, b) => {
      if (a.open !== b.open) return b.open - a.open
      return a.reviewer.full_name.localeCompare(b.reviewer.full_name)
    })
  }, [rows])

  const pctComplete = totals.assigned
    ? Math.round((totals.submitted / totals.assigned) * 100)
    : 0

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Club Grading Progress"
        subtitle="Where every grader stands on their assigned resume comparisons"
      />

      <Card className="px-5 py-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-3xl font-semibold text-slate-900">{pctComplete}%</div>
            <div className="text-sm text-slate-500">
              {totals.submitted} of {totals.assigned} assigned comparisons submitted
            </div>
          </div>
          <div className="flex gap-5 text-sm">
            <Legend className="bg-emerald-500" label="Submitted" value={totals.submitted} />
            <Legend className="bg-slate-300" label="Open" value={totals.open} />
          </div>
        </div>
        <div className="mt-3">
          <ProgressBar
            total={totals.assigned}
            segments={[
              { value: totals.submitted, className: 'bg-emerald-500', label: 'Submitted' },
              { value: totals.open, className: 'bg-slate-300', label: 'Open' },
            ]}
          />
        </div>
      </Card>

      <Card>
        {loading ? (
          <Spinner label="Loading progress" />
        ) : sorted.length === 0 || totals.assigned === 0 ? (
          <EmptyState
            title="No comparisons assigned yet"
            hint="Generate pairwise assignments from Application Rankings to start tracking grader progress."
          />
        ) : (
          <ul className="divide-y divide-slate-100">
            {sorted.map((row) => (
              <ReviewerRow key={row.reviewer.id} row={row} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}

function ReviewerRow({ row }: { row: PairwiseAssignmentReviewerLoad }) {
  const pct = row.assigned ? Math.round((row.submitted / row.assigned) * 100) : 0
  const caughtUp = row.open === 0 && row.assigned > 0

  return (
    <li className="grid gap-4 px-5 py-4 lg:grid-cols-[16rem_1fr_8rem]">
      <div className="flex items-center gap-3">
        <Avatar name={row.reviewer.full_name} />
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-slate-900">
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
              : 'No comparisons submitted yet'}
          </div>
        </div>
      </div>

      <div className="flex flex-col justify-center gap-1.5">
        <div className="flex items-baseline justify-between text-xs">
          <span className="text-slate-500">
            {row.submitted} of {row.assigned} submitted
          </span>
          <span className={caughtUp ? 'text-emerald-600' : 'font-medium text-amber-600'}>
            {caughtUp ? 'Caught up' : `${row.open} open`}
          </span>
        </div>
        <ProgressBar
          total={row.assigned}
          segments={[
            { value: row.submitted, className: 'bg-emerald-500', label: 'Submitted' },
            { value: row.open, className: 'bg-slate-300', label: 'Open' },
          ]}
        />
        <div className="text-[11px] text-slate-400">{pct}%</div>
      </div>

      <div className="flex flex-col justify-center text-right">
        <div className="text-lg font-semibold text-slate-900">{row.assigned}</div>
        <div className="text-[11px] uppercase tracking-wide text-slate-500">assigned</div>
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
