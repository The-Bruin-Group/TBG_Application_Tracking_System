import { useEffect, useMemo, useRef, useState } from 'react'
import type { Application, Review, Stage } from '../../types'
import { STAGE_LABELS, overallScore } from '../../types'
import { Avatar, Drawer } from '../ui'

export type QueueRow = { app: Application; review: Review | null; done: boolean }

/**
 * A real PNM group and the queue rows belonging to it. Groups are drawn on the
 * server at an admin-chosen size, so the panel is told what they are — it must
 * never infer them by slicing the queue into fixed-size chunks.
 */
export type QueueGroup = { id: string; label: string; rows: QueueRow[] }

export function QueueRowButton({
  row,
  selectedId,
  onSelect,
}: {
  row: QueueRow
  selectedId: string
  onSelect: (id: string) => void
}) {
  const { app, review, done } = row
  const score = review ? overallScore(review) : null

  return (
    <button
      onClick={() => onSelect(app.id)}
      className={`flex w-full items-center gap-2.5 px-4 py-3 text-left transition-colors ${
        app.id === selectedId ? 'bg-bruin-50/80 font-medium' : 'hover:bg-slate-50'
      }`}
    >
      <span
        className={`h-2 w-2 shrink-0 rounded-full ${done ? 'bg-success' : 'bg-warning'}`}
        title={done ? 'Evaluated' : 'Pending evaluation'}
        aria-hidden
      />
      <Avatar name={app.full_name} size="sm" headshotUrl={app.headshot_url} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-1">
          <span className="truncate text-sm font-medium text-slate-900">{app.full_name}</span>
          {done && score !== null && (
            <span className="shrink-0 tabular text-xs font-semibold text-success-fg">
              ★ {score.toFixed(1)}
            </span>
          )}
        </span>
        <span className="block truncate text-xs text-slate-500">
          {app.major || STAGE_LABELS[app.stage]}
        </span>
      </span>
    </button>
  )
}

export function QueuePanel({
  queue,
  selectedId,
  onSelect,
  onClose,
  stage,
  groups = null,
}: {
  queue: QueueRow[]
  selectedId: string
  onSelect: (id: string) => void
  onClose: () => void
  stage?: Stage | null
  /** Real PNM groups covering the queue, or null to list it flat. */
  groups?: QueueGroup[] | null
}) {
  const [query, setQuery] = useState('')
  const grouped = groups !== null && groups.length > 0

  /**
   * Open the panel where the reviewer already is. The list runs to several
   * screens once a round has more than a couple of groups, and it used to open
   * pinned to the top — so the further through the round you were, the further
   * you had to scroll to find the row you were standing on.
   *
   * Mount only: choosing a row closes the panel, so there is no later selection
   * change to follow.
   */
  const selectedRef = useRef<HTMLLIElement>(null)
  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'center' })
  }, [])
  const doneCount = queue.filter((q) => q.done).length
  const isFinal = stage === 'final_round'

  const filteredQueue = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return queue
    return queue.filter(
      (r) =>
        r.app.full_name.toLowerCase().includes(q) ||
        r.app.major?.toLowerCase().includes(q) ||
        r.app.email?.toLowerCase().includes(q),
    )
  }, [queue, query])

  return (
    <Drawer
      label={grouped ? 'Groups' : isFinal ? 'Candidates' : 'Your queue'}
      onClose={onClose}
      className="max-w-sm"
    >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              {grouped ? 'Groups' : isFinal ? 'Candidates' : 'Your queue'}
            </h2>
            <p className="text-xs text-slate-500">
              {groups && `${groups.length} group${groups.length === 1 ? '' : 's'} · `}
              {doneCount} of {queue.length} evaluated
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-md px-2 py-1 text-sm text-slate-500 hover:bg-slate-100"
          >
            Close
          </button>
        </div>

        {!grouped && (
          <div className="border-b border-slate-100 p-3">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search candidate..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-bruin-500 focus:bg-white focus:outline-none focus:ring-1 focus:ring-bruin-500"
            />
          </div>
        )}

        {grouped ? (
          <div className="flex-1 overflow-y-auto">
            {groups!.map((group) => {
              const members = group.rows
              const groupDone = members.filter((m) => m.done).length
              const isCurrent = members.some((m) => m.app.id === selectedId)
              const entry = members.find((m) => !m.done) ?? members[0]
              if (!entry) return null
              return (
                <div key={group.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(entry.app.id)}
                    // z-10 because Avatar is `relative`: both it and this
                    // sticky header would otherwise sit at z-index auto, and
                    // the rows come later in the DOM — so headshots scrolled
                    // over the top of the group bar instead of under it.
                    className={`sticky top-0 z-10 flex w-full items-center justify-between border-b border-slate-200 px-5 py-2 text-[11px] font-semibold uppercase tracking-wider transition-colors ${
                      isCurrent
                        ? 'bg-bruin-50 text-bruin-700'
                        : 'bg-slate-50 text-slate-500 hover:bg-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      {group.label}
                      {isCurrent && (
                        <span className="rounded bg-bruin-600 px-1.5 py-0.5 text-[9px] font-bold text-white">
                          Current
                        </span>
                      )}
                    </span>
                    <span className={isCurrent ? 'text-bruin-400' : 'text-slate-400'}>
                      {groupDone} / {members.length}
                    </span>
                  </button>
                  <ul className="divide-y divide-slate-100">
                    {members.map((row) => (
                      <li
                        key={row.app.id}
                        ref={row.app.id === selectedId ? selectedRef : undefined}
                      >
                        <QueueRowButton row={row} selectedId={selectedId} onSelect={onSelect} />
                      </li>
                    ))}
                  </ul>
                </div>
              )
            })}
          </div>
        ) : (
          <ul className="flex-1 divide-y divide-slate-100 overflow-y-auto">
            {filteredQueue.length === 0 ? (
              <li className="p-6 text-center text-xs text-slate-400">
                No candidates match &quot;{query}&quot;
              </li>
            ) : (
              filteredQueue.map((row) => (
                <li
                  key={row.app.id}
                  ref={row.app.id === selectedId ? selectedRef : undefined}
                >
                  <QueueRowButton row={row} selectedId={selectedId} onSelect={onSelect} />
                </li>
              ))
            )}
          </ul>
        )}
    </Drawer>
  )
}
