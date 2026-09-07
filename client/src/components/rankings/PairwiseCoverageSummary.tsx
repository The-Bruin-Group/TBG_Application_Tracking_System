import type { PairwiseAssignmentSummary } from '../../types'
import { Card, ProgressBar } from '../ui'
import { CheckIcon, ClockIcon } from '../icons'

export function Metric({ label, value }: { label: string; value: number }) {
  return (
    <Card className="px-5 py-4">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
        {label}
      </div>
      <div className="mt-1 tabular text-3xl font-semibold text-slate-900">
        {Number.isInteger(value) ? value : value.toFixed(0)}
      </div>
    </Card>
  )
}

export function CoverageBadge({
  assigned,
  judged,
  target,
  uncertainty,
}: {
  /** Comparisons this candidate is assigned (judged or not) — what they "get". */
  assigned: number
  /** Of those, how many have been submitted/judged so far. */
  judged: number
  /** Coverage goal from the generator input, for the low-coverage threshold. */
  target: number
  uncertainty: number
}) {
  const lowCoverage = assigned < target
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${
        lowCoverage
          ? 'border-warning/30 bg-warning-bg text-warning-fg'
          : 'border-success/30 bg-success-bg text-success-fg'
      }`}
      title={`${judged} of ${assigned} judged · uncertainty ±${uncertainty.toFixed(2)}`}
    >
      <span className="tabular">{assigned}</span> comparison{assigned === 1 ? '' : 's'}
    </span>
  )
}

/**
 * Reads the pairwise coverage summary and says, in plain language, whether the
 * pool can be ranked yet and what to do about it — leading with a verdict, then
 * two progress meters (coverage and connectivity) and per-reviewer progress,
 * rather than raw graph-theory counts.
 */
export function PairwiseCoverageSummary({
  summary,
  lastSummary,
  onOffloadReviewer,
}: {
  summary: PairwiseAssignmentSummary
  lastSummary: PairwiseAssignmentSummary | null
  onOffloadReviewer?: (reviewerId: string, reviewerName: string) => Promise<void> | void
}) {
  const total = summary.total_applicants
  const under = summary.low_coverage_applicant_ids.length
  const covered = Math.max(0, total - under)
  const groups = summary.connected_components
  const target = summary.target_comparisons_per_applicant
  const ready = total > 0 && groups <= 1 && under === 0

  const assigned = summary.total
  const judged = summary.submitted
  const judgedPct = assigned > 0 ? Math.round((judged / assigned) * 100) : 0

  return (
    <div className="space-y-5">
      {/* Verdict — the one-line answer */}
      <div
        className={`rounded-xl border p-4 ${
          ready ? 'border-success/30 bg-success-bg' : 'border-warning/30 bg-warning-bg'
        }`}
      >
        <div
          className={`flex items-center gap-2 text-sm font-semibold ${
            ready ? 'text-success-fg' : 'text-warning-fg'
          }`}
        >
          {ready ? <CheckIcon /> : <ClockIcon />}
          {ready ? 'Ready to rank' : 'Not ready to rank yet'}
        </div>
        <p
          className={`mt-1 text-xs leading-relaxed ${
            ready ? 'text-success-fg' : 'text-warning-fg'
          }`}
        >
          {ready ? (
            'Every candidate has enough comparisons and the whole pool is connected into one ranking.'
          ) : (
            <>
              {groups > 1 && (
                <>
                  The pool is in <strong>{groups} separate groups</strong> that can’t be ranked
                  against each other
                  {under > 0 ? ', and ' : '. '}
                </>
              )}
              {under > 0 && (
                <>
                  <strong>
                    {under} candidate{under === 1 ? '' : 's'}
                  </strong>{' '}
                  still {under === 1 ? 'needs' : 'need'} more comparisons.{' '}
                </>
              )}
              Generate more assignments to close the gap.
            </>
          )}
        </p>
        {lastSummary && lastSummary.moved !== undefined ? (
          <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-success-fg">
            <CheckIcon /> Rebalanced {lastSummary.moved} reviewer assignment
            {lastSummary.moved === 1 ? '' : 's'} just now.
          </p>
        ) : (
          lastSummary && (
            <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-success-fg">
              <CheckIcon /> Created {lastSummary.created} new comparison
              {lastSummary.created === 1 ? '' : 's'} just now.
            </p>
          )
        )}
      </div>

      {/* Two progress meters, each against its goal */}
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <div className="mb-1.5 flex items-baseline justify-between text-xs">
            <span className="font-semibold text-slate-700">Enough comparisons</span>
            <span className="tabular text-slate-500">
              {covered} / {total} candidates
            </span>
          </div>
          <ProgressBar
            total={total}
            segments={[{ value: covered, className: 'bg-bruin-500', label: 'Covered' }]}
          />
          <div className="mt-1 text-[11px] text-slate-400">
            Goal: every candidate at {target}+ comparisons
          </div>
        </div>

        <div>
          <div className="mb-1.5 flex items-baseline justify-between text-xs">
            <span className="font-semibold text-slate-700">Connected into one ranking</span>
            <span className="tabular text-slate-500">
              {groups} group{groups === 1 ? '' : 's'} · goal 1
            </span>
          </div>
          <ProgressBar
            total={total}
            segments={[
              {
                value: summary.largest_component_size,
                className: ready ? 'bg-success' : 'bg-bruin-500',
                label: 'Largest group',
              },
            ]}
          />
          <div className="mt-1 text-[11px] text-slate-400">
            {groups <= 1
              ? 'The whole pool is one connected group.'
              : `Largest group covers ${summary.largest_component_size} of ${total} candidates`}
          </div>
        </div>
      </div>

      {/* Reviewing progress */}
      <div>
        <div className="mb-2 flex items-baseline justify-between">
          <span className="text-xs font-semibold text-slate-700">Reviewing progress</span>
          <span className="tabular text-xs text-slate-500">
            {judged} of {assigned} comparisons judged ({judgedPct}%)
          </span>
        </div>
        {summary.reviewer_load.length === 0 ? (
          <p className="rounded-lg border border-slate-200 px-3 py-4 text-center text-sm text-slate-400">
            No active reviewers found.
          </p>
        ) : (
          <div className="space-y-2.5 rounded-lg border border-slate-200 p-3">
            {summary.reviewer_load.map((row) => (
              <div key={row.reviewer.id} className="flex items-center gap-3">
                <span className="w-32 shrink-0 truncate text-sm font-medium text-slate-800">
                  {row.reviewer.full_name}
                </span>
                <div className="flex-1">
                  <ProgressBar
                    total={row.assigned}
                    segments={[{ value: row.submitted, className: 'bg-success', label: 'Judged' }]}
                  />
                </div>
                <span className="w-24 shrink-0 text-right tabular text-xs text-slate-500">
                  {row.submitted} / {row.assigned} done
                </span>
                {onOffloadReviewer && row.assigned > row.submitted && (
                  <button
                    type="button"
                    onClick={() => onOffloadReviewer(row.reviewer.id, row.reviewer.full_name)}
                    className="shrink-0 rounded-md border border-warning/30 bg-warning-bg px-2 py-1 text-[11px] font-semibold text-warning-fg hover:bg-warning/20 transition shadow-2xs cursor-pointer"
                    title="Reassign unsubmitted comparisons to other active reviewers"
                  >
                    Offload backlog
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
