import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import type { Season, Stage, RoundPhase } from '../types'
import { SEASON_LABELS, STAGE_LABELS, STAGE_ORDER, stageState, ROUND_PHASE_LABELS } from '../types'
import { useCycle, type NewCycleInput } from '../context/CycleContext'
import { Button, Card, SectionHeading, Spinner, formatDate } from '../components/ui'
import { TrashIcon } from '../components/icons'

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
 *
 * Deleting a cycle is permanent and takes its whole cohort down with it, so it
 * asks the admin to type the cycle's name — a heavier gate than any other action
 * here — and is offered only for cycles that are not live.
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
    closeCycle,
    deleteCycle,
    setStage,
    advance,
    setPhase,
  } = useCycle()

  const navigate = useNavigate()
  const [showClosedPrompt, setShowClosedPrompt] = useState(false)

  const [pending, setPending] = useState<
    Stage | RoundPhase | 'advance' | 'activate' | 'close' | 'delete' | null
  >(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  // Text typed into the delete confirmation; must match the cycle's name.
  const [confirmName, setConfirmName] = useState('')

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
    setConfirmName('')
    setBusy(false)
  }

  // Reset both the pending action and the delete-confirmation text.
  function cancel() {
    setPending(null)
    setConfirmName('')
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
        <Card className="border-danger/30 bg-danger-bg">
          <p className="text-sm text-danger-fg">{error}</p>
        </Card>
      )}
      {actionError && (
        <Card className="border-danger/30 bg-danger-bg">
          <p className="text-sm text-danger-fg">{actionError}</p>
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
          <Button
            variant={creating ? 'secondary' : 'primary'}
            size="sm"
            onClick={() => setCreating((v) => !v)}
          >
            {creating ? 'Cancel' : 'Start a cycle'}
          </Button>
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
                      <span className="font-semibold text-slate-800">{c.name}</span>
                      {c.is_active && (
                        <span className="rounded-full bg-success-bg px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-success-fg">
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
                      Target Class Size of {c.target_class_size}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {pending === 'delete' && selected ? (
                      // Irreversible: make the admin type the name back before we arm Confirm.
                      <>
                        <input
                          autoFocus
                          value={confirmName}
                          onChange={(e) => setConfirmName(e.target.value)}
                          placeholder={`Type “${c.name}” to confirm`}
                          className="min-w-[14rem] rounded-lg border border-danger/40 px-3 py-1.5 text-sm text-slate-800 outline-none focus:border-danger"
                        />
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => run(() => deleteCycle(c.id))}
                          disabled={busy || confirmName !== c.name}
                        >
                          {busy ? 'Deleting…' : (
                            <>
                              <TrashIcon /> Confirm delete
                            </>
                          )}
                        </Button>
                        <Button variant="secondary" size="sm" onClick={cancel}>
                          Cancel
                        </Button>
                      </>
                    ) : (
                      <>
                        {!selected && (
                          <Button variant="secondary" size="sm" onClick={() => selectCycle(c.id)}>
                            View
                          </Button>
                        )}
                        {!c.is_active &&
                          (pending === 'activate' && selected ? (
                            <>
                              <Button
                                size="sm"
                                onClick={() => run(() => activateCycle(c.id))}
                                disabled={busy}
                              >
                                {busy ? 'Working…' : 'Confirm'}
                              </Button>
                              <Button variant="secondary" size="sm" onClick={cancel}>
                                Cancel
                              </Button>
                            </>
                          ) : (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                selectCycle(c.id)
                                setPending('activate')
                              }}
                            >
                              Make live
                            </Button>
                          ))}
                        {/* Delete: never the live cycle, and out of the way while activating. */}
                        {!c.is_active && !(pending === 'activate' && selected) && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-danger hover:bg-danger-bg"
                            onClick={() => {
                              selectCycle(c.id)
                              setConfirmName('')
                              setPending('delete')
                            }}
                          >
                            <TrashIcon /> Delete
                          </Button>
                        )}
                      </>
                    )}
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

              {nextStage ? (
                pending === 'advance' ? (
                  <div className="flex items-center gap-2">
                    <Button variant="gold" onClick={() => run(advance)} disabled={busy}>
                      {busy ? 'Working…' : `Move to ${STAGE_LABELS[nextStage]}`}
                    </Button>
                    <Button variant="secondary" onClick={() => setPending(null)}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Button variant="gold" onClick={() => setPending('advance')}>
                    Advance round
                  </Button>
                )
              ) : cycle.is_active ? (
                pending === 'close' ? (
                  <div className="flex items-center gap-2">
                    <Button
                      variant="danger"
                      onClick={() => run(() => closeCycle(cycle.id))}
                      disabled={busy}
                    >
                      {busy ? 'Closing…' : 'Confirm Close Cycle'}
                    </Button>
                    <Button variant="secondary" onClick={() => setPending(null)}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Button variant="danger" onClick={() => setPending('close')}>
                    Close Cycle
                  </Button>
                )
              ) : (
                <span className="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Cycle Concluded & Closed
                </span>
              )}
            </div>

            {cycle.current_stage === 'application' && (
              <p className="mt-4 rounded-lg bg-info-bg px-3 py-2 text-sm text-info-fg">
                <Link to="/application" className="font-medium text-bruin-700 underline">
                  Design the application PNMs will fill out
                </Link>
              </p>
            )}
          </Card>

          <Card className="px-0 py-0">
            <div className="border-b border-slate-200 px-5 py-4">
              <h3 className="text-base font-semibold text-slate-900">Workflow Phase</h3>
              <p className="text-sm text-slate-500">
                Control what members can do during the current round.
              </p>
            </div>
            <ul className="divide-y divide-slate-100">
              {(Object.keys(ROUND_PHASE_LABELS) as RoundPhase[]).map((phase) => {
                const isActive = cycle.current_phase === phase
                const phaseOrder: RoundPhase[] = ['setup', 'grading', 'deliberation', 'closed']
                const isPast = phaseOrder.indexOf(phase) < phaseOrder.indexOf(cycle.current_phase)
                
                let helperText = ''
                if (phase === 'setup') helperText = 'Admins can assign reviewers and generate groups. Grading is locked.'
                if (phase === 'grading') helperText = 'Reviewers can submit and edit grades.'
                if (phase === 'deliberation') helperText = 'Grading is locked. Club meets to discuss candidates.'
                if (phase === 'closed') helperText = 'Round is over. Send decisions before advancing to the next round.'

                return (
                  <li key={phase} className="flex items-center gap-3 px-5 py-3">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        isActive
                          ? 'bg-bruin-600'
                          : isPast
                            ? 'bg-success'
                            : 'bg-slate-300'
                      }`}
                    />
                    <div className="flex-1 min-w-0">
                      <span
                        className={`block text-sm ${
                          isActive ? 'font-semibold text-slate-900' : 'text-slate-600'
                        }`}
                      >
                        {ROUND_PHASE_LABELS[phase]}
                      </span>
                      <span className="block text-xs text-slate-500">{helperText}</span>
                    </div>

                    {!isActive &&
                      (pending === phase ? (
                        <span className="flex items-center gap-2">
                          <Button
                            size="sm"
                            onClick={() =>
                              run(async () => {
                                const res = await setPhase(phase)
                                if (!res.error && phase === 'closed') {
                                  setShowClosedPrompt(true)
                                }
                                return res
                              })
                            }
                            disabled={busy}
                          >
                            {busy ? 'Working…' : 'Confirm'}
                          </Button>
                          <Button variant="secondary" size="sm" onClick={() => setPending(null)}>
                            Cancel
                          </Button>
                        </span>
                      ) : (
                        <Button variant="secondary" size="sm" onClick={() => setPending(phase)}>
                          Set Phase
                        </Button>
                      ))}
                  </li>
                )
              })}
            </ul>
          </Card>

          <Card className="px-0 py-0">
            <div className="border-b border-slate-200 px-5 py-4">
              <h3 className="text-base font-semibold text-slate-900">Rounds</h3>
              <p className="text-sm text-slate-500">
                Advance rounds here. Jumping to a round is allowed in both directions.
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
                          ? 'bg-success'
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
                          <Button size="sm" onClick={() => run(() => setStage(stage))} disabled={busy}>
                            {busy ? 'Working…' : 'Confirm'}
                          </Button>
                          <Button variant="secondary" size="sm" onClick={() => setPending(null)}>
                            Cancel
                          </Button>
                        </span>
                      ) : (
                        <Button variant="secondary" size="sm" onClick={() => setPending(stage)}>
                          Jump here
                        </Button>
                      ))}
                  </li>
                )
              })}
            </ul>
          </Card>

        </>
      )}

      {showClosedPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <Card className="w-full max-w-md p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between">
              <h3 className="font-display text-lg font-bold text-slate-900">
                Round Closed
              </h3>
              <button
                type="button"
                onClick={() => setShowClosedPrompt(false)}
                className="text-slate-400 hover:text-slate-600 text-lg leading-none cursor-pointer"
              >
                ✕
              </button>
            </div>
            <p className="text-sm text-slate-600 leading-relaxed">
              The current round phase has been set to <strong>Closed</strong>. Would you like to go to <strong>Email Management</strong> to review templates and send decision emails to candidates?
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setShowClosedPrompt(false)}
              >
                Dismiss / Stay on Cycles
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setShowClosedPrompt(false)
                  navigate('/templates')
                }}
              >
                Go to Email Management →
              </Button>
            </div>
          </Card>
        </div>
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
    'w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-bruin-500'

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

      {error && <p className="mt-3 text-sm text-danger-fg">{error}</p>}

      <div className="mt-4 flex gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? 'Creating…' : 'Create cycle'}
        </Button>
        <Button type="button" variant="secondary" size="sm" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
