import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { getPairwiseReviewerProgress, type PairwiseReviewerProgress } from '../api/scoring'
import { useCycle } from '../context/CycleContext'
import { useAsync } from '../components/useAsync'
import { DataTable, PersonCell } from '../components/DataTable'
import { buttonClass, Card, EmptyState, LoadError, Meter, SectionHeading, Spinner, Tag, formatDate } from '../components/ui'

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

  const data = pairwise.data ?? []
  const submitted = data.reduce((sum, r) => sum + r.submitted, 0)
  const assigned = data.reduce((sum, r) => sum + r.assigned, 0)
  const loaded = isResumeRound && !pairwise.loading && !pairwise.error

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Grader Progress"
        subtitle={loaded && assigned > 0 ? `Resume round · ${submitted} of ${assigned} comparisons done` : 'How far each grader is with their comparisons'}
      />

      {loaded && assigned > 0 ? (
        <>
          <Meter value={submitted} total={assigned} label={`${submitted} of ${assigned} comparisons done`} />
          <GraderTable data={data} />
        </>
      ) : (
        <Card>
          {!cycle || (isResumeRound && pairwise.loading) ? (
            <Spinner label="Loading progress" />
          ) : !isResumeRound ? (
            <EmptyState
              title="Grader progress covers the resume round"
              hint="From Coffee Chat on, graders take a group at a time, so there’s no set amount to measure them against. How far each one is shows on the grading screen."
            />
          ) : pairwise.error ? (
            <LoadError title="Couldn't load comparison progress" hint={pairwise.error} onRetry={pairwise.refetch} />
          ) : (
            <EmptyState
              title="No comparisons have been handed out yet"
              cta={
                <Link to="/rankings" className={buttonClass('secondary')}>
                  Go to Pairwise Generator
                </Link>
              }
            />
          )}
        </Card>
      )}
    </div>
  )
}

/** Whoever has the most left comes first. */
function GraderTable({ data }: { data: PairwiseReviewerProgress[] }) {
  const rows = useMemo(
    () => [...data].sort((a, b) => b.open - a.open || a.reviewer.full_name.localeCompare(b.reviewer.full_name)),
    [data],
  )
  return (
    <DataTable
      label="Graders"
      rows={rows}
      rowKey={(row) => row.reviewer.id}
      columns={[
        {
          key: 'grader',
          label: 'Grader',
          cell: ({ reviewer }) => (
            <PersonCell name={reviewer.full_name} detail={reviewer.role === 'admin' ? 'Admin' : 'Club member'} />
          ),
        },
        {
          key: 'progress',
          label: 'Progress',
          cell: ({ reviewer, submitted, assigned }) => (
            <div className="min-w-40">
              <Meter value={submitted} total={assigned} label={`${reviewer.full_name}: ${submitted} of ${assigned}`} />
            </div>
          ),
        },
        {
          key: 'done',
          label: 'Done',
          numeric: true,
          cell: ({ submitted, assigned }) => (
            <>
              <span className="font-semibold text-slate-900">{submitted}</span> of {assigned}
            </>
          ),
        },
        {
          key: 'left',
          label: 'Left',
          numeric: true,
          cell: ({ open, assigned }) => (open > 0 ? open : assigned > 0 ? <Tag tone="good">All done</Tag> : '–'),
        },
        {
          key: 'last',
          label: 'Last comparison',
          cell: ({ last_activity_at }) => (last_activity_at ? formatDate(last_activity_at) : 'Not started'),
        },
      ]}
    />
  )
}
