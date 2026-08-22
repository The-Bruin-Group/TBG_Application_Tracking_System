import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { listPairwiseQueue, submitPairwiseComparison } from '../api/pairwise'
import { listUsers } from '../api/applications'
import { useAuthedSession } from '../context/SessionContext'
import { useCycle } from '../context/CycleContext'
import { resolveDocumentUrl } from '../lib/documents'
import type {
  PairwiseApplicationSummary,
  PairwiseComparisonQueueItem,
  User,
} from '../types'
import { APPLICANT_POOL_LABELS } from '../types'
import { useAsync } from '../components/useAsync'
import { Button, Card, EmptyState, SectionHeading, Spinner, formatDate } from '../components/ui'

/**
 * Name-blind application comparison (Application / Resume Round).
 *
 * Evaluates candidate pairs side-by-side with names/emails masked.
 * Results feed the Bradley-Terry ranking algorithm in Postgres.
 */
export default function ApplicationCompare() {
  const { user, role } = useAuthedSession()
  const { cycle } = useCycle()
  const [showOnlyMine, setShowOnlyMine] = useState(true)

  const targetReviewerId = role === 'admin' && !showOnlyMine ? null : user.id

  const { data, loading, refetch } = useAsync<PairwiseComparisonQueueItem[]>(
    () =>
      cycle
        ? listPairwiseQueue(cycle.id, user.id, role, targetReviewerId)
        : Promise.resolve([]),
    [cycle?.id, user.id, role, targetReviewerId],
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
    if (selectedId && queue.some((item) => item.comparison.id === selectedId)) return
    if (unfinished.length > 0) {
      setSelectedId(unfinished[0].comparison.id)
    } else if (queue.length > 0) {
      setSelectedId(queue[0].comparison.id)
    } else {
      setSelectedId(null)
    }
  }, [selectedId, queue, unfinished])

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

  if (!cycle) {
    return (
      <Card className="p-6">
        <EmptyState title="No active recruitment cycle found." />
      </Card>
    )
  }

  if (!selected) {
    return (
      <Card className="p-6">
        <EmptyState
          title={
            role === 'admin' && showOnlyMine
              ? 'No comparisons assigned to you'
              : 'No application comparisons assigned'
          }
          hint={
            role === 'admin'
              ? showOnlyMine
                ? 'You currently have no pairs assigned directly to your reviewer account. You can switch to view all reviewer pairs or generate new assignments.'
                : 'Generate comparison pairs from the Application rankings screen to start reviewing.'
              : 'Assigned comparisons will appear here when an admin assigns them to you.'
          }
        />
        {role === 'admin' && (
          <div className="mt-4 flex justify-center gap-3">
            {showOnlyMine && (
              <Button variant="secondary" onClick={() => setShowOnlyMine(false)}>
                View All Reviewer Pairs
              </Button>
            )}
            <Link to="/rankings">
              <Button>Go to Application Rankings →</Button>
            </Link>
          </div>
        )}
      </Card>
    )
  }

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Application comparison"
        subtitle={`Pick the stronger name-blind candidate in each assigned pair (${cycle.name}).`}
        action={
          <div className="flex flex-wrap items-center justify-end gap-4">
            {role === 'admin' && (
              <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-medium text-slate-600">
                <button
                  type="button"
                  onClick={() => setShowOnlyMine(true)}
                  className={`rounded-md px-3 py-1.5 transition-all ${
                    showOnlyMine
                      ? 'bg-white font-semibold text-slate-900 shadow-sm'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  My assigned queue
                </button>
                <button
                  type="button"
                  onClick={() => setShowOnlyMine(false)}
                  className={`rounded-md px-3 py-1.5 transition-all ${
                    !showOnlyMine
                      ? 'bg-white font-semibold text-slate-900 shadow-sm'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  All reviewer pairs
                </button>
              </div>
            )}
            <div className="text-right">
              <div className="font-mono text-2xl font-semibold tabular text-slate-900">
                {completed}/{queue.length}
              </div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                submitted
              </div>
            </div>
          </div>
        }
      />

      <ComparisonPane
        key={selected.comparison.id}
        item={selected}
        role={role}
        assignedReviewerName={
          userById.get(selected.comparison.reviewer_id)?.full_name ?? 'Unknown reviewer'
        }
        onSaved={() => {
          refetch()
          goNext(selected.comparison.id)
        }}
      />

      {/* Queue List */}
      <Card className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-900">
            {role === 'admin' && !showOnlyMine ? 'All Reviewer Comparisons' : 'Comparison Queue'}
          </h2>
          {role === 'admin' && (
            <span className="text-xs text-slate-500">
              {showOnlyMine ? 'Showing your assigned pairs' : 'Showing all reviewer pairs'}
            </span>
          )}
        </div>
        <ul className="divide-y divide-slate-100">
          {queue.map((item, index) => {
            const active = item.comparison.id === selected.comparison.id
            const done = item.comparison.submitted_at !== null
            return (
              <li key={item.comparison.id}>
                <button
                  onClick={() => setSelectedId(item.comparison.id)}
                  className={`flex w-full items-center justify-between gap-3 px-5 py-3 text-left text-sm transition-colors ${
                    active ? 'bg-bruin-50' : 'hover:bg-slate-50'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <span className="font-medium text-slate-900">Pair {index + 1}</span>
                    <span className="text-slate-500">
                      ({item.application_a.display_code} vs {item.application_b.display_code})
                    </span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                      {APPLICANT_POOL_LABELS[item.comparison.pool]}
                    </span>
                    {role === 'admin' && (
                      <span className="text-xs text-slate-400">
                        · {userById.get(item.comparison.reviewer_id)?.full_name ?? 'Unknown reviewer'}
                      </span>
                    )}
                  </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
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
  role,
  assignedReviewerName,
  onSaved,
}: {
  item: PairwiseComparisonQueueItem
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
        comparisonId: item.comparison.id,
        winnerApplicationId: winnerId,
        reasonTags: item.comparison.reason_tags ?? [],
        notes: item.comparison.notes ?? '',
      })
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit this comparison.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            {APPLICANT_POOL_LABELS[item.comparison.pool]} Pool Comparison
          </div>
          <div className="mt-0.5 text-sm text-slate-600">
            Compare both name-blind candidates and select who demonstrated stronger readiness.
          </div>
          {role === 'admin' && (
            <div className="mt-1 text-xs text-slate-500">
              Assigned to <strong>{assignedReviewerName}</strong>
            </div>
          )}
        </div>
        {submitted && (
          <span className="rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-700">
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

      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div>
          {winnerId ? (
            <p className="text-sm font-medium text-slate-700">
              Selected winner:{' '}
              <span className="font-semibold text-bruin-700">
                {winnerId === item.application_a.id
                  ? item.application_a.display_code
                  : item.application_b.display_code}
              </span>
            </p>
          ) : (
            <p className="text-sm text-slate-500">Click &quot;Choose as stronger&quot; on either candidate above to select.</p>
          )}
          {error && <p className="mt-1 text-sm text-danger-fg">{error}</p>}
        </div>

        <Button onClick={save} disabled={!canSubmit}>
          {saving ? 'Submitting…' : submitted ? 'Update Choice' : 'Submit & Next Pair →'}
        </Button>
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
  const previewUrl = resolveDocumentUrl(candidate.name_blocked_resume_url)
  const isGoogleDrive = previewUrl?.includes('drive.google.com')

  return (
    <section className={`space-y-5 px-6 py-5 transition-colors ${selected ? 'bg-bruin-50/50' : ''}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900">
            {candidate.display_code}
          </h2>
          <p className="text-sm text-slate-500">
            Class of {candidate.grad_year} · {candidate.major} · GPA {candidate.gpa.toFixed(2)}
          </p>
        </div>
        <Button
          variant={selected ? 'primary' : 'secondary'}
          size="sm"
          onClick={onSelect}
          className={selected ? 'bg-bruin-600' : ''}
        >
          {selected ? '✓ Stronger' : 'Choose as stronger'}
        </Button>
      </div>

      {/* Name-blind resume */}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Name-blocked resume
          </span>
          {previewUrl && (
            <a
              href={previewUrl}
              target="_blank"
              rel="noreferrer"
              className="text-xs font-medium text-bruin-600 hover:underline"
            >
              {isGoogleDrive ? 'Open in Google Drive ↗' : 'Open in new tab ↗'}
            </a>
          )}
        </div>
        {previewUrl ? (
          isGoogleDrive ? (
            <div className="flex h-[28rem] flex-col items-center justify-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-600">
              <p>Resume is hosted on Google Drive.</p>
              <a
                href={previewUrl}
                target="_blank"
                rel="noreferrer"
                className="rounded-lg bg-bruin-600 px-4 py-2 text-sm font-medium text-white hover:bg-bruin-700"
              >
                Open in Google Drive ↗
              </a>
            </div>
          ) : (
            <iframe
              src={previewUrl}
              title={`${candidate.display_code} Resume`}
              className="h-[28rem] w-full rounded-lg border border-slate-200 bg-slate-50"
            />
          )
        ) : (
          <div className="flex h-32 items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 text-sm text-slate-400">
            No redacted resume uploaded.
          </div>
        )}
      </div>
    </section>
  )
}
