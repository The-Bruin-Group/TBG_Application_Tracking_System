import { useCallback, useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { getDemographicBreakdown, type DemographicAnalytics } from "../api/demographics"
import { useCycle } from "../context/CycleContext"
import { useSession } from "../context/SessionContext"
import type { DemographicBreakdown, Stage } from "../types"
import { COHORT_STAGES, STAGE_LABELS } from "../types"
import { Card, Spinner, Button, StageBadge } from "../components/ui"
import { ChartIcon } from "../components/icons"

type ViewMode = "visual" | "table" | "all"
type ActiveTab = "gender" | "race" | "first_gen" | "school" | "all"

const CATEGORY_COLORS: Record<string, string> = {
  // Gender
  woman: "#e87ba4",
  man: "#2a78d6",
  nonbinary: "#4a3aa7",
  self_described: "#eda100",

  // Race / ethnicity
  asian: "#2a78d6",
  black: "#eb6834",
  hispanic_latino: "#1baf7a",
  mena: "#eda100",
  native_american: "#e87ba4",
  pacific_islander: "#008300",
  white: "#4a3aa7",

  // First gen
  yes: "#1baf7a",
  no: "#2a78d6",

  // School
  letters_science: "#2a78d6",
  engineering: "#eb6834",
  arts_architecture: "#e87ba4",
  music: "#4a3aa7",
  theater_film: "#eda100",
  nursing: "#1baf7a",

  // Undisclosed
  undisclosed: "#94a3b8",
}

function getCategoryColor(key: string, index: number): string {
  if (key === "undisclosed") return "#94a3b8"
  if (CATEGORY_COLORS[key]) return CATEGORY_COLORS[key]
  const palette = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#4a3aa7", "#e34948"]
  return palette[index % palette.length]
}

export default function Demographics() {
  const { role } = useSession()
  const { cycle, cycles, selectCycle } = useCycle()
  const [data, setData] = useState<DemographicAnalytics | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedDimension, setSelectedDimension] = useState<ActiveTab>("gender")
  const [viewMode, setViewMode] = useState<ViewMode>("visual")

  const cycleId = cycle?.id

  const loadData = useCallback(
    async (isRefresh = false) => {
      if (!cycleId) {
        setLoading(false)
        return
      }
      if (isRefresh) {
        setRefreshing(true)
      } else {
        setLoading(true)
      }
      setError(null)

      try {
        const result = await getDemographicBreakdown(cycleId)
        setData(result)
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to load demographic breakdown"
        setError(msg)
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [cycleId],
  )

  useEffect(() => {
    void loadData()
  }, [loadData])

  // Map breakdowns to convenient accessors
  const genderBreakdown = useMemo(
    () => data?.breakdowns.find((b) => b.dimension === "Gender identity") ?? null,
    [data],
  )
  const raceBreakdown = useMemo(
    () => data?.breakdowns.find((b) => b.dimension === "Race / ethnicity") ?? null,
    [data],
  )
  const firstGenBreakdown = useMemo(
    () => data?.breakdowns.find((b) => b.dimension === "First-generation status") ?? null,
    [data],
  )
  const schoolBreakdown = useMemo(
    () => data?.breakdowns.find((b) => b.dimension === "School") ?? null,
    [data],
  )

  const activeBreakdown = useMemo(() => {
    switch (selectedDimension) {
      case "gender":
        return genderBreakdown
      case "race":
        return raceBreakdown
      case "first_gen":
        return firstGenBreakdown
      case "school":
        return schoolBreakdown
      default:
        return null
    }
  }, [selectedDimension, genderBreakdown, raceBreakdown, firstGenBreakdown, schoolBreakdown])

  // CSV Export handler
  const exportCsv = useCallback(() => {
    if (!data) return
    const lines: string[] = []
    lines.push("Dimension,Category,Application,Coffee Chat,Group Showcase,Final Round,Decision,Retention Rate (%)")

    for (const breakdown of data.breakdowns) {
      for (const cat of breakdown.categories) {
        const appCount = breakdown.by_stage.application[cat.key] ?? 0
        const chatCount = breakdown.by_stage.coffee_chat[cat.key] ?? 0
        const groupCount = breakdown.by_stage.group_showcase[cat.key] ?? 0
        const finalCount = breakdown.by_stage.final_round[cat.key] ?? 0
        const decisionCount = breakdown.by_stage.decision[cat.key] ?? 0
        const retention = appCount > 0 ? ((decisionCount / appCount) * 100).toFixed(1) : "0.0"

        lines.push(
          `"${breakdown.dimension}","${cat.label}",${appCount},${chatCount},${groupCount},${finalCount},${decisionCount},${retention}`,
        )
      }
    }

    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    const safeName = cycle?.name.replace(/\s+/g, "-").toLowerCase() ?? "cycle"
    link.download = `tbg-demographics-${safeName}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }, [data, cycle])

  if (role !== "admin") {
    return (
      <Card className="p-8 text-center">
        <p className="font-display text-lg font-semibold text-slate-800">Access Restricted</p>
        <p className="mt-2 text-sm text-slate-500">
          Demographic analytics are confidential and restricted exclusively to club administrators.
        </p>
      </Card>
    )
  }

  if (loading) {
    return (
      <Card className="p-12 text-center">
        <Spinner label="Loading demographic data from Supabase..." />
      </Card>
    )
  }

  if (error) {
    return (
      <Card className="p-8">
        <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-center">
          <p className="font-display text-base font-semibold text-red-900">Error loading demographics</p>
          <p className="mt-1 text-sm text-red-700">{error}</p>
          <div className="mt-4">
            <Button variant="secondary" size="sm" onClick={() => void loadData()}>
              Retry
            </Button>
          </div>
        </div>
      </Card>
    )
  }

  const hasData = data !== null && data.totalApplicants > 0

  return (
    <div className="space-y-8">
      {/* Header & Context */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="font-display text-2xl font-bold tracking-tight text-bruin-900">
              Demographics & Funnel Analytics
            </h1>
            {cycle && <StageBadge stage={cycle.current_stage} />}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Self-reported candidate representation and stage-by-stage retention across the recruitment funnel.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {cycles.length > 1 && (
            <select
              value={cycleId ?? ""}
              onChange={(e) => selectCycle(e.target.value)}
              aria-label="Select recruitment cycle"
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm focus:border-bruin-500 focus:outline-none"
            >
              {cycles.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({STAGE_LABELS[c.current_stage]})
                </option>
              ))}
            </select>
          )}

          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadData(true)}
            disabled={refreshing}
          >
            {refreshing ? "Refreshing..." : "Refresh"}
          </Button>

          {hasData && (
            <Button variant="secondary" size="sm" onClick={exportCsv}>
              Export CSV
            </Button>
          )}
        </div>
      </div>

      {/* Confidentiality Callout */}
      <div className="flex items-start gap-3 rounded-lg border border-bruin-200 bg-bruin-50 p-4 text-bruin-900">
        <div className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-bruin-200 text-bruin-800 text-xs font-bold">
          i
        </div>
        <div className="text-xs leading-relaxed">
          <span className="font-semibold">Confidential Administrator Data:</span> Candidate demographic responses
          are self-reported and voluntary. In compliance with TBG recruitment policy, demographic fields are
          strictly isolated to administrators and never displayed during blind application review or interview rounds.
        </div>
      </div>

      {!hasData ? (
        <Card className="p-12 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-400">
            <ChartIcon className="h-6 w-6" />
          </div>
          <p className="mt-4 font-display text-base font-semibold text-slate-800">No Demographic Records</p>
          <p className="mt-1 text-sm text-slate-500">
            No applications or self-reported demographics have been submitted for this cycle yet.
          </p>
          <div className="mt-6">
            <Link to="/applicants">
              <Button variant="secondary" size="sm">
                View Applicants List →
              </Button>
            </Link>
          </div>
        </Card>
      ) : (
        <>
          {/* Top KPI Metrics */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="p-5">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Total Applicants</p>
              <p className="mt-2 font-mono text-3xl font-bold tracking-tight text-bruin-900">
                {data.totalApplicants}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {data.totalDemographicsSubmitted} completed survey ({data.responseRatePercentage.toFixed(1)}%)
              </p>
            </Card>

            <Card className="p-5">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Funnel Retention</p>
              <p className="mt-2 font-mono text-3xl font-bold tracking-tight text-emerald-600">
                {data.retentionRates.decision.toFixed(1)}%
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {data.stageCounts.decision} of {data.stageCounts.application} reached decision
              </p>
            </Card>

            <Card className="p-5">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">First-Gen Representation</p>
              <p className="mt-2 font-mono text-3xl font-bold tracking-tight text-bruin-600">
                {(() => {
                  const fgApp = firstGenBreakdown?.by_stage.application["yes"] ?? 0
                  const fgTotal = data.stageDemographicCounts.application || 1
                  return `${((fgApp / fgTotal) * 100).toFixed(1)}%`
                })()}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {firstGenBreakdown?.by_stage.application["yes"] ?? 0} first-generation applicants
              </p>
            </Card>

            <Card className="p-5">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Current Stage</p>
              <div className="mt-2">
                <span className="font-display text-2xl font-bold text-slate-800">
                  {cycle ? STAGE_LABELS[cycle.current_stage] : "Application"}
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-500">
                {data.stageCounts[cycle?.current_stage ?? "application"]} candidates active in round
              </p>
            </Card>
          </div>

          {/* Recruitment Funnel Retention Progression Strip */}
          <Card className="overflow-hidden">
            <div className="border-b border-slate-200 bg-slate-50/75 px-5 py-3.5">
              <h2 className="font-display text-sm font-semibold tracking-tight text-slate-800">
                Recruitment Funnel Stage Progression & Retention
              </h2>
            </div>
            <div className="grid divide-y divide-slate-200 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
              {COHORT_STAGES.map((stage, idx) => {
                const count = data.stageCounts[stage]
                const retention = data.retentionRates[stage]
                const passThrough = data.passThroughRates[stage]
                const currentCohort =
                  cycle?.current_stage === 'final_round'
                    ? 'group_showcase'
                    : cycle?.current_stage
                const isCurrent = currentCohort === stage

                return (
                  <div
                    key={stage}
                    className={`p-4 transition-colors ${
                      isCurrent ? "bg-bruin-50/50" : "bg-white"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        {STAGE_LABELS[stage]}
                      </span>
                      {isCurrent && (
                        <span className="rounded-full bg-gold-100 px-1.5 py-0.5 text-[10px] font-semibold text-gold-700">
                          Active
                        </span>
                      )}
                    </div>

                    <div className="mt-2 flex items-baseline gap-2">
                      <span className="font-mono text-2xl font-bold text-slate-900">{count}</span>
                      <span className="text-xs text-slate-400">candidates</span>
                    </div>

                    <div className="mt-3 space-y-1.5 text-[11px]">
                      <div className="flex justify-between text-slate-600">
                        <span>Cohort retention:</span>
                        <span className="font-mono font-medium">{retention.toFixed(1)}%</span>
                      </div>
                      {idx > 0 && (
                        <div className="flex justify-between text-slate-600">
                          <span>Stage pass rate:</span>
                          <span className="font-mono font-medium text-emerald-600">
                            {passThrough.toFixed(1)}%
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full rounded-full bg-bruin-500 transition-all"
                        style={{ width: `${Math.min(100, retention)}%` }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          </Card>

          {/* Dimension Selection & View Controls */}
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap gap-1.5 rounded-lg border border-slate-200 bg-white p-1 shadow-sm">
              <button
                type="button"
                onClick={() => {
                  setSelectedDimension("gender")
                  if (viewMode === "all") setViewMode("visual")
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  selectedDimension === "gender" && viewMode !== "all"
                    ? "bg-bruin-600 text-white"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                Gender Identity
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedDimension("race")
                  if (viewMode === "all") setViewMode("visual")
                }}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  selectedDimension === "race" && viewMode !== "all"
                    ? "bg-bruin-600 text-white"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <span>Race & Ethnicity</span>
                <span className="rounded bg-slate-200/80 px-1 py-0.5 text-[9px] font-semibold text-slate-700">
                  Multi
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedDimension("first_gen")
                  if (viewMode === "all") setViewMode("visual")
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  selectedDimension === "first_gen" && viewMode !== "all"
                    ? "bg-bruin-600 text-white"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                First-Generation
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedDimension("school")
                  if (viewMode === "all") setViewMode("visual")
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  selectedDimension === "school" && viewMode !== "all"
                    ? "bg-bruin-600 text-white"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                School / College
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedDimension("all")
                  setViewMode("all")
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  viewMode === "all"
                    ? "bg-bruin-600 text-white"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                All Dimensions
              </button>
            </div>

            {viewMode !== "all" && (
              <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-1 shadow-sm">
                <button
                  type="button"
                  onClick={() => setViewMode("visual")}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                    viewMode === "visual"
                      ? "bg-slate-100 text-slate-900 font-semibold"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  Visual Breakdown
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("table")}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                    viewMode === "table"
                      ? "bg-slate-100 text-slate-900 font-semibold"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  Retention Matrix
                </button>
              </div>
            )}
          </div>

          {/* Render Active View */}
          {viewMode === "all" ? (
            <div className="grid gap-6 lg:grid-cols-2">
              {data.breakdowns.map((breakdown) => (
                <DimensionSummaryCard
                  key={breakdown.dimension}
                  breakdown={breakdown}
                  stageCounts={data.stageDemographicCounts}
                  totalApplicants={data.totalApplicants}
                />
              ))}
            </div>
          ) : activeBreakdown ? (
            viewMode === "visual" ? (
              <VisualDimensionView
                breakdown={activeBreakdown}
                stageDemographicCounts={data.stageDemographicCounts}
                totalApplicants={data.totalApplicants}
              />
            ) : (
              <RetentionMatrixView
                breakdown={activeBreakdown}
                stageCounts={data.stageDemographicCounts}
                overallRetention={data.retentionRates}
              />
            )
          ) : null}
        </>
      )}
    </div>
  )
}

/**
 * Visual breakdown view with stacked stage progression bars and category cards.
 */
function VisualDimensionView({
  breakdown,
  stageDemographicCounts,
  totalApplicants: _totalApplicants,
}: {
  breakdown: DemographicBreakdown
  stageDemographicCounts: Record<Stage, number>
  totalApplicants: number
}) {
  const isRace = breakdown.dimension === "Race / ethnicity"

  return (
    <div className="space-y-6">
      <Card className="p-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900">
              {breakdown.dimension} Distribution Across Funnel Stages
            </h3>
            <p className="text-xs text-slate-500">
              Stacked proportions of each demographic group as candidates progress from Application to Decision.
            </p>
          </div>
          {isRace && (
            <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800 border border-amber-200">
              Multi-select category
            </span>
          )}
        </div>

        {/* Legend */}
        <div className="mt-5 flex flex-wrap gap-3 border-t border-slate-100 pt-4">
          {breakdown.categories.map((cat, idx) => (
            <div key={cat.key} className="flex items-center gap-1.5 text-xs text-slate-700">
              <span
                className="h-3 w-3 rounded-sm shrink-0"
                style={{ backgroundColor: getCategoryColor(cat.key, idx) }}
              />
              <span>{cat.label}</span>
            </div>
          ))}
        </div>

        {/* Stacked Bars per Stage */}
        <div className="mt-6 space-y-4">
          {COHORT_STAGES.map((stage) => {
            const stageTotal = stageDemographicCounts[stage] || 0
            const stageCounts = breakdown.by_stage[stage] || {}

            // Compute total category sum at this stage for proportion calculation
            const categorySum = Object.values(stageCounts).reduce((acc, c) => acc + c, 0) || 1

            return (
              <div key={stage} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-800">{STAGE_LABELS[stage]}</span>
                  <span className="font-mono text-slate-500">
                    {stageTotal} respondents
                  </span>
                </div>

                <div className="flex h-7 w-full overflow-hidden rounded-md bg-slate-100 border border-slate-200">
                  {breakdown.categories.map((cat, idx) => {
                    const count = stageCounts[cat.key] ?? 0
                    if (count === 0) return null
                    const pctOfStage = (count / categorySum) * 100

                    return (
                      <div
                        key={cat.key}
                        title={`${cat.label}: ${count} (${pctOfStage.toFixed(1)}%)`}
                        className="relative flex items-center justify-center text-[10px] font-semibold text-white transition-all hover:opacity-90"
                        style={{
                          width: `${pctOfStage}%`,
                          backgroundColor: getCategoryColor(cat.key, idx),
                        }}
                      >
                        {pctOfStage >= 10 && (
                          <span className="truncate px-1 drop-shadow-sm">
                            {count} ({pctOfStage.toFixed(0)}%)
                          </span>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </Card>

      {/* Category Deep-Dive Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {breakdown.categories.map((cat, idx) => {
          const appCount = breakdown.by_stage.application[cat.key] ?? 0
          const decisionCount = breakdown.by_stage.decision[cat.key] ?? 0
          const retentionRate = appCount > 0 ? (decisionCount / appCount) * 100 : 0
          const color = getCategoryColor(cat.key, idx)

          return (
            <Card key={cat.key} className="p-4 flex flex-col justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <span className="h-3.5 w-3.5 rounded-sm shrink-0" style={{ backgroundColor: color }} />
                  <h4 className="font-display text-sm font-semibold text-slate-900 truncate">
                    {cat.label}
                  </h4>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-2 text-xs border-y border-slate-100 py-3">
                  <div>
                    <span className="text-slate-400 text-[11px] uppercase">Initial Applicants</span>
                    <p className="font-mono text-base font-bold text-slate-800 mt-0.5">{appCount}</p>
                  </div>
                  <div>
                    <span className="text-slate-400 text-[11px] uppercase">Final Retention</span>
                    <p className="font-mono text-base font-bold text-emerald-600 mt-0.5">
                      {retentionRate.toFixed(1)}%
                    </p>
                  </div>
                </div>

                <div className="mt-3 space-y-1.5">
                  <span className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                    Stage Breakdown
                  </span>
                  <div className="grid grid-cols-4 gap-1 text-center text-[11px]">
                    {COHORT_STAGES.map((stage) => {
                      const count = breakdown.by_stage[stage][cat.key] ?? 0
                      return (
                        <div key={stage} className="rounded bg-slate-50 p-1 border border-slate-100">
                          <div className="text-[9px] text-slate-400 uppercase truncate">
                            {stage === "application"
                              ? "App"
                              : stage === "coffee_chat"
                                ? "Chat"
                                : stage === "group_showcase"
                                  ? "Group"
                                  : stage === "final_round"
                                    ? "Final"
                                    : "Dec"}
                          </div>
                          <div className="font-mono font-semibold text-slate-800">{count}</div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </div>
            </Card>
          )
        })}
      </div>
    </div>
  )
}

/**
 * Detailed tabular retention matrix with counts and pass-through rates.
 */
function RetentionMatrixView({
  breakdown,
  stageCounts: _stageCounts,
  overallRetention,
}: {
  breakdown: DemographicBreakdown
  stageCounts: Record<Stage, number>
  overallRetention: Record<Stage, number>
}) {
  return (
    <Card className="overflow-hidden">
      <div className="border-b border-slate-200 bg-slate-50/75 px-5 py-4 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="font-display text-sm font-semibold text-slate-900">
            {breakdown.dimension} Retention & Conversion Matrix
          </h3>
          <p className="text-xs text-slate-500">
            Candidate counts and progression rates at each stage of the recruitment process.
          </p>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600">
              <th className="py-3 pl-5 pr-3">Category</th>
              <th className="px-3 py-3 text-right">Application</th>
              <th className="px-3 py-3 text-right">Coffee Chat</th>
              <th className="px-3 py-3 text-right">Group Showcase</th>
              <th className="px-3 py-3 text-right">Final Round</th>
              <th className="px-3 py-3 text-right">Decision</th>
              <th className="px-3 py-3 text-right">Retention (%)</th>
              <th className="py-3 pl-3 pr-5 text-center">Parity Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {breakdown.categories.map((cat, idx) => {
              const appCount = breakdown.by_stage.application[cat.key] ?? 0
              const chatCount = breakdown.by_stage.coffee_chat[cat.key] ?? 0
              const groupCount = breakdown.by_stage.group_showcase[cat.key] ?? 0
              const finalCount = breakdown.by_stage.final_round[cat.key] ?? 0
              const decisionCount = breakdown.by_stage.decision[cat.key] ?? 0
              const retention = appCount > 0 ? (decisionCount / appCount) * 100 : 0

              const benchmark = overallRetention.decision || 1
              const parityDiff = retention - benchmark

              return (
                <tr key={cat.key} className="hover:bg-slate-50/75 transition-colors">
                  <td className="py-3 pl-5 pr-3 font-medium text-slate-800 flex items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: getCategoryColor(cat.key, idx) }}
                    />
                    {cat.label}
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-slate-700">{appCount}</td>
                  <td className="px-3 py-3 text-right font-mono text-slate-700">
                    {chatCount}
                    <span className="ml-1 text-[10px] text-slate-400">
                      ({appCount > 0 ? ((chatCount / appCount) * 100).toFixed(0) : 0}%)
                    </span>
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-slate-700">
                    {groupCount}
                    <span className="ml-1 text-[10px] text-slate-400">
                      ({chatCount > 0 ? ((groupCount / chatCount) * 100).toFixed(0) : 0}%)
                    </span>
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-slate-700">
                    {finalCount}
                    <span className="ml-1 text-[10px] text-slate-400">
                      ({groupCount > 0 ? ((finalCount / groupCount) * 100).toFixed(0) : 0}%)
                    </span>
                  </td>
                  <td className="px-3 py-3 text-right font-mono font-semibold text-slate-900">
                    {decisionCount}
                  </td>
                  <td className="px-3 py-3 text-right font-mono font-bold text-emerald-600">
                    {retention.toFixed(1)}%
                  </td>
                  <td className="py-3 pl-3 pr-5 text-center">
                    {appCount === 0 ? (
                      <span className="text-slate-400">—</span>
                    ) : parityDiff >= -5 ? (
                      <span className="inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700 border border-emerald-200">
                        Parity
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700 border border-amber-200">
                        {parityDiff.toFixed(0)}% diff
                      </span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

/**
 * Summary card for viewing all 4 dimensions side-by-side in grid mode.
 */
function DimensionSummaryCard({
  breakdown,
  stageCounts,
  totalApplicants: _totalApplicants,
}: {
  breakdown: DemographicBreakdown
  stageCounts: Record<Stage, number>
  totalApplicants: number
}) {
  return (
    <Card className="p-5 flex flex-col justify-between">
      <div>
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            {breakdown.dimension}
          </h3>
          <span className="text-xs font-mono text-slate-400">
            {breakdown.categories.length} categories
          </span>
        </div>

        <div className="mt-4 space-y-3">
          {breakdown.categories.map((cat, idx) => {
            const appCount = breakdown.by_stage.application[cat.key] ?? 0
            const decisionCount = breakdown.by_stage.decision[cat.key] ?? 0
            const retention = appCount > 0 ? (decisionCount / appCount) * 100 : 0
            const totalStageApp = stageCounts.application || 1
            const shareOfApp = (appCount / totalStageApp) * 100

            return (
              <div key={cat.key} className="text-xs space-y-1">
                <div className="flex items-center justify-between text-slate-700">
                  <div className="flex items-center gap-1.5 truncate pr-2">
                    <span
                      className="h-2 w-2 rounded-full shrink-0"
                      style={{ backgroundColor: getCategoryColor(cat.key, idx) }}
                    />
                    <span className="truncate font-medium">{cat.label}</span>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[11px] shrink-0">
                    <span className="text-slate-500">
                      {appCount} ({shareOfApp.toFixed(0)}%)
                    </span>
                    <span className="text-slate-300">→</span>
                    <span className="font-semibold text-slate-900">{decisionCount}</span>
                    <span className="text-emerald-600 font-bold">({retention.toFixed(0)}%)</span>
                  </div>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${Math.min(100, shareOfApp)}%`,
                      backgroundColor: getCategoryColor(cat.key, idx),
                    }}
                  />
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </Card>
  )
}
