import type { ReactNode } from 'react'
import { Avatar } from './ui'

export interface TableColumn<Row> {
  key: string
  label: string
  /** Numbers line up on the right. */
  numeric?: boolean
  /** Shown when hovering over the heading. */
  hint?: string
  cell: (row: Row, index: number) => ReactNode
}

/** A plain list in a card. The first column names the row. Slides sideways when it runs out of room. */
export function DataTable<Row>({
  label,
  columns,
  rows,
  rowKey,
}: {
  /** What the table lists, for screen readers. */
  label: string
  columns: TableColumn<Row>[]
  rows: Row[]
  rowKey: (row: Row) => string
}) {
  const align = (c: TableColumn<Row>) => (c.numeric ? 'text-right' : 'text-left')
  return (
    <div className="overflow-x-auto rounded-2xl bg-card pt-1 pb-2">
      <table aria-label={label} className="w-full min-w-[40rem] text-sm">
        <thead className="text-slate-600">
          <tr>
            {columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                title={c.hint}
                className={`h-11 border-b border-slate-200 px-3 font-medium whitespace-nowrap first:pl-6 last:pr-6 ${align(c)}`}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={rowKey(row)} className="group hover:bg-slate-50">
              {columns.map((c, n) => {
                const Cell = n === 0 ? 'th' : 'td'
                return (
                  <Cell
                    key={c.key}
                    scope={n === 0 ? 'row' : undefined}
                    className={`border-b border-slate-100 px-3 py-3 font-normal text-slate-700 tabular group-last:border-0 first:pl-6 last:pr-6 ${align(c)}`}
                  >
                    {c.cell(row, i)}
                  </Cell>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Someone's photo and name, with one line about them. */
export function PersonCell({ name, detail, photo }: { name: string; detail?: ReactNode; photo?: string | null }) {
  return (
    <div className="flex items-center gap-3">
      <Avatar name={name} headshotUrl={photo} />
      <div className="min-w-0">
        <div className="font-semibold text-slate-900">{name}</div>
        {detail && <div className="text-slate-600">{detail}</div>}
      </div>
    </div>
  )
}
