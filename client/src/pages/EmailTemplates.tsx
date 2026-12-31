import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { Button, Card, Chip, Dialog, LoadError, SearchBox, SectionHeading, Spinner, Tag, linkClass } from '../components/ui'
import { inputClass, labelClass } from '../components/formClasses'
import { MailIcon } from '../components/icons'
import { RichTextEditor, type TextInserter } from '../components/RichTextEditor'
import { getEmailTemplates, updateEmailTemplate, type EmailTemplate } from '../api/templates'
import {
  getStageDeliberationData,
  previewRoundEmails,
  sendRoundEmails,
  toCohortStage,
  type DeliberationCandidate,
  type EmailCopy,
  type RoundEmailPreview,
  type RoundEmailRequest,
  type RoundEmailResult,
} from '../api/deliberation'
import { isStale } from '../lib/api'
import { useCycle } from '../context/CycleContext'
import { ExportDecisionsMenu, type DecisionExportGroup } from '../components/ExportDecisionsMenu'
import { exportDecisionCsv, partitionByDecision } from '../lib/decisionExport'
import {
  correctionNotice,
  advancingTemplateType as templateTypeFor,
  defaultRecipientIds,
  exceedsDailyCap,
  filterRecipients,
  leftOut,
  sendSummary,
  toldLabel,
} from '../lib/emailRecipients'
import { EMAIL_VARIABLES, unknownVariables } from '../lib/emailVariables'
import { roundLabel } from '../types'

const TEMPLATE_TYPES = [
  { id: 'coffee_chat', label: 'Coffee Chat invite' },
  { id: 'group_showcase', label: 'Showcase invite' },
  { id: 'accepted', label: 'Acceptance' },
  { id: 'rejected', label: 'Rejection' },
]

function Recipients({ title, email, people }: { title: string; email: string; people: DeliberationCandidate[] }) {
  if (people.length === 0) return null
  return (
    <section>
      <h4 className="text-base font-semibold text-slate-900">
        {title} ({people.length})
      </h4>
      <p className="text-slate-600">They get the {email}.</p>
      <ul className="mt-1 max-h-36 divide-y divide-slate-100 overflow-y-auto">
        {people.map((c) => (
          <li key={c.application.id} className="flex flex-wrap justify-between gap-x-3 py-2">
            <span className="font-medium text-slate-900">{c.application.full_name}</span>
            <span className="text-slate-600">{c.application.email}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * Unsaved template edits, by cycle and type. Outside the component so that
 * changing template, or leaving the page and coming back, loses nothing. Each
 * remembers the version it started from, so saving can't undo a newer one.
 */
const unsavedDrafts = new Map<string, EmailCopy & { seen: string | null }>()

export default function EmailManagement() {
  const { cycle } = useCycle()
  const [templates, setTemplates] = useState<EmailTemplate[]>([])
  const [selectedType, setSelectedType] = useState(TEMPLATE_TYPES[0].id)
  const [templatesError, setTemplatesError] = useState(false)
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const [saving, setSaving] = useState(false)
  const [notification, setNotification] = useState<{
    type: 'success' | 'error'
    message: string
    /** The type someone else changed, while the admin picks which version to keep. */
    stale?: string
  } | null>(null)

  // Candidates & deliberation data for the current active round
  const [candidates, setCandidates] = useState<DeliberationCandidate[]>([])
  const [candidatesLoading, setCandidatesLoading] = useState(false)
  const [candidatesError, setCandidatesError] = useState(false)
  const [candidateFilter, setCandidateFilter] = useState<'advancing' | 'rejected' | 'undecided'>(
    'advancing',
  )
  const [candidateSearch, setCandidateSearch] = useState('')
  const [selectedAppIds, setSelectedAppIds] = useState<Set<string>>(new Set())
  const [excludeAlreadyNotified, setExcludeAlreadyNotified] = useState(true)

  // Send Emails confirmation modal state
  const [showConfirmModal, setShowConfirmModal] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendResult, setSendResult] = useState<RoundEmailResult | null>(null)
  const [sendError, setSendError] = useState<string | null>(null)
  // The request the open dialog is showing. Sending uses this same object, so
  // what goes out is what was previewed.
  const [request, setRequest] = useState<RoundEmailRequest | null>(null)
  const [preview, setPreview] = useState<RoundEmailPreview | null>(null)

  // Load templates. Until they have loaded there is nothing to edit or send.
  const cycleId = cycle?.id
  const latestTemplates = useRef(0)
  const loadTemplates = useCallback(async () => {
    const load = ++latestTemplates.current
    setTemplates([])
    setTemplatesError(false)
    setNotification(null)
    if (!cycleId) return
    try {
      const loaded = await getEmailTemplates(cycleId)
      if (load === latestTemplates.current) setTemplates(loaded)
    } catch {
      if (load === latestTemplates.current) setTemplatesError(true)
    }
  }, [cycleId])
  useEffect(() => {
    void loadTemplates()
  }, [loadTemplates])

  const savedTemplate = (type: string) => templates.find((t) => t.template_type === type)
  const draftKey = (type: string) => `${cycleId}:${type}`
  /** When the cycle's own copy was saved. Null while it uses the global or built-in one. */
  const versionOf = (t: EmailTemplate) => (t.cycle_id === cycleId ? t.updated_at ?? null : null)
  /** A template as the editor has it: with any unsaved edits. */
  const templateInUse = (type: string): EmailCopy | undefined => unsavedDrafts.get(draftKey(type)) ?? savedTemplate(type)
  const isUnsaved = (type: string) => unsavedDrafts.has(draftKey(type))
  const editing = templateInUse(selectedType)
  const unknown = editing ? unknownVariables(editing.subject, editing.html_body) : []

  function editTemplate(change: Partial<EmailCopy>) {
    const saved = savedTemplate(selectedType)
    if (!saved || !editing) return
    const { subject, html_body } = { ...editing, ...change }
    if (subject === saved.subject && html_body === saved.html_body) unsavedDrafts.delete(draftKey(selectedType))
    else {
      const seen = unsavedDrafts.get(draftKey(selectedType))?.seen
      unsavedDrafts.set(draftKey(selectedType), { subject, html_body, seen: seen === undefined ? versionOf(saved) : seen })
    }
    redraw()
  }

  // Where a "Fill in" button puts its text: the field last typed in.
  const lastField = useRef<'subject' | 'message'>('message')
  const subjectRef = useRef<HTMLInputElement>(null)
  const messageRef = useRef<TextInserter>(null)
  function insertVariable(tag: string) {
    const input = subjectRef.current
    if (lastField.current === 'message' || !input || !editing) return messageRef.current?.insert(tag)
    const at = input.selectionStart ?? input.value.length
    const end = input.selectionEnd ?? at
    editTemplate({ subject: input.value.slice(0, at) + tag + input.value.slice(end) })
    // After React has put the new text in, or the cursor would jump to the end.
    requestAnimationFrame(() => {
      input.focus()
      input.setSelectionRange(at + tag.length, at + tag.length)
    })
  }

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (unsavedDrafts.size > 0) e.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  function selectTemplate(type: typeof selectedType) {
    setSelectedType(type)
    setNotification(null)
  }

  // Load candidates for the active round
  const latestCandidates = useRef(0)
  async function loadCandidates() {
    const load = ++latestCandidates.current
    if (!cycle?.id) return
    setCandidatesLoading(true)
    setCandidatesError(false)
    try {
      const data = await getStageDeliberationData(cycle.id, toCohortStage(cycle.current_stage))
      if (load !== latestCandidates.current) return
      const list = data?.candidates || []
      setCandidates(list)
      setSelectedAppIds(
        defaultRecipientIds(partitionByDecision(list, cycle.current_stage), excludeAlreadyNotified),
      )
    } catch {
      if (load !== latestCandidates.current) return
      setCandidates([])
      setSelectedAppIds(new Set())
      setCandidatesError(true)
    } finally {
      if (load === latestCandidates.current) setCandidatesLoading(false)
    }
  }

  useEffect(() => {
    loadCandidates()
  }, [cycle?.id, cycle?.current_stage])

  // Candidate categorization
  const currentStage = cycle?.current_stage || 'application'

  const decisionGroups = useMemo(
    () => partitionByDecision(candidates, currentStage),
    [candidates, currentStage],
  )
  const {
    advancing: advancingCandidates,
    rejected: rejectedCandidates,
    undecided: undecidedCandidates,
  } = decisionGroups

  // Filter candidates shown on the right side
  const displayedCandidates = useMemo(() => {
    const pool =
      candidateFilter === 'advancing'
        ? advancingCandidates
        : candidateFilter === 'rejected'
          ? rejectedCandidates
          : undecidedCandidates
    return filterRecipients(pool, excludeAlreadyNotified, candidateSearch)
  }, [
    candidateFilter,
    advancingCandidates,
    rejectedCandidates,
    undecidedCandidates,
    excludeAlreadyNotified,
    candidateSearch,
  ])

  // One CSV per decision group, built by the shared exporter.
  function handleExport(group: DecisionExportGroup) {
    exportDecisionCsv(group, decisionGroups, cycle?.name, currentStage)
  }

  // Determine advancing template type for current round
  const advancingTemplateType = templateTypeFor(currentStage)

  const advancingTemplateLabel =
    TEMPLATE_TYPES.find((t) => t.id === advancingTemplateType)?.label || 'Advancement'

  // Selected candidates partition for sending
  const [advancingToSend, rejectedToSend] = useMemo(() => {
    const toSend = (group: DeliberationCandidate[]) =>
      group.filter((c) => selectedAppIds.has(c.application.id) && !(excludeAlreadyNotified && c.notified_at))
    return [toSend(advancingCandidates), toSend(rejectedCandidates)]
  }, [advancingCandidates, rejectedCandidates, selectedAppIds, excludeAlreadyNotified])
  const totalToSend = advancingToSend.length + rejectedToSend.length

  // Quick select helpers
  function toggleSelectCandidate(id: string) {
    const next = new Set(selectedAppIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSelectedAppIds(next)
  }

  function handleSelectAllInView() {
    const next = new Set(selectedAppIds)
    for (const c of displayedCandidates) {
      next.add(c.application.id)
    }
    setSelectedAppIds(next)
  }

  function handleDeselectAllInView() {
    const next = new Set(selectedAppIds)
    for (const c of displayedCandidates) {
      next.delete(c.application.id)
    }
    setSelectedAppIds(next)
  }

  // Save template
  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    setNotification(null)

    const saved = savedTemplate(selectedType)
    if (!cycle?.id || !editing || !saved) return

    const key = draftKey(selectedType)
    const sentDraft = unsavedDrafts.get(key)
    setSaving(true)
    try {
      const updated = await updateEmailTemplate(cycle.id, selectedType, {
        cycle_id: cycle.id,
        template_type: selectedType,
        subject: editing.subject,
        html_body: editing.html_body,
        seen_updated_at: sentDraft ? sentDraft.seen : versionOf(saved),
      })

      // Keep anything typed while the save was on its way.
      const typed = unsavedDrafts.get(key)
      if (typed === sentDraft) unsavedDrafts.delete(key)
      else if (typed) unsavedDrafts.set(key, { ...typed, seen: versionOf(updated) })
      setTemplates((prev) => prev.map((t) => (t.template_type === updated.template_type ? updated : t)))
      setNotification({ type: 'success', message: 'Saved.' })
    } catch (err: any) {
      setNotification(
        isStale(err)
          ? { type: 'error', message: err.message, stale: selectedType }
          : { type: 'error', message: `Couldn’t save. ${err.message}` },
      )
    } finally {
      setSaving(false)
    }
  }

  /** After someone else's save: take their version, or keep this one to save over it. */
  async function settle(type: string, keep: 'theirs' | 'mine') {
    if (!cycleId) return
    try {
      const loaded = await getEmailTemplates(cycleId)
      const theirs = loaded.find((t) => t.template_type === type)
      const mine = templateInUse(type)
      if (!theirs) return
      if (keep === 'mine' && mine) {
        unsavedDrafts.set(draftKey(type), { subject: mine.subject, html_body: mine.html_body, seen: versionOf(theirs) })
      } else unsavedDrafts.delete(draftKey(type))
      setTemplates(loaded)
      setNotification(
        keep === 'mine'
          ? { type: 'success', message: 'Kept your version. Saving now replaces theirs.' }
          : { type: 'success', message: 'This is the version they saved.' },
      )
    } catch {
      setNotification({ type: 'error', message: 'Could not load their version. Try again.', stale: type })
    }
  }

  async function openSendDialog() {
    const advancingTemplate = templateInUse(advancingTemplateType)
    const rejectedTemplate = templateInUse('rejected')
    if (!cycle?.id || !advancingTemplate || !rejectedTemplate) return
    const copy = ({ subject, html_body, text_body }: EmailCopy) => ({ subject, html_body, text_body })
    await loadPreview({
      cycleId: cycle.id,
      stage: cycle.current_stage,
      advancingAppIds: advancingToSend.map((c) => c.application.id),
      rejectedAppIds: rejectedToSend.map((c) => c.application.id),
      advancingTemplate: copy(advancingTemplate),
      rejectedTemplate: copy(rejectedTemplate),
      skipAlreadyNotified: excludeAlreadyNotified,
    })
  }

  const latestPreview = useRef<RoundEmailRequest | null>(null)
  async function loadPreview(next: RoundEmailRequest) {
    latestPreview.current = next
    setRequest(next)
    setPreview(null)
    setSendResult(null)
    setSendError(null)
    setShowConfirmModal(true)
    try {
      const loaded = await previewRoundEmails(next)
      // Closed and reopened meanwhile: this is no longer what would be sent.
      if (latestPreview.current === next) setPreview(loaded)
    } catch (err) {
      if (latestPreview.current !== next) return
      setSendError(`Couldn't load the preview. ${err instanceof Error ? err.message : ''}`)
    }
  }

  async function handleConfirmSend() {
    if (!request || !preview?.to_send) return
    setSending(true)
    setSendError(null)
    try {
      setSendResult(await sendRoundEmails(request))
    } catch (err) {
      setSendError(
        `${err instanceof Error ? err.message : 'Something went wrong.'} Some emails may have gone out. Close this and check who is marked Emailed before sending again.`,
      )
      // One send per preview: the list has to be looked at again first.
      setPreview(null)
    } finally {
      setSending(false)
    }
    await loadCandidates()
  }

  const groups = {
    advancing: { label: currentStage === 'decision' ? 'Accepted' : 'Advancing', people: advancingCandidates },
    rejected: { label: 'Not selected', people: rejectedCandidates },
    undecided: { label: 'Undecided', people: undecidedCandidates },
  }
  const allInView = displayedCandidates.length > 0 && displayedCandidates.every((c) => selectedAppIds.has(c.application.id))
  const emailFor = candidateFilter === 'rejected' ? 'Rejection' : advancingTemplateLabel

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Emails"
        subtitle={cycle ? `Tell people about the ${roundLabel(cycle.current_stage)} decisions · ${cycle.name}` : undefined}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <ExportDecisionsMenu
              advancingCount={advancingCandidates.length}
              rejectedCount={rejectedCandidates.length}
              undecidedCount={undecidedCandidates.length}
              disabled={candidatesLoading}
              onExport={handleExport}
            />
            <Button onClick={openSendDialog} disabled={totalToSend === 0 || candidatesLoading || templates.length === 0}>
              <MailIcon />
              {totalToSend === 0 ? 'Review and send' : `Review and send to ${totalToSend}`}
            </Button>
          </div>
        }
      />

      <div role="tablist" aria-label="Email" className="flex gap-1 overflow-x-auto border-b border-slate-300">
        {TEMPLATE_TYPES.map((type) => (
          <button
            key={type.id}
            type="button"
            role="tab"
            aria-selected={selectedType === type.id}
            onClick={() => selectTemplate(type.id)}
            className={`h-11 shrink-0 cursor-pointer border-b-[3px] px-3.5 text-sm font-medium ${
              selectedType === type.id ? 'border-selected text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {type.label}
            {isUnsaved(type.id) && <span className="ml-1.5 text-warning-fg">(not saved)</span>}
          </button>
        ))}
      </div>

      {notification && (
        <div
          role={notification.type === 'success' ? 'status' : 'alert'}
          className={`flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl px-5 py-3 text-sm font-medium ${
            notification.type === 'success' ? 'bg-success-bg text-success-fg' : 'bg-danger-bg text-danger-fg'
          }`}
        >
          <span className="flex-1">{notification.message}</span>
          {notification.stale &&
            (['theirs', 'mine'] as const).map((keep) => (
              <button
                key={keep}
                type="button"
                onClick={() => void settle(notification.stale!, keep)}
                className="cursor-pointer font-semibold underline underline-offset-2"
              >
                {keep === 'theirs' ? 'Use their version' : 'Keep mine'}
              </button>
            ))}
          <button type="button" onClick={() => setNotification(null)} className="cursor-pointer font-semibold underline underline-offset-2">
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,9fr)_minmax(0,7fr)]">
        <Card className="px-7 py-6">
          {templatesError ? (
            <LoadError title="Couldn't load the emails" onRetry={loadTemplates} />
          ) : !editing ? (
            <Spinner label="Loading the emails" />
          ) : (
            <form onSubmit={handleSave} className="space-y-5">
              <label className={`block ${labelClass}`}>
                Subject
                <input
                  ref={subjectRef}
                  type="text"
                  required
                  value={editing.subject}
                  onChange={(e) => editTemplate({ subject: e.target.value })}
                  onFocus={() => (lastField.current = 'subject')}
                  className={inputClass}
                  placeholder="Like: Invitation to TBG Coffee Chats"
                />
              </label>

              <div onFocus={() => (lastField.current = 'message')}>
                <span className={labelClass}>Message</span>
                <RichTextEditor
                  key={selectedType}
                  ref={messageRef}
                  value={editing.html_body}
                  onChange={(html_body) => editTemplate({ html_body })}
                />
                <p className="mt-1.5 text-sm text-slate-600">The TBG signature is added at the end.</p>
              </div>

              <div>
                <p className={labelClass}>Fill in for each person</p>
                <p className="text-sm text-slate-600">Adds it where your cursor is, in the subject or the message.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {EMAIL_VARIABLES.map((v) => (
                    <Button key={v.tag} type="button" variant="secondary" size="sm" title={`${v.desc}: ${v.tag}`} onClick={() => insertVariable(v.tag)}>
                      {v.label}
                    </Button>
                  ))}
                </div>
              </div>

              {/* Always there, so a screen reader hears it change. */}
              <div role="status">
                {unknown.length > 0 && (
                  <p className="rounded-xl bg-warning-bg px-4 py-3 text-sm wrap-anywhere text-warning-fg">
                    <strong>{unknown.join(', ')}</strong> {unknown.length === 1 ? 'isn’t something' : 'aren’t things'} we can fill
                    in, so applicants would see it as typed. This email can’t be sent until it’s fixed.
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" disabled={saving} variant="secondary">
                  {saving ? 'Saving…' : 'Save'}
                </Button>
                {isUnsaved(selectedType) && (
                  <p className="text-sm text-slate-600">Not saved yet. Your changes are included if you send now.</p>
                )}
              </div>
            </form>
          )}
        </Card>

        <Card className="px-7 py-6">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-xl font-semibold text-slate-900">Who gets it</h2>
            {candidateFilter !== 'undecided' && displayedCandidates.length > 0 && (
              <button
                type="button"
                onClick={allInView ? handleDeselectAllInView : handleSelectAllInView}
                className={`text-sm ${linkClass}`}
              >
                {allInView ? 'Clear all' : 'Select all'}
              </button>
            )}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {(['advancing', 'rejected', 'undecided'] as const).map(
              (id) =>
                (id !== 'undecided' || undecidedCandidates.length > 0) && (
                  <Chip
                    key={id}
                    on={candidateFilter === id}
                    onClick={() => {
                      setCandidateFilter(id)
                      if (id !== 'undecided') selectTemplate(id === 'rejected' ? 'rejected' : advancingTemplateType)
                    }}
                  >
                    {groups[id].label} ({groups[id].people.length})
                  </Chip>
                ),
            )}
          </div>
          <p className="mt-3 text-sm text-slate-700">
            {candidateFilter === 'undecided'
              ? 'Nobody here is emailed until they have a decision.'
              : `They get the ${emailFor}.`}
          </p>
          <SearchBox outlined className="mt-3" label="Search these people" value={candidateSearch} onChange={setCandidateSearch} placeholder="Search name, email or major" />
          <label className="mt-2 flex min-h-11 cursor-pointer items-center gap-3 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={excludeAlreadyNotified}
              onChange={(e) => setExcludeAlreadyNotified(e.target.checked)}
              className="h-4 w-4"
            />
            Leave out people already emailed
          </label>

          <div className="max-h-[26rem] overflow-y-auto">
            {candidatesLoading ? (
              <Spinner label="Loading people" />
            ) : candidatesError ? (
              <LoadError title="Couldn't load the people" onRetry={loadCandidates} />
            ) : displayedCandidates.length === 0 ? (
              <p className="py-6 text-sm text-slate-600">
                {candidateSearch.trim() !== '' || groups[candidateFilter].people.length > 0 ? 'No one matches.' : 'Nobody yet.'}
              </p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {displayedCandidates.map((c) => {
                  const who = (
                    <>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-slate-900">{c.application.full_name}</span>
                        <span className="block truncate text-sm text-slate-600">{c.application.email}</span>
                      </span>
                      {c.notified_at ? (
                        <Tag tone="info">Emailed</Tag>
                      ) : (
                        c.told_decision && <Tag tone="warn">{toldLabel(c.told_decision, currentStage)}</Tag>
                      )}
                    </>
                  )
                  return (
                    <li key={c.application.id}>
                      {candidateFilter === 'undecided' ? (
                        <div className="flex items-center gap-3 py-3">{who}</div>
                      ) : (
                        <label className="flex cursor-pointer items-center gap-3 py-3">
                          <input
                            type="checkbox"
                            checked={selectedAppIds.has(c.application.id)}
                            onChange={() => toggleSelectCandidate(c.application.id)}
                            className="h-4 w-4 shrink-0"
                          />
                          {who}
                        </label>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          <p className="mt-3 text-sm text-slate-700">
            {totalToSend > 0 && (
              <>
                Sending to <span className="font-semibold text-slate-900">{totalToSend}</span>: {advancingToSend.length}{' '}
                {groups.advancing.label.toLowerCase()}, {rejectedToSend.length} not selected.{' '}
              </>
            )}
            We can send up to 100 emails a day.
          </p>
          {(exceedsDailyCap(totalToSend) || (currentStage === 'application' && exceedsDailyCap(candidates.length))) && (
            <p className="mt-3 rounded-xl bg-danger-bg px-4 py-3 text-sm font-medium text-danger-fg">
              This round has {candidates.length} people. Emails past 100 in a day fail, unless the club’s Resend plan is upgraded.
              It is safest to email from Coffee Chats on.
            </p>
          )}
        </Card>
      </div>

      {showConfirmModal && (
        <Dialog
          label="Send decision emails"
          onClose={() => !sending && setShowConfirmModal(false)}
          className="flex max-h-[90vh] max-w-2xl flex-col gap-5 overflow-hidden px-7 py-6"
        >
          <div>
            <h3 className="text-xl font-semibold text-slate-900">Send decision emails</h3>
            {!sendResult && <p className="text-sm text-slate-700">Check each email and who gets it before it goes out.</p>}
          </div>

          {sendResult ? (
            <>
              <ul
                role="status"
                className={`space-y-1 rounded-xl px-5 py-4 text-sm ${
                  sendResult.sent > 0 && sendResult.errors + sendResult.unrecorded === 0
                    ? 'bg-success-bg text-success-fg'
                    : 'bg-warning-bg text-warning-fg'
                }`}
              >
                {sendSummary(sendResult).map((line, i) => (
                  <li key={line} className={i === 0 ? 'font-semibold' : undefined}>
                    {line}
                  </li>
                ))}
              </ul>
              <div className="flex justify-end">
                <Button onClick={() => setShowConfirmModal(false)}>Done</Button>
              </div>
            </>
          ) : (
            <>
              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto text-sm">
                {exceedsDailyCap(totalToSend) && (
                  <p className="rounded-xl bg-warning-bg px-4 py-3 text-warning-fg">
                    <strong>That is more than 100.</strong> You picked {totalToSend} people, and the free Resend plan sends 100
                    emails a day. The rest will fail unless the plan is upgraded.
                  </p>
                )}
                {sendError && (
                  <p role="alert" className="rounded-xl bg-danger-bg px-4 py-3 text-danger-fg">
                    {sendError}
                  </p>
                )}

                {preview ? (
                  <>
                    {/* The first email of each kind, rendered by the server that sends it. */}
                    {(
                      [
                        [advancingTemplateLabel, preview.advancing, isUnsaved(advancingTemplateType)],
                        ['Rejection', preview.rejected, isUnsaved('rejected')],
                      ] as const
                    ).map(
                      ([label, email, unsaved]) =>
                        email && (
                          <section key={label}>
                            <h4 className="text-base font-semibold text-slate-900">{label}</h4>
                            <p className="text-slate-600">
                              As {email.to} will see it{unsaved && ', with your unsaved changes'}
                            </p>
                            <div className="mt-2 overflow-hidden rounded-xl ring-1 ring-slate-200">
                              <p className="px-4 py-2.5 font-semibold text-slate-900">{email.subject}</p>
                              <iframe title={`${label} email`} sandbox="" srcDoc={email.html} className="h-52 w-full bg-[#fff]" />
                            </div>
                          </section>
                        ),
                    )}
                    {[correctionNotice(preview.corrected), ...leftOut(preview)].map(
                      (line) =>
                        line && (
                          <p key={line} className="font-medium text-warning-fg">
                            {line}
                          </p>
                        ),
                    )}
                  </>
                ) : (
                  !sendError && <Spinner label="Loading the emails" />
                )}

                <Recipients title={groups.advancing.label} email={advancingTemplateLabel} people={advancingToSend} />
                <Recipients title="Not selected" email="Rejection" people={rejectedToSend} />
              </div>

              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setShowConfirmModal(false)} disabled={sending}>
                  Cancel
                </Button>
                <Button onClick={handleConfirmSend} disabled={sending || !preview?.to_send}>
                  {sending
                    ? 'Sending…'
                    : `Send ${preview?.to_send ?? totalToSend} ${preview?.to_send === 1 ? 'email' : 'emails'}`}
                </Button>
              </div>
            </>
          )}
        </Dialog>
      )}
    </div>
  )
}
