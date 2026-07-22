import { Link } from 'react-router-dom'
import { getAdminOverview } from '../mock/api'
import type { AdminOverview, AttentionItem } from '../types'
import { STAGE_LABELS } from '../types'
import { useAsync } from '../components/useAsync'
import RoundTimeline from '../components/RoundTimeline'
import { Card, Spinner } from '../components/ui'

/**
 * The admin landing screen: is this round finishable, and what is blocking it.
 *
 * Every number here is scoped to the *cycle's* current round rather than to each
 * applicant's own stage — see `getAdminOverview`.
 */
export default function AdminHome() {
  const { data, loading } = useAsync<AdminOverview>(getAdminOverview, [])

  if (loading || !data) {
    return (
      <Card>
        <Spinner label="Loading overview" />
      </Card>
    )
  }

  const { cycle } = data

  return (
    <div className="space-y-8">
      <section>
        <SectionLabel>At a glance</SectionLabel>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="Applicants" value={data.applicants} accent="bruin" />
          <Stat
            label="Reviewed this round"
            value={data.reviewed}
            caption={`of ${data.in_round} live in ${STAGE_LABELS[cycle.current_stage]}`}
            accent="emerald"
          />
          <Stat label="Awaiting review" value={data.awaiting_review} accent="amber" />
          <Stat label="Undecided" value={data.undecided} accent="amber" />
        </div>
      </section>

      <section>
        <SectionLabel>Round timeline</SectionLabel>
        <RoundTimeline
          cycle={cycle}
          action={
            <Link
              to="/cycles"
              className="text-sm font-medium text-bruin-600 hover:underline"
            >
              Manage cycle →
            </Link>
          }
        />
      </section>

      <section>
        <SectionLabel>Grading coverage</SectionLabel>
        <div className="grid gap-4 sm:grid-cols-3">
          <Stat
            label="Active graders"
            value={data.graders_active}
            caption={`of ${data.graders_total} total`}
            accent="emerald"
          />
          <Stat
            label="Reviews submitted"
            value={data.total_reviews}
            caption={
              data.graders_active
                ? `Avg ${(data.total_reviews / data.graders_active).toFixed(1)} per active grader`
                : 'No reviews yet'
            }
            accent="bruin"
          />
          <Stat
            label="Graders behind"
            value={data.graders_behind}
            caption={data.graders_not_started ? `${data.graders_not_started} not started` : 'Everyone has started'}
            accent={data.graders_behind > 0 ? 'amber' : 'emerald'}
          />
        </div>
      </section>

      <section>
        <SectionLabel>Needs attention</SectionLabel>
        <ul className="space-y-2.5">
          {data.attention.map((item) => (
            <AttentionRow key={item.key} item={item} />
          ))}
        </ul>
      </section>
    </div>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
      {children}
    </h2>
  )
}

const ACCENTS = {
  bruin: 'border-l-bruin-600',
  emerald: 'border-l-emerald-500',
  amber: 'border-l-amber-400',
} as const

function Stat({
  label,
  value,
  caption,
  accent,
}: {
  label: string
  value: number
  caption?: string
  accent: keyof typeof ACCENTS
}) {
  return (
    <Card className={`border-l-4 px-5 py-4 ${ACCENTS[accent]}`}>
      <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
        {label}
      </div>
      <div className="mt-1 text-3xl font-semibold text-slate-900">{value}</div>
      {caption && <div className="mt-0.5 text-xs text-slate-500">{caption}</div>}
    </Card>
  )
}

function AttentionRow({ item }: { item: AttentionItem }) {
  const warn = item.tone === 'warn' && item.count > 0
  return (
    <li>
      <Link
        to={item.to}
        className={`flex items-center justify-between gap-4 rounded-xl border border-slate-200 border-l-4 bg-white px-5 py-3.5 shadow-sm transition-colors hover:bg-slate-50 ${
          warn ? 'border-l-amber-400' : 'border-l-emerald-500'
        }`}
      >
        <span>
          <span className="block text-sm font-semibold text-slate-900">{item.title}</span>
          <span className="block text-xs text-slate-500">{item.detail}</span>
        </span>
        <span
          className={`inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-full px-2 text-sm font-semibold ${
            warn ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700'
          }`}
        >
          {item.count}
        </span>
      </Link>
    </li>
  )
}
