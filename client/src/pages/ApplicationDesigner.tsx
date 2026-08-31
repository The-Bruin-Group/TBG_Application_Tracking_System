import { useEffect, useMemo, useState } from 'react'
import { useCycle } from '../context/CycleContext'
import { getQuestions } from '../api/applications'
import { saveCycleQuestions, type QuestionDraft } from '../api/questions'
import { Button, Card, EmptyState, SectionHeading, Spinner } from '../components/ui'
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
  /** Kept as a string so the input can be cleared; parsed to a number on save. */
  word_limit: string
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
    word_limit: '250',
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
  const { cycle } = useCycle()
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState<number | null>(null)

  useEffect(() => {
    let cancelled = false
    if (!cycle?.id) {
      setRows([])
      setLoading(false)
      return
    }
    setLoading(true)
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
            is_required: q.is_required,
            word_limit: q.word_limit != null ? String(q.word_limit) : '',
          })),
        )
        setDirty(false)
      })
      .catch((e) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [cycle?.id])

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
      if (r.word_limit.trim()) {
        const n = Number(r.word_limit)
        if (!Number.isInteger(n) || n < 1 || n > 5000) {
          list.push(`Prompt ${i + 1} has an invalid word limit.`)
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
      is_required: r.is_required,
      word_limit: r.word_limit.trim() ? Number(r.word_limit) : null,
    }))
    try {
      const saved = await saveCycleQuestions(cycle.id, drafts)
      setRows(
        saved.map((q) => ({
          uid: q.id,
          id: q.id,
          prompt: q.prompt,
          help_text: q.help_text ?? '',
          is_scored: q.is_scored,
          is_required: q.is_required,
          word_limit: q.word_limit != null ? String(q.word_limit) : '',
        })),
      )
      setDirty(false)
      setSavedAt(Date.now())
    } catch (e: any) {
      setError(e.message || 'Failed to save the application')
    } finally {
      setSaving(false)
    }
  }

  if (!cycle) {
    return (
      <div className="space-y-6">
        <SectionHeading title="Application" subtitle="Design the prompts PNMs answer when they apply." />
        <EmptyState title="No cycle selected" hint="Pick a cycle to design its application." />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Application"
        subtitle={`Design the written prompts PNMs answer when they apply to ${cycle.name}.`}
      />

      <Card className="bg-bruin-50/40 px-5 py-3.5 text-xs text-slate-600">
        Name, email, major, graduation year, GPA, résumé, and headshot are always
        collected. This screen controls only the written prompts below.
        {cycle.current_stage !== 'application' && (
          <span className="mt-1 block font-medium text-gold-700">
            This cycle is past the application round — edits affect its stored prompts,
            not a live form.
          </span>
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
                    <Toggle
                      checked={row.is_required}
                      onChange={(v) => patch(row.uid, { is_required: v })}
                      label="Required"
                    />
                    <Toggle
                      checked={row.is_scored}
                      onChange={(v) => patch(row.uid, { is_scored: v })}
                      label="Scored by reviewers"
                    />
                    <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
                      Word limit
                      <input
                        type="number"
                        min={1}
                        max={5000}
                        value={row.word_limit}
                        onChange={(e) => patch(row.uid, { word_limit: e.target.value })}
                        placeholder="none"
                        className="w-20 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs outline-none focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800 transition"
                      />
                    </label>
                  </div>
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
                    <div className="mt-1.5 h-16 rounded-lg border border-dashed border-slate-200 bg-slate-50" />
                    <div className="mt-1 flex justify-between text-[10px] text-slate-400">
                      <span>{row.is_scored ? 'Scored' : 'Not scored'}</span>
                      {row.word_limit.trim() && <span>up to {row.word_limit} words</span>}
                    </div>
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
