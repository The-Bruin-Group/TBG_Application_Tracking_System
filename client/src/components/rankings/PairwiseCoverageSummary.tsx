import type { ReactNode } from 'react'
import type { PairwiseAssignmentSummary } from '../../types'
import { Button, Card, Meter } from '../ui'

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`

/** Whether everyone can be ranked yet, and in plain words what is missing if not. */
export function coverageVerdict(summary: PairwiseAssignmentSummary) {
  const total = summary.total_applicants
  const under = summary.low_coverage_applicant_ids.length
  const cutOff = summary.disconnected_applicant_ids.length
  const gaps = summary.disconnected_groups > 0
  if (total > 0 && !gaps && under === 0) {
    return { title: 'Ready to rank', detail: 'Everyone has enough comparisons and is connected to the rest of their pool.' }
  }
  const missing = [
    gaps && `${people(cutOff)} can’t be ranked against the rest of their pool`,
    under > 0 && `${people(under)} ${under === 1 ? 'needs' : 'need'} more comparisons`,
  ].filter(Boolean)
  return {
    title: 'Not ready to rank yet',
    detail: missing.length > 0 ? `${missing.join(', and ')}. Generate more to close the gap.` : 'Nobody is in this round yet.',
  }
}

/** The two things ranking needs, each against its goal. */
export function CoverageMeters({ summary }: { summary: PairwiseAssignmentSummary }) {
  const total = summary.total_applicants
  const covered = Math.max(0, total - summary.low_coverage_applicant_ids.length)
  const connected = total - summary.disconnected_applicant_ids.length
  return (
    <div className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
      <Coverage label="Have enough comparisons" value={covered} total={total}>
        The goal is {summary.target_comparisons_per_applicant} or more each.
      </Coverage>
      <Coverage label="Connected to their pool" value={connected} total={total}>
        Freshmen and older students are ranked separately.
      </Coverage>
    </div>
  )
}

function Coverage({ label, value, total, children }: { label: string; value: number; total: number; children: ReactNode }) {
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium text-slate-900">{label}</span>
        <span className="tabular text-slate-700">
          {value} of {total}
        </span>
      </div>
      <Meter value={value} total={total} label={`${label}: ${value} of ${total}`} />
      <p className="mt-1.5 text-xs text-slate-600">{children}</p>
    </div>
  )
}

/** How far each reviewer is, with a way to hand on what someone won't get to. */
export function ReviewerProgress({
  summary,
  onOffload,
}: {
  summary: PairwiseAssignmentSummary
  onOffload: (reviewerId: string, reviewerName: string) => void
}) {
  return (
    <Card className="px-7 py-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-base font-semibold text-slate-900">Reviewers</h2>
        <span className="text-sm tabular text-slate-700">
          {summary.submitted} of {summary.total} comparisons done
        </span>
      </div>
      {summary.reviewer_load.length === 0 ? (
        <p className="mt-2 text-sm text-slate-600">Nobody has comparisons yet.</p>
      ) : (
        <ul className="mt-1.5 divide-y divide-slate-100 text-sm">
          {summary.reviewer_load.map(({ reviewer, assigned, submitted }) => (
            <li key={reviewer.id} className="flex flex-wrap items-center gap-x-5 gap-y-1.5 py-2.5">
              <span className="w-40 truncate font-medium text-slate-900">{reviewer.full_name}</span>
              <div className="min-w-32 flex-1">
                <Meter value={submitted} total={assigned} label={`${reviewer.full_name}: ${submitted} of ${assigned}`} />
              </div>
              <span className="w-16 text-right tabular text-slate-700">
                {submitted} of {assigned}
              </span>
              <span className="flex w-40 justify-end">
                {assigned > submitted ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onOffload(reviewer.id, reviewer.full_name)}
                    title="Give the comparisons they haven’t done to the other reviewers"
                  >
                    Offload backlog
                  </Button>
                ) : (
                  assigned > 0 && <span className="pr-4 text-success-fg">All done</span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
