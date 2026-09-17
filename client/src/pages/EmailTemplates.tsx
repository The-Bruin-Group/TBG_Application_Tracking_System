import React, { useEffect, useMemo, useState } from 'react'
import { Button, Card, SectionHeading, Spinner } from '../components/ui'
import { RichTextEditor } from '../components/RichTextEditor'
import { getEmailTemplates, updateEmailTemplate, type EmailTemplate } from '../api/templates'
import {
  getStageDeliberationData,
  notifyRoundDecisions,
  toCohortStage,
  type DeliberationCandidate,
} from '../api/deliberation'
import { useCycle } from '../context/CycleContext'
import { ExportDecisionsMenu, type DecisionExportGroup } from '../components/ExportDecisionsMenu'
import { downloadCsv, toCsv } from '../lib/csv'
import { ROUND_PHASE_LABELS, STAGE_LABELS } from '../types'
import { Send, AlertTriangle, CheckCircle2, Search } from 'lucide-react'

const TEMPLATE_TYPES = [
  { id: 'coffee_chat', label: 'Coffee Chat Invite' },
  { id: 'group_showcase', label: 'Group Showcase + Final Round Invite' },
  { id: 'accepted', label: 'Acceptance' },
  { id: 'rejected', label: 'Rejection' },
  { id: 'team_invite', label: 'Team Invite (Global)' },
]

const VARIABLES = [
  { tag: '{{first_name}}', desc: "Applicant's first name" },
  { tag: '{{last_name}}', desc: "Applicant's last name" },
  { tag: '{{full_name}}', desc: "Applicant's full name" },
  { tag: '{{stage}}', desc: 'Current Stage (e.g. "Coffee Chat")' },
  { tag: '{{status}}', desc: 'Decision Status (e.g. "Accepted")' },
  { tag: '{{cycle_name}}', desc: 'Current Recruitment Cycle' },
  { tag: '{{name}}', desc: 'Team Member Name (Team Invite only)' },
]

const DEFAULT_HTML =
  '<p>Dear {{first_name}},</p><p>We have an update regarding your application.</p><p>Best,</p>'
const DEFAULT_INVITE_HTML =
  '<p>Welcome {{name}} to The Bruin Group Recruitment Platform.</p><p>We are happy to have you on board. Click on the link below and create your account and you will have access to the system!</p><p><a href="/login?mode=signup">Create your account</a></p>'

export default function EmailManagement() {
  const { cycle } = useCycle()
  const [templates, setTemplates] = useState<EmailTemplate[]>([])
  const [selectedType, setSelectedType] = useState(TEMPLATE_TYPES[0].id)
  const [subject, setSubject] = useState('')
  const [htmlBody, setHtmlBody] = useState('')
  const [saving, setSaving] = useState(false)
  const [notification, setNotification] = useState<{
    type: 'success' | 'error'
    message: string
  } | null>(null)

  // Candidates & deliberation data for the current active round
  const [candidates, setCandidates] = useState<DeliberationCandidate[]>([])
  const [candidatesLoading, setCandidatesLoading] = useState(false)
  const [candidateFilter, setCandidateFilter] = useState<'advancing' | 'rejected' | 'undecided'>(
    'advancing',
  )
  const [candidateSearch, setCandidateSearch] = useState('')
  const [selectedAppIds, setSelectedAppIds] = useState<Set<string>>(new Set())
  const [excludeAlreadyNotified, setExcludeAlreadyNotified] = useState(true)

  // Send Emails confirmation modal state
  const [showConfirmModal, setShowConfirmModal] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendResult, setSendResult] = useState<{
    sent: number
    skipped: number
    errors: number
  } | null>(null)

  // Load templates
  useEffect(() => {
    Promise.all([
      cycle?.id ? getEmailTemplates(cycle.id) : Promise.resolve([]),
      getEmailTemplates('global'),
    ]).then(([cycleTpls, globalTpls]) => {
      setTemplates([...cycleTpls, ...globalTpls])
    })
  }, [cycle?.id])

  // When selectedType or templates change, update the editor state
  useEffect(() => {
    const tpl = templates.find((t) => t.template_type === selectedType)
    if (tpl) {
      setSubject(tpl.subject)
      setHtmlBody(tpl.html_body)
    } else {
      if (selectedType === 'team_invite') {
        setSubject('Invitation to join The Bruin Group ATS')
        setHtmlBody(DEFAULT_INVITE_HTML)
      } else {
        setSubject('Update regarding your application')
        setHtmlBody(DEFAULT_HTML)
      }
    }
    setNotification(null)
  }, [selectedType, templates])

  // Load candidates for the active round
  async function loadCandidates() {
    if (!cycle?.id) return
    setCandidatesLoading(true)
    try {
      const cohortStage = toCohortStage(cycle.current_stage)
      const data = await getStageDeliberationData(cycle.id, cohortStage)
      const list = data?.candidates || []
      setCandidates(list)

      // Default selection: preselect unnotified candidates who are decided (advancing or rejected)
      const initialSelected = new Set<string>()
      for (const c of list) {
        const isDecided =
          c.application.status === 'rejected' ||
          c.application.status === 'accepted' ||
          c.application.stage !== cycle.current_stage ||
          c.application.status === 'advanced'
        if (isDecided && (!c.application.decision_notified_at || !excludeAlreadyNotified)) {
          initialSelected.add(c.application.id)
        }
      }
      setSelectedAppIds(initialSelected)
    } catch (err: any) {
      console.error('Failed to load deliberation candidates:', err)
    } finally {
      setCandidatesLoading(false)
    }
  }

  useEffect(() => {
    loadCandidates()
  }, [cycle?.id, cycle?.current_stage])

  // Candidate categorization
  const currentStage = cycle?.current_stage || 'application'

  const { advancingCandidates, rejectedCandidates, undecidedCandidates } = useMemo(() => {
    const adv: DeliberationCandidate[] = []
    const rej: DeliberationCandidate[] = []
    const und: DeliberationCandidate[] = []

    for (const c of candidates) {
      if (c.application.status === 'rejected') {
        rej.push(c)
      } else if (
        c.application.status === 'accepted' ||
        c.application.stage !== currentStage ||
        c.application.status === 'advanced'
      ) {
        adv.push(c)
      } else {
        und.push(c)
      }
    }
    return {
      advancingCandidates: adv,
      rejectedCandidates: rej,
      undecidedCandidates: und,
    }
  }, [candidates, currentStage])

  // Filter candidates shown on the right side
  const displayedCandidates = useMemo(() => {
    let pool =
      candidateFilter === 'advancing'
        ? advancingCandidates
        : candidateFilter === 'rejected'
          ? rejectedCandidates
          : undecidedCandidates

    if (excludeAlreadyNotified) {
      pool = pool.filter((c) => !c.application.decision_notified_at)
    }

    const q = candidateSearch.trim().toLowerCase()
    if (!q) return pool

    return pool.filter(
      (c) =>
        c.application.full_name.toLowerCase().includes(q) ||
        c.application.email.toLowerCase().includes(q) ||
        (c.application.major && c.application.major.toLowerCase().includes(q)),
    )
  }, [
    candidateFilter,
    advancingCandidates,
    rejectedCandidates,
    undecidedCandidates,
    excludeAlreadyNotified,
    candidateSearch,
  ])

  // One CSV per decision group: Name, Email, Class, Major, sorted by name
  function handleExport(group: DecisionExportGroup) {
    const list = group === 'advancing' ? advancingCandidates : rejectedCandidates
    const rows = [...list]
      .sort((a, b) => a.application.full_name.localeCompare(b.application.full_name))
      .map(({ application: app }) => [
        app.full_name,
        app.email,
        app.grad_year ? `Class of ${app.grad_year}` : '',
        app.majors ?? app.major ?? '',
      ])
    const cycleSlug = cycle?.name.trim().replace(/\s+/g, '-').toLowerCase() || 'cycle'
    downloadCsv(
      `tbg-${group}-${cycleSlug}-${currentStage}.csv`,
      toCsv([['Name', 'Email', 'Class', 'Major'], ...rows]),
    )
  }

  // Determine advancing template type for current round
  const advancingTemplateType = useMemo(() => {
    if (currentStage === 'coffee_chat') return 'group_showcase'
    if (currentStage === 'group_showcase' || currentStage === 'final_round' || currentStage === 'decision') {
      return 'accepted'
    }
    return 'coffee_chat'
  }, [currentStage])

  const advancingTemplateLabel =
    TEMPLATE_TYPES.find((t) => t.id === advancingTemplateType)?.label || 'Advancement'

  // Selected candidates partition for sending
  const advancingToSend = useMemo(
    () => advancingCandidates.filter((c) => selectedAppIds.has(c.application.id)),
    [advancingCandidates, selectedAppIds],
  )
  const rejectedToSend = useMemo(
    () => rejectedCandidates.filter((c) => selectedAppIds.has(c.application.id)),
    [rejectedCandidates, selectedAppIds],
  )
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

    const isGlobal = selectedType === 'team_invite'
    if (!isGlobal && !cycle?.id) return

    const targetCycleId = isGlobal ? 'global' : cycle!.id

    setSaving(true)
    try {
      const updated = await updateEmailTemplate(targetCycleId, selectedType, {
        cycle_id: isGlobal ? undefined : cycle!.id,
        template_type: selectedType,
        subject,
        html_body: htmlBody,
      } as any)

      setTemplates((prev) => {
        const idx = prev.findIndex((t) => t.template_type === selectedType)
        if (idx >= 0) {
          const next = [...prev]
          next[idx] = updated
          return next
        }
        return [...prev, updated]
      })
      setNotification({ type: 'success', message: 'Template saved.' })
    } catch (err: any) {
      setNotification({ type: 'error', message: `Error saving template: ${err.message}` })
    } finally {
      setSaving(false)
    }
  }

  // Execute bulk send
  async function handleConfirmSend() {
    if (!cycle?.id || totalToSend === 0) return

    setSending(true)
    setSendResult(null)
    try {
      const advIds = advancingToSend.map((c) => c.application.id)
      const rejIds = rejectedToSend.map((c) => c.application.id)

      // Include in-editor overrides if currently editing the respective template
      let advOverride: { subject: string; html_body: string } | undefined
      let rejOverride: { subject: string; html_body: string } | undefined

      if (selectedType === advancingTemplateType) {
        advOverride = { subject, html_body: htmlBody }
      }
      if (selectedType === 'rejected') {
        rejOverride = { subject, html_body: htmlBody }
      }

      const res = await notifyRoundDecisions({
        cycleId: cycle.id,
        stage: cycle.current_stage,
        advancingAppIds: advIds,
        rejectedAppIds: rejIds,
        advancingTemplateOverride: advOverride,
        rejectedTemplateOverride: rejOverride,
        skipAlreadyNotified: excludeAlreadyNotified,
      })

      setSendResult(res)
      await loadCandidates()
    } catch (err: any) {
      alert(`Failed to send emails: ${err.message}`)
    } finally {
      setSending(false)
    }
  }

  // Template summaries for confirmation modal
  const currentAdvTemplate =
    templates.find((t) => t.template_type === advancingTemplateType) || {
      subject:
        advancingTemplateType === 'coffee_chat'
          ? 'Invitation to TBG Coffee Chats'
          : advancingTemplateType === 'group_showcase'
            ? 'Invitation to Group Showcase & Final Round'
            : 'Welcome to The Bruin Group!',
      html_body: '<p>Standard template...</p>',
    }

  const currentRejTemplate = templates.find((t) => t.template_type === 'rejected') || {
    subject: 'Update regarding your application to The Bruin Group',
    html_body: '<p>Standard rejection template...</p>',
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
            title="Email"
            subtitle={
              cycle
                ? `${cycle.name} · ${STAGE_LABELS[cycle.current_stage]} · ${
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
            disabled={candidatesLoading}
            onExport={handleExport}
          />
          <Button
            variant="primary"
            size="md"
            onClick={() => {
              setSendResult(null)
              setShowConfirmModal(true)
            }}
            disabled={totalToSend === 0 || candidatesLoading}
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
                <span>{notification.message}</span>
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
                  {selectedType === 'team_invite' ? 'Global Template' : `${cycle?.name || 'Cycle'} Template`}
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
                        onClick={() => setSelectedType(type.id)}
                        className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                          selectedType === type.id
                            ? 'bg-bruin-800 text-white shadow-xs'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        } ${isForCurrentRound ? 'ring-2 ring-gold-400' : ''}`}
                      >
                        {type.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              <form onSubmit={handleSave} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Subject
                  </label>
                  <input
                    type="text"
                    required
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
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
                    value={htmlBody}
                    onChange={setHtmlBody}
                  />
                </div>

                <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
                  <p className="text-[11px] text-slate-400">
                    Official TBG signature is automatically appended.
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
                {VARIABLES.map((v) => (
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
                    Round: {STAGE_LABELS[currentStage]}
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
                    setSelectedType(advancingTemplateType)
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
                    setSelectedType('rejected')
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
                ) : displayedCandidates.length === 0 ? (
                  <div className="py-12 text-center text-xs text-slate-400">
                    No candidates found for this view.
                  </div>
                ) : (
                  displayedCandidates.map((c) => {
                    const isSelected = selectedAppIds.has(c.application.id)
                    const isNotified = Boolean(c.application.decision_notified_at)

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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <Card className="w-full max-w-2xl max-h-[90vh] flex flex-col p-6 shadow-2xl space-y-4 overflow-hidden">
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
                className="text-slate-400 hover:text-slate-600 text-lg leading-none cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* Results Alert if send finished */}
            {sendResult ? (
              <div className="space-y-4 py-4">
                <div className="rounded-xl bg-success-bg border border-success/30 p-4 text-success-fg text-sm">
                  <div className="flex items-center gap-2 font-bold mb-1">
                    <CheckCircle2 className="h-5 w-5 text-success" />
                    Emails Dispatched Successfully!
                  </div>
                  <ul className="text-xs space-y-1 ml-7">
                    <li>Sent: <strong>{sendResult.sent}</strong> email(s)</li>
                    <li>Skipped: <strong>{sendResult.skipped}</strong> (already notified)</li>
                    <li>Errors: <strong>{sendResult.errors}</strong></li>
                  </ul>
                </div>

                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => setShowConfirmModal(false)}
                  >
                    Done
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="flex-1 overflow-y-auto space-y-4 text-xs pr-1">
                  {/* Resend Limit Check */}
                  {totalToSend > 100 && (
                    <div className="rounded-lg bg-warning-bg border border-warning/30 p-3 text-warning-fg flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-warning" />
                      <div>
                        <strong>Warning: Exceeds 100/day Free Tier Cap.</strong> You have selected{' '}
                        <strong>{totalToSend}</strong> candidates. Resend free tier allows 100 emails/day.
                        Emails beyond 100 will fail unless your account has an upgraded plan.
                      </div>
                    </div>
                  )}

                  {/* Section 1: Templates Setup */}
                  <div className="rounded-xl border border-slate-200 p-3.5 space-y-2 bg-slate-50/50">
                    <h4 className="font-bold text-slate-800 text-xs uppercase tracking-wider">
                      1. Current Email Templates Setup
                    </h4>
                    
                    {advancingToSend.length > 0 && (
                      <div className="bg-white rounded-lg p-2.5 border border-slate-200">
                        <div className="flex items-center justify-between text-[11px] text-success-fg font-semibold mb-1">
                          <span>Advancing Template ({advancingTemplateLabel})</span>
                          <span>Recipient Count: {advancingToSend.length}</span>
                        </div>
                        <div className="text-slate-700 font-medium truncate">
                          Subject: {currentAdvTemplate.subject}
                        </div>
                      </div>
                    )}

                    {rejectedToSend.length > 0 && (
                      <div className="bg-white rounded-lg p-2.5 border border-slate-200">
                        <div className="flex items-center justify-between text-[11px] text-danger-fg font-semibold mb-1">
                          <span>Rejection template</span>
                          <span>Recipient Count: {rejectedToSend.length}</span>
                        </div>
                        <div className="text-slate-700 font-medium truncate">
                          Subject: {currentRejTemplate.subject}
                        </div>
                      </div>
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
                    disabled={sending || totalToSend === 0}
                    className="inline-flex items-center gap-2"
                  >
                    {sending ? (
                      <>
                        <Spinner label="Sending emails…" />
                        <span>Sending ({totalToSend})…</span>
                      </>
                    ) : (
                      <>
                        <Send className="h-3.5 w-3.5" />
                        <span>Confirm & Send {totalToSend} Emails</span>
                      </>
                    )}
                  </Button>
                </div>
              </>
            )}
          </Card>
        </div>
      )}
    </div>
  )
}
