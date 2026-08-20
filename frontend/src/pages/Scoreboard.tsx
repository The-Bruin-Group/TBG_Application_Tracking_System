import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import {
  getPairwiseReviewerProgress,
  getReviewerProgress,
  type PairwiseReviewerProgress,
} from '../api/scoring'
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
 *
 * The resume round is decided by name-blind pairwise comparison, not 1-5
 * scores, so this screen has two modes: a pairwise board (comparisons assigned
 * vs. submitted, no calibration) at the application stage, and the rubric board
 * (completion plus harsh/lenient calibration) at every stage after it.
 */
export default function Scoreboard() {
  const { cycle } = useCycle()
  const isResumeRound = cycle?.current_stage === 'application'

  const rubric = useAsync<ReviewerProgress[]>(
    () => (cycle && !isResumeRound ? getReviewerProgress(cycle.id) : Promise.resolve([])),
    [cycle?.id, isResumeRound],
  )
  const pairwise = useAsync<PairwiseReviewerProgress[]>(
    () => (cycle && isResumeRound ? getPairwiseReviewerProgress(cycle.id) : Promise.resolve([])),
    [cycle?.id, isResumeRound],
  )

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Scoreboard"
        subtitle={
          isResumeRound
            ? 'Where every grader stands on their name-blind comparisons'
            : "Where every grader stands, and how their scale compares to the club's"
        }
      />

      {isResumeRound ? (
        <PairwiseBoard
          data={pairwise.data ?? []}
          loading={pairwise.loading}
          error={pairwise.error}
        />
      ) : (
        <RubricBoard
          data={rubric.data ?? []}
          loading={rubric.loading}
          error={rubric.error}
        />
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ rubric -- */

function RubricBoard({
  data,
  loading,
  error,
}: {
  data: ReviewerProgress[]
  loading: boolean
  error: string | null
}) {
  const totals = useMemo(
    () => ({
      assigned: data.reduce((s, r) => s + r.assigned, 0),
      complete: data.reduce((s, r) => s + r.complete, 0),
      inProgress: data.reduce((s, r) => s + r.in_progress, 0),
      notStarted: data.reduce((s, r) => s + r.not_started, 0),
    }),
    [data],
  )

  /** Club-wide mean, the yardstick each reviewer's average is compared against. */
  const clubMean = useMemo(() => {
    const scores = data.filter((r) => r.mean_score !== null).map((r) => r.mean_score as number)
    return scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null
  }, [data])

  const sorted = useMemo(
    () =>
      [...data].sort((a, b) => {
        // Furthest behind first — this screen exists to find the blockers.
        const aLeft = a.in_progress + a.not_started
        const bLeft = b.in_progress + b.not_started
        if (aLeft !== bLeft) return bLeft - aLeft
        return a.reviewer.full_name.localeCompare(b.reviewer.full_name)
      }),
    [data],
  )

  const pctComplete = totals.assigned
    ? Math.round((totals.complete / totals.assigned) * 100)
    : 0

  return (
    <>
      <Card className="px-5 py-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="font-mono text-3xl font-semibold tabular text-slate-900">
              {pctComplete}%
            </div>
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
          <p className="px-5 py-6 text-sm text-danger-fg">
            Could not load grader progress: {error}
          </p>
        ) : sorted.length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-600">
            No reviewers have been assigned work in this round yet.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {sorted.map((row) => (
              <RubricRow key={row.reviewer.id} row={row} clubMean={clubMean} />
            ))}
          </ul>
        )}
      </Card>
    </>
  )
}

function RubricRow({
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
      <ReviewerCell
        row={row}
        subtitle={
          row.last_activity_at
            ? `Last submitted ${formatDate(row.last_activity_at)}`
            : 'No reviews submitted yet'
        }
      />

      <ProgressCell
        done={row.complete}
        total={row.assigned}
        outstanding={outstanding}
        outstandingLabel={outstanding > 0 ? `${outstanding} outstanding` : 'Caught up'}
        pct={pct}
        segments={[
          { value: row.complete, className: 'bg-success', label: 'Complete' },
          { value: row.in_progress, className: 'bg-warning', label: 'Draft' },
          { value: row.not_started, className: 'bg-slate-300', label: 'Not started' },
        ]}
        doneWord="complete"
      />

      <div className="flex flex-col justify-center text-right">
        <div className="font-mono text-lg font-semibold tabular text-slate-900">
          {row.mean_score === null ? '—' : row.mean_score.toFixed(2)}
        </div>
        <div className="text-[11px] uppercase tracking-wide text-slate-500">mean score</div>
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
      <Card className="border-info/30 bg-info-bg px-5 py-4">
        <p className="text-sm text-info-fg">
          The resume round is decided by name-blind <strong>pairwise comparison</strong>, so
          reviewers pick the stronger of two applications rather than scoring them. Coverage
          and the resulting ranking live on{' '}
          <Link to="/rankings" className="font-semibold underline">
            Application rankings
          </Link>
          .
        </p>
      </Card>

      <Card className="px-5 py-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="font-mono text-3xl font-semibold tabular text-slate-900">
              {pctSubmitted}%
            </div>
            <div className="text-sm text-slate-500">
              {totals.submitted} of {totals.assigned} assigned comparisons submitted
            </div>
          </div>
          <div className="flex gap-5 text-sm">
            <Legend className="bg-success" label="Submitted" value={totals.submitted} />
            <Legend className="bg-slate-300" label="Open" value={totals.open} />
          </div>
        </div>
        <div className="mt-3">
          <ProgressBar
            total={totals.assigned}
            segments={[
              { value: totals.submitted, className: 'bg-success', label: 'Submitted' },
              { value: totals.open, className: 'bg-slate-300', label: 'Open' },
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
              Application rankings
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
