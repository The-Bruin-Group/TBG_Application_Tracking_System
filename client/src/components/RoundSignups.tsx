import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Cycle } from '../types'
import { STAGE_LABELS } from '../types'
import { setRoundSignup, type RoundSignup } from '../api/roundSignups'
import { roundSignupsQuery, teamQuery } from '../lib/queries'
import {
  SIGNUP_STAGES,
  forecastCoverage,
  selectionChanges,
  signupOpen,
  type SignupStage,
} from '../lib/roundSignups'
import { COVERAGE_MIN } from '../lib/pairwiseMatching'
import { useAuthedSession } from '../context/SessionContext'
import { ActiveReviewerModal } from './pairwise/ActiveReviewerModal'
import { Button, Spinner } from './ui'

/**
 * Who is taking part in each round, on both home screens (#183). Everyone marks
 * their own rounds and sees who else is in; an admin can also edit anyone's, at
 * any time.
 */
export default function RoundSignups({
  cycle,
  candidateCount,
}: {
  cycle: Cycle
  /** Admin home only: applicants in the resume round, for the coverage estimate. */
  candidateCount?: number
}) {
  const { user, role } = useAuthedSession()
  const isAdmin = role === 'admin'
  const queryClient = useQueryClient()

  const query = roundSignupsQuery(cycle.id)
  const { data: signups, isLoading, error: loadError, refetch } = useQuery(query)
  const { data: team } = useQuery({ ...teamQuery(cycle.id, 'application'), enabled: isAdmin })
  const activeMembers = useMemo(() => (team ?? []).filter((m) => m.user.is_active !== false), [team])

  const [saving, setSaving] = useState<SignupStage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<SignupStage | null>(null)
  const [handover, setHandover] = useState(false)

  const byStage = useMemo(() => {
    const map = new Map<SignupStage, RoundSignup[]>(SIGNUP_STAGES.map((s) => [s, []]))
    for (const s of signups ?? []) map.get(s.stage)?.push(s)
    return map
  }, [signups])

  async function save(stage: SignupStage, changes: { signedUp: boolean; userIds?: string[] }[]) {
    setSaving(stage)
    setError(null)
    try {
      for (const change of changes) await setRoundSignup({ cycleId: cycle.id, stage, ...change })
      // Someone leaving the resume round once it has started may still hold
      // comparisons, which taking them off the list does not move.
      if (stage === 'application' && !signupOpen(cycle, stage) && changes.some((c) => !c.signedUp)) {
        setHandover(true)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the sign-up.')
    } finally {
      // Also after a failure: it usually means the round moved on under us.
      await queryClient.invalidateQueries({ queryKey: query.queryKey })
      setSaving(null)
    }
  }

  if (isLoading) return <Spinner label="Loading sign-ups" />
  if (!signups) {
    return (
      <div className="rounded-2xl border border-slate-200/80 bg-white p-6 text-sm text-slate-600 shadow-sm">
        <p>Couldn't load round sign-ups{loadError instanceof Error ? `: ${loadError.message}` : '.'}</p>
        <Button variant="secondary" size="sm" className="mt-3" onClick={() => refetch()}>
          Retry
        </Button>
      </div>
    )
  }

  const editingIds = editing ? byStage.get(editing)!.map((s) => s.user_id) : []

  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-sm">
      <h2 className="text-sm font-semibold text-slate-900">Round sign-ups</h2>
      <p className="mt-0.5 text-xs text-slate-500">
        Mark the rounds you'll take part in.{' '}
        {isAdmin
          ? 'Members can change theirs until the round starts; you can edit anyone at any time.'
          : 'You can change this until the round starts; after that, ask an admin.'}
      </p>

      {error && (
        <p role="alert" className="mt-3 text-xs font-medium text-danger">
          {error}
        </p>
      )}
      {handover && (
        <p role="status" className="mt-3 rounded-lg border border-warning/30 bg-warning-bg p-3 text-xs text-warning-fg">
          Anyone you took off the resume round keeps their unfinished comparisons until you run Rebalance. That may
          take other reviewers past 80.{' '}
          <Link to="/rankings" className="font-semibold underline">
            Go to the generator
          </Link>
        </p>
      )}

      <ul className="mt-4 divide-y divide-slate-100">
        {SIGNUP_STAGES.map((stage) => {
          const people = byStage.get(stage)!
          const mine = people.some((p) => p.user_id === user.id)
          const open = signupOpen(cycle, stage)
          const canChange = isAdmin || (open && cycle.is_active)
          const label = stage === 'application' ? 'Resume Review' : STAGE_LABELS[stage]
          return (
            <li key={stage} className="flex flex-wrap items-start justify-between gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-800">
                  {label}{' '}
                  <span className="tabular text-xs font-normal text-slate-500">
                    {people.length} signed up{open ? '' : ' · locked'}
                  </span>
                </p>
                {people.length > 0 && (
                  <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
                    {people.map((p) => p.full_name).join(', ')}
                  </p>
                )}
                {/* Only before the round starts: the estimate knows nothing of
                    comparisons already handed out, which the generator does. */}
                {stage === 'application' && open && !!candidateCount && (
                  <CoverageForecast candidates={candidateCount} reviewers={people.length} />
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {isAdmin && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!team || saving !== null}
                    aria-label={`Edit who is signed up for ${label}`}
                    onClick={() => setEditing(stage)}
                  >
                    Edit
                  </Button>
                )}
                {canChange ? (
                  <Button
                    variant={mine ? 'secondary' : 'primary'}
                    size="sm"
                    aria-pressed={mine}
                    aria-label={`${label}: ${mine ? 'signed up, press to withdraw' : 'sign up'}`}
                    disabled={saving !== null}
                    onClick={() => save(stage, [{ signedUp: !mine }])}
                  >
                    {saving === stage ? 'Saving…' : mine ? '✓ Signed up' : 'Sign up'}
                  </Button>
                ) : (
                  <span className="text-xs text-slate-500">{mine ? '✓ Signed up' : 'Not signed up'}</span>
                )}
              </div>
            </li>
          )
        })}
      </ul>

      {isAdmin && (
        <ActiveReviewerModal
          isOpen={editing !== null}
          onClose={() => setEditing(null)}
          title={`${editing === 'application' ? 'Resume Review' : editing ? STAGE_LABELS[editing] : ''} sign-ups`}
          description="Choose who is taking part in this round."
          activeMembers={activeMembers}
          selectedIds={editingIds}
          defaultIds={editingIds}
          onSave={(ids) => {
            const { added, removed } = selectionChanges(editingIds, ids)
            const changes = [
              ...(added.length ? [{ signedUp: true, userIds: added }] : []),
              ...(removed.length ? [{ signedUp: false, userIds: removed }] : []),
            ]
            if (editing && changes.length) save(editing, changes)
          }}
        />
      )}
    </div>
  )
}

/** Whether the sign-ups so far can cover the resume round. */
function CoverageForecast({ candidates, reviewers }: { candidates: number; reviewers: number }) {
  const plan = forecastCoverage(candidates, reviewers)
  const who = `${candidates} applicant${candidates === 1 ? '' : 's'}`
  return plan.blocked ? (
    <p className="mt-1 text-xs font-medium text-warning-fg">
      Needs {plan.extraReviewersNeeded} more to give {who} the minimum of {COVERAGE_MIN} comparisons each.
    </p>
  ) : (
    <p className="mt-1 text-xs font-medium text-success-fg">
      Enough for about {plan.coverage} comparisons each across {who}.
    </p>
  )
}
