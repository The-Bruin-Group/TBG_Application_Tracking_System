import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { getPairwiseReviewerProgress, type PairwiseReviewerProgress } from '../api/scoring'
import { useCycle } from '../context/CycleContext'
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
 * The grader scoreboard — resume round only. Its question is who is holding up
 * the round: pairwise comparisons assigned versus submitted, per grader.
 *
 * Later rounds used to get a rubric board here (completion plus harsh/lenient
 * calibration), counted from review_assignments. Those rounds don't hand out
 * work that way: graders claim a group at a time (claims pile up as they
 * switch), and the final round gives every grader every candidate with no
 * assignment at all. The board read wrong or blank, so past the resume round
 * the page is off the nav and says so if reached by an old link.
 */
export default function Scoreboard() {
  const { cycle } = useCycle()
  const isResumeRound = cycle?.current_stage === 'application'

  const pairwise = useAsync<PairwiseReviewerProgress[]>(
    () => (cycle && isResumeRound ? getPairwiseReviewerProgress(cycle.id) : Promise.resolve([])),
    [cycle?.id, isResumeRound],
  )

  if (!cycle) {
    return (
      <Card>
        <Spinner label="Loading progress" />
      </Card>
    )
  }

  return (
    <div className="space-y-6">
      <SectionHeading title="Grader Progress" subtitle="How many resumes each grader has completed" />

      {isResumeRound ? (
        <PairwiseBoard
          data={pairwise.data ?? []}
          loading={pairwise.loading}
          error={pairwise.error}
        />
      ) : (
        <Card className="p-6">
          <EmptyState
            title="Grader progress covers the resume round"
            hint="From coffee chat on, graders claim a group at a time, so there is no fixed workload to measure them against. Each grader's progress through their group shows on the grading screen."
          />
        </Card>
      )}
    </div>
  )
}

/* ---------------------------------------------------------------- pairwise -- */

function PairwiseBoard({
  data,
  loading,
  error,
}: {
  data: PairwiseReviewerProgress[]
  loading: boolean
  error: string | null
}) {
  const totals = useMemo(
    () => ({
      assigned: data.reduce((s, r) => s + r.assigned, 0),
      submitted: data.reduce((s, r) => s + r.submitted, 0),
      open: data.reduce((s, r) => s + r.open, 0),
    }),
    [data],
  )

  const sorted = useMemo(
    () =>
      [...data].sort((a, b) => {
        if (a.open !== b.open) return b.open - a.open // furthest behind first
        return a.reviewer.full_name.localeCompare(b.reviewer.full_name)
      }),
    [data],
  )

  const pctSubmitted = totals.assigned
    ? Math.round((totals.submitted / totals.assigned) * 100)
    : 0

  return (
    <>
      <Card className="p-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="font-display text-3xl font-extrabold tabular text-bruin-800">
              {pctSubmitted}%
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              {totals.submitted} of {totals.assigned} assigned comparisons submitted
            </div>
          </div>
          <div className="flex gap-4 text-xs">
            <Legend className="bg-bruin-800" label="Submitted" value={totals.submitted} />
            <Legend className="bg-slate-200" label="Open" value={totals.open} />
          </div>
        </div>
        <div className="mt-3">
          <ProgressBar
            total={totals.assigned}
            segments={[
              { value: totals.submitted, className: 'bg-bruin-800', label: 'Submitted' },
              { value: totals.open, className: 'bg-slate-200', label: 'Open' },
            ]}
          />
        </div>
      </Card>

      <Card>
        {loading ? (
          <Spinner label="Loading comparison progress" />
        ) : error ? (
          <p className="px-5 py-6 text-sm text-danger-fg">
            Could not load comparison progress: {error}
          </p>
        ) : sorted.length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-600">
            No comparisons have been assigned yet. Generate them from{' '}
            <Link to="/rankings" className="font-medium text-bruin-600 underline">
              Pairwise generator
            </Link>
            .
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {sorted.map((row) => (
              <PairwiseRow key={row.reviewer.id} row={row} />
            ))}
          </ul>
        )}
      </Card>
    </>
  )
}

function PairwiseRow({ row }: { row: PairwiseReviewerProgress }) {
  const pct = row.assigned ? Math.round((row.submitted / row.assigned) * 100) : 0

  return (
    <li className="grid gap-4 px-5 py-4 lg:grid-cols-[16rem_1fr]">
      <ReviewerCell
        row={row}
        subtitle={
          row.last_activity_at
            ? `Last comparison ${formatDate(row.last_activity_at)}`
            : 'No comparisons submitted yet'
        }
      />

      <ProgressCell
        done={row.submitted}
        total={row.assigned}
        outstanding={row.open}
        outstandingLabel={row.open > 0 ? `${row.open} open` : 'Caught up'}
        pct={pct}
        segments={[
          { value: row.submitted, className: 'bg-success', label: 'Submitted' },
          { value: row.open, className: 'bg-slate-300', label: 'Open' },
        ]}
        doneWord="submitted"
      />
    </li>
  )
}

/* ----------------------------------------------------------------- shared -- */

function ReviewerCell({
  row,
  subtitle,
}: {
  row: { reviewer: { full_name: string; role: 'admin' | 'member' | 'applicant' } }
  subtitle: string
}) {
  return (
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
        <div className="truncate text-xs text-slate-500">{subtitle}</div>
      </div>
    </div>
  )
}

function ProgressCell({
  done,
  total,
  outstanding,
  outstandingLabel,
  pct,
  segments,
  doneWord,
}: {
  done: number
  total: number
  outstanding: number
  outstandingLabel: string
  pct: number
  segments: { value: number; className: string; label: string }[]
  doneWord: string
}) {
  return (
    <div className="flex flex-col justify-center gap-1.5">
      <div className="flex items-baseline justify-between text-xs">
        <span className="text-slate-500">
          {done} of {total} {doneWord}
        </span>
        <span className={outstanding > 0 ? 'font-medium text-warning-fg' : 'text-success-fg'}>
          {outstandingLabel}
        </span>
      </div>
      <ProgressBar total={total} segments={segments} />
      <div className="text-[11px] text-slate-400">{pct}%</div>
    </div>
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
      <span className="font-medium text-slate-900 tabular">{value}</span>
    </span>
  )
}
