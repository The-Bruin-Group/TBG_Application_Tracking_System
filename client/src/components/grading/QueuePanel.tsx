import { useEffect, useMemo, useRef, useState } from 'react'
import type { Application, Review, Stage } from '../../types'
import { roundLabel, overallScore } from '../../types'
import { matchesPerson } from '../../lib/personSearch'
import { Avatar, Button, Drawer, Tag } from '../ui'

export type QueueRow = {
  app: Application
  review: Review | null
  done: boolean
  /** When you are interviewing them, if you are. */
  interview?: string
}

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
  const { app, review, done, interview } = row
  const score = review ? overallScore(review) : null

  return (
    <button
      onClick={() => onSelect(app.id)}
      aria-current={app.id === selectedId ? 'true' : undefined}
      className={`flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-3 text-left transition-colors ${
        app.id === selectedId ? 'bg-bruin-100' : 'hover:bg-slate-50'
      }`}
    >
      <Avatar name={app.full_name} headshotUrl={app.headshot_thumb_url} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-slate-900">{app.full_name}</span>
        <span className="block truncate text-xs text-slate-600">
          {interview ?? (app.major || roundLabel(app.stage))}
        </span>
      </span>
      {done && score !== null && <span className="tabular text-sm font-semibold text-slate-900">{score.toFixed(1)}</span>}
      {done ? <Tag tone="good">Submitted</Tag> : <span className="text-xs text-slate-600">To do</span>}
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

  const filteredQueue = useMemo(() => queue.filter((r) => matchesPerson(r.app, query)), [queue, query])

  return (
    <Drawer
      label={grouped ? 'Groups' : isFinal ? 'Candidates' : 'Your queue'}
      onClose={onClose}
      className="max-w-sm"
    >
        <div className="flex items-center justify-between px-7 pt-6 pb-3">
          <div>
            <h2 className="text-xl font-semibold text-slate-900">
              {grouped ? 'Groups' : isFinal ? 'Candidates' : 'Your queue'}
            </h2>
            <p className="text-sm text-slate-600">
              {groups && `${groups.length} group${groups.length === 1 ? '' : 's'} · `}
              {doneCount} of {queue.length} evaluated
            </p>
          </div>
          <Button variant="ghost" size="sm" className="-mr-3" onClick={onClose}>
            Close
          </Button>
        </div>

        {!grouped && (
          <div className="px-7 pb-3">
            <input
              type="search"
              aria-label="Search candidates"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search candidate..."
              className="min-h-11 w-full rounded-full border border-slate-300 bg-field px-4 text-sm text-slate-900 outline-none placeholder:text-slate-500 focus:border-bruin-600 focus:ring-1 focus:ring-bruin-600"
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
                    className={`sticky top-0 z-10 flex w-full items-center justify-between border-b border-slate-200 px-5 py-2 text-xs font-semibold transition-colors ${
                      isCurrent
                        ? 'bg-bruin-50 text-bruin-700'
                        : 'bg-slate-50 text-slate-500 hover:bg-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      {group.label}
                      {isCurrent && (
                        <span className="rounded bg-selected px-1.5 py-0.5 text-xs font-semibold text-white">
                          Current
                        </span>
                      )}
                    </span>
                    <span className={isCurrent ? 'text-bruin-400' : 'text-slate-500'}>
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
          <ul className="flex-1 space-y-1 overflow-y-auto px-4 pb-6">
            {filteredQueue.length === 0 ? (
              <li className="p-6 text-center text-xs text-slate-500">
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
