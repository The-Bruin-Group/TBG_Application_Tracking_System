import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { Button, Card, LoadError, SectionHeading, Spinner, Dialog } from '../components/ui'
import { RichTextEditor } from '../components/RichTextEditor'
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
import { ROUND_PHASE_LABELS, roundLabel } from '../types'
import { Send, AlertTriangle, Search } from 'lucide-react'

const TEMPLATE_TYPES = [
  { id: 'coffee_chat', label: 'Coffee Chat Invite' },
  { id: 'group_showcase', label: 'Group Showcase + Final Round Invite' },
  { id: 'accepted', label: 'Acceptance' },
  { id: 'rejected', label: 'Rejection' },
]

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
      setNotification({ type: 'success', message: 'Template saved.' })
    } catch (err: any) {
      setNotification(
        isStale(err)
          ? { type: 'error', message: err.message, stale: selectedType }
          : { type: 'error', message: `Error saving template: ${err.message}` },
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
        `${err instanceof Error ? err.message : 'Something went wrong.'} Some emails may have gone out. Close this and check who is marked Notified before sending again.`,
      )
      // One send per preview: the list has to be looked at again first.
      setPreview(null)
    } finally {
      setSending(false)
    }
    await loadCandidates()
  }

  return (
    // No padding of its own: <main> pads every page. This screen used to add
    // px-6/pt-4 on top (and an inner scroll area that never took effect), so it
    // sat 24px further in and 16px lower than every other page.
    <div className="space-y-6">
      {/* Header & Top-Right Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <SectionHeading
            title="Emails"
            subtitle={
              cycle
                ? `${cycle.name} · ${roundLabel(cycle.current_stage)} · ${
                    ROUND_PHASE_LABELS[cycle.current_phase]
                  }`
                : undefined
            }
          />
        </div>

        {/* Top-Right "Send Emails" Button */}
        <div className="flex items-center gap-3">
          <ExportDecisionsMenu
            advancingCount={advancingCandidates.length}
            rejectedCount={rejectedCandidates.length}
            undecidedCount={undecidedCandidates.length}
            disabled={candidatesLoading}
            onExport={handleExport}
          />
          <Button
            variant="primary"
            size="md"
            onClick={openSendDialog}
            disabled={totalToSend === 0 || candidatesLoading || templates.length === 0}
            className="font-semibold shadow-sm inline-flex items-center gap-2"
          >
            <Send className="h-4 w-4" />
            Send Emails ({totalToSend})
          </Button>
        </div>
      </div>

      {/* Resend Daily Limit Notice */}
      <div>
        <div
          className={`rounded-xl border p-3 text-xs flex items-start gap-2.5 ${
            currentStage === 'application' && candidates.length > 100
              ? 'border-danger/30 bg-danger-bg text-danger-fg'
              : 'border-warning/30 bg-warning-bg/80 text-warning-fg'
          }`}
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            <span className="font-bold">Resend Daily Quota Notice:</span> Resend is capped at{' '}
            <strong>100 emails/day</strong> on the free tier. Only use this email dispatch feature
            for <strong>Coffee Chats and beyond</strong>, where candidate cohorts fit within the
            quota.
            {currentStage === 'application' && candidates.length > 100 && (
              <span className="block mt-1 font-semibold text-danger-fg">
                Warning: Current round is Application with {candidates.length} candidates. Sending
                all decisions here will exceed your daily quota! Use with caution or upgrade your
                Resend plan.
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Main Split Layout: Left Editor + Cheat Sheet, Right Candidate Roster */}
      <div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          
          {/* Left Column: Template Editor + Cheat Sheet (7 Cols) */}
          <div className="lg:col-span-7 space-y-4">
            {notification && (
              <div
                className={`rounded-xl p-3.5 text-xs font-medium flex items-center justify-between ${
                  notification.type === 'success'
                    ? 'bg-success-bg text-success-fg border border-success/30'
                    : 'bg-danger-bg text-danger-fg border border-danger/30'
                }`}
              >
                <span className="flex-1">{notification.message}</span>
                {notification.stale && (
                  <>
                    {(['theirs', 'mine'] as const).map((keep) => (
                      <button
                        key={keep}
                        type="button"
                        onClick={() => void settle(notification.stale!, keep)}
                        className="text-xs font-semibold ml-3 hover:opacity-75 cursor-pointer underline"
                      >
                        {keep === 'theirs' ? 'Use their version' : 'Keep mine'}
                      </button>
                    ))}
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setNotification(null)}
                  className="text-xs font-semibold ml-3 hover:opacity-75 cursor-pointer underline"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Template Editor Card */}
            <Card className="p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold text-slate-900">Template</h2>
                <span className="text-xs font-medium text-slate-500">
                  {`${cycle?.name || 'Cycle'} Template`}
                </span>
              </div>

              {/* Template Pill Selector */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Template
                </label>
                <div className="flex flex-wrap gap-2">
                  {TEMPLATE_TYPES.map((type) => {
                    const isForCurrentRound =
                      (type.id === advancingTemplateType && candidateFilter === 'advancing') ||
                      (type.id === 'rejected' && candidateFilter === 'rejected')

                    return (
                      <button
                        key={type.id}
                        type="button"
                        onClick={() => selectTemplate(type.id)}
                        className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                          selectedType === type.id
                            ? 'bg-bruin-800 text-white shadow-xs'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        } ${isForCurrentRound ? 'ring-2 ring-gold-400' : ''}`}
                      >
                        {type.label}
                        {isUnsaved(type.id) && ' •'}
                      </button>
                    )
                  })}
                </div>
              </div>

              {templatesError ? (
                <LoadError title="Couldn't load the templates" onRetry={loadTemplates} />
              ) : !editing ? (
                <Spinner label="Loading templates…" />
              ) : (
              <form onSubmit={handleSave} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Subject
                  </label>
                  <input
                    type="text"
                    required
                    value={editing.subject}
                    onChange={(e) => editTemplate({ subject: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-bruin-500 focus:outline-none focus:ring-1 focus:ring-bruin-500"
                    placeholder="e.g. Invitation to TBG Coffee Chats"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Body
                  </label>
                  <RichTextEditor
                    key={selectedType}
                    value={editing.html_body}
                    onChange={(html_body) => editTemplate({ html_body })}
                  />
                </div>

                {/* Always there, so a screen reader hears it change. */}
                <div role="status">
                  {unknown.length > 0 && (
                    <p className="rounded-lg border border-warning/30 bg-warning-bg p-2.5 text-xs text-warning-fg wrap-anywhere">
                      <strong>{unknown.join(', ')}</strong> {unknown.length === 1 ? 'isn’t a variable' : 'aren’t variables'}, so
                      applicants would see it as typed. Use one from the list below. This email can’t be sent until it’s fixed.
                    </p>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
                  <p className="text-[11px] text-slate-400">
                    {isUnsaved(selectedType)
                      ? 'Unsaved changes. They are included if you send now.'
                      : 'Official TBG signature is automatically appended.'}
                  </p>
                  <Button
                    type="submit"
                    disabled={saving}
                    size="sm"
                    variant="secondary"
                  >
                    {saving ? 'Saving…' : 'Save Template'}
                  </Button>
                </div>
              </form>
              )}
            </Card>

            {/* Variables Cheat Sheet (Underneath Template Editor) */}
            <Card className="p-4 shadow-sm bg-slate-50/70 border-slate-200">
              <h3 className="text-xs font-bold text-slate-900 mb-1 flex items-center gap-1.5">
                <span>Variables</span>
              </h3>
              <p className="text-[11px] text-slate-500 mb-3">
                Use these anywhere in the subject or body. Each is replaced with the candidate's
                own details when the email is sent.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {EMAIL_VARIABLES.map((v) => (
                  <div
                    key={v.tag}
                    className="flex items-center gap-2 rounded-md bg-white border border-slate-200/80 px-2.5 py-1.5 text-xs shadow-2xs"
                  >
                    <span className="font-mono text-[11px] font-bold text-bruin-800 bg-bruin-50 px-1.5 py-0.5 rounded border border-bruin-200/60">
                      {v.tag}
                    </span>
                    <span className="text-slate-600 text-[11px] truncate">{v.desc}</span>
                  </div>
                ))}
              </div>
            </Card>
          </div>

          {/* Right Column: Candidate List with Toggle (5 Cols) */}
          <div className="lg:col-span-5 space-y-4">
            <Card className="p-4 shadow-sm space-y-3 flex flex-col h-[750px]">
              <div>
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900">
                    Candidate Decisions ({candidates.length})
                  </h3>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-600">
                    Round: {roundLabel(currentStage)}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Review and select candidates to receive decision emails for this round.
                </p>
              </div>

              {/* Toggle: Accepted/Advancing vs Rejected */}
              <div className="grid grid-cols-2 rounded-lg bg-slate-100 p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => {
                    setCandidateFilter('advancing')
                    selectTemplate(advancingTemplateType)
                  }}
                  className={`py-1.5 rounded-md text-center transition cursor-pointer ${
                    candidateFilter === 'advancing'
                      ? 'bg-white text-success-fg shadow-xs font-bold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Advancing ({advancingCandidates.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCandidateFilter('rejected')
                    selectTemplate('rejected')
                  }}
                  className={`py-1.5 rounded-md text-center transition cursor-pointer ${
                    candidateFilter === 'rejected'
                      ? 'bg-white text-danger-fg shadow-xs font-bold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Rejected ({rejectedCandidates.length})
                </button>
              </div>

              {/* Undecided Warning if any */}
              {undecidedCandidates.length > 0 && (
                <div className="rounded-md bg-warning-bg border border-warning/30 p-2 text-[11px] text-warning-fg flex items-center justify-between">
                  <span>
                    {undecidedCandidates.length} candidate(s) still undecided in this round.
                  </span>
                  <button
                    type="button"
                    onClick={() => setCandidateFilter('undecided')}
                    className="font-bold underline cursor-pointer text-warning-fg"
                  >
                    View
                  </button>
                </div>
              )}

              {/* Search & Filter Bar */}
              <div className="space-y-2">
                <div className="relative">
                  <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="search"
                    placeholder="Search candidate name, email, or major…"
                    value={candidateSearch}
                    onChange={(e) => setCandidateSearch(e.target.value)}
                    className="w-full rounded-md border border-slate-300 pl-8 pr-3 py-1.5 text-xs outline-none focus:border-bruin-500"
                  />
                </div>

                <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={excludeAlreadyNotified}
                      onChange={(e) => setExcludeAlreadyNotified(e.target.checked)}
                      className="rounded border-slate-300 text-bruin-600 focus:ring-bruin-500 h-3.5 w-3.5"
                    />
                    <span className="text-[11px]">Exclude already notified</span>
                  </label>

                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={handleSelectAllInView}
                      className="hover:text-bruin-700 underline cursor-pointer"
                    >
                      Select all
                    </button>
                    <span>•</span>
                    <button
                      type="button"
                      onClick={handleDeselectAllInView}
                      className="hover:text-bruin-700 underline cursor-pointer"
                    >
                      Deselect all
                    </button>
                  </div>
                </div>
              </div>

              {/* Candidate Roster Scrollable List */}
              <div className="flex-1 overflow-y-auto divide-y divide-slate-100 rounded-md border border-slate-200 bg-white">
                {candidatesLoading ? (
                  <div className="py-12 text-center">
                    <Spinner label="Loading candidates…" />
                  </div>
                ) : candidatesError ? (
                  <LoadError title="Couldn't load the candidates" onRetry={loadCandidates} />
                ) : displayedCandidates.length === 0 ? (
                  <div className="py-12 text-center text-xs text-slate-400">
                    No candidates found for this view.
                  </div>
                ) : (
                  displayedCandidates.map((c) => {
                    const isSelected = selectedAppIds.has(c.application.id)
                    const isNotified = Boolean(c.notified_at)

                    return (
                      <div
                        key={c.application.id}
                        onClick={() => toggleSelectCandidate(c.application.id)}
                        className={`flex items-start gap-2.5 p-2.5 text-xs transition cursor-pointer hover:bg-slate-50 ${
                          isSelected ? 'bg-bruin-50/40' : ''
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectCandidate(c.application.id)}
                          onClick={(e) => e.stopPropagation()}
                          className="mt-0.5 rounded border-slate-300 text-bruin-600 focus:ring-bruin-500 h-3.5 w-3.5 cursor-pointer"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-semibold text-slate-900 truncate">
                              {c.application.full_name}
                            </span>
                            {isNotified ? (
                              <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-info-bg px-2 py-0.2 text-[10px] font-semibold text-info-fg">
                                Notified
                              </span>
                            ) : c.told_decision ? (
                              <span className="shrink-0 inline-flex items-center rounded-full bg-warning-bg px-2 py-0.2 text-[10px] font-semibold text-warning-fg">
                                {toldLabel(c.told_decision, currentStage)}
                              </span>
                            ) : (
                              <span className="shrink-0 inline-flex items-center rounded-full bg-slate-100 px-1.5 py-0.2 text-[10px] font-medium text-slate-600">
                                Ready
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {c.application.email}
                          </div>
                          <div className="text-[10px] text-slate-400 mt-0.5 truncate">
                            {c.application.major || 'Undeclared'} • {c.application.standing}
                          </div>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>

              {/* Roster Bottom Status Bar */}
              <div className="text-[11px] text-slate-500 pt-1 flex items-center justify-between border-t border-slate-100">
                <span>
                  Selected for send:{' '}
                  <strong className="text-slate-900">{totalToSend}</strong> candidates
                </span>
                <span className="text-[10px] text-slate-400">
                  Advancing: {advancingToSend.length} | Rejected: {rejectedToSend.length}
                </span>
              </div>
            </Card>
          </div>

        </div>
      </div>

      {/* Confirmation Popup Modal */}
      {showConfirmModal && (
        <Dialog
          label="Send decision emails"
          onClose={() => !sending && setShowConfirmModal(false)}
          className="flex max-h-[90vh] max-w-2xl flex-col space-y-4 overflow-hidden p-6"
        >
          <div className="flex items-start justify-between border-b border-slate-100 pb-3">
            <div>
              <h3 className="font-display text-lg font-bold text-slate-900">
                Send decision emails
              </h3>
              <p className="text-xs text-slate-500">
                Review email templates and recipient lists before dispatching via Resend.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowConfirmModal(false)}
              disabled={sending}
              aria-label="Close"
              className="text-slate-400 hover:text-slate-600 text-lg leading-none cursor-pointer"
            >
              ✕
            </button>
          </div>

          {sendResult ? (
            <div className="space-y-4 py-4">
              <div
                role="status"
                className={`rounded-xl border p-4 text-sm ${
                  sendResult.sent > 0 && sendResult.errors + sendResult.unrecorded === 0
                    ? 'bg-success-bg border-success/30 text-success-fg'
                    : 'bg-warning-bg border-warning/30 text-warning-fg'
                }`}
              >
                <ul className="space-y-1">
                  {sendSummary(sendResult).map((line, i) => (
                    <li key={line} className={i === 0 ? 'font-bold' : 'text-xs'}>
                      {line}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="flex justify-end">
                <Button variant="primary" size="sm" onClick={() => setShowConfirmModal(false)}>
                  Done
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex-1 overflow-y-auto space-y-4 text-xs pr-1">
                {/* Resend Limit Check */}
                {exceedsDailyCap(totalToSend) && (
                  <div className="rounded-lg bg-warning-bg border border-warning/30 p-3 text-warning-fg flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-warning" />
                    <div>
                      <strong>Warning: Exceeds 100/day Free Tier Cap.</strong> You have selected{' '}
                      <strong>{totalToSend}</strong> candidates. Resend free tier allows 100 emails/day.
                      Emails beyond 100 will fail unless your account has an upgraded plan.
                    </div>
                  </div>
                )}

                {sendError && (
                  <div role="alert" className="rounded-lg border border-danger/30 bg-danger-bg p-3 text-danger-fg">
                    {sendError}
                  </div>
                )}

                {/* Section 1: the first email of each kind, rendered by the server that sends it */}
                <div className="rounded-xl border border-slate-200 p-3.5 space-y-3 bg-slate-50/50">
                  <h4 className="font-bold text-slate-800 text-xs uppercase tracking-wider">
                    1. Emails, as the first recipient will see them
                  </h4>
                  {preview ? (
                    <>
                      {(
                        [
                          [advancingTemplateLabel, preview.advancing, isUnsaved(advancingTemplateType)],
                          ['Rejection', preview.rejected, isUnsaved('rejected')],
                        ] as const
                      ).map(
                        ([label, email, unsaved]) =>
                          email && (
                            <div key={label} className="overflow-hidden rounded-lg border border-slate-200 bg-white">
                              <div className="space-y-0.5 border-b border-slate-100 p-2.5">
                                <div className="text-[11px] font-semibold text-slate-500">
                                  {label} · to {email.to}
                                  {unsaved && ' · includes unsaved changes'}
                                </div>
                                <div className="font-medium text-slate-900">{email.subject}</div>
                              </div>
                              <iframe title={`${label} email`} sandbox="" srcDoc={email.html} className="h-52 w-full" />
                            </div>
                          ),
                      )}
                      {correctionNotice(preview.corrected) && (
                        <p className="font-medium text-warning-fg">{correctionNotice(preview.corrected)}</p>
                      )}
                      {leftOut(preview).map((line) => (
                        <p key={line} className="font-medium text-warning-fg">
                          {line}
                        </p>
                      ))}
                    </>
                  ) : (
                    !sendError && <Spinner label="Loading preview…" />
                  )}
                </div>

                {/* Section 2: Recipient Breakdown */}
                <div className="rounded-xl border border-slate-200 p-3.5 space-y-3 bg-slate-50/50">
                  <h4 className="font-bold text-slate-800 text-xs uppercase tracking-wider">
                    2. Applicant List & Recipient Breakdown ({totalToSend} total)
                  </h4>

                  {/* Advancing list */}
                  {advancingToSend.length > 0 && (
                    <div>
                      <div className="text-[11px] font-bold text-success-fg mb-1 flex items-center justify-between">
                        <span>Advancing / Accepted ({advancingToSend.length}):</span>
                        <span className="text-[10px] text-slate-500 font-normal">
                          Will receive {advancingTemplateLabel}
                        </span>
                      </div>
                      <div className="max-h-28 overflow-y-auto rounded-md border border-slate-200 bg-white divide-y divide-slate-100 text-[11px]">
                        {advancingToSend.map((c) => (
                          <div key={c.application.id} className="p-1.5 flex justify-between">
                            <span className="font-medium text-slate-800">{c.application.full_name}</span>
                            <span className="text-slate-500">{c.application.email}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Rejected list */}
                  {rejectedToSend.length > 0 && (
                    <div>
                      <div className="text-[11px] font-bold text-danger-fg mb-1 flex items-center justify-between">
                        <span>Rejected / Not Selected ({rejectedToSend.length}):</span>
                        <span className="text-[10px] text-slate-500 font-normal">
                          Will receive Rejection template
                        </span>
                      </div>
                      <div className="max-h-28 overflow-y-auto rounded-md border border-slate-200 bg-white divide-y divide-slate-100 text-[11px]">
                        {rejectedToSend.map((c) => (
                          <div key={c.application.id} className="p-1.5 flex justify-between">
                            <span className="font-medium text-slate-800">{c.application.full_name}</span>
                            <span className="text-slate-500">{c.application.email}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Modal Footer */}
              <div className="flex items-center justify-between pt-3 border-t border-slate-100">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setShowConfirmModal(false)}
                  disabled={sending}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleConfirmSend}
                  disabled={sending || !preview?.to_send}
                  className="inline-flex items-center gap-2"
                >
                  {sending ? (
                    <>
                      <Spinner label="Sending emails…" />
                    </>
                  ) : (
                    <>
                      <Send className="h-3.5 w-3.5" />
                      <span>
                        Send {preview?.to_send ?? totalToSend} {preview?.to_send === 1 ? 'email' : 'emails'}
                      </span>
                    </>
                  )}
                </Button>
              </div>
            </>
          )}
        </Dialog>
      )}
    </div>
  )
}
