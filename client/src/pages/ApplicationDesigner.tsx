import { useEffect, useMemo, useState } from 'react'
import { useCycle } from '../context/CycleContext'
import { getQuestions } from '../api/applications'
import { saveCycleQuestions, updateCycleFieldConfig, type QuestionDraft } from '../api/questions'
import { Button, Card, EmptyState, LoadError, SectionHeading, Spinner } from '../components/ui'
import { CheckIcon, ChevronRightIcon, TrashIcon } from '../components/icons'

/**
 * The Application Designer. An admin decides how many written prompts the
 * application has and what they say. Prompts live in the `questions` table and
 * the applicant form (`/apply`) renders straight from them, so a change here is
 * what every future PNM sees.
 *
 * Fixed profile fields (name, email, major, GPA, resume, headshot) are always
 * collected and are not edited here — this screen is prompts only.
 */

interface Row {
  /** Stable key for React + reordering: the DB id, or a local id for new rows. */
  uid: string
  /** Present only for prompts that already exist, so the server updates in place. */
  id?: string
  prompt: string
  help_text: string
  is_scored: boolean
  is_required: boolean
  /** Whether a name-blind reviewer may read the answer. Not the same as
   *  is_scored: the fun prompt is unscored and still read in the blind round. */
  blind_visible: boolean
  /** Kept as a string so the input can be cleared; parsed to a number on save. */
  word_limit: string
  type: 'text' | 'multiple_choice' | 'checkbox' | 'dropdown'
  options: string[]
}

let localCounter = 0
const newUid = () => `new-${localCounter++}`

function blankRow(): Row {
  return {
    uid: newUid(),
    prompt: '',
    help_text: '',
    is_scored: true,
    is_required: true,
    blind_visible: true,
    word_limit: '250',
    type: 'text',
    options: [],
  }
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 cursor-pointer"
    >
      <span
        className={`relative h-5 w-9 rounded-full transition-colors ${
          checked ? 'bg-bruin-800' : 'bg-slate-300'
        }`}
      >
        <span
          className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${
            checked ? 'left-4' : 'left-0.5'
          }`}
        />
      </span>
      {label}
    </button>
  )
}

export default function ApplicationDesigner() {
  const { cycle, refetch: refetchCycle } = useCycle()
  const [rows, setRows] = useState<Row[]>([])
  const [fieldConfig, setFieldConfig] = useState<Record<string, any>>({})
  const [loading, setLoading] = useState(true)
  // Separate from `error`: with no prompts loaded, saving would delete them all.
  const [loadFailed, setLoadFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState<number | null>(null)

  useEffect(() => {
    let cancelled = false
    if (!cycle?.id) {
      setRows([])
      setFieldConfig({})
      setLoading(false)
      return
    }
    setFieldConfig(cycle.field_config ?? {})
    setLoading(true)
    setLoadFailed(false)
    setError(null)
    getQuestions(cycle.id)
      .then((qs) => {
        if (cancelled) return
        setRows(
          qs.map((q) => ({
            uid: q.id,
            id: q.id,
            prompt: q.prompt,
            help_text: q.help_text ?? '',
            is_scored: q.is_scored,
            blind_visible: q.blind_visible ?? true,
            is_required: q.is_required,
            word_limit: q.word_limit != null ? String(q.word_limit) : '',
            type: q.type ?? 'text',
            options: q.options ?? [],
          })),
        )
        setDirty(false)
      })
      .catch(() => !cancelled && setLoadFailed(true))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [cycle?.id, attempt])

  function patch(uid: string, changes: Partial<Row>) {
    setRows((prev) => prev.map((r) => (r.uid === uid ? { ...r, ...changes } : r)))
    setDirty(true)
  }

  function move(index: number, dir: -1 | 1) {
    setRows((prev) => {
      const next = [...prev]
      const target = index + dir
      if (target < 0 || target >= next.length) return prev
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
    setDirty(true)
  }

  function add() {
    setRows((prev) => [...prev, blankRow()])
    setDirty(true)
  }

  function remove(row: Row) {
    if (
      row.id &&
      !window.confirm(
        'Delete this prompt? Any answers applicants have already given to it will be removed too.',
      )
    ) {
      return
    }
    setRows((prev) => prev.filter((r) => r.uid !== row.uid))
    setDirty(true)
  }

  const problems = useMemo(() => {
    const list: string[] = []
    rows.forEach((r, i) => {
      if (!r.prompt.trim()) list.push(`Prompt ${i + 1} is empty.`)
      if (r.type === 'text' && r.word_limit.trim()) {
        const n = Number(r.word_limit)
        if (!Number.isInteger(n) || n < 1 || n > 5000) {
          list.push(`Prompt ${i + 1} has an invalid word limit.`)
        }
      }
      if (r.type !== 'text') {
        if (r.options.length === 0) {
          list.push(`Prompt ${i + 1} must have at least one option.`)
        } else if (r.options.some((o) => !o.trim())) {
          list.push(`Prompt ${i + 1} has empty options.`)
        }
      }
    })
    return list
  }, [rows])

  async function save() {
    if (!cycle?.id || problems.length > 0) return
    setSaving(true)
    setError(null)
    const drafts: QuestionDraft[] = rows.map((r) => ({
      id: r.id,
      prompt: r.prompt.trim(),
      help_text: r.help_text.trim() || null,
      is_scored: r.is_scored,
      blind_visible: r.blind_visible,
      is_required: r.is_required,
      word_limit: r.word_limit.trim() ? Number(r.word_limit) : null,
      type: r.type,
      options: r.options,
    }))
    try {
      await updateCycleFieldConfig(cycle.id, fieldConfig)
      const saved = await saveCycleQuestions(cycle.id, drafts)
      setRows(
        saved.map((q) => ({
          uid: q.id,
          id: q.id,
          prompt: q.prompt,
          help_text: q.help_text ?? '',
          is_scored: q.is_scored,
          blind_visible: q.blind_visible ?? true,
          is_required: q.is_required,
          word_limit: q.word_limit != null ? String(q.word_limit) : '',
          type: q.type ?? 'text',
          options: q.options ?? [],
        })),
      )
      setDirty(false)
      setSavedAt(Date.now())
    } catch (e: any) {
      setError(e.message || 'Failed to save the application')
    } finally {
      // Fields and prompts save separately, so one may have gone through.
      // Without this, coming back to this page shows, and then saves, the old fields.
      await refetchCycle()
      setSaving(false)
    }
  }

  if (!cycle) {
    return (
      <div className="space-y-6">
        <SectionHeading title="Application form" />
        <EmptyState title="No cycle selected" hint="Pick a cycle to design its application." />
      </div>
    )
  }

  if (loadFailed) {
    return (
      <div className="space-y-6">
        <SectionHeading title="Application Form" subtitle={cycle.name} />
        <LoadError title="Couldn't load the application form" onRetry={() => setAttempt((n) => n + 1)} />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Application Form"
        subtitle={cycle.name}
      />

      <Card className="px-5 py-4 text-xs text-slate-600 space-y-4">
        <div>
          <p className="font-semibold text-slate-800 mb-1">Standard fields</p>
          <p>
            First/Last Name, Email, and Major/Pre-Major are always collected. 
            Toggle the remaining optional fields below.
          </p>
          <div className="mt-4 grid grid-cols-2 md:grid-cols-3 gap-y-4 gap-x-2">
            {[
              { key: 'middle_name', label: 'Middle Name' },
              { key: 'phone', label: 'Phone Number' },
              { key: 'minor', label: 'Minor' },
              { key: 'gpa', label: 'GPA' },
              { key: 'hear_about', label: 'How did you hear about us?' },
              { key: 'resume', label: 'Resume' },
              { key: 'name_blocked_resume', label: 'Name-Blocked Resume' },
              { key: 'headshot', label: 'Headshot' },
            ].map((field) => (
              <Toggle
                key={field.key}
                label={field.label}
                checked={fieldConfig[field.key]?.enabled !== false}
                onChange={(enabled) => {
                  setFieldConfig((prev) => ({
                    ...prev,
                    [field.key]: { ...(prev[field.key] || {}), enabled },
                  }))
                  setDirty(true)
                }}
              />
            ))}
          </div>
        </div>
        {cycle.current_stage !== 'application' && (
          <div className="pt-2 border-t border-slate-100">
            <span className="font-medium text-gold-700">
              This cycle is past the application round — edits affect its stored schema,
              not a live form.
            </span>
          </div>
        )}
      </Card>

      {loading ? (
        <Spinner label="Loading prompts..." />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1fr_minmax(280px,380px)]">
          {/* Editor */}
          <div className="space-y-4">
            {rows.length === 0 ? (
              <EmptyState
                title="No prompts yet"
                hint="Add the first written prompt applicants will answer."
              />
            ) : (
              rows.map((row, i) => (
                <Card key={row.uid} className="p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      Prompt {i + 1}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => move(i, -1)}
                        disabled={i === 0}
                        aria-label="Move up"
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                      >
                        <span className="block -rotate-90">
                          <ChevronRightIcon />
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => move(i, 1)}
                        disabled={i === rows.length - 1}
                        aria-label="Move down"
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                      >
                        <span className="block rotate-90">
                          <ChevronRightIcon />
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => remove(row)}
                        aria-label="Delete prompt"
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-danger-bg hover:text-danger cursor-pointer"
                      >
                        <TrashIcon />
                      </button>
                    </div>
                  </div>

                  <textarea
                    value={row.prompt}
                    onChange={(e) => patch(row.uid, { prompt: e.target.value })}
                    placeholder="Question prompt, e.g. Why The Bruin Group?"
                    rows={2}
                    className="w-full resize-y rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm outline-none placeholder:text-slate-400 focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800 transition"
                  />

                  <input
                    type="text"
                    value={row.help_text}
                    onChange={(e) => patch(row.uid, { help_text: e.target.value })}
                    placeholder="Helper text (optional) — shown under the prompt"
                    className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs outline-none placeholder:text-slate-400 focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800 transition"
                  />

                  <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-3">
                    <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
                      Type
                      <select
                        value={row.type}
                        onChange={(e) => patch(row.uid, { type: e.target.value as any, word_limit: '' })}
                        className="rounded-lg border border-slate-300 bg-white px-2 py-1 outline-none"
                      >
                        <option value="text">Paragraph (Text)</option>
                        <option value="multiple_choice">Multiple Choice</option>
                        <option value="checkbox">Checkboxes</option>
                        <option value="dropdown">Dropdown</option>
                      </select>
                    </label>

                    <Toggle
                      checked={row.is_required}
                      onChange={(v) => patch(row.uid, { is_required: v })}
                      label="Required"
                    />

                    {/* The resume round is judged name-blind. An answer about
                        circumstances usually names the person writing it, so
                        this keeps it out of the compare screen while leaving it
                        on the deliberation dossier. */}
                    <Toggle
                      checked={row.blind_visible}
                      onChange={(v) => patch(row.uid, { blind_visible: v })}
                      label="Show in blind review"
                    />

                    {row.type === 'text' && (
                      <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
                        Word limit
                        <input
                          type="number"
                          min={1}
                          max={5000}
                          value={row.word_limit}
                          onChange={(e) => patch(row.uid, { word_limit: e.target.value })}
                          placeholder="none"
                          className="w-20 rounded-lg border border-slate-300 bg-white px-2 py-1 outline-none focus:border-bruin-800"
                        />
                      </label>
                    )}
                  </div>

                  {row.type !== 'text' && (
                    <div className="mt-4 p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                      <p className="text-xs font-semibold text-slate-700">Options</p>
                      {row.options.map((opt, optIndex) => (
                        <div key={optIndex} className="flex items-center gap-2">
                          <span className="text-slate-400 text-xs">{optIndex + 1}.</span>
                          <input
                            type="text"
                            value={opt}
                            onChange={(e) => {
                              const newOpts = [...row.options]
                              newOpts[optIndex] = e.target.value
                              patch(row.uid, { options: newOpts })
                            }}
                            className="flex-1 rounded border border-slate-300 px-2 py-1 text-xs outline-none focus:border-bruin-800"
                            placeholder={`Option ${optIndex + 1}`}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const newOpts = [...row.options]
                              newOpts.splice(optIndex, 1)
                              patch(row.uid, { options: newOpts })
                            }}
                            className="text-slate-400 hover:text-danger p-1"
                          >
                            <TrashIcon />
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() => patch(row.uid, { options: [...row.options, ''] })}
                        className="text-[11px] font-medium text-bruin-700 hover:underline"
                      >
                        + Add Option
                      </button>
                    </div>
                  )}
                </Card>
              ))
            )}

            <Button variant="secondary" onClick={add} className="w-full">
              + Add prompt
            </Button>
          </div>

          {/* Live preview */}
          <div className="lg:sticky lg:top-6 lg:self-start">
            <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Applicant preview
            </div>
            <Card className="space-y-5 p-5">
              {rows.length === 0 ? (
                <p className="text-xs text-slate-400">
                  Prompts you add appear here as the applicant will see them.
                </p>
              ) : (
                rows.map((row, i) => (
                  <div key={row.uid}>
                    <div className="text-sm font-semibold text-slate-800">
                      {row.prompt.trim() || (
                        <span className="italic text-slate-400">Untitled prompt</span>
                      )}
                      {row.is_required && <span className="ml-0.5 text-danger">*</span>}
                    </div>
                    {row.help_text.trim() && (
                      <div className="mt-0.5 text-xs text-slate-500">{row.help_text}</div>
                    )}
                    <div className="mt-1.5 flex flex-col gap-2">
                      {row.type === 'text' ? (
                        <div className="h-16 rounded-lg border border-dashed border-slate-200 bg-slate-50" />
                      ) : row.type === 'multiple_choice' ? (
                        row.options.length === 0 ? <p className="text-xs text-slate-400 italic">No options</p> :
                        row.options.map((opt, optIndex) => (
                          <label key={optIndex} className="flex items-center gap-2 text-xs text-slate-600">
                            <input type="radio" disabled className="text-bruin-800" />
                            {opt || <span className="italic text-slate-400">Empty option</span>}
                          </label>
                        ))
                      ) : row.type === 'checkbox' ? (
                        row.options.length === 0 ? <p className="text-xs text-slate-400 italic">No options</p> :
                        row.options.map((opt, optIndex) => (
                          <label key={optIndex} className="flex items-center gap-2 text-xs text-slate-600">
                            <input type="checkbox" disabled className="text-bruin-800 rounded-sm" />
                            {opt || <span className="italic text-slate-400">Empty option</span>}
                          </label>
                        ))
                      ) : row.type === 'dropdown' ? (
                         <div className="h-8 rounded border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-400 flex items-center">
                           Select an option...
                         </div>
                      ) : null}
                    </div>
                    {row.type === 'text' && row.word_limit.trim() && (
                      <div className="mt-1 flex justify-end text-[10px] text-slate-400">
                        <span>up to {row.word_limit} words</span>
                      </div>
                    )}
                    {i < rows.length - 1 && <div className="mt-4 border-b border-slate-100" />}
                  </div>
                ))
              )}
            </Card>
          </div>
        </div>
      )}

      {/* Save bar */}
      <div className="sticky bottom-4 z-10 flex items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white/95 px-5 py-3 shadow-lg backdrop-blur">
        <div className="min-w-0 text-xs">
          {error ? (
            <span className="font-medium text-danger">{error}</span>
          ) : problems.length > 0 ? (
            <span className="text-slate-500">{problems[0]}</span>
          ) : dirty ? (
            <span className="text-slate-500">Unsaved changes</span>
          ) : savedAt ? (
            <span className="inline-flex items-center gap-1 font-medium text-bruin-700">
              <CheckIcon /> Saved
            </span>
          ) : (
            <span className="text-slate-400">
              {rows.length} prompt{rows.length === 1 ? '' : 's'}
            </span>
          )}
        </div>
        <Button
          onClick={save}
          disabled={saving || !dirty || problems.length > 0}
        >
          {saving ? 'Saving...' : 'Save application'}
        </Button>
      </div>
    </div>
  )
}
