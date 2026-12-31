import type { ReactNode } from 'react'
import { GRADE_COHORT_LABELS, type Application, type Stage } from '../../types'
import type { ApplicationScore, RankingRow } from '../../api/scoring'
import { DataTable, PersonCell, type TableColumn } from '../DataTable'
import Outcome from '../Outcome'
import { Card, EmptyState, Spinner, Tag } from '../ui'

interface RankedRow {
  app: Application
  /** Null for someone nobody has scored, who has no rank either. */
  mean?: number | null
}

const strong = (text: ReactNode) => <span className="font-semibold text-slate-900">{text}</span>
const score = (value: number | null) => (value === null ? 'Not scored' : strong(value.toFixed(2)))

/** One round's people in order. The rounds differ only in the numbers between Year and Decision. */
function RankingsTable<Row extends RankedRow>({
  stage,
  rows,
  numbers,
  loading,
  empty,
}: {
  stage: Stage
  rows: Row[]
  numbers: TableColumn<Row>[]
  loading: boolean
  empty: { title: string; hint: string }
}) {
  if (loading || rows.length === 0) {
    return <Card>{loading ? <Spinner label="Loading rankings" /> : <EmptyState {...empty} />}</Card>
  }
  return (
    <DataTable
      label="Rankings"
      rows={rows}
      rowKey={(row) => row.app.id}
      columns={[
        {
          key: 'applicant',
          label: 'Applicant',
          cell: ({ app }) => (
            <PersonCell name={app.full_name} detail={`${app.major} · ${app.grad_year}`} photo={app.headshot_thumb_url} />
          ),
        },
        { key: 'rank', label: 'Rank', numeric: true, cell: ({ mean }, i) => (mean === null ? '–' : strong(i + 1)) },
        { key: 'year', label: 'Year', cell: ({ app }) => (app.cohort ? GRADE_COHORT_LABELS[app.cohort] : '–') },
        ...numbers,
        { key: 'decision', label: 'Decision', cell: ({ app }) => <Outcome app={app} tab={stage} /> },
      ]}
    />
  )
}

export function ApplicationRankingsTable({
  rows,
  targetCoverage,
  assignedCounts,
  loading,
}: {
  rows: { ranking: RankingRow; app: Application }[]
  /** Comparisons everyone should have; fewer is marked. */
  targetCoverage: number
  assignedCounts?: Map<string, number> | null
  loading: boolean
}) {
  return (
    <RankingsTable
      stage="application"
      rows={rows}
      loading={loading}
      empty={{ title: 'No one is ranked yet', hint: 'People appear here as comparisons are submitted.' }}
      numbers={[
        {
          key: 'strength',
          label: 'Strength',
          numeric: true,
          hint: 'Worked out from who they won and lost against',
          cell: ({ ranking }) => <span title={`Uncertainty ±${ranking.uncertainty.toFixed(2)}`}>{strong((ranking.score * 100).toFixed(1))}</span>,
        },
        {
          key: 'won',
          label: 'Won',
          numeric: true,
          cell: ({ ranking }) => `${ranking.wins} of ${ranking.wins + ranking.losses}`,
        },
        {
          key: 'comparisons',
          label: 'Comparisons',
          numeric: true,
          hint: 'How many they were given, done or not',
          cell: ({ ranking }) => {
            if (!assignedCounts) return '–'
            const assigned = assignedCounts.get(ranking.application_id) ?? 0
            return (
              <span title={`${ranking.comparison_count} of ${assigned} done`}>
                {assigned < targetCoverage ? <Tag tone="warn">{assigned}, needs more</Tag> : assigned}
              </span>
            )
          },
        },
      ]}
    />
  )
}

export function CoffeeChatRankingsTable({
  rows,
  loading,
}: {
  rows: {
    app: Application
    score: ApplicationScore | null
    mean: number | null
    /** Mean with reviewer leniency removed; null until the round has reviews. */
    adjusted: number | null
  }[]
  loading: boolean
}) {
  return (
    <RankingsTable
      stage="coffee_chat"
      rows={rows}
      loading={loading}
      empty={{ title: 'No one is in this round yet', hint: 'People appear here once they advance from the application round.' }}
      numbers={[
        { key: 'average', label: 'Average', numeric: true, cell: ({ mean }) => score(mean) },
        {
          key: 'adjusted',
          label: 'Adjusted',
          numeric: true,
          hint: 'The average with each scorer’s strictness taken out',
          cell: ({ adjusted }) => adjusted?.toFixed(2) ?? '–',
        },
        { key: 'reviews', label: 'Reviews', numeric: true, cell: (row) => row.score?.complete_reviews ?? 0 },
      ]}
    />
  )
}

export function FinalRoundRankingsTable({
  rows,
  loading,
}: {
  rows: { app: Application; mean: number | null; totalReviews: number }[]
  loading: boolean
}) {
  return (
    <RankingsTable
      stage="group_showcase"
      rows={rows}
      loading={loading}
      empty={{ title: 'No one is in this round yet', hint: 'People appear here once they advance from Coffee Chat.' }}
      numbers={[
        { key: 'average', label: 'Average', numeric: true, cell: ({ mean }) => score(mean) },
        { key: 'reviews', label: 'Reviews', numeric: true, cell: ({ totalReviews }) => totalReviews },
      ]}
    />
  )
}
