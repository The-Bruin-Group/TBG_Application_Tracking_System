import { useEffect, useMemo, useRef, useState } from 'react'
import { getApplicationForm, saveApplicationForm, type SavedForm } from '../api/questions'
import type { Question } from '../api/applications'
import { FieldEditor, Grip, IconButton } from '../components/application/FieldEditor'
import { FormField, fieldSpan, type FormValues } from '../components/application/FormField'
import { FormPreview } from '../components/application/FormPreview'
import { PersonIcon, PlusCircleIcon, StepsIcon } from '../components/icons'
import { Button, EmptyState, LoadError, SectionHeading, Spinner } from '../components/ui'
import { useAsync } from '../components/useAsync'
import { isStale } from '../lib/api'
import { useCycle } from '../context/CycleContext'
import { blankApplication } from '../lib/applicationForm'
import {
  addQuestion,
  addStep,
  formPayload,
  formProblem,
  hiddenQuestions,
  locate,
  missingFields,
  openForm,
  placeBeside,
  placeField,
  removeField,
  type EditorForm,
  type EditorQuestion,
} from '../lib/formEditor'
import { fieldSpec, isFieldName, questionKey, questionRef } from '../lib/formLayout'
import type { Cycle } from '../types'

/**
 * The application form builder. The form is edited in place: it looks as it does to
 * applicants, and clicking a field opens it where it stands. Preview shows the real
 * applicant form with the unsaved changes in it.
 */
export default function ApplicationDesigner() {
  const { cycle } = useCycle()
  const { data, loading, error, refetch } = useAsync<SavedForm | null>(
    () => (cycle?.id ? getApplicationForm(cycle.id) : Promise.resolve(null)),
    [cycle?.id],
  )

  if (cycle && data && !loading && !error) return <FormBuilder key={cycle.id} cycle={cycle} initial={data} />
  return (
    <div className="space-y-6">
      <SectionHeading title="Application Form" subtitle={cycle?.name} />
      {!cycle ? (
        <EmptyState title="No cycle selected" hint="Pick a cycle to edit its application form." />
      ) : error ? (
        <LoadError title="Couldn't load the application form" onRetry={refetch} />
      ) : (
        <Spinner label="Loading the form" />
      )}
    </div>
  )
}

/** A question as the applicant's form draws it, with half-typed options left out. */
const toQuestion = (q: EditorQuestion): Question => ({
  id: q.key,
  cycle_id: '',
  key: q.key,
  position: 0,
  prompt: q.prompt || 'Untitled question',
  help_text: q.help_text || null,
  is_required: q.is_required,
  word_limit: Number(q.word_limit) || null,
  type: q.type,
  options: [...new Set(q.options.filter((o) => o.trim()))],
})

const ignore = () => {}
const linkClass = 'cursor-pointer text-xs font-semibold text-bruin-700 hover:underline'

function FormBuilder({ cycle, initial }: { cycle: Cycle; initial: SavedForm }) {
  const { refetch: refetchCycle } = useCycle()
  const [server, setServer] = useState(initial)
  const saved = useMemo(() => openForm(server), [server])
  const [form, setForm] = useState(saved)
  const [selected, setSelected] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Someone else saved since this page loaded. It holds their form once that has loaded.
  const [clash, setClash] = useState<{ message: string; theirs: SavedForm } | null>(null)
  const [undo, setUndo] = useState<{ message: string; form: EditorForm; selected: string | null } | null>(null)

  const answered = useMemo(
    () => new Set(server.questions.filter((q) => q.answered).map((q) => q.key)),
    [server],
  )
  const dirty = useMemo(
    () => JSON.stringify(formPayload(form)) !== JSON.stringify(formPayload(saved)),
    [form, saved],
  )
  const problem = formProblem(form)
  const questions = useMemo(() => Object.values(form.questions).map(toQuestion), [form.questions])
  useLeaveWarning(dirty)

  useEffect(() => {
    if (!undo) return
    const timer = window.setTimeout(() => setUndo(null), 7000)
    return () => clearTimeout(timer)
  }, [undo])

  function edit(next: EditorForm) {
    setForm(next)
    setError(null)
    setUndo(null)
  }
  /** Make a change that throws something away, with a way back. */
  function editWithUndo(next: EditorForm, message: string) {
    edit(next)
    setSelected(null)
    setUndo({ message, form, selected })
  }

  /** Start again from a form as the server has it. */
  function show(next: SavedForm) {
    setServer(next)
    setForm(openForm(next))
    // The applicant form reads its layout from the cycle.
    void refetchCycle()
  }

  function settle(keep: 'theirs' | 'mine') {
    if (!clash) return
    // Keeping mine only accepts that theirs exists: the next save replaces it.
    if (keep === 'mine') setServer(clash.theirs)
    else {
      show(clash.theirs)
      setSelected(null)
    }
    setClash(null)
  }

  async function save() {
    setSaving(true)
    setError(null)
    setUndo(null)
    try {
      show(await saveApplicationForm(cycle.id, { ...formPayload(form), seen_version: server.version }))
    } catch (e) {
      if (isStale(e)) {
        const theirs = await getApplicationForm(cycle.id).catch(() => null)
        // Already saved: an earlier try got through, and only its answer was lost.
        if (theirs && JSON.stringify(formPayload(openForm(theirs))) === JSON.stringify(formPayload(form))) return show(theirs)
        if (theirs) return setClash({ message: (e as Error).message, theirs })
      }
      setError(e instanceof Error && e.message ? e.message : 'Could not save the form. Try again.')
    } finally {
      setSaving(false)
    }
  }

  function togglePreview() {
    setPreviewing(!previewing)
    // Going back, the open field scrolls itself into view.
    document.querySelector('main')?.scrollTo({ top: 0 })
  }

  const bad = clash?.message ?? error ?? problem
  return (
    <div>
      <header className="z-30 -mx-1 mb-2 flex flex-wrap items-center justify-between gap-3 bg-bruin-50 px-1 pb-3 md:sticky md:-top-6 md:-mt-6 md:pt-6">
        <SectionHeading title="Application Form" subtitle={cycle.name} />
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className={`mr-1 text-xs ${bad ? 'font-medium text-danger' : 'text-slate-600'}`}>
            {bad ?? (saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'All changes saved')}
          </span>
          {clash ? (
            <>
              <Button variant="secondary" onClick={() => settle('theirs')}>Use their version</Button>
              <Button variant="secondary" onClick={() => settle('mine')}>Keep mine</Button>
            </>
          ) : (
            <Button variant="secondary" disabled={!dirty || saving} onClick={() => editWithUndo(saved, 'Discarded your changes')}>
              Discard
            </Button>
          )}
          <Button variant="secondary" onClick={togglePreview}>
            {previewing ? 'Back to editing' : 'Preview'}
          </Button>
          <Button disabled={!dirty || !!problem || saving || !!clash} onClick={save}>
            Save form
          </Button>
        </div>
      </header>

      {previewing ? (
        <FormPreview cycle={cycle} steps={form.steps} startAt={selected} questions={questions} help={form.help} />
      ) : (
        // Typing while the save is on its way would be lost when it comes back.
        <div inert={saving}>
          <Canvas
            form={form}
            saved={saved}
            answered={answered}
            applications={server.applications}
            values={{ cycle, questions, help: form.help, form: blankApplication, responses: {} }}
            selected={selected}
            onSelect={setSelected}
            onEdit={edit}
            onEditWithUndo={editWithUndo}
          />
        </div>
      )}

      {undo && (
        <div
          role="status"
          className="fixed bottom-5 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 gap-4 rounded-xl bg-slate-900 px-4 py-2.5 text-sm text-white shadow-lg"
        >
          <span className="truncate">{undo.message}</span>
          <button
            type="button"
            className="cursor-pointer font-semibold text-bruin-200 hover:underline"
            onClick={() => {
              setForm(undo.form)
              setSelected(undo.selected)
              setPreviewing(false)
              setUndo(null)
            }}
          >
            Undo
          </button>
        </div>
      )}
    </div>
  )
}

/** Ask before losing unsaved work, whether the tab closes or a link in the app is followed. */
function useLeaveWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return
    const unload = (e: BeforeUnloadEvent) => e.preventDefault()
    // Before the router sees the click, which it would act on without asking.
    const click = (e: MouseEvent) => {
      const link = (e.target as Element).closest?.('a[href]')
      if (!link || e.metaKey || e.ctrlKey || e.shiftKey || link.getAttribute('target') === '_blank') return
      if (window.confirm('You have changes to the form that aren’t saved. Leave without saving?')) return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('beforeunload', unload)
    document.addEventListener('click', click, true)
    return () => {
      window.removeEventListener('beforeunload', unload)
      document.removeEventListener('click', click, true)
    }
  }, [dirty])
}

/** The form laid out for editing. */
function Canvas({
  form,
  saved,
  answered,
  applications,
  values,
  selected,
  onSelect,
  onEdit,
  onEditWithUndo,
}: {
  form: EditorForm
  saved: EditorForm
  answered: ReadonlySet<string>
  applications: number
  values: FormValues
  selected: string | null
  onSelect: (name: string | null) => void
  onEdit: (form: EditorForm) => void
  onEditWithUndo: (form: EditorForm, message: string) => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const newStep = useRef<string | null>(null)
  const drag = useRef<string | null>(null)
  const [drop, setDrop] = useState<{ name: string; after: boolean; side: boolean; self: boolean } | null>(null)

  const total = form.steps.length + 1
  const spot = selected ? locate(form, selected) : null
  const hidden = hiddenQuestions(form, answered)
  const missing = missingFields(form, applications)
  const labelOf = (name: string) =>
    isFieldName(name) ? fieldSpec(name).label : form.questions[questionKey(name) ?? '']?.prompt || 'question'

  function insertQuestion(stepId?: string) {
    const at = stepId || !spot || !selected ? { stepId: stepId ?? form.steps[form.steps.length - 1].id } : { after: selected }
    // People who already applied can't have answered it, so don't demand it by default.
    const [next, ref] = addQuestion(form, at, { is_required: applications === 0 })
    onEdit(next)
    onSelect(ref)
  }
  function insertStep(index?: number) {
    const [next, id] = addStep(form, index)
    newStep.current = id
    onEdit(next)
    onSelect(null)
  }
  function putBack(name: string, stepId: string, index?: number) {
    onEdit(placeField(form, name, stepId, index))
    onSelect(name)
  }

  const startDrag = (name: string) => (e: React.DragEvent) => {
    drag.current = name
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', labelOf(name))
    const field = (e.target as Element).closest('[data-field]')
    if (field instanceof HTMLElement) e.dataTransfer.setDragImage(field, field.offsetWidth / 2, 8)
  }
  function overField(e: React.DragEvent<HTMLElement>, name: string) {
    if (!drag.current) return
    e.preventDefault()
    e.stopPropagation()
    const box = e.currentTarget.getBoundingClientRect()
    // Fields that share a row are ordered left to right, the rest top to bottom.
    const side = box.width < (e.currentTarget.parentElement?.offsetWidth ?? 0) * 0.7
    const after = side ? e.clientX > box.left + box.width / 2 : e.clientY > box.top + box.height / 2
    if (drop?.name !== name || drop.after !== after) setDrop({ name, after, side, self: name === drag.current })
  }
  function endDrag() {
    drag.current = null
    setDrop(null)
  }

  return (
    <div className="mx-auto grid max-w-[822px] items-start gap-3.5 sm:grid-cols-[minmax(0,1fr)_48px]" onDragEnd={endDrag}>
      <div className="min-w-0 space-y-5">
        {form.steps.map((step, i) => {
          const patchStep = (changes: Partial<typeof step>) =>
            onEdit({ ...form, steps: form.steps.with(i, { ...step, ...changes }) })
          return (
            <section
              key={step.id}
              aria-label={step.title || 'Untitled step'}
              className="@container rounded-2xl border border-slate-200/80 bg-white px-4 pt-4 pb-3 shadow-sm sm:px-6"
              onDragOver={(e) => {
                if (!drag.current) return
                e.preventDefault()
                if (drop && !step.fields.includes(drop.name)) setDrop(null)
              }}
              onDrop={(e) => {
                e.preventDefault()
                const name = drag.current
                if (name && drop) onEdit(placeBeside(form, name, drop.name, drop.after))
                else if (name) onEdit(placeField(form, name, step.id))
                endDrag()
              }}
            >
              <div className="mb-3 border-b border-slate-100 pb-2.5">
                <p className="text-xs text-slate-600">Step {i + 1} of {total}</p>
                <input
                  ref={(el) => {
                    if (!el || newStep.current !== step.id) return
                    newStep.current = null
                    el.select()
                    el.scrollIntoView({ block: 'center' })
                  }}
                  aria-label="Step name"
                  placeholder="Step name"
                  maxLength={120}
                  value={step.title}
                  onChange={(e) => patchStep({ title: e.target.value })}
                  className="-mx-2 block w-[calc(100%+1rem)] rounded-lg border border-transparent px-2 py-1 text-lg font-semibold text-slate-900 outline-none hover:bg-slate-50 focus:border-bruin-500 focus:bg-white"
                />
                <input
                  aria-label="Step description"
                  placeholder="Description (optional)"
                  maxLength={500}
                  value={step.description}
                  onChange={(e) => patchStep({ description: e.target.value })}
                  className="-mx-2 block w-[calc(100%+1rem)] rounded-lg border border-transparent px-2 py-1 text-sm text-slate-600 outline-none hover:bg-slate-50 focus:border-bruin-500 focus:bg-white"
                />
              </div>

              <div className="-mx-2 grid grid-cols-6 gap-x-1 gap-y-2">
                {step.fields.length === 0 && (
                  <p className="col-span-6 px-2 py-4 text-sm text-slate-600">
                    Nothing in this step yet. Applicants won’t see it until it has a question.
                  </p>
                )}
                {step.fields.map((name) => (
                  <div
                    key={name}
                    data-field={name}
                    onDragOver={(e) => overField(e, name)}
                    className={`group relative ${name === selected ? 'col-span-6 px-2' : fieldSpan(name)}`}
                  >
                    {drop?.name === name && !drop.self && (
                      <span
                        className={`absolute z-30 rounded bg-bruin-500 ${
                          drop.side
                            ? `inset-y-1 w-[3px] ${drop.after ? '-right-0.5' : '-left-0.5'}`
                            : `inset-x-1 h-[3px] ${drop.after ? '-bottom-1' : '-top-1'}`
                        }`}
                      />
                    )}
                    {name === selected ? (
                      <FieldEditor
                        name={name}
                        form={form}
                        saved={saved}
                        answered={answered}
                        applications={applications}
                        onEdit={onEdit}
                        onSelect={onSelect}
                        onDragStart={startDrag(name)}
                        onRemove={() => {
                          const verb = answered.has(questionKey(name) ?? '') ? 'Hidden' : 'Removed'
                          onEditWithUndo(removeField(form, name), `${verb}: ${labelOf(name)}`)
                        }}
                      />
                    ) : (
                      <>
                        <Grip onDragStart={startDrag(name)} />
                        <button
                          type="button"
                          aria-label={`Edit ${labelOf(name)}`}
                          onClick={() => onSelect(name)}
                          className="absolute inset-0 z-10 cursor-pointer rounded-lg hover:ring-2 hover:ring-bruin-200 focus-visible:ring-2 focus-visible:ring-bruin-500 focus-visible:outline-none"
                        />
                        <div inert className="h-full p-2">
                          <FormField name={name} values={values} compact onChange={ignore} onAnswer={ignore} onFile={ignore} />
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>

              <div className="mt-2 flex justify-between">
                <button type="button" className={`${linkClass} py-1`} onClick={() => insertQuestion(step.id)}>
                  + Add question
                </button>
                {step.fields.length === 0 && form.steps.length > 1 && (
                  <button
                    type="button"
                    className="cursor-pointer py-1 text-xs font-semibold text-danger hover:underline"
                    onClick={() =>
                      onEditWithUndo({ ...form, steps: form.steps.toSpliced(i, 1) }, `Deleted step: ${step.title || 'Untitled step'}`)
                    }
                  >
                    Delete step
                  </button>
                )}
              </div>
            </section>
          )
        })}

        <section className="rounded-2xl border border-slate-200/80 bg-white px-4 py-4 shadow-sm sm:px-6">
          <p className="text-xs text-slate-600">Step {total} of {total}</p>
          <p className="mt-1 text-lg font-semibold text-slate-900">Review & Submit</p>
          <p className="text-sm text-slate-600">Always last. Applicants check their answers here before submitting.</p>
        </section>

        <button type="button" className={linkClass} onClick={() => insertStep()}>+ Add step</button>

        {hidden.length > 0 && (
          <section className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">Hidden from the form</h3>
            <p className="text-xs text-slate-600">Answers already given are kept, and reviewers can still read them.</p>
            <ul className="max-w-lg divide-y divide-slate-200">
              {hidden.map((q) => (
                <li key={q.key} className="flex items-center justify-between gap-4 py-2 text-sm text-slate-700">
                  <span className="min-w-0 truncate">{q.prompt}</span>
                  <button
                    type="button"
                    className={`${linkClass} shrink-0`}
                    onClick={() => putBack(questionRef(q.key), form.steps[form.steps.length - 1].id)}
                  >
                    Put back
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <div
        className="sticky top-20 hidden gap-0.5 rounded-xl border border-slate-200 bg-white p-1 shadow-sm sm:grid"
        onKeyDown={(e) => e.key === 'Escape' && setMenuOpen(false)}
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setMenuOpen(false)}
      >
        <IconButton label="Add question" onClick={() => insertQuestion()}><PlusCircleIcon /></IconButton>
        <IconButton label="Add step" onClick={() => insertStep(spot ? spot.step + 1 : undefined)}><StepsIcon /></IconButton>
        <IconButton label="Add a standard field" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
          <PersonIcon />
        </IconButton>
        {menuOpen && (
          <div className="absolute top-0 right-13 w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
            <p className="px-2.5 py-1.5 text-xs text-slate-600">
              {missing.length > 0 ? 'Standard fields not on the form' : 'Every standard field is on the form.'}
            </p>
            {missing.map((name) => (
              <button
                key={name}
                type="button"
                className="block w-full cursor-pointer rounded-lg px-2.5 py-2 text-left text-sm font-medium text-slate-800 hover:bg-bruin-50"
                onClick={() => {
                  setMenuOpen(false)
                  if (spot) putBack(name, form.steps[spot.step].id, spot.index + 1)
                  else putBack(name, form.steps[0].id)
                }}
              >
                {fieldSpec(name).label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
