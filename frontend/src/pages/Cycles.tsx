import { useState } from 'react'
import { advanceCycle, getCycle, getFunnelCounts, setCycleStage } from '../mock/api'
import type { Cycle, Stage } from '../types'
import { STAGE_LABELS, STAGE_ORDER, stageState } from '../types'
import { useAsync } from '../components/useAsync'
import { Card, SectionHeading, Spinner, formatDate } from '../components/ui'

/**
 * Cycle management — admin only.
 *
 * Advancing the round changes what the whole club is grading against, so it is
 * two-step: the button asks for confirmation before it fires. Moving backward is
 * allowed too, since a round opened by mistake otherwise strands everyone.
 */
export default function Cycles() {
  const { data: cycle, loading, refetch } = useAsync<Cycle>(getCycle, [])
  const { data: funnel } = useAsync<Record<Stage, number>>(getFunnelCounts, [])

  const [pending, setPending] = useState<Stage | 'advance' | null>(null)
  const [busy, setBusy] = useState(false)

  if (loading || !cycle) {
    return (
      <Card>
        <Spinner label="Loading cycle" />
      </Card>
    )
  }

  const currentIndex = STAGE_ORDER.indexOf(cycle.current_stage)
  const nextStage = STAGE_ORDER[currentIndex + 1] ?? null

  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    await action()
    setPending(null)
    setBusy(false)
    refetch()
  }

  return (
    <div className="space-y-6">
      <SectionHeading
        title={cycle.name}
        subtitle="The round every grading screen and deliberation runs against"
      />

      <Card className="px-5 py-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Current round
            </div>
            <div className="mt-1 text-2xl font-semibold text-slate-900">
              {STAGE_LABELS[cycle.current_stage]}
            </div>
            <div className="mt-0.5 text-sm text-slate-500">
              {formatDate(cycle.round_started_at)} – {formatDate(cycle.round_ends_at)} ·
              target class of {cycle.target_class_size}
            </div>
          </div>

          {nextStage ? (
            pending === 'advance' ? (
              <div className="flex items-center gap-2">
                <span className="text-sm text-slate-600">
                  Move everyone to {STAGE_LABELS[nextStage]}?
                </span>
                <button
                  onClick={() => run(advanceCycle)}
                  disabled={busy}
                  className="rounded-lg bg-bruin-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-bruin-700 disabled:opacity-60"
                >
                  {busy ? 'Advancing…' : 'Confirm'}
                </button>
                <button
                  onClick={() => setPending(null)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                onClick={() => setPending('advance')}
                className="rounded-lg bg-bruin-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-bruin-700"
              >
                Advance to {STAGE_LABELS[nextStage]} →
              </button>
            )
          ) : (
            <span className="text-sm font-medium text-emerald-600">
              Final round — decisions are the last step.
            </span>
          )}
        </div>
      </Card>

      <Card>
        <div className="border-b border-slate-200 px-5 py-3">
          <h3 className="text-sm font-semibold text-slate-900">Rounds</h3>
          <p className="text-xs text-slate-500">
            Counts are applicants who reached that round, not who is sitting in it now.
          </p>
        </div>
        <ul className="divide-y divide-slate-100">
          {STAGE_ORDER.map((stage) => {
            const state = stageState(stage, cycle.current_stage)
            const isPending = pending === stage

            return (
              <li key={stage} className="flex flex-wrap items-center gap-4 px-5 py-4">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    state === 'active'
                      ? 'bg-bruin-600'
                      : state === 'complete'
                        ? 'bg-emerald-500'
                        : 'bg-slate-300'
                  }`}
                  aria-hidden
                />
                <div className="min-w-40 flex-1">
                  <div className="text-sm font-medium text-slate-900">
                    {STAGE_LABELS[stage]}
                    {state === 'active' && (
                      <span className="ml-2 rounded bg-bruin-100 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-bruin-700">
                        Current
                      </span>
                    )}
                  </div>
                  <div className="text-xs capitalize text-slate-500">{state}</div>
                </div>

                <div className="text-right">
                  <div className="text-lg font-semibold text-slate-900">
                    {funnel ? funnel[stage] : '—'}
                  </div>
                  <div className="text-[11px] uppercase tracking-wide text-slate-500">
                    reached
                  </div>
                </div>

                <div className="w-56 text-right">
                  {state === 'active' ? null : isPending ? (
                    <span className="flex items-center justify-end gap-2">
                      <button
                        onClick={() => run(() => setCycleStage(stage))}
                        disabled={busy}
                        className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60"
                      >
                        {busy ? 'Setting…' : 'Confirm'}
                      </button>
                      <button
                        onClick={() => setPending(null)}
                        className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700"
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      onClick={() => setPending(stage)}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                    >
                      Set as current
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      </Card>

      <Card>
        <div className="border-b border-slate-200 px-5 py-3">
          <h3 className="text-sm font-semibold text-slate-900">Key dates</h3>
        </div>
        <dl className="divide-y divide-slate-100">
          <DateRow label="Applications open" iso={cycle.applications_open_at} />
          <DateRow label="Applications close" iso={cycle.applications_close_at} />
          <DateRow label="Current round started" iso={cycle.round_started_at} />
          <DateRow label="Current round ends" iso={cycle.round_ends_at} />
          <DateRow label="Decisions release" iso={cycle.decisions_release_at} />
        </dl>
      </Card>
    </div>
  )
}

function DateRow({ label, iso }: { label: string; iso: string }) {
  return (
    <div className="flex items-center justify-between px-5 py-3">
      <dt className="text-sm text-slate-600">{label}</dt>
      <dd className="text-sm font-medium text-slate-900">
        {formatDate(iso, { year: 'numeric' })}
      </dd>
    </div>
  )
}
