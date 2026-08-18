import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { Season, Stage } from '../types'
import { SEASON_LABELS, STAGE_LABELS, STAGE_ORDER, stageState } from '../types'
import { useCycle, type NewCycleInput } from '../context/CycleContext'
import { Card, SectionHeading, Spinner, formatDate } from '../components/ui'

/**
 * Cycle management — admin only.
 *
 * Two distinct actions that are easy to confuse, so the screen keeps them apart:
 * *selecting* a cycle changes what you are looking at and affects nobody else,
 * while *making it live* changes what the whole club is working on. Only the
 * second one is behind a confirmation.
 *
 * Advancing the round is also two-step, and moving backward is allowed — a round
 * opened by mistake otherwise strands everyone in it.
 */
export default function Cycles() {
  const {
    cycle,
    activeCycle,
    cycles,
    loading,
    error,
    selectCycle,
    activateCycle,
    setStage,
    advance,
  } = useCycle()

  const [pending, setPending] = useState<Stage | 'advance' | 'activate' | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  if (loading) {
    return (
      <Card>
        <Spinner label="Loading cycles" />
      </Card>
    )
  }

  async function run(action: () => Promise<{ error: string | null }>) {
    setBusy(true)
    setActionError(null)
    const { error } = await action()
    if (error) setActionError(error)
    setPending(null)
    setBusy(false)
  }

  const currentIndex = cycle ? STAGE_ORDER.indexOf(cycle.current_stage) : -1
  const nextStage = currentIndex >= 0 ? (STAGE_ORDER[currentIndex + 1] ?? null) : null
  const viewingLive = cycle?.id === activeCycle?.id

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Recruitment cycles"
        subtitle="Start a cycle, choose which one you are working in, and move it through the rounds."
      />

      {error && (
        <Card className="border-red-200 bg-red-50">
          <p className="text-sm text-red-800">{error}</p>
        </Card>
      )}
      {actionError && (
        <Card className="border-red-200 bg-red-50">
          <p className="text-sm text-red-800">{actionError}</p>
        </Card>
      )}

      {/* ---- all cycles ------------------------------------------------- */}
      <Card className="px-0 py-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">All cycles</h3>
            <p className="text-sm text-slate-500">
              {cycles.length === 0
                ? 'None yet — start one below.'
                : `${cycles.length} on record. Selecting one changes only your view.`}
            </p>
          </div>
          <button
            onClick={() => setCreating((v) => !v)}
            className="rounded-lg bg-bruin-600 px-3 py-2 text-sm font-semibold text-white hover:bg-bruin-700"
          >
            {creating ? 'Cancel' : 'Start a cycle'}
          </button>
        </div>

        {creating && <NewCycleForm onDone={() => setCreating(false)} />}

        {cycles.length > 0 && (
          <ul className="divide-y divide-slate-100">
            {cycles.map((c) => {
              const selected = c.id === cycle?.id
              return (
                <li
                  key={c.id}
                  className={`flex flex-wrap items-center gap-3 px-5 py-3 ${
                    selected ? 'bg-bruin-50/60' : ''
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-slate-900">{c.name}</span>
                      {c.is_active && (
                        <span className="rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-green-800">
                          Live
                        </span>
                      )}
                      {selected && !c.is_active && (
                        <span className="rounded-full bg-bruin-100 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-bruin-700">
                          Viewing
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-sm text-slate-500">
                      {SEASON_LABELS[c.season]} {c.year} · {STAGE_LABELS[c.current_stage]} ·
                      class of {c.target_class_size}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {!selected && (
                      <button
                        onClick={() => selectCycle(c.id)}
                        className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-white"
                      >
                        View
                      </button>
                    )}
                    {!c.is_active &&
                      (pending === 'activate' && selected ? (
                        <>
                          <button
                            onClick={() => run(() => activateCycle(c.id))}
                            disabled={busy}
                            className="rounded-lg bg-green-700 px-2.5 py-1.5 text-sm font-semibold text-white disabled:opacity-60"
                          >
                            {busy ? 'Working…' : 'Confirm'}
                          </button>
                          <button
                            onClick={() => setPending(null)}
                            className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm text-slate-600"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={() => {
                            selectCycle(c.id)
                            setPending('activate')
                          }}
                          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-white"
                        >
                          Make live
                        </button>
                      ))}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </Card>

      {cycles.length === 0 && !creating && (
        <Card>
          <p className="text-sm text-slate-600">
            Start a cycle to begin. Creating one also sets up its written prompts, which the
            spreadsheet import and the grading screens both read.
          </p>
        </Card>
      )}

      {/* ---- the selected cycle ----------------------------------------- */}
      {cycle && (
        <>
          <Card className="px-5 py-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  {viewingLive ? 'Current round' : 'Round (not the live cycle)'}
                </div>
                <div className="mt-1 text-2xl font-semibold text-slate-900">
                  {STAGE_LABELS[cycle.current_stage]}
                </div>
                <div className="mt-0.5 text-sm text-slate-500">
                  {cycle.round_started_at && cycle.round_ends_at && (
                    <>
                      {formatDate(cycle.round_started_at)} – {formatDate(cycle.round_ends_at)} ·{' '}
                    </>
                  )}
                  target class of {cycle.target_class_size}
                </div>
              </div>

              {nextStage &&
                (pending === 'advance' ? (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => run(advance)}
                      disabled={busy}
                      className="rounded-lg bg-bruin-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60"
                    >
                      {busy ? 'Working…' : `Move to ${STAGE_LABELS[nextStage]}`}
                    </button>
                    <button
                      onClick={() => setPending(null)}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-600"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setPending('advance')}
                    className="rounded-lg bg-bruin-600 px-3 py-2 text-sm font-semibold text-white hover:bg-bruin-700"
                  >
                    Advance round
                  </button>
                ))}
            </div>

            {cycle.current_stage === 'application' && (
              <p className="mt-4 rounded-lg bg-gold-100 px-3 py-2 text-sm text-slate-700">
                This cycle is at the resume round, so reviewers cannot see applicant names.{' '}
                <Link to="/import" className="font-medium text-bruin-700 underline">
                  Import the applicant roster
                </Link>{' '}
                to get started.
              </p>
            )}
          </Card>

          <Card className="px-0 py-0">
            <div className="border-b border-slate-200 px-5 py-4">
              <h3 className="text-base font-semibold text-slate-900">Rounds</h3>
              <p className="text-sm text-slate-500">
                Jumping to a round is allowed in both directions.
              </p>
            </div>
            <ul className="divide-y divide-slate-100">
              {STAGE_ORDER.map((stage) => {
                const state = stageState(stage, cycle.current_stage)
                return (
                  <li key={stage} className="flex items-center gap-3 px-5 py-3">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        state === 'complete'
                          ? 'bg-green-500'
                          : state === 'active'
                            ? 'bg-bruin-600'
                            : 'bg-slate-300'
                      }`}
                    />
                    <span
                      className={`flex-1 text-sm ${
                        state === 'active' ? 'font-semibold text-slate-900' : 'text-slate-600'
                      }`}
                    >
                      {STAGE_LABELS[stage]}
                    </span>

                    {state !== 'active' &&
                      (pending === stage ? (
                        <span className="flex items-center gap-2">
                          <button
                            onClick={() => run(() => setStage(stage))}
                            disabled={busy}
                            className="rounded-lg bg-bruin-600 px-2.5 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                          >
                            {busy ? 'Working…' : 'Confirm'}
                          </button>
                          <button
                            onClick={() => setPending(null)}
                            className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-600"
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button
                          onClick={() => setPending(stage)}
                          className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                        >
                          Jump here
                        </button>
                      ))}
                  </li>
                )
              })}
            </ul>
          </Card>
        </>
      )}
    </div>
  )
}

/** Everything a cycle needs to exist. Prompts are copied from the last cycle. */
function NewCycleForm({ onDone }: { onDone: () => void }) {
  const { createCycle, cycles } = useCycle()
  const thisYear = new Date().getFullYear()

  const [form, setForm] = useState<NewCycleInput>({
    name: '',
    season: 'fall',
    year: thisYear,
    applications_open_at: '',
    applications_close_at: '',
    decisions_release_at: null,
    target_class_size: 12,
    activate: cycles.length === 0,
  })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const field =
    'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500 focus:ring-1 focus:ring-bruin-500'

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError(null)

    const { error } = await createCycle({
      ...form,
      name: form.name.trim() || `${SEASON_LABELS[form.season]} ${form.year} Recruitment`,
      applications_open_at: new Date(form.applications_open_at).toISOString(),
      applications_close_at: new Date(form.applications_close_at).toISOString(),
      decisions_release_at: form.decisions_release_at
        ? new Date(form.decisions_release_at).toISOString()
        : null,
    })

    setBusy(false)
    if (error) setError(error)
    else onDone()
  }

  return (
    <form onSubmit={submit} className="border-b border-slate-200 bg-slate-50/60 px-5 py-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 sm:col-span-2">
          <span className="text-xs font-medium text-slate-600">Name</span>
          <input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder={`${SEASON_LABELS[form.season]} ${form.year} Recruitment`}
            className={field}
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">Term</span>
          <select
            value={form.season}
            onChange={(e) => setForm({ ...form, season: e.target.value as Season })}
            className={field}
          >
            {(Object.keys(SEASON_LABELS) as Season[]).map((s) => (
              <option key={s} value={s}>
                {SEASON_LABELS[s]}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">Year</span>
          <input
            required
            type="number"
            min={2000}
            max={2100}
            value={form.year}
            onChange={(e) => setForm({ ...form, year: Number(e.target.value) })}
            className={field}
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">Applications open</span>
          <input
            required
            type="datetime-local"
            value={form.applications_open_at}
            onChange={(e) => setForm({ ...form, applications_open_at: e.target.value })}
            className={field}
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">Applications close</span>
          <input
            required
            type="datetime-local"
            value={form.applications_close_at}
            onChange={(e) => setForm({ ...form, applications_close_at: e.target.value })}
            className={field}
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">
            Decisions released <span className="text-slate-400">(optional)</span>
          </span>
          <input
            type="datetime-local"
            value={form.decisions_release_at ?? ''}
            onChange={(e) =>
              setForm({ ...form, decisions_release_at: e.target.value || null })
            }
            className={field}
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600">Target class size</span>
          <input
            required
            type="number"
            min={1}
            value={form.target_class_size}
            onChange={(e) => setForm({ ...form, target_class_size: Number(e.target.value) })}
            className={field}
          />
        </label>
      </div>

      <label className="mt-4 flex items-start gap-2">
        <input
          type="checkbox"
          checked={form.activate}
          onChange={(e) => setForm({ ...form, activate: e.target.checked })}
          className="mt-0.5"
        />
        <span className="text-sm text-slate-700">
          Make this the live cycle
          <span className="block text-xs text-slate-500">
            Moves the whole club onto it. The current live cycle stays on record.
          </span>
        </span>
      </label>

      <p className="mt-3 text-xs text-slate-500">
        The written prompts are copied from your most recent cycle, so grading and import
        work straight away. You can edit them afterward.
      </p>

      {error && <p className="mt-3 text-sm text-red-700">{error}</p>}

      <div className="mt-4 flex gap-2">
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-bruin-600 px-3 py-2 text-sm font-semibold text-white hover:bg-bruin-700 disabled:opacity-60"
        >
          {busy ? 'Creating…' : 'Create cycle'}
        </button>
        <button
          type="button"
          onClick={onDone}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700"
        >
          Cancel
        </button>
      </div>
    </form>
  )
}
