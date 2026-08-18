import { useEffect, useMemo, useState } from 'react'
import {
  listPairwiseComparisonQueue,
  listUsers,
  submitPairwiseComparison,
} from '../mock/api'
import { useAuthedSession } from '../context/SessionContext'
import type {
  PairwiseApplicationSummary,
  PairwiseComparisonQueueItem,
  User,
} from '../types'
import {
  APPLICANT_POOL_LABELS,
} from '../types'
import { useAsync } from '../components/useAsync'
import { Card, EmptyState, Spinner, formatDate } from '../components/ui'

/**
 * Name-blind application comparison. This is separate from the rubric grading
 * screen because first-round review is a pairwise ranking workflow, not a 1-5
 * scorecard.
 */
export default function ApplicationCompare() {
  const { user, role } = useAuthedSession()
  const { data, loading, refetch } = useAsync<PairwiseComparisonQueueItem[]>(
    () => listPairwiseComparisonQueue(user.id, role),
    [user.id, role],
  )
  const { data: users } = useAsync<User[]>(listUsers, [])
  const userById = useMemo(
    () => new Map((users ?? []).map((u) => [u.id, u])),
    [users],
  )

  const queue = data ?? []
  const unfinished = queue.filter((item) => !item.comparison.submitted_at)
  const completed = queue.length - unfinished.length

  const [selectedId, setSelectedId] = useState<string | null>(null)

  useEffect(() => {
    if (selectedId || unfinished.length === 0) return
    setSelectedId(unfinished[0].comparison.id)
  }, [selectedId, unfinished])

  const selected =
    queue.find((item) => item.comparison.id === selectedId) ??
    unfinished[0] ??
    queue[0] ??
    null

  function goNext(fromId: string) {
    const index = queue.findIndex((item) => item.comparison.id === fromId)
    const after = queue
      .slice(index + 1)
      .find((item) => !item.comparison.submitted_at)
    const anywhere = queue.find(
      (item) => !item.comparison.submitted_at && item.comparison.id !== fromId,
    )
    setSelectedId((after ?? anywhere ?? queue[index] ?? queue[0])?.comparison.id ?? null)
  }

  if (loading) {
    return (
      <Card>
        <Spinner label="Loading comparison queue" />
      </Card>
    )
  }

  if (!selected) {
    return (
      <Card>
        <EmptyState
          title="No application comparisons assigned"
          hint="Assigned name-blind comparisons will show up here when the application round opens."
        />
      </Card>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">
            Application comparison
          </h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Pick the stronger name-blind application in each assigned pair.
          </p>
        </div>
        <div className="text-right">
          <div className="text-2xl font-semibold text-slate-900">
            {completed}/{queue.length}
          </div>
          <div className="text-xs uppercase tracking-wide text-slate-500">
            submitted
          </div>
        </div>
      </div>

      <ComparisonPane
        key={selected.comparison.id}
        item={selected}
        reviewerId={user.id}
        role={role}
        assignedReviewerName={
          userById.get(selected.comparison.reviewer_id)?.full_name ?? 'Unknown reviewer'
        }
        onSaved={() => {
          refetch()
          goNext(selected.comparison.id)
        }}
      />

      <Card>
        <div className="border-b border-slate-200 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-900">Queue</h2>
        </div>
        <ul className="divide-y divide-slate-100">
          {queue.map((item, index) => {
            const active = item.comparison.id === selected.comparison.id
            const done = item.comparison.submitted_at !== null
            return (
              <li key={item.comparison.id}>
                <button
                  onClick={() => setSelectedId(item.comparison.id)}
                  className={`flex w-full items-center justify-between gap-3 px-5 py-3 text-left text-sm ${
                    active ? 'bg-bruin-50' : 'hover:bg-slate-50'
                  }`}
                >
                  <span>
                    <span className="font-medium text-slate-900">
                      Pair {index + 1}
                    </span>
                    <span className="ml-2 text-slate-500">
                      {APPLICANT_POOL_LABELS[item.comparison.pool]}
                    </span>
                    {role === 'admin' && (
                      <span className="ml-2 text-slate-400">
                        {userById.get(item.comparison.reviewer_id)?.full_name ??
                          'Unknown reviewer'}
                      </span>
                    )}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                      done
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-amber-100 text-amber-700'
                    }`}
                  >
                    {done ? 'Submitted' : 'Open'}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </Card>
    </div>
  )
}

function ComparisonPane({
  item,
  reviewerId,
  role,
  assignedReviewerName,
  onSaved,
}: {
  item: PairwiseComparisonQueueItem
  reviewerId: string
  role: 'admin' | 'member' | 'applicant'
  assignedReviewerName: string
  onSaved: () => void
}) {
  const [winnerId, setWinnerId] = useState<string | null>(
    item.comparison.winner_application_id,
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submitted = item.comparison.submitted_at !== null
  const canSubmit = winnerId !== null && !saving

  async function save() {
    if (!winnerId) return
    setSaving(true)
    setError(null)
    try {
      await submitPairwiseComparison({
        comparison_id: item.comparison.id,
        reviewer_id: reviewerId,
        role,
        winner_application_id: winnerId,
        reason_tags: [],
        notes: '',
      })
      onSaved()
    } catch {
      setError('Unable to submit this comparison.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            {APPLICANT_POOL_LABELS[item.comparison.pool]} pool
          </div>
          <div className="mt-0.5 text-sm text-slate-600">
            Compare the two applications without names, photos, or demographics.
          </div>
          {role === 'admin' && (
            <div className="mt-1 text-xs text-slate-500">
              Assigned to {assignedReviewerName}
            </div>
          )}
        </div>
        {submitted && (
          <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-700">
            Submitted {formatDate(item.comparison.submitted_at!)}
          </span>
        )}
      </div>

      <div className="grid gap-0 border-b border-slate-200 lg:grid-cols-2 lg:divide-x lg:divide-slate-200">
        <CandidateCard
          candidate={item.application_a}
          selected={winnerId === item.application_a.id}
          onSelect={() => setWinnerId(item.application_a.id)}
        />
        <CandidateCard
          candidate={item.application_b}
          selected={winnerId === item.application_b.id}
          onSelect={() => setWinnerId(item.application_b.id)}
        />
      </div>

      <div className="space-y-4 px-5 py-4">
        {error && <p className="text-sm text-rose-600">{error}</p>}

        <button
          onClick={save}
          disabled={!canSubmit}
          className="rounded-lg bg-bruin-600 px-4 py-2 text-sm font-medium text-white hover:bg-bruin-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {saving ? 'Submitting...' : submitted ? 'Update comparison' : 'Submit & next'}
        </button>
      </div>
    </Card>
  )
}

function CandidateCard({
  candidate,
  selected,
  onSelect,
}: {
  candidate: PairwiseApplicationSummary
  selected: boolean
  onSelect: () => void
}) {
  const responseById = useMemo(
    () => new Map(candidate.responses.map((response) => [response.prompt_id, response])),
    [candidate.responses],
  )

  return (
    <section className={`space-y-5 px-5 py-5 ${selected ? 'bg-bruin-50/60' : ''}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            {candidate.display_code}
          </h2>
          <p className="mt-0.5 text-sm text-slate-500">
            Class of {candidate.grad_year} · {candidate.major} · GPA{' '}
            {candidate.gpa.toFixed(2)}
          </p>
        </div>
        <button
          type="button"
          onClick={onSelect}
          aria-pressed={selected}
          className={`rounded-lg px-3 py-2 text-sm font-medium ${
            selected
              ? 'bg-bruin-600 text-white'
              : 'border border-slate-300 text-slate-700 hover:bg-slate-50'
          }`}
        >
          {selected ? 'Selected' : 'Choose'}
        </button>
      </div>

      <div>
        <div className="mb-2 text-sm font-semibold text-slate-800">
          Name-blocked resume
        </div>
        <object
          data={candidate.name_blocked_resume_url}
          type="application/pdf"
          className="h-[30rem] w-full rounded-lg border border-slate-200 bg-slate-50"
        >
          <div className="flex h-[30rem] items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-4 text-center text-sm text-slate-500">
            PDF preview unavailable.
          </div>
        </object>
      </div>

      <div className="space-y-4">
        {['why', 'impact', 'case'].map((id) => {
          const response = responseById.get(id)
          if (!response) return null
          return (
            <div key={id}>
              <h3 className="text-sm font-semibold text-slate-800">
                {response.prompt}
              </h3>
              <p className="mt-1 text-sm leading-relaxed text-slate-600">
                {response.answer}
              </p>
            </div>
          )
        })}
      </div>
    </section>
  )
}
