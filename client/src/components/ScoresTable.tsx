/** One part of a round; dashes for a part nobody has graded. */
export interface ScoreLine {
  part: string
  mean: number | null | undefined
  adjusted: number | null | undefined
  /** How far evening out moved the average, where it is shown. */
  adjustment?: number | null
  reviews: number
}

export function ScoresTable({ lines, inset = false }: { lines: ScoreLine[]; /** In a card, whose edges the rows reach. */ inset?: boolean }) {
  const first = inset ? 'pl-7' : ''
  const last = inset ? 'pr-7' : ''
  return (
    <table className="mt-1 w-full text-left text-sm text-slate-700">
      <thead className="border-b border-slate-200 text-slate-600">
        <tr>
          <th className={`py-3 pr-3 font-medium ${first}`}>Part</th>
          <th className="px-3 py-3 text-right font-medium">Average</th>
          <th className="px-3 py-3 text-right font-medium" title="Evened out for graders who score high or low">
            Adjusted
          </th>
          <th className={`py-3 pl-3 text-right font-medium ${last}`}>Reviews</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {lines.map(({ part, mean, adjusted, adjustment, reviews }) => (
          <tr key={part} className="tabular">
            <td className={`py-3 pr-3 ${first}`}>{part}</td>
            <td className="px-3 py-3 text-right font-semibold text-slate-900">{mean?.toFixed(2) ?? '–'}</td>
            <td className="px-3 py-3 text-right">
              {mean == null || adjusted == null ? (
                '–'
              ) : (
                <>
                  {adjusted.toFixed(2)}
                  {adjustment != null && Math.abs(adjustment) >= 0.005 && (
                    <span className="ml-1.5 text-slate-600">
                      ({adjustment > 0 ? '+' : '−'}
                      {Math.abs(adjustment).toFixed(2)})
                    </span>
                  )}
                </>
              )}
            </td>
            <td className={`py-3 pl-3 text-right ${last}`}>{reviews || '–'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
