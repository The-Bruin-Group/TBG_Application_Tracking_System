import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import {
  deleteMyAccount,
  getMyApplication,
  getTimeline,
  listSlots,
  updateMyContactInfo,
  withdrawMyApplication,
} from '../api/applications'
import type { Application, InterviewSlot, TimelineEvent } from '../types'
import { STAGE_LABELS } from '../types'
import { useAsync } from '../components/useAsync'
import {
  Button,
  Card,
  EmptyState,
  SectionHeading,
  Spinner,
  StatusBadge,
  formatDate,
  formatDateTime,
} from '../components/ui'
import { CheckIcon } from '../components/icons'

/**
 * Applicant-facing progress view: where they stand in the recruitment funnel,
 * upcoming interview/event slots, decision release notifications, and candidate self-service.
 *
 * Strict Privacy Guarantee: Zero exposure of reviewer identities, committee notes,
 * rubric scores, or internal deliberations.
 */
export default function ApplicantProgress() {
  const { user } = useAuthedSession()
  const { cycle, loading: cycleLoading } = useCycle()

  const {
    data: app,
    loading: appLoading,
    refetch: refetchApp,
  } = useAsync<Application | null>(
    () => getMyApplication(user.id, cycle?.id),
    [user.id, cycle?.id],
  )
  const { data: slots } = useAsync(() => (app ? listSlots(app.id) : Promise.resolve([])), [app?.id])

  const [withdrawModalOpen, setWithdrawModalOpen] = useState(false)
  const [withdrawReason, setWithdrawReason] = useState('')
  const [withdrawing, setWithdrawing] = useState(false)
  const [withdrawError, setWithdrawError] = useState<string | null>(null)

  const [contactModalOpen, setContactModalOpen] = useState(false)
  const [contactEmail, setContactEmail] = useState('')
  const [contactPhone, setContactPhone] = useState('')
  const [savingContact, setSavingContact] = useState(false)
  const [contactError, setContactError] = useState<string | null>(null)

  const [deleteModalOpen, setDeleteModalOpen] = useState(false)
  const [deleteConfirmText, setDeleteConfirmText] = useState('')
  const [deletingAccount, setDeletingAccount] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  if (appLoading || cycleLoading) {
    return (
      <Card>
        <Spinner label="Loading your progress" />
      </Card>
    )
  }

  if (!app) {
    return (
      <div className="space-y-6">
        <Card className="flex flex-col items-center gap-4 py-8">
          <EmptyState
            title="No application on file"
            hint="Submit your application to start tracking your recruitment progress here."
          />
          <Link
            to="/apply"
            className="rounded-xl bg-bruin-800 px-5 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-bruin-900 transition"
          >
            Start your application
          </Link>
        </Card>

        {/* Account Deletion for unapplied users */}
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => {
              setDeleteConfirmText('')
              setDeleteError(null)
              setDeleteModalOpen(true)
            }}
            className="text-xs text-slate-400 hover:text-rose-600 transition underline underline-offset-2"
          >
            Delete Account
          </button>
        </div>

        {deleteModalOpen && renderDeleteModal()}
      </div>
    )
  }

  async function handleWithdraw() {
    if (!cycle?.id) return
    setWithdrawing(true)
    setWithdrawError(null)
    try {
      await withdrawMyApplication(cycle.id, withdrawReason)
      setWithdrawModalOpen(false)
      await refetchApp()
    } catch (err) {
      setWithdrawError(err instanceof Error ? err.message : 'Could not withdraw application.')
    } finally {
      setWithdrawing(false)
    }
  }

  async function handleSaveContact(e: React.FormEvent) {
    e.preventDefault()
    if (!app?.id) return
    setSavingContact(true)
    setContactError(null)
    try {
      await updateMyContactInfo(app.id, contactEmail, contactPhone)
      setContactModalOpen(false)
      await refetchApp()
    } catch (err) {
      setContactError(err instanceof Error ? err.message : 'Could not update contact info.')
    } finally {
      setSavingContact(false)
    }
  }

  async function handleDeleteAccount() {
    if (deleteConfirmText.trim() !== 'DELETE') return
    setDeletingAccount(true)
    setDeleteError(null)
    try {
      await deleteMyAccount()
      window.location.href = '/login'
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Failed to delete account.')
      setDeletingAccount(false)
    }
  }

  function renderDeleteModal() {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
        <div className="w-full max-w-md rounded-2xl border border-rose-200 bg-white p-6 shadow-2xl space-y-4">
          <div className="space-y-1">
            <h3 className="text-base font-bold text-rose-950">Permanently Delete Account & Data</h3>
            <p className="text-xs leading-relaxed text-slate-600">
              This action is permanent and cannot be undone. It will immediately delete your account credentials,
              all submitted applications, essay responses, and uploaded documents from our servers.
            </p>
          </div>

          <div className="rounded-lg border border-rose-100 bg-rose-50/50 p-3 text-xs text-rose-900 space-y-1">
            <p className="font-semibold text-rose-950">What will be permanently erased:</p>
            <ul className="list-disc list-inside space-y-0.5 text-[11px] text-rose-800">
              <li>Your user profile and login credentials</li>
              <li>Your application history and written essays</li>
              <li>All uploaded resumes and headshots in storage</li>
              <li>All demographic and contact records</li>
            </ul>
          </div>

          <label className="block space-y-1 text-xs font-medium text-slate-700 pt-1">
            <span>
              To confirm, please type <strong className="font-mono text-rose-600">DELETE</strong> below:
            </span>
            <input
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="DELETE"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono outline-none focus:ring-1 focus:ring-rose-500"
            />
          </label>

          {deleteError && <p className="text-xs text-rose-600 font-medium">{deleteError}</p>}

          <div className="flex items-center justify-end gap-3 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setDeleteModalOpen(false)}
              disabled={deletingAccount}
            >
              Cancel
            </Button>
            <button
              type="button"
              onClick={handleDeleteAccount}
              disabled={deleteConfirmText.trim() !== 'DELETE' || deletingAccount}
              className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-40 transition"
            >
              {deletingAccount ? 'Deleting Account…' : 'Permanently Delete'}
            </button>
          </div>
        </div>
      </div>
    )
  }

  const isDecided = app.status === 'accepted' || app.status === 'rejected' || app.status === 'withdrawn'
  const isPendingDecision = cycle?.current_stage === 'decision' && app.status === 'in_progress'

  return (
    <div className="space-y-6">
      <SectionHeading
        title={`Hi ${app.first_name || app.full_name.split(' ')[0]} — here's where you stand`}
        subtitle={cycle?.name}
      />

      {/* Main Status & Header Card */}
      <Card className="overflow-hidden">
        <div className="border-b border-slate-200 bg-gradient-to-r from-bruin-900 via-bruin-800 to-bruin-700 px-6 py-5 text-white">
          <div className="text-xs font-medium uppercase tracking-wider text-bruin-200">
            Current stage
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <span className="text-2xl font-bold tracking-tight">{STAGE_LABELS[app.stage]}</span>
            <StatusBadge status={app.status} />
          </div>
          {cycle?.decisions_release_at && !isDecided && (
            <p className="mt-2 text-xs text-bruin-200">
              Final decisions release {formatDate(cycle.decisions_release_at)}.
            </p>
          )}
        </div>

        {/* Informative Decision Cards */}
        {app.status === 'rejected' && (
          <div className="border-b border-slate-200 bg-slate-50 px-6 py-5">
            <h3 className="text-sm font-semibold text-slate-900">Application Update</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              Thank you for taking the time to apply to The Bruin Group and for sharing your experiences with us this
              cycle. Due to our limited cohort size and the competitiveness of the applicant pool, we are unable to
              extend an invitation at this time. We strongly encourage you to re-apply in future recruitment cycles.
            </p>
          </div>
        )}

        {app.status === 'accepted' && (
          <div className="border-b border-emerald-200 bg-emerald-50/70 px-6 py-5">
            <h3 className="text-sm font-semibold text-emerald-950">Congratulations!</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-emerald-800">
              We are thrilled to offer you admission to The Bruin Group cohort! The executive board will be in touch
              shortly with welcome materials and onboarding information.
            </p>
          </div>
        )}

        {app.status === 'withdrawn' && (
          <div className="border-b border-slate-200 bg-slate-100/70 px-6 py-5">
            <h3 className="text-sm font-semibold text-slate-800">Application Withdrawn</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              Your application has been withdrawn at your request. Thank you for your interest in The Bruin Group.
            </p>
          </div>
        )}

        {isPendingDecision && (
          <div className="border-b border-gold-200 bg-gold-50/70 px-6 py-5">
            <h3 className="text-sm font-semibold text-slate-900">Final Review in Progress</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              The executive board is finalizing decisions for this recruitment cycle.
              {cycle?.decisions_release_at
                ? ` Decisions are scheduled for release on ${formatDate(cycle.decisions_release_at)}. Please check back then.`
                : ' Please check back soon for status updates.'}
            </p>
          </div>
        )}

        <Timeline applicationId={app.id} cycleId={cycle?.id} />
      </Card>

      {/* Up Next Commitment Card */}
      {app.status !== 'withdrawn' && <UpcomingCard slots={slots ?? []} />}

      {/* Candidate Self-Service Actions */}
      <Card className="px-6 py-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Application Options</h4>
            <p className="mt-0.5 text-xs text-slate-600">
              Manage your active candidacy or account settings.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {!isDecided && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setContactEmail(app.email)
                    setContactPhone(app.phone || '')
                    setContactError(null)
                    setContactModalOpen(true)
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
                >
                  Update Contact Info
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setWithdrawReason('')
                    setWithdrawError(null)
                    setWithdrawModalOpen(true)
                  }}
                  className="rounded-lg border border-rose-200 bg-rose-50/50 px-3.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100/70 transition"
                >
                  Withdraw Application
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                setDeleteConfirmText('')
                setDeleteError(null)
                setDeleteModalOpen(true)
              }}
              className="rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-500 hover:border-rose-300 hover:text-rose-600 transition"
            >
              Delete Account
            </button>
          </div>
        </div>
      </Card>

      {/* Withdraw Application Confirmation Modal */}
      {withdrawModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">Withdraw Application</h3>
            <p className="text-xs text-slate-600">
              Are you sure you want to withdraw your application for <strong>{cycle?.name}</strong>? This action will
              notify the recruitment team and conclude your consideration for this cycle.
            </p>

            <label className="block space-y-1 text-xs font-medium text-slate-700">
              Reason <span className="font-normal text-slate-400">(optional)</span>
              <textarea
                value={withdrawReason}
                onChange={(e) => setWithdrawReason(e.target.value)}
                placeholder="e.g. Accepted another offer, scheduling conflict, etc."
                rows={3}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-bruin-500"
              />
            </label>

            {withdrawError && <p className="text-xs text-rose-600 font-medium">{withdrawError}</p>}

            <div className="flex items-center justify-end gap-3 pt-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setWithdrawModalOpen(false)}
                disabled={withdrawing}
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={handleWithdraw}
                disabled={withdrawing}
                className="bg-rose-600 hover:bg-rose-700 text-white"
              >
                {withdrawing ? 'Withdrawing…' : 'Confirm Withdrawal'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Contact Info Modal */}
      {contactModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <form
            onSubmit={handleSaveContact}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">Update Contact Details</h3>
            <p className="text-xs text-slate-600">
              Ensure your email and phone number are accurate so interviewers and committee members can reach you.
            </p>

            <div className="space-y-3">
              <label className="block space-y-1 text-xs font-medium text-slate-700">
                Email address *
                <input
                  required
                  type="email"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-bruin-500"
                />
              </label>

              <label className="block space-y-1 text-xs font-medium text-slate-700">
                Phone number
                <input
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                  placeholder="(310) 555-0100"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-bruin-500"
                />
              </label>
            </div>

            {contactError && <p className="text-xs text-rose-600 font-medium">{contactError}</p>}

            <div className="flex items-center justify-end gap-3 pt-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setContactModalOpen(false)}
                disabled={savingContact}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={savingContact}>
                {savingContact ? 'Saving…' : 'Save Changes'}
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Account Modal */}
      {deleteModalOpen && renderDeleteModal()}
    </div>
  )
}

function Timeline({ applicationId, cycleId }: { applicationId: string; cycleId?: string }) {
  const { data: events, loading } = useAsync<TimelineEvent[]>(
    () => getTimeline(applicationId, cycleId),
    [applicationId, cycleId],
  )

  if (loading || !events) {
    return (
      <div className="py-8">
        <Spinner label="Loading timeline" />
      </div>
    )
  }

  return (
    <ol className="px-6 py-6">
      {events.map((event, i) => {
        const last = i === events.length - 1
        return (
          <li key={event.stage} className="relative flex gap-4 pb-6">
            {!last && (
              <span
                className={`absolute left-2.75 top-6 h-full w-0.5 ${
                  event.state === 'complete' ? 'bg-bruin-500' : 'bg-slate-200'
                }`}
                aria-hidden
              />
            )}

            <span
              className={`relative z-10 mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                event.state === 'complete'
                  ? 'bg-bruin-500 text-white'
                  : event.state === 'current'
                    ? 'bg-gold-500 text-bruin-900 ring-4 ring-gold-100'
                    : 'border-2 border-slate-200 bg-white text-slate-400'
              }`}
              aria-hidden
            >
              {event.state === 'complete' ? <CheckIcon className="h-4 w-4" /> : i + 1}
            </span>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <span
                  className={`text-sm font-semibold ${
                    event.state === 'upcoming' ? 'text-slate-400' : 'text-slate-900'
                  }`}
                >
                  {STAGE_LABELS[event.stage]}
                </span>
                {event.state === 'current' && (
                  <span className="rounded-full bg-gold-100 px-2 py-0.5 text-[11px] font-semibold text-gold-800">
                    You are here
                  </span>
                )}
                {event.occurred_at && (
                  <span className="text-xs text-slate-500">{formatDateTime(event.occurred_at)}</span>
                )}
              </div>
              {event.detail && <p className="mt-0.5 text-xs text-slate-500">{event.detail}</p>}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

function UpcomingCard({ slots }: { slots: InterviewSlot[] }) {
  const next = (slots ?? [])
    .filter((s) => new Date(s.scheduled_at) > new Date())
    .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))[0]

  if (!next) return null

  function handleAddToCalendar() {
    const title = `TBG Recruitment: ${STAGE_LABELS[next.stage]}`
    const start = new Date(next.scheduled_at)
    const end = new Date(start.getTime() + (next.duration_mins || 30) * 60 * 1000)

    const formatCalDate = (d: Date) => d.toISOString().replace(/-|:|\.\d+/g, '')
    const gcalUrl = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(
      title,
    )}&dates=${formatCalDate(start)}/${formatCalDate(end)}&location=${encodeURIComponent(next.location || 'UCLA')}&details=${encodeURIComponent(
      'The Bruin Group recruitment round interview slot.',
    )}`

    window.open(gcalUrl, '_blank')
  }

  return (
    <Card className="border-gold-300 bg-gold-50/60">
      <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4">
        <div>
          <div className="text-xs font-bold uppercase tracking-wider text-gold-800">Up next</div>
          <div className="mt-1 text-sm font-semibold text-slate-900">
            {STAGE_LABELS[next.stage]} · {formatDateTime(next.scheduled_at)}
          </div>
          <div className="text-xs text-slate-600 mt-0.5">
            Location: {next.location}
            {next.interviewer_names && next.interviewer_names.length > 0
              ? ` · with ${next.interviewer_names.join(', ')}`
              : ''}
          </div>
        </div>
        <button
          type="button"
          onClick={handleAddToCalendar}
          className="rounded-lg border border-gold-400/50 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-gold-50 transition shadow-2xs"
        >
          Add to calendar
        </button>
      </div>
    </Card>
  )
}
