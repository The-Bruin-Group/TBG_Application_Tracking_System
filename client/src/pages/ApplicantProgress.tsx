import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { applicationWindow } from '../lib/applicationForm'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import {
  deleteMyAccount,
  getMyApplication,
  buildTimeline,
  updateMyContactInfo,
  withdrawMyApplication,
} from '../api/applications'
import type { Application, TimelineEvent } from '../types'
import { STAGE_LABELS } from '../types'
import { MyInterviewCard } from '../components/interviews/MyInterviewCard'
import { MySessionCard } from '../components/sessions/MySessionCard'
import { isSessionStage } from '../api/sessions'
import { useAsync } from '../components/useAsync'
import {
  Button,
  Card,
  EmptyState,
  LoadError,
  SectionHeading,
  Spinner,
  StatusBadge,
  formatDate,
  formatDateTime,
  formatDeadline,
} from '../components/ui'
import { CheckIcon } from '../components/icons'

/** Showcase and final round are one step to an applicant: nobody is cut between them. */
const stepLabel = (stage: Application['stage']) =>
  stage === 'group_showcase' || stage === 'final_round'
    ? `${STAGE_LABELS.group_showcase} & ${STAGE_LABELS.final_round}`
    : STAGE_LABELS[stage]

/**
 * Applicant-facing progress view: where they stand in the recruitment funnel,
 * upcoming interview/event slots, decision release notifications, and candidate self-service.
 *
 * Strict Privacy Guarantee: Zero exposure of reviewer identities, committee notes,
 * rubric scores, or internal deliberations.
 */
export default function ApplicantProgress() {
  const { user } = useAuthedSession()
  const { cycle, activeCycle, loading: cycleLoading, error: cycleError, refetch: refetchCycles } = useCycle()
  const navigate = useNavigate()

  const {
    data: app,
    loading: appLoading,
    error: appError,
    refetch: refetchApp,
  } = useAsync<Application | null>(
    () => getMyApplication(cycle?.id),
    [user.id, cycle?.id],
  )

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

  // Before "No application on file": to someone who applied, that reads as lost.
  if ((cycleError && !cycle) || (appError && !app)) {
    return (
      <Card>
        <LoadError
          title="We couldn't load your application status"
          onRetry={() => {
            if (cycleError) void refetchCycles()
            if (appError) refetchApp()
          }}
        />
      </Card>
    )
  }

  const status = applicationWindow(activeCycle)

  if (!app) {
    const hint =
      status === 'open' && activeCycle
        ? `Apply to ${activeCycle.name} by ${formatDeadline(activeCycle.applications_close_at)}. Your progress will appear here once you submit.`
        : status === 'upcoming' && activeCycle
          ? `Applications for ${activeCycle.name} open ${formatDateTime(activeCycle.applications_open_at)}.`
          : status === 'closed' && activeCycle
            ? `Applications for ${activeCycle.name} are closed.`
            : 'Applications are not open right now. Check back when the next recruitment cycle begins.'
    return (
      <div className="space-y-6">
        <Card className="flex flex-col items-center gap-4 py-8">
          <EmptyState title="No application on file" hint={hint} />
          {status === 'open' && <Button onClick={() => navigate('/apply')}>Start your application</Button>}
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
            className="text-xs text-slate-400 hover:text-danger transition underline underline-offset-2"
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
        <div className="w-full max-w-md rounded-2xl border border-danger/30 bg-white p-6 shadow-2xl space-y-4">
          <div className="space-y-1">
            <h3 className="text-base font-bold text-danger-fg">Delete account</h3>
            <p className="text-xs leading-relaxed text-slate-600">
              This deletes your login, applications, responses, and uploaded documents. It cannot
              be undone.
            </p>
          </div>

          <div className="rounded-lg border border-danger/30 bg-danger-bg/50 p-3 text-xs text-danger-fg space-y-1">
            <p className="font-semibold text-danger-fg">What will be permanently erased:</p>
            <ul className="list-disc list-inside space-y-0.5 text-[11px] text-danger-fg">
              <li>Your user profile and login credentials</li>
              <li>Your application history and written essays</li>
              <li>All uploaded resumes and headshots in storage</li>
              <li>All contact records</li>
            </ul>
          </div>

          <label className="block space-y-1 text-xs font-medium text-slate-700 pt-1">
            <span>
              To confirm, please type <strong className="font-mono text-danger">DELETE</strong> below:
            </span>
            <input
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="DELETE"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono outline-none focus:ring-1 focus:ring-danger"
            />
          </label>

          {deleteError && <p className="text-xs text-danger font-medium">{deleteError}</p>}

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
              className="rounded-lg bg-danger px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-danger-fg disabled:cursor-not-allowed disabled:opacity-40 transition"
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
        title={`Hi ${app.first_name || app.full_name.split(' ')[0]}`}
        subtitle={cycle?.name}
      />

      {/* Main Status & Header Card */}
      <Card className="overflow-hidden">
        <div className="border-b border-slate-200 bg-bruin-800 px-6 py-5 text-white">
          <div className="text-xs font-medium uppercase tracking-wider text-bruin-200">
            Current stage
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <span className="text-2xl font-bold tracking-tight">{stepLabel(app.stage)}</span>
            <StatusBadge status={app.status} />
          </div>
          {cycle?.decisions_release_at && !isDecided && (
            <p className="mt-2 text-xs text-bruin-200">
              Decisions release {formatDate(cycle.decisions_release_at)}.
            </p>
          )}
        </div>

        {/* Informative Decision Cards */}
        {app.status === 'rejected' && (
          <div className="border-b border-slate-200 bg-slate-50 px-6 py-5">
            <h3 className="text-sm font-semibold text-slate-900">Application update</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              Thank you for applying to The Bruin Group. We had more strong applications than places
              this cycle and can't extend an invitation. We'd welcome you to apply again.
            </p>
          </div>
        )}

        {app.status === 'accepted' && (
          <div className="border-b border-success/30 bg-success-bg/70 px-6 py-5">
            <h3 className="text-sm font-semibold text-success-fg">Congratulations!</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-success-fg">
              You're in. The board will be in touch shortly with onboarding details.
            </p>
          </div>
        )}

        {app.status === 'withdrawn' && (
          <div className="border-b border-slate-200 bg-slate-100/70 px-6 py-5">
            <h3 className="text-sm font-semibold text-slate-800">Application withdrawn</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              This application has been withdrawn. Thank you for your interest in The Bruin Group.
            </p>
          </div>
        )}

        {isPendingDecision && (
          <div className="border-b border-gold-200 bg-gold-50/70 px-6 py-5">
            <h3 className="text-sm font-semibold text-slate-900">Decisions pending</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              The board is finalizing decisions.
              {cycle?.decisions_release_at
                ? ` Results are released ${formatDate(cycle.decisions_release_at)}.`
                : ' Check back soon.'}
            </p>
          </div>
        )}

        <Timeline app={app} decisionsReleaseAt={cycle?.decisions_release_at} />
      </Card>

      {cycle && app.status === 'in_progress' && app.stage === cycle.current_stage && isSessionStage(app.stage) && (
        <MySessionCard cycleId={cycle.id} userId={user.id} />
      )}

      {/* Showcase and final round are one cohort, so candidates sit at either. */}
      {cycle?.current_stage === 'group_showcase' &&
        app.status === 'in_progress' &&
        (app.stage === 'group_showcase' || app.stage === 'final_round') && (
          <MyInterviewCard cycleId={cycle.id} userId={user.id} />
        )}

      <Card className="px-6 py-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">Options</h4>
            {!isDecided && status === 'open' && activeCycle && cycle?.id === activeCycle.id && (
              <p className="mt-1 text-xs text-slate-500">
                You can edit your application until {formatDeadline(activeCycle.applications_close_at)}.
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {!isDecided && (
              <>
                {status === 'open' && cycle?.id === activeCycle?.id && (
                  <button
                    type="button"
                    onClick={() => navigate('/apply')}
                    className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
                  >
                    Edit application
                  </button>
                )}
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
                  Update contact info
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setWithdrawReason('')
                    setWithdrawError(null)
                    setWithdrawModalOpen(true)
                  }}
                  className="rounded-lg border border-danger/30 bg-danger-bg px-3.5 py-1.5 text-xs font-semibold text-danger-fg hover:bg-danger/20 transition"
                >
                  Withdraw application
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
              className="rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-500 hover:border-danger/30 hover:text-danger transition"
            >
              Delete account
            </button>
          </div>
        </div>
      </Card>

      {/* Withdraw Application Confirmation Modal */}
      {withdrawModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">Withdraw application</h3>
            <p className="text-xs text-slate-600">
              Withdraw your application for <strong>{cycle?.name}</strong>? This ends your
              consideration for the cycle and notifies the team.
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

            {withdrawError && <p className="text-xs text-danger font-medium">{withdrawError}</p>}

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
                className="bg-danger hover:bg-danger-fg text-white"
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
            <h3 className="text-base font-bold text-slate-900">Update contact details</h3>
            <p className="text-xs text-slate-600">Keep these current so we can reach you.</p>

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

            {contactError && <p className="text-xs text-danger font-medium">{contactError}</p>}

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

function Timeline({
  app,
  decisionsReleaseAt,
}: {
  app: Pick<Application, 'stage' | 'submitted_at'>
  decisionsReleaseAt?: string | null
}) {
  const events: TimelineEvent[] = buildTimeline(app, decisionsReleaseAt)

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
                  {stepLabel(event.stage)}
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

