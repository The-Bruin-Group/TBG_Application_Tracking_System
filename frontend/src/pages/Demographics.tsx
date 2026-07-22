import { useState } from 'react'
import { getDemographics } from '../mock/api'
import type { DemographicBreakdown, Stage } from '../types'
import { STAGE_LABELS, STAGE_ORDER } from '../types'
import { useAsync } from '../components/useAsync'
import { Card, SectionHeading, Spinner } from '../components/ui'

/**
 * Screen 3: demographic composition at each round, so a group that drops off
 * disproportionately between rounds is visible rather than inferred.
 *
 * Admin-only, and deliberately isolated from every grading surface.
 */

/**
 * Fixed categorical slots. Order is the colorblind-safety mechanism — assign in
 * order, never reorder or cycle. "Prefer not to say" is an absence of data, so it
 * always takes the reserved gray instead of a categorical hue.
 */
const SERIES = [
  'var(--color-series-1)',
  'var(--color-series-2)',
  'var(--color-series-3)',
  'var(--color-series-4)',
  'var(--color-series-5)',
  'var(--color-series-6)',
  'var(--color-series-7)',
  'var(--color-series-8)',
]
const UNDISCLOSED = 'var(--color-series-undisclosed)'

function colorFor(key: string, index: number): string {
  return key === 'undisclosed' ? UNDISCLOSED : SERIES[index % SERIES.length]
}

/** Below this many people in a stage, proportions are noise — say so. */
const SMALL_N = 8

export default function Demographics() {
  const { data, loading } = useAsync<DemographicBreakdown[]>(getDemographics, [])
  const [asTable, setAsTable] = useState(false)

  return (
    <div className="space-y-6">
      <SectionHeading
        title="Demographic breakdown"
        subtitle="Self-reported and optional. Never shown on grading screens."
        action={
          <div className="flex rounded-lg border border-slate-300 p-0.5 text-sm">
            <button
              onClick={() => setAsTable(false)}
              aria-pressed={!asTable}
              className={`rounded-md px-2.5 py-1 font-medium ${
                !asTable ? 'bg-bruin-600 text-white' : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              Chart
            </button>
            <button
              onClick={() => setAsTable(true)}
              aria-pressed={asTable}
              className={`rounded-md px-2.5 py-1 font-medium ${
                asTable ? 'bg-bruin-600 text-white' : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              Table
            </button>
          </div>
        }
      />

      <Card className="border-amber-200 bg-amber-50/60 px-5 py-3.5">
        <p className="text-sm leading-relaxed text-amber-900">
          <span className="font-semibold">Read these as counts, not rates.</span> Later
          rounds hold a handful of people, so a single decision swings the percentage by
          double digits. Use this to spot a pattern worth investigating across cycles — not
          to conclude one from a single round.
        </p>
      </Card>

      {loading || !data ? (
        <Card>
          <Spinner label="Loading demographics" />
        </Card>
      ) : (
        data.map((breakdown) =>
          asTable ? (
            <BreakdownTable key={breakdown.dimension} breakdown={breakdown} />
          ) : (
            <BreakdownChart key={breakdown.dimension} breakdown={breakdown} />
          ),
        )
      )}
    </div>
  )
}

function totalAt(breakdown: DemographicBreakdown, stage: Stage): number {
  return Object.values(breakdown.by_stage[stage]).reduce((sum, n) => sum + n, 0)
}

function BreakdownChart({ breakdown }: { breakdown: DemographicBreakdown }) {
  const [hover, setHover] = useState<{ text: string; x: number; y: number } | null>(null)

  const isMultiSelect = breakdown.dimension === 'Race / ethnicity'
  /** Categories nobody selected would render as dead legend entries. */
  const present = breakdown.categories.filter((c) =>
    STAGE_ORDER.some((s) => (breakdown.by_stage[s][c.key] ?? 0) > 0),
  )
  const widest = Math.max(...STAGE_ORDER.map((s) => totalAt(breakdown, s)), 1)

  return (
    <Card className="relative">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 px-5 py-3">
        <h3 className="text-sm font-semibold text-slate-900">{breakdown.dimension}</h3>
        {isMultiSelect && (
          <span className="text-xs text-slate-500">
            Multi-select — totals count selections, not people
          </span>
        )}
      </div>

      {/* Legend: identity is never carried by color alone. */}
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 px-5 pt-3">
        {present.map((category) => {
          const index = breakdown.categories.findIndex((c) => c.key === category.key)
          return (
            <span key={category.key} className="flex items-center gap-1.5 text-xs text-slate-600">
              <span
                className="h-2.5 w-2.5 rounded-sm"
                style={{ background: colorFor(category.key, index) }}
                aria-hidden
              />
              {category.label}
            </span>
          )
        })}
      </div>

      <div className="space-y-2.5 px-5 py-4">
        {STAGE_ORDER.map((stage) => {
          const counts = breakdown.by_stage[stage]
          const total = totalAt(breakdown, stage)
          const thin = total > 0 && total < SMALL_N

          return (
            <div key={stage} className="flex items-center gap-3">
              <span className="w-40 shrink-0 text-sm text-slate-600">
                {STAGE_LABELS[stage]}
              </span>

              <div className="flex flex-1 items-center gap-2">
                {/* Bar length encodes stage size; segments encode composition. */}
                <div
                  className="flex h-6 gap-0.5"
                  style={{ width: `${Math.max((total / widest) * 100, 2)}%` }}
                >
                  {present.map((category) => {
                    const count = counts[category.key] ?? 0
                    if (count === 0) return null
                    const index = breakdown.categories.findIndex(
                      (c) => c.key === category.key,
                    )
                    const pct = Math.round((count / total) * 100)
                    return (
                      <div
                        key={category.key}
                        className="h-full first:rounded-l-sm last:rounded-r-sm"
                        style={{
                          width: `${(count / total) * 100}%`,
                          background: colorFor(category.key, index),
                        }}
                        onMouseEnter={(e) =>
                          setHover({
                            text: `${category.label}: ${count} (${pct}%)`,
                            x: e.clientX,
                            y: e.clientY,
                          })
                        }
                        onMouseMove={(e) =>
                          setHover((h) => (h ? { ...h, x: e.clientX, y: e.clientY } : h))
                        }
                        onMouseLeave={() => setHover(null)}
                      />
                    )
                  })}
                </div>

                <span className="whitespace-nowrap text-xs text-slate-500">
                  n&nbsp;=&nbsp;{total}
                  {thin && (
                    <span className="ml-1.5 text-amber-600" title="Too few to read as a rate">
                      small sample
                    </span>
                  )}
                </span>
              </div>
            </div>
          )
        })}
      </div>

      {hover && (
        <div
          className="pointer-events-none fixed z-50 rounded-md bg-slate-900 px-2 py-1 text-xs text-white shadow-lg"
          style={{ left: hover.x + 12, top: hover.y + 12 }}
          role="status"
        >
          {hover.text}
        </div>
      )}
    </Card>
  )
}

function BreakdownTable({ breakdown }: { breakdown: DemographicBreakdown }) {
  const present = breakdown.categories.filter((c) =>
    STAGE_ORDER.some((s) => (breakdown.by_stage[s][c.key] ?? 0) > 0),
  )

  return (
    <Card>
      <div className="border-b border-slate-200 px-5 py-3">
        <h3 className="text-sm font-semibold text-slate-900">{breakdown.dimension}</h3>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">
            {breakdown.dimension} by recruitment round
          </caption>
          <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Category
              </th>
              {STAGE_ORDER.map((stage) => (
                <th key={stage} scope="col" className="px-4 py-2.5 text-right font-medium">
                  {STAGE_LABELS[stage]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {present.map((category) => (
              <tr key={category.key}>
                <th scope="row" className="px-4 py-2 font-medium text-slate-800">
                  {category.label}
                </th>
                {STAGE_ORDER.map((stage) => {
                  const count = breakdown.by_stage[stage][category.key] ?? 0
                  const total = totalAt(breakdown, stage)
                  return (
                    <td key={stage} className="px-4 py-2 text-right text-slate-600">
                      {count}
                      {total > 0 && (
                        <span className="ml-1 text-xs text-slate-400">
                          {Math.round((count / total) * 100)}%
                        </span>
                      )}
                    </td>
                  )
                })}
              </tr>
            ))}
            <tr className="bg-slate-50">
              <th scope="row" className="px-4 py-2 font-semibold text-slate-800">
                Total
              </th>
              {STAGE_ORDER.map((stage) => (
                <td key={stage} className="px-4 py-2 text-right font-semibold text-slate-800">
                  {totalAt(breakdown, stage)}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </Card>
  )
}
