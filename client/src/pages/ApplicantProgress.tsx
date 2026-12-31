import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { applicationWindow, fieldEnabled } from '../lib/applicationForm'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import {
  deleteMyAccount,
  buildTimeline,
  updateMyContactInfo,
  withdrawMyApplication,
} from '../api/applications'
import type { Application, TimelineEvent } from '../types'
import { STAGE_LABELS } from '../types'
import { MyInterviewCard } from '../components/interviews/MyInterviewCard'
import { MySessionCard } from '../components/sessions/MySessionCard'
import { isSessionStage } from '../api/sessions'
import { myApplicationQuery } from '../lib/queries'
import {
  Button,
  Card,
  LoadError,
  Modal,
  Spinner,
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

const TITLE = 'text-2xl font-semibold tracking-tight text-slate-900'
const QUIET = 'min-h-11 cursor-pointer text-sm text-slate-600 underline underline-offset-4 hover:text-danger-fg'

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
    isPending: appLoading,
    isError: appError,
    refetch: refetchApp,
  } = useQuery({ ...myApplicationQuery(user.id, cycle), enabled: !cycleLoading })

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
            if (appError) void refetchApp()
          }}
        />
      </Card>
    )
  }

  const status = applicationWindow(activeCycle)

  function openDelete() {
    setDeleteConfirmText('')
    setDeleteError(null)
    setDeleteModalOpen(true)
  }

  if (!app) {
    const hint =
      status === 'open' && activeCycle
        ? `Apply to ${activeCycle.name} by ${formatDeadline(activeCycle.applications_close_at)}. Your progress will appear here once you submit.`
        : status === 'upcoming' && activeCycle
          ? `Applications for ${activeCycle.name} open ${formatDeadline(activeCycle.applications_open_at)}.`
          : status === 'closed' && activeCycle
            ? `Applications for ${activeCycle.name} are closed.`
            : 'Applications are not open right now. Check back when the next recruitment cycle begins.'
    return (
      <div className="mx-auto max-w-5xl">
        <h2 className={TITLE}>Application status</h2>
        <section className="mt-6 rounded-2xl bg-card p-6 sm:p-7">
          <h3 className="text-xl font-semibold tracking-tight text-slate-900">No application on file</h3>
          <p className="mt-1.5 max-w-prose text-sm leading-relaxed text-slate-600">{hint}</p>
          {status === 'open' && (
            <Button size="lg" className="mt-5 rounded-full!" onClick={() => navigate('/apply')}>
              Start your application
            </Button>
          )}
        </section>
        <button type="button" onClick={openDelete} className={`mt-3 px-6 sm:px-7 ${QUIET}`}>
          Delete account
        </button>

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
      <Modal title="Delete account" tone="danger" onClose={() => !deletingAccount && setDeleteModalOpen(false)}>
          <p className="text-sm leading-relaxed text-slate-600">
            This deletes your login, applications, responses, and uploaded documents. It cannot
            be undone.
          </p>

          <div className="rounded-lg border border-danger/30 bg-danger-bg/50 p-3 text-sm text-danger-fg space-y-1">
            <p className="font-semibold text-danger-fg">What will be permanently erased:</p>
            <ul className="list-disc list-inside space-y-0.5 text-sm text-danger-fg">
              <li>Your user profile and login credentials</li>
              <li>Your application history and written essays</li>
              <li>All uploaded resumes and headshots in storage</li>
              <li>All contact records</li>
            </ul>
          </div>

          <label className="block space-y-1 text-sm font-medium text-slate-700 pt-1">
            <span>
              To confirm, please type <strong className="font-mono text-danger">DELETE</strong> below:
            </span>
            <input
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="DELETE"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono outline-none focus:ring-1 focus:ring-danger"
            />
          </label>

          {deleteError && <p role="alert" className="text-sm text-danger font-medium">{deleteError}</p>}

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
              className="rounded-lg bg-danger-solid px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-danger-solid-hover disabled:cursor-not-allowed disabled:opacity-40 transition"
            >
              {deletingAccount ? 'Deleting…' : 'Permanently delete'}
            </button>
          </div>
      </Modal>
    )
  }

  const isDecided = app.status === 'accepted' || app.status === 'rejected' || app.status === 'withdrawn'
  const isPendingDecision = cycle?.current_stage === 'decision' && app.status === 'in_progress'

  const canEdit = !isDecided && status === 'open' && !!activeCycle && cycle?.id === activeCycle.id
  const releaseDay = cycle?.decisions_release_at ? formatDate(cycle.decisions_release_at) : null

  return (
    <div className="mx-auto max-w-5xl">
      <h2 className={TITLE}>
        {`Hi ${app.first_name || app.full_name.split(' ')[0]}`}
      </h2>
      {cycle && <p className="mt-1 text-sm text-slate-600">{cycle.name}</p>}

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
        {/* What to know and do now comes first, on a phone too. */}
        <div className="space-y-6">
          <section className="rounded-2xl bg-card p-6 sm:p-7">
            <p className="text-sm text-slate-600">Current stage</p>
            <p className="mt-1 text-2xl font-semibold tracking-tight text-slate-900">{stepLabel(app.stage)}</p>

            {app.status === 'accepted' && (
              <Message title="Congratulations!" className="rounded-xl bg-success-bg p-4 text-success-fg">
                You're in. The board will be in touch shortly with onboarding details.
              </Message>
            )}
            {app.status === 'rejected' && (
              <Message title="Application update">
                Thank you for applying to The Bruin Group. We had more strong applications than places
                this cycle and can't extend an invitation. We'd welcome you to apply again.
              </Message>
            )}
            {app.status === 'withdrawn' && (
              <Message title="Application withdrawn">
                This application has been withdrawn. Thank you for your interest in The Bruin Group.
              </Message>
            )}
            {isPendingDecision && (
              <Message title="Decisions pending">
                The board is finalizing decisions.
                {releaseDay ? ` Results are released ${releaseDay}.` : ' Check back soon.'}
              </Message>
            )}

            {releaseDay && !isDecided && !isPendingDecision && (
              <p className="mt-2 text-sm text-slate-600">Decisions release {releaseDay}.</p>
            )}
            {canEdit && (
              <p className="mt-2 text-sm text-slate-600">
                You can edit your application until {formatDeadline(activeCycle.applications_close_at)}.
              </p>
            )}

            {!isDecided && (
              <div className="mt-5 flex flex-wrap gap-3">
                {canEdit && (
                  <Button size="lg" className="rounded-full!" onClick={() => navigate('/apply')}>
                    Edit application
                  </Button>
                )}
                <Button
                  size="lg"
                  variant="secondary"
                  className="rounded-full! shadow-none!"
                  onClick={() => {
                    setContactEmail(app.email)
                    setContactPhone(app.phone || '')
                    setContactError(null)
                    setContactModalOpen(true)
                  }}
                >
                  Update contact info
                </Button>
              </div>
            )}
          </section>

          {cycle && app.status === 'in_progress' && app.stage === cycle.current_stage && isSessionStage(app.stage) && (
            <MySessionCard cycleId={cycle.id} userId={user.id} />
          )}

          {/* Showcase and final round are one cohort, so candidates sit at either. */}
          {cycle?.current_stage === 'group_showcase' &&
            app.status === 'in_progress' &&
            (app.stage === 'group_showcase' || app.stage === 'final_round') && (
              <MyInterviewCard cycleId={cycle.id} userId={user.id} />
            )}
        </div>

        <div className="space-y-4">
          <section className="rounded-2xl bg-card p-6">
            <h3 className="text-base font-semibold text-slate-900">Your progress</h3>
            <Timeline app={app} decisionsReleaseAt={cycle?.decisions_release_at} />
          </section>

          {/* Rarely wanted and hard to undo, so they stay out of the way. */}
          <div className="flex flex-wrap gap-x-5 px-6">
            {!isDecided && (
              <button
                type="button"
                onClick={() => {
                  setWithdrawReason('')
                  setWithdrawError(null)
                  setWithdrawModalOpen(true)
                }}
                className={QUIET}
              >
                Withdraw application
              </button>
            )}
            <button type="button" onClick={openDelete} className={QUIET}>
              Delete account
            </button>
          </div>
        </div>
      </div>

      {/* Withdraw Application Confirmation Modal */}
      {withdrawModalOpen && (
        <Modal title="Withdraw application" onClose={() => !withdrawing && setWithdrawModalOpen(false)}>
            <p className="text-sm text-slate-600">
              Withdraw your application for <strong>{cycle?.name}</strong>? This ends your
              consideration for the cycle.
            </p>

            <label className="block space-y-1 text-sm font-medium text-slate-700">
              Reason <span className="font-normal text-slate-500">(optional, the team can read it)</span>
              <textarea
                value={withdrawReason}
                onChange={(e) => setWithdrawReason(e.target.value)}
                placeholder="e.g. Accepted another offer, scheduling conflict, etc."
                rows={3}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
              />
            </label>

            {withdrawError && <p role="alert" className="text-sm text-danger font-medium">{withdrawError}</p>}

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
                className="bg-danger-solid hover:bg-danger-solid-hover text-white"
              >
                {withdrawing ? 'Withdrawing…' : 'Confirm withdrawal'}
              </Button>
            </div>
        </Modal>
      )}

      {/* Edit Contact Info Modal */}
      {contactModalOpen && (
        <Modal title="Update contact details" onClose={() => !savingContact && setContactModalOpen(false)}>
          <form onSubmit={handleSaveContact} className="space-y-4">
            <p className="text-sm text-slate-600">Keep these current so we can reach you.</p>

            <div className="space-y-3">
              <label className="block space-y-1 text-sm font-medium text-slate-700">
                Email address *
                <input
                  required
                  type="email"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                />
              </label>

              <label className="block space-y-1 text-sm font-medium text-slate-700">
                Phone number{fieldEnabled(cycle?.field_config, 'phone') && ' *'}
                <input
                  required={fieldEnabled(cycle?.field_config, 'phone')}
                  type="tel"
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                  placeholder="(310) 555-0100"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-bruin-500"
                />
              </label>
            </div>

            {contactError && <p role="alert" className="text-sm text-danger font-medium">{contactError}</p>}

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
                {savingContact ? 'Saving…' : 'Save changes'}
              </Button>
            </div>
          </form>
        </Modal>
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
  app: Pick<Application, 'stage' | 'status' | 'submitted_at'>
  decisionsReleaseAt?: string | null
}) {
  const events: TimelineEvent[] = buildTimeline(app, decisionsReleaseAt)

  return (
    <ol className="mt-5">
      {events.map((event, i) => {
        const last = i === events.length - 1
        const current = event.state === 'current'
        return (
          <li key={event.stage} aria-current={current ? 'step' : undefined} className={`relative flex gap-3.5 ${last ? '' : 'pb-6'}`}>
            {!last && (
              <span
                className={`absolute left-[11px] top-6 bottom-0 w-0.5 ${event.state === 'complete' ? 'bg-bruin-500' : 'bg-slate-200'}`}
                aria-hidden
              />
            )}
            <span
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${
                event.state === 'complete'
                  ? 'bg-selected text-white'
                  : current
                    ? 'border-2 border-gold-500 bg-card'
                    : 'border-2 border-slate-300 bg-card'
              }`}
              aria-hidden
            >
              {event.state === 'complete' && <CheckIcon className="h-4 w-4" />}
              {current && <span className="h-2.5 w-2.5 rounded-full bg-gold-500" />}
            </span>

            <div className="min-w-0 text-sm">
              <p className={`leading-6 ${current ? 'font-semibold text-slate-900' : event.state === 'complete' ? 'text-slate-900' : 'text-slate-600'}`}>
                {stepLabel(event.stage)}
              </p>
              {event.detail && <p className="text-slate-600">{event.detail}</p>}
              {event.occurred_at && <p className="text-slate-600">{formatDateTime(event.occurred_at)}</p>}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/** What there is to tell them, inside the status card. */
function Message({ title, className = '', children }: { title: string; className?: string; children: ReactNode }) {
  return (
    <div className={`mt-4 max-w-prose ${className || 'text-slate-700'}`}>
      <h3 className={`text-base font-semibold ${className ? '' : 'text-slate-900'}`}>{title}</h3>
      <p className="mt-1 text-sm leading-relaxed">{children}</p>
    </div>
  )
}
