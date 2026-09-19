import { useMemo, useState } from 'react'
import { downloadCsv } from '../../lib/csv'
import {
  EMPTY_FILTER,
  ISSUE_LABELS,
  STATUS_LABELS,
  filterImportRows,
  issueCounts,
  rowsToCsv,
  type ImportIssueCode,
  type ImportRowFilter,
  type ImportRowStatus,
  type ImportRowView,
} from '../../lib/importValidation'
import { Button } from '../ui'

const PAGE_SIZE = 50

const STATUS_TONES: Record<ImportRowStatus, { tile: string; badge: string }> = {
  new: { tile: 'bg-success-bg ring-success text-success-fg', badge: 'bg-success-bg text-success-fg' },
  created: { tile: 'bg-success-bg ring-success text-success-fg', badge: 'bg-success-bg text-success-fg' },
  overwrite: { tile: 'bg-blue-50 ring-blue-200 text-blue-700', badge: 'bg-blue-100 text-blue-800' },
  updated: { tile: 'bg-blue-50 ring-blue-200 text-blue-700', badge: 'bg-blue-100 text-blue-800' },
  skip: { tile: 'bg-warning-bg ring-warning text-warning-fg', badge: 'bg-warning-bg text-warning-fg' },
  skipped: { tile: 'bg-warning-bg ring-warning text-warning-fg', badge: 'bg-warning-bg text-warning-fg' },
  invalid: { tile: 'bg-danger-bg ring-danger text-danger', badge: 'bg-danger-bg text-danger' },
  failed: { tile: 'bg-danger-bg ring-danger text-danger', badge: 'bg-danger-bg text-danger' },
}

const PREVIEW_STATUSES: ImportRowStatus[] = ['new', 'overwrite', 'skip', 'invalid']
const RESULT_STATUSES: ImportRowStatus[] = ['created', 'updated', 'skipped', 'failed']

/**
 * Every row of an import, filterable by what happened to it, why, and who it
 * is. The status tiles are the filter; the reason chips narrow it further; the
 * download hands back exactly the rows on screen, ready to fix and re-import.
 */
export function ImportRowsTable({
  rows,
  headers,
  fileName,
  mode,
}: {
  rows: ImportRowView[]
  /** The sheet's own columns, for the download. */
  headers: string[]
  fileName: string
  mode: 'preview' | 'result'
}) {
  const [filter, setFilter] = useState<ImportRowFilter>(EMPTY_FILTER)
  const [page, setPage] = useState(0)

  const statuses = mode === 'preview' ? PREVIEW_STATUSES : RESULT_STATUSES
  const statusCounts = useMemo(() => {
    const counts = new Map<ImportRowStatus, number>()
    for (const r of rows) counts.set(r.status, (counts.get(r.status) ?? 0) + 1)
    return counts
  }, [rows])
  const reasons = useMemo(() => issueCounts(rows), [rows])
  const visible = useMemo(() => filterImportRows(rows, filter), [rows, filter])

  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount - 1)
  const pageRows = visible.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)
  const filtered = filter.statuses.size > 0 || filter.codes.size > 0 || filter.query.trim() !== ''

  function update(next: Partial<ImportRowFilter>) {
    setFilter((f) => ({ ...f, ...next }))
    setPage(0)
  }

  function toggle<T>(set: Set<T>, value: T): Set<T> {
    const next = new Set(set)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    return next
  }

  function download() {
    const base = fileName.replace(/\.(csv|tsv|txt)$/i, '') || 'import'
    const suffix = filtered ? 'filtered' : 'all-rows'
    downloadCsv(`${base}-${suffix}.csv`, rowsToCsv(headers, visible))
  }

  return (
    <div className="space-y-3">
      {/* Status tiles, which double as the status filter */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
        <button
          type="button"
          onClick={() => update({ statuses: new Set() })}
          aria-pressed={filter.statuses.size === 0}
          className={`rounded-xl bg-slate-100 p-3 ring-1 ring-slate-200 text-slate-800 transition ${
            filter.statuses.size === 0 ? 'ring-2 ring-slate-500' : 'opacity-70 hover:opacity-100'
          }`}
        >
          <span className="text-lg font-bold">{rows.length}</span>
          <p className="text-[11px] font-medium text-slate-500">All rows</p>
        </button>
        {statuses.map((status) => {
          const active = filter.statuses.has(status)
          return (
            <button
              key={status}
              type="button"
              onClick={() => update({ statuses: toggle(filter.statuses, status) })}
              aria-pressed={active}
              className={`rounded-xl p-3 ring-1 transition ${STATUS_TONES[status].tile} ${
                active ? 'ring-2' : filter.statuses.size > 0 ? 'opacity-50 hover:opacity-100' : ''
              }`}
            >
              <span className="text-lg font-bold">{statusCounts.get(status) ?? 0}</span>
              <p className="text-[11px] font-medium">{STATUS_LABELS[status]}</p>
            </button>
          )
        })}
      </div>

      {/* Reason chips and search */}
      <div className="flex flex-wrap items-center gap-2">
        {reasons.map(([code, count]) => {
          const active = filter.codes.has(code)
          return (
            <button
              key={code}
              type="button"
              onClick={() => update({ codes: toggle(filter.codes, code as ImportIssueCode) })}
              aria-pressed={active}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                active
                  ? 'border-bruin-700 bg-bruin-800 text-white'
                  : 'border-slate-300 bg-white text-slate-700 hover:border-slate-400'
              }`}
            >
              {ISSUE_LABELS[code]} <span className={active ? 'text-bruin-100' : 'text-slate-400'}>{count}</span>
            </button>
          )
        })}
        <input
          type="search"
          value={filter.query}
          onChange={(e) => update({ query: e.target.value })}
          placeholder="Search name, email, UID or row"
          aria-label="Search rows"
          className="ml-auto w-full sm:w-56 rounded-lg border border-slate-300 px-3 py-1.5 text-xs outline-none focus:ring-1 focus:ring-bruin-500"
        />
      </div>

      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>
          {filtered ? `${visible.length} of ${rows.length} rows match` : `${rows.length} rows`}
          {filtered && (
            <button type="button" onClick={() => update(EMPTY_FILTER)} className="ml-2 font-semibold text-bruin-700 hover:underline">
              Clear filters
            </button>
          )}
        </span>
        <Button variant="secondary" size="sm" onClick={download} disabled={visible.length === 0}>
          Download {filtered ? 'these' : 'all'} {visible.length} rows
        </Button>
      </div>

      <div className="rounded-xl border border-slate-200 overflow-hidden">
        <div className="max-h-[350px] overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-100 text-slate-600 font-semibold border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-3" title="Row in your spreadsheet">Row</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3">Candidate</th>
                <th className="py-2.5 px-3">UID</th>
                <th className="py-2.5 px-3">Email</th>
                <th className="py-2.5 px-3">Issues</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {pageRows.map((row) => (
                <tr
                  key={row.rowNumber}
                  className={row.status === 'invalid' || row.status === 'failed' ? 'bg-danger-bg/30' : ''}
                >
                  <td className="py-2 px-3 font-mono text-slate-400">{row.rowNumber}</td>
                  <td className="py-2 px-3">
                    <span className={`rounded-md px-2 py-0.5 font-semibold text-[10px] ${STATUS_TONES[row.status].badge}`}>
                      {STATUS_LABELS[row.status]}
                    </span>
                  </td>
                  <td className="py-2 px-3 font-medium text-slate-900">
                    {`${row.payload.first_name} ${row.payload.last_name}`.trim() || '—'}
                  </td>
                  <td className="py-2 px-3 font-mono">{row.payload.ucla_uid || '—'}</td>
                  <td className="py-2 px-3 truncate max-w-[160px]">{row.payload.email || '—'}</td>
                  <td className="py-2 px-3 text-[11px]">
                    {row.issues.length === 0 ? (
                      <span className="text-slate-300">—</span>
                    ) : (
                      <ul className="space-y-0.5">
                        {row.issues.map((issue, i) => (
                          <li key={i} className={issue.severity === 'error' ? 'text-danger' : 'text-warning-fg'}>
                            {issue.message}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
              {pageRows.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-400">
                    No rows match these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {pageCount > 1 && (
          <div className="flex items-center justify-between bg-slate-50 px-3 py-2 text-xs text-slate-500 border-t border-slate-200">
            <span>
              {currentPage * PAGE_SIZE + 1}–{Math.min((currentPage + 1) * PAGE_SIZE, visible.length)} of {visible.length}
            </span>
            <span className="flex gap-2">
              <Button variant="secondary" size="sm" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>
                Previous
              </Button>
              <Button variant="secondary" size="sm" disabled={currentPage >= pageCount - 1} onClick={() => setPage(currentPage + 1)}>
                Next
              </Button>
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
