import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import type { Cycle, Season, Stage, RoundPhase } from '../types'
import { SEASON_LABELS, COHORT_STAGES, roundLabel, ROUND_PHASE_LABELS } from '../types'
import { useCycle, type NewCycleInput } from '../context/CycleContext'
import { MissedCandidatesNotice } from '../components/groups/MissedCandidatesNotice'
import { ActionMessage } from '../components/ActionMessage'
import { inputClass, labelClass } from '../components/formClasses'
import Steps, { seasonSteps } from '../components/Steps'
import { Button, buttonClass, Card, Dialog, formatDate, formatDeadline, linkClass, Modal, SectionHeading, Spinner, Tag } from '../components/ui'
import { PlusIcon } from '../components/icons'

const PHASE_CHOICES: { phase: RoundPhase; detail: string }[] = [
  { phase: 'setup', detail: 'Assign reviewers and draw groups. Grading is locked.' },
  { phase: 'grading', detail: 'Reviewers can submit and change grades.' },
  { phase: 'deliberation', detail: 'Grading is locked. The club discusses and votes.' },
  { phase: 'closed', detail: 'The round is over. Send decisions, then move on.' },
]

function applicationDates(cycle: Cycle) {
  const now = new Date()
  if (now < new Date(cycle.applications_open_at)) {
    return `Open ${formatDeadline(cycle.applications_open_at)}, until ${formatDeadline(cycle.applications_close_at)}`
  }
  const close = formatDeadline(cycle.applications_close_at)
  return now <= new Date(cycle.applications_close_at) ? `Open until ${close}` : `Closed ${close}`
}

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

  /** What is waiting for a Confirm, on the cycle being viewed. */
  const [pending, setPending] = useState<Stage | RoundPhase | 'advance' | 'close' | null>(null)
  /** The same, for a cycle in the list. Named by id: pressing it also views that cycle, which clears `pending`. */
  const [about, setAbout] = useState<{ id: string; what: 'activate' | 'delete' } | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  // Text typed into the delete confirmation; must match the cycle's name.
  const [confirmName, setConfirmName] = useState('')

  // Someone else moved the cycle: a Confirm left open was about the old round.
  useEffect(() => setPending(null), [cycle?.id, cycle?.current_stage, cycle?.current_phase])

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
    cancel()
    setBusy(false)
  }

  function cancel() {
    setPending(null)
    setAbout(null)
    setConfirmName('')
  }

  const deleting = about?.what === 'delete' ? cycles.find((c) => c.id === about.id) : undefined
  const nextStage = cycle ? COHORT_STAGES[COHORT_STAGES.indexOf(cycle.current_stage) + 1] : undefined
  const movingTo = pending === 'advance' ? nextStage : COHORT_STAGES.find((stage) => stage === pending)
  const chosenPhase = PHASE_CHOICES.find(({ phase }) => phase === pending)?.phase ?? cycle?.current_phase
  const cancelButton = (
    <Button variant="ghost" size="sm" onClick={cancel} disabled={busy}>
      Cancel
    </Button>
  )

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Cycles"
        subtitle={activeCycle ? `${activeCycle.name} is live` : 'No cycle is live'}
        action={
          <Button variant="secondary" onClick={() => setCreating(true)}>
            <PlusIcon /> Start a new cycle
          </Button>
        }
      />

      {(actionError ?? error) && <ActionMessage text={(actionError ?? error)!} failed />}

      {cycle && !cycle.is_active && (
        <p className="text-sm text-slate-700">
          You’re looking at <span className="font-semibold text-slate-900">{cycle.name}</span>, which isn’t live. Changes
          here only affect that cycle.
        </p>
      )}

      {cycle && (
        <Card className="px-7 py-6">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
            <div>
              <h2 className="text-xl font-semibold text-slate-900">Round</h2>
              <p className="mt-1 text-sm text-slate-600">You can move to any round. Phases start over at Setup.</p>
            </div>
            {nextStage ? (
              <Button onClick={() => setPending('advance')} disabled={!!movingTo}>
                Move to {roundLabel(nextStage)}
              </Button>
            ) : !cycle.is_active ? (
              <Tag>Cycle closed</Tag>
            ) : pending === 'close' ? (
              <div className="flex items-center gap-2">
                {cancelButton}
                <Button variant="danger" onClick={() => run(() => closeCycle(cycle.id))} disabled={busy}>
                  {busy ? 'Closing…' : 'Confirm close'}
                </Button>
              </div>
            ) : (
              <Button variant="dangerOutline" onClick={() => setPending('close')}>
                Close cycle
              </Button>
            )}
          </div>
          <div className="mt-5">
            <Steps
              steps={seasonSteps(cycle.current_stage, (stage, state) => ({
                note:
                  state !== 'active' ? (
                    <button type="button" onClick={() => setPending(stage)} className={linkClass} aria-label={`Move here, to ${roundLabel(stage)}`}>
                      Move here
                    </button>
                  ) : cycle.round_started_at && cycle.round_ends_at ? (
                    `${formatDate(cycle.round_started_at)} – ${formatDate(cycle.round_ends_at)}`
                  ) : (
                    'Now'
                  ),
              }))}
            />
          </div>
          {movingTo && (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-bruin-50 px-4 py-3">
              <p className="text-sm text-slate-900">
                Move {cycle.name} from {roundLabel(cycle.current_stage)} to{' '}
                <span className="font-semibold">{roundLabel(movingTo)}</span>?
              </p>
              <div className="flex gap-2">
                {cancelButton}
                <Button
                  size="sm"
                  onClick={() => run(pending === 'advance' ? advance : () => setStage(movingTo))}
                  disabled={busy}
                >
                  {busy ? 'Moving…' : 'Confirm move'}
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        {cycle && (
          <Card className="px-7 pt-6 pb-3">
            <h2 className="text-xl font-semibold text-slate-900">Phase</h2>
            <p className="mt-1 text-sm text-slate-600">What members can do in this round.</p>
            <ul className="mt-2 divide-y divide-slate-100">
              {PHASE_CHOICES.map(({ phase, detail }) => (
                <li key={phase} className="py-3.5">
                  <label className="flex cursor-pointer items-start gap-3.5 text-sm text-slate-700">
                    <input
                      type="radio"
                      name="phase"
                      checked={chosenPhase === phase}
                      disabled={busy}
                      onChange={() => setPending(phase === cycle.current_phase ? null : phase)}
                      className="mt-0.5 h-[18px] w-[18px] shrink-0 accent-selected"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-slate-900">{ROUND_PHASE_LABELS[phase]}</span>
                      {detail}
                    </span>
                    {phase === cycle.current_phase && <Tag tone="now">Now</Tag>}
                  </label>
                  {pending === phase && (
                    <div className="mt-3 space-y-3 pl-8">
                      {phase === 'deliberation' && (
                        <MissedCandidatesNotice cycleId={cycle.id} stage={cycle.current_stage} />
                      )}
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          onClick={() =>
                            run(async () => {
                              const res = await setPhase(phase)
                              if (!res.error && phase === 'closed') setShowClosedPrompt(true)
                              return res
                            })
                          }
                          disabled={busy}
                        >
                          {busy ? 'Working…' : 'Confirm'}
                        </Button>
                        {cancelButton}
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}

        <div className="space-y-6">
          {cycle && (
            <Card className="px-7 py-6">
              <h2 className="text-xl font-semibold text-slate-900">Applications</h2>
              <p className="mt-1.5 text-sm text-slate-700">{applicationDates(cycle)}</p>
              {cycle.current_stage === 'application' && (
                <Link to="/application" className={`${buttonClass('secondary', 'sm')} mt-4`}>
                  Edit the form
                </Link>
              )}
            </Card>
          )}

          <Card className="px-7 pt-6 pb-3">
            <h2 className="text-xl font-semibold text-slate-900">All cycles</h2>
            <p className="mt-1 pb-2 text-sm text-slate-600">
              {cycles.length === 0
                ? 'None yet. Starting one also sets up its written questions.'
                : 'Viewing one changes only what you see.'}
            </p>
            <ul className="divide-y divide-slate-100">
              {cycles.map((c) => {
                const selected = c.id === cycle?.id
                return (
                  <li key={c.id} className="py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold wrap-anywhere text-slate-900">{c.name}</p>
                        <p className="text-sm text-slate-600">
                          {SEASON_LABELS[c.season]} {c.year} · {roundLabel(c.current_stage)}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {c.is_active && <Tag tone="good">Live</Tag>}
                        {selected && !c.is_active && <Tag tone="info">Viewing</Tag>}
                        {!selected && (
                          <Button variant="ghost" size="sm" onClick={() => selectCycle(c.id)}>
                            View
                          </Button>
                        )}
                        {!c.is_active && (
                          <>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                selectCycle(c.id)
                                setAbout({ id: c.id, what: 'activate' })
                              }}
                            >
                              Make live
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                selectCycle(c.id)
                                setConfirmName('')
                                setAbout({ id: c.id, what: 'delete' })
                              }}
                            >
                              Delete
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                    {about?.id === c.id && about.what === 'activate' && (
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-bruin-50 px-4 py-3">
                        <p className="text-sm text-slate-900">Move the whole club onto {c.name}?</p>
                        <div className="flex gap-2">
                          {cancelButton}
                          <Button size="sm" onClick={() => run(() => activateCycle(c.id))} disabled={busy}>
                            {busy ? 'Working…' : 'Make it live'}
                          </Button>
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </Card>
        </div>
      </div>

      {creating && <NewCycleForm onDone={() => setCreating(false)} />}

      {deleting && (
        <Modal title={`Delete ${deleting.name}?`} tone="danger" onClose={cancel}>
          <p className="text-sm text-slate-700">
            Everyone who applied, their files, scores and notes go with it. This can’t be undone.
          </p>
          {/* Irreversible: make the admin type the name back before Delete works. */}
          <label className={`${labelClass} block`}>
            Type “{deleting.name}” to confirm
            <input autoFocus value={confirmName} onChange={(e) => setConfirmName(e.target.value)} className={inputClass} />
          </label>
          <div className="flex justify-end gap-2">
            {cancelButton}
            <Button
              variant="danger"
              size="sm"
              onClick={() => run(() => deleteCycle(deleting.id))}
              disabled={busy || confirmName !== deleting.name}
            >
              {busy ? 'Deleting…' : 'Delete for good'}
            </Button>
          </div>
        </Modal>
      )}

      {showClosedPrompt && (
        <Modal title="Round closed" onClose={() => setShowClosedPrompt(false)}>
          <p className="text-sm text-slate-700">Do you want to go to Emails now, to check and send people’s decisions?</p>
          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <Button variant="ghost" size="sm" onClick={() => setShowClosedPrompt(false)}>
              Stay on Cycles
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setShowClosedPrompt(false)
                navigate('/templates')
              }}
            >
              Go to Emails
            </Button>
          </div>
        </Modal>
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
    activate: cycles.length === 0,
  })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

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
    <Dialog label="Start a new cycle" onClose={onDone} className="max-h-full max-w-xl overflow-y-auto p-7">
    <form onSubmit={submit}>
      <h2 className="mb-5 text-xl font-semibold text-slate-900">Start a new cycle</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={`${labelClass} sm:col-span-2`}>
          Name
          <input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder={`${SEASON_LABELS[form.season]} ${form.year} Recruitment`}
            className={inputClass}
          />
        </label>

        <label className={labelClass}>
          Term
          <select
            value={form.season}
            onChange={(e) => setForm({ ...form, season: e.target.value as Season })}
            className={inputClass}
          >
            {(Object.keys(SEASON_LABELS) as Season[]).map((s) => (
              <option key={s} value={s}>
                {SEASON_LABELS[s]}
              </option>
            ))}
          </select>
        </label>

        <label className={labelClass}>
          Year
          <input
            required
            type="number"
            min={2000}
            max={2100}
            value={form.year}
            onChange={(e) => setForm({ ...form, year: Number(e.target.value) })}
            className={inputClass}
          />
        </label>

        <label className={labelClass}>
          Applications open
          <input
            required
            type="datetime-local"
            value={form.applications_open_at}
            onChange={(e) => setForm({ ...form, applications_open_at: e.target.value })}
            className={inputClass}
          />
        </label>

        <label className={labelClass}>
          Applications close
          <input
            required
            type="datetime-local"
            value={form.applications_close_at}
            onChange={(e) => setForm({ ...form, applications_close_at: e.target.value })}
            className={inputClass}
          />
        </label>

        <label className={labelClass}>
          Decisions released (optional)
          <input
            type="datetime-local"
            value={form.decisions_release_at ?? ''}
            onChange={(e) =>
              setForm({ ...form, decisions_release_at: e.target.value || null })
            }
            className={inputClass}
          />
        </label>

      </div>

      <label className="mt-5 flex items-start gap-3">
        <input
          type="checkbox"
          checked={form.activate}
          onChange={(e) => setForm({ ...form, activate: e.target.checked })}
          className="mt-0.5 h-[18px] w-[18px] accent-selected"
        />
        <span className="text-sm font-medium text-slate-900">
          Make this the live cycle
          <span className="block font-normal text-slate-600">
            Moves the whole club onto it. The current live cycle stays on record.
          </span>
        </span>
      </label>

      <p className="mt-3 text-sm text-slate-600">
        The written questions are copied from your last cycle, and you can change them afterward.
      </p>

      {error && <p className="mt-3 text-sm text-danger-fg" role="alert">{error}</p>}

      <div className="mt-6 flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? 'Creating…' : 'Create cycle'}
        </Button>
      </div>
    </form>
    </Dialog>
  )
}
