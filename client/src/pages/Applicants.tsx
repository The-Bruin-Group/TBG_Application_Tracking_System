import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQueryClient, useSuspenseQueries } from '@tanstack/react-query'
import { useVirtualizer } from '@tanstack/react-virtual'
import { applicationsQuery, rankingsQuery, referralsQuery, scoresQuery, usersQuery } from '../lib/queries'
import {
  getAdjustedScores,
  type AdjustedScore,
} from '../api/scoring'
import { useCycle } from '../context/CycleContext'
import { useSession } from '../context/SessionContext'
import type { Application, Cycle, Referral, Stage } from '../types'
import { COHORT_STAGES, LIVE_ROUNDS, STAGE_LABELS, isLiveRound, roundLabel } from '../types'
import {
  DEFAULT_SORT,
  hasReached,
  scoreSortable,
  sortRoster,
  type RosterSort,
  type SortKey,
} from '../lib/rosterSort'
import ApplicationDrawer from '../components/ApplicationDrawer'
import DuplicateWarnings from '../components/DuplicateWarnings'
import ReferralCell from '../components/ReferralCell'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { COMPACT_QUERY, MOBILE_QUERY, useMediaQuery } from '../lib/useMediaQuery'
import { usePersistedToggle } from '../components/usePersistedToggle'
import { ROSTER_HEADSHOTS_KEY } from '../lib/headshots'
import { matchesPerson } from '../lib/personSearch'
import {
  Avatar,
  Card,
  EmptyState,
  SectionHeading,
  ShowPhotosToggle,
  Skeleton,
  STATUS_ROW_STYLES,
  statusLabel,
} from '../components/ui'

type StageFilter = Stage | 'all'

/**
 * The referral filter: everyone, only candidates someone referred, or the one
 * candidates a given member referred (`by:<author id>`). One select rather than
 * a toggle plus a dropdown — "has a referral" and "referred by Jane" are two
 * answers to the same question, and two controls could disagree.
 */
type ReferralFilter = 'all' | 'any' | `by:${string}`

/**
 * The sort control's options, in the order they are offered. Score is dropped
 * from the list whenever it would compare two scales — see scoreSortable.
 */
const SORT_OPTIONS: { key: SortKey; dir: RosterSort['dir']; label: string }[] = [
  { key: 'applicant', dir: 'asc', label: 'Name A–Z' },
  { key: 'applicant', dir: 'desc', label: 'Name Z–A' },
  { key: 'yearMajor', dir: 'asc', label: 'Year, earliest first' },
  { key: 'yearMajor', dir: 'desc', label: 'Year, latest first' },
  { key: 'round', dir: 'desc', label: 'Furthest along' },
  { key: 'round', dir: 'asc', label: 'Earliest round' },
  { key: 'score', dir: 'desc', label: 'Highest score' },
  { key: 'score', dir: 'asc', label: 'Lowest score' },
]

/**
 * Rounds that hold reviews, oldest first. `decision` is absent on purpose: it
 * holds none, which is why a decided candidate needs a score from further back.
 * `final_round` is here even though no application ever sits at it — the cohort
 * check constraint forbids that — because it still holds scores for candidates
 * who passed through it.
 */
const SCORED_ROUNDS: Stage[] = ['application', 'coffee_chat', 'group_showcase', 'final_round']

/**
 * Stages where a candidate's assigned reviewers are worth showing. Reviewers are
 * assigned from the group showcase onward, so the application and coffee-chat
 * rounds have none to show.
 */
const REVIEWER_STAGES: Stage[] = ['group_showcase', 'final_round', 'decision']
const reviewersVisibleFor = (stage: Stage) => REVIEWER_STAGES.includes(stage)

/** What the admin home's counts link to, and how each filter reads here. */
const SHOW_LABELS = { undecided: 'Undecided', unassigned: 'No reviewer yet' }
type ShowFilter = keyof typeof SHOW_LABELS | null

interface Columns {
  /** Reviewers are assigned in the interview rounds, so the assignment column is
   * meaningless during the application and coffee-chat rounds — it shows only for
   * candidates at or past the group showcase. Admin-facing; members never see it. */
  showReviewers: boolean
  /** Referrals belong to the application round: a candidate keeps a referral only
   * while they're in it. The column shows while any visible candidate is still in
   * the application stage, and each cell renders only for those candidates. */
  showReferrals: boolean
  /** Interview rounds score people by other graders' reviews, which members are
   * never shown. The first round's strength they are. */
  showScore: boolean
}

/**
 * Which columns this viewer gets. Derived from role, filter and cycle round
 * only — never from the row data — so the loading skeleton can lay out the same
 * table the real one will, instead of guessing a width and reflowing.
 */
function columnsFor(
  isAdmin: boolean,
  stageFilter: StageFilter,
  cycleStage: Stage,
): Columns {
  const showReviewers =
    isAdmin && stageFilter !== 'all' && reviewersVisibleFor(stageFilter as Stage)
  const showReferrals = isAdmin
    ? stageFilter === 'application'
    : cycleStage === 'application'
  return {
    showReviewers,
    showReferrals,
    showScore: isAdmin || cycleStage === 'application',
  }
}

/**
 * Column widths for the roster table, in rem, left to right. Every real column
 * is fixed; the `null` at the end is a spacer that absorbs whatever width is
 * left over.
 *
 * The table is virtualized, so only the ~15 rows near the viewport are in the
 * DOM at a time. Under the browser's automatic table layout each column is
 * sized to the widest content among those rows, so a long major scrolling into
 * view widened Year / Major and shoved every column after it sideways.
 * `table-layout: fixed` sizes columns from these widths alone; content that
 * does not fit truncates instead.
 *
 * Under a fixed layout exactly one column absorbs the slack, and which one is a
 * design decision. Applicant used to have the job, which made its width a
 * function of how many OTHER columns happened to be visible rather than of its
 * own content: on the admin "All rounds" view — three columns on a 1440px
 * screen — it inflated to ~1200px and opened a 561px gap between the name and
 * Year / Major. A spacer that renders nothing takes the slack instead, so the
 * content packs left and the dead space collects at the right edge, where it
 * belongs to no column.
 *
 * The table still stretches to `w-full` rather than shrinking to its natural
 * width: rows carry a status tint and a left accent bar (STATUS_ROW_STYLES),
 * and those have to span the whole card, not stop halfway across it.
 *
 * Widths are content-derived, not guessed. Measured intrinsic widths of the
 * widest thing each column must show, at the app's own type scale, in px (a
 * cell's usable box is its width less the 40px of `px-5`):
 *
 *   Applicant     28px avatar + 12px gap + 190px email      230
 *   Year / Major  "’29 · Business economics, pre-law"       194
 *   Round         4 dots + label, wrapping to two lines     168
 *   Score         five stars + the value                    104
 *   Reviewers     four 28px avatars, gap-1.5                130
 *   Referrals     "Edit referral" 95 + gap 6 + "Referrals · 12" 102
 *
 * Applicant is sized so names always show whole (the longest measured 138px)
 * and lets the longest emails truncate to their tooltip — you scan a roster by
 * name, not by address. Score keeps only 8px of slack, which would be reckless
 * for a label but is fine here: five glyphs and a tabular `N.N` are a bounded
 * shape that cannot grow, unlike a stage name someone may one day rename.
 *
 * Reviewers and Referrals are mutually exclusive for admins (Referrals shows
 * only on the Application filter, Reviewers only from Group Showcase on), so
 * the widest table is 17 + 15 + 13.5 + 9.5 + 16 = 71rem — inside the ~1152px
 * content area of a 1440px screen. Past that the roster scrolls horizontally
 * rather than squeezing anything. Derived from `Columns` like everything else
 * here, so the loading skeleton lays out the same widths and nothing shifts
 * when the data lands.
 */
function columnWidths(columns: Columns, compact: boolean): (number | null)[] {
  return [
    ...(compact
      ? [13, 10.5, 11.5] // The same three, narrow enough for 1024px beside the sidebar
      : [
          17, // Applicant
          15, // Year / Major
          13.5, // Round
        ]),
    ...(columns.showScore ? [compact ? 8 : 9.5] : []),
    ...(columns.showReviewers ? [11.5] : []),
    ...(columns.showReferrals ? [16] : []),
    null, // spacer — takes the slack so no content column has to
  ]
}

/**
 * The `<colgroup>`, the minimum table width the widths imply, and the number of
 * cells a full-width row spans. `colSpan` lives here rather than on `Columns`
 * because the spacer is a column the data does not know about: a count derived
 * from the visible fields would leave the empty state and the virtualizer's
 * spacer rows one cell short of the header.
 */
function rosterLayout(columns: Columns, compact: boolean) {
  const widths = columnWidths(columns, compact)
  const fixedRem = widths.reduce<number>((sum, w) => sum + (w ?? 0), 0)
  return {
    minWidth: `${fixedRem}rem`,
    colSpan: widths.length,
    colgroup: (
      <colgroup>
        {widths.map((w, i) => (
          <col key={i} style={w === null ? undefined : { width: `${w}rem` }} />
        ))}
      </colgroup>
    ),
  }
}

/**
 * Sizing for the roster, above `md`. One chain: this page is exactly as tall as
 * `<main>`'s content box, the card takes what the heading leaves, and the table
 * takes what the filter bar leaves. `<main>` is then left with nothing of its
 * own to scroll, so the table is the only scroller on the screen — where it
 * used to be an 800px box inside a page that could also scroll, so one gesture
 * drove two scrollers and the hand-off between them was invisible until you
 * hit it.
 *
 * The height belongs here rather than on the card because the card is not
 * alone: a SectionHeading sits above it, with 24px of `space-y-6` between. A
 * card that claimed the whole viewport for itself pushed the heading's height
 * back out as page scroll — the second scroller, returned by a different door.
 * As a flex column nothing here has to know how tall that heading is.
 *
 * `3rem` is the `md:py-6` AppLayout puts around the outlet, and resolves
 * against the root font size (16px), not the 14px body text — `rem` never
 * reads `body`.
 *
 * Below `md` none of this applies: the card list is not virtualized, wants no
 * cap, and scrolls with the page.
 */
const ROSTER_PAGE = 'flex flex-col space-y-6 md:h-[calc(100dvh-3rem)]'

const ROSTER_CARD = 'overflow-hidden md:flex md:flex-col md:min-h-0 md:flex-1'

/**
 * `min-h-0` is load-bearing in both of the above and here: a flex item's
 * default `min-height: auto` refuses to shrink below its content, so without it
 * the table pushes the card past the screen and hands the page a scrollbar
 * again — the exact thing this sizing exists to remove.
 *
 * `relative` is load-bearing too, for a less obvious reason. `sr-only` is
 * `position: absolute`, and an `overflow` box only clips descendants it is also
 * the containing block for. Unpositioned, this box clipped neither: every
 * per-row screen-reader label was laid out against whatever positioned ancestor
 * it could find, far outside here, at its in-flow offset measured from there.
 * With 340 applicants the last one landed thousands of pixels below a shell one
 * viewport tall, and the element that did contain them grew to cover them —
 * blank space you could scroll into past the bottom of the page. Positioning
 * this box fixes it because this box also clips; positioning an ancestor
 * further out only moves the empty space from one scroller to another.
 */
const ROSTER_SCROLLER =
  'relative md:min-h-0 md:flex-1 md:overflow-x-auto md:overflow-y-auto'

/**
 * The full applicant table — search, filter, and the per-applicant drawer where
 * advance/accept/reject happen. Cycle-level state lives on /cycles; this screen
 * is about individuals.
 *
 * This outer half owns everything that can be decided without a network round
 * trip: which cycle is selected, and which columns that implies. The roster
 * itself suspends, so `Roster` below is only ever rendered with a real cycle and
 * fully-loaded data — no `enabled: !!cycle` guards, and no query pretending the
 * cycle is absent while it is merely still loading.
 */
export default function Applicants() {
  const { cycle, loading: cycleLoading } = useCycle()
  const { role } = useSession()
  const isAdmin = role === 'admin'

  // `?stage=` lists candidates sitting at a round now; `?reached=` (the admin
  // home's stage cards) lists everyone who got at least that far. Anything
  // unrecognized falls back to showing all.
  const [searchParams, setSearchParams] = useSearchParams()
  const reached = searchParams.has('reached')
  const stageFilter: StageFilter = (() => {
    const param = searchParams.get(reached ? 'reached' : 'stage')
    return param && (COHORT_STAGES as readonly string[]).includes(param)
      ? (param as Stage)
      : 'all'
  })()

  // `?show=` lists who an admin home count is about.
  const showParam = searchParams.get('show')
  const show: ShowFilter = isAdmin && showParam && showParam in SHOW_LABELS ? (showParam as keyof typeof SHOW_LABELS) : null
  const clearShow = () =>
    setSearchParams((prev) => {
      prev.delete('show')
      return prev
    })

  // React Query keeps a failed load, and would throw it straight back on the
  // next try, or on coming back to this page.
  const queryClient = useQueryClient()
  const forgetFailedLoads = () =>
    queryClient.removeQueries({ type: 'inactive', predicate: (q) => q.state.status === 'error' })

  const setStageFilter = (stage: StageFilter, reached: boolean) => {
    setSearchParams((prev) => {
      prev.delete('stage')
      prev.delete('reached')
      if (stage !== 'all') prev.set(reached ? 'reached' : 'stage', stage)
      return prev
    })
  }

  const columns = columnsFor(isAdmin, stageFilter, cycle?.current_stage ?? 'application')

  if (cycleLoading || !cycle) {
    return (
      <div className={ROSTER_PAGE}>
        <SectionHeading title="Applicants" />
        {cycleLoading ? (
          <RosterSkeleton columns={columns} />
        ) : (
          // Loading finished and there is still no cycle: a genuinely empty
          // install, not a slow one.
          <Card>
            <EmptyState
              title="No cycle yet"
              hint="Create a recruitment cycle on the Cycles screen to start taking applications."
            />
          </Card>
        )}
      </div>
    )
  }

  return (
    <div className={ROSTER_PAGE}>
      <SectionHeading title="Applicants" />
      {isAdmin && <DuplicateWarnings key={cycle.id} cycleId={cycle.id} />}
      <ErrorBoundary title="Couldn't load the applicants" onReset={forgetFailedLoads}>
        <Suspense fallback={<RosterSkeleton columns={columns} />}>
          <Roster
            cycle={cycle}
            isAdmin={isAdmin}
            stageFilter={stageFilter}
            reached={reached}
            onStageFilterChange={setStageFilter}
            show={show}
            onClearShow={clearShow}
            columns={columns}
          />
        </Suspense>
      </ErrorBoundary>
    </div>
  )
}

function Roster({
  cycle,
  isAdmin,
  stageFilter,
  reached,
  onStageFilterChange,
  show,
  onClearShow,
  columns,
}: {
  cycle: Cycle
  isAdmin: boolean
  stageFilter: StageFilter
  /** The filter means "got at least this far" rather than "is here now". */
  reached: boolean
  onStageFilterChange: (stage: StageFilter, reached: boolean) => void
  show: ShowFilter
  onClearShow: () => void
  columns: Columns
}) {
  const { user } = useSession()
  const { showReviewers, showReferrals, showScore } = columns

  /**
   * One `useSuspenseQueries` rather than six `useSuspenseQuery` calls: a
   * component suspends on the first one it hits, so separate hooks would never
   * reach the later ones on the first render and the six requests would run as a
   * waterfall. As one array they still go out in parallel, and every `data` below
   * is non-nullable by the time this body runs.
   */
  const [
    { data: apps },
    { data: users },
    { data: scores },
    { data: rankings },
    { data: adjustedRows },
    { data: referrals, refetch: refetchReferrals },
  ] = useSuspenseQueries({
    queries: [
      // Both shared with Check-in and the ranked tables (lib/queries.ts); the
      // key lives there so the three screens cannot drift apart and silently
      // stop sharing a cache entry.
      applicationsQuery(cycle.id),
      usersQuery(),
      // Both shared with the ranked tables (lib/queries.ts).
      scoresQuery(cycle.id),
      // Bradley-Terry strength for the application round (both pools).
      rankingsQuery(cycle.id),
      // Bias-adjusted scores for the review rounds — admin-only, since only
      // admins see the raw/adjusted split in the roster's Score column. The role
      // is part of the key so a member's empty result is never served to an
      // admin from cache.
      {
        // Named apart from the per-stage adjusted-scores key (lib/queries.ts):
        // this one is every review round at once, flattened with a `stage`
        // field, so sharing a name with a differently shaped key would be an
        // invitation to a collision.
        //
        // The role is in the key because the queryFn below resolves [] for a
        // member — useSuspenseQueries cannot be disabled, so this is the way to
        // keep that deliberate empty from being served to an admin.
        queryKey: ['adjusted-scores-by-round', cycle.id, isAdmin],
        queryFn: (): Promise<(AdjustedScore & { stage: Stage })[]> =>
          isAdmin
            ? Promise.all(
                LIVE_ROUNDS.map((s) =>
                  getAdjustedScores(cycle.id, s).then((rows) =>
                    rows.map((r) => ({ ...r, stage: s })),
                  ),
                ),
              ).then((all) => all.flat())
            : Promise.resolve([]),
      },
      // Shared with the drawer, which opens from this very table.
      referralsQuery(cycle.id),
    ],
  })

  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<RosterSort>(DEFAULT_SORT)
  const [referralFilter, setReferralFilter] = useState<ReferralFilter>('all')
  /**
   * Show only applicants rejected at intake as juniors or seniors (#171), so
   * an admin can catch a wrong graduation year before Notify. A wrongly
   * rejected applicant is put back with Reset.
   */
  const [onlyAutoRejected, setOnlyAutoRejected] = useState(false)

  /**
   * The filter only means anything while the Referrals column is on screen —
   * referrals belong to the application round. Derived rather than reset in an
   * effect, so switching to another round can never leave a hidden filter
   * quietly emptying the list; switching back restores the choice.
   */
  const referralFilterOn = isAdmin && showReferrals
  const activeReferralFilter: ReferralFilter = referralFilterOn ? referralFilter : 'all'

  /**
   * Switching back to "All rounds" while sorted by score leaves a sort that is
   * no longer offered. Derived rather than corrected in an effect, so there is
   * never a render where the list is ordered by a key the controls have
   * already stopped showing.
   */
  const canSortByScore = showScore && scoreSortable(stageFilter, isAdmin, reached)
  const activeSort = sort.key === 'score' && !canSortByScore ? DEFAULT_SORT : sort
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const parentRef = useRef<HTMLDivElement>(null)

  /** Below Tailwind's `md`, the card list replaces the table outright. Rendering
   * both and hiding one costs a full second pass over the roster, which is
   * exactly what the virtualizer below exists to avoid. */
  const isMobile = useMediaQuery(MOBILE_QUERY)

  /**
   * Photos in the roster, off by default. Each one is the full uploaded image
   * (see lib/headshots.ts), so a scroll through a few hundred rows is most of a
   * gigabyte of Supabase egress — the roster is the screen that exhausted our
   * quota. Off, every row shows initials, which is what Avatar does with no URL.
   */
  const [showPhotos, toggleShowPhotos] = usePersistedToggle(ROSTER_HEADSHOTS_KEY, () => false)

  /** id → user, so reviewer avatars resolve without rescanning the roster per cell. */
  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users])

  /**
   * Every number below comes from Postgres (the `application_scores` view,
   * `application_rankings()`, `application_scores_adjusted()`), not the browser,
   * so a SQL query, an export, and this table can never disagree.
   */
  // (application_id + stage) → mean / complete count.
  const meanByStage = useMemo(() => {
    const map = new Map<string, { mean: number; count: number }>()
    for (const row of scores) {
      if (row.mean_score !== null && row.complete_reviews > 0) {
        map.set(`${row.application_id}:${row.stage}`, {
          mean: row.mean_score,
          count: row.complete_reviews,
        })
      }
    }
    return map
  }, [scores])
  // application_id → Bradley-Terry strength + rank.
  const btByApp = useMemo(
    () => new Map(rankings.map((r) => [r.application_id, r])),
    [rankings],
  )
  // (application_id + stage) → bias-adjusted score.
  const adjustedByStage = useMemo(
    () => new Map(adjustedRows.map((r) => [`${r.application_id}:${r.stage}`, r])),
    [adjustedRows],
  )

  /** Precompute referrals grouped by application and current user's referral for O(1) lookup. */
  const referralsByApp = useMemo(() => {
    const map = new Map<string, Referral[]>()
    for (const r of referrals) {
      const list = map.get(r.application_id) ?? []
      list.push(r)
      map.set(r.application_id, list)
    }
    return map
  }, [referrals])

  /**
   * Members who referred someone still in the application round, with how
   * many, for the filter's options. Counted over that round only: a member
   * whose referrals have all moved on would otherwise be offered, and picking
   * them would show an empty list with no hint why.
   */
  const referralAuthors = useMemo(() => {
    const inRound = new Set(apps.filter((a) => a.stage === 'application').map((a) => a.id))
    const byId = new Map<string, { name: string; count: number }>()
    for (const r of referrals) {
      if (!inRound.has(r.application_id)) continue
      const entry = byId.get(r.author_id) ?? { name: r.author_name, count: 0 }
      entry.count += 1
      byId.set(r.author_id, entry)
    }
    return [...byId]
      .map(([id, { name, count }]) => ({ id, name, count }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [apps, referrals])

  const referredCount = useMemo(
    () => apps.filter((a) => a.stage === 'application' && referralsByApp.has(a.id)).length,
    [apps, referralsByApp],
  )

  const autoRejectedCount = useMemo(() => apps.filter((a) => a.auto_rejected).length, [apps])
  // Off by itself once there is nothing left to check, so it can't hide everyone.
  const autoRejectedFilterOn = isAdmin && onlyAutoRejected && autoRejectedCount > 0

  const visible = useMemo(() => {
    return apps.filter((app) => {
      if (autoRejectedFilterOn && !app.auto_rejected) return false
      if (show === 'undecided' && app.status !== 'in_progress') return false
      if (show === 'unassigned' && !app.needs_reviewer) return false
      // Filtering by round is an admin-only control.
      if (isAdmin && stageFilter !== 'all') {
        if (reached ? !hasReached(app, stageFilter) : app.stage !== stageFilter) return false
      }
      // Club members only see applicants in the current round of the active cycle.
      if (!isAdmin && app.stage !== cycle.current_stage) return false
      if (activeReferralFilter !== 'all') {
        const forApp = referralsByApp.get(app.id) ?? []
        if (activeReferralFilter === 'any' && forApp.length === 0) return false
        if (activeReferralFilter.startsWith('by:')) {
          const authorId = activeReferralFilter.slice(3)
          if (!forApp.some((r) => r.author_id === authorId)) return false
        }
      }
      return matchesPerson(app, query)
    })
  }, [apps, query, stageFilter, reached, isAdmin, cycle, activeReferralFilter, referralsByApp, autoRejectedFilterOn, show])

  /**
   * Sorting runs here rather than on the server: the roster already holds the
   * whole cycle, so a round trip per click would buy nothing.
   *
   * `scoreOf` is left out of the dependencies on purpose — it is redeclared
   * every render, so listing it would defeat the memo entirely. The three maps
   * it reads are listed instead, which is what actually changes its answers.
   */
  const ordered = useMemo(
    () => sortRoster(visible, activeSort, scoreOf),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visible, activeSort, btByApp, adjustedByStage, meanByStage, isAdmin],
  )

  const totalInScope = useMemo(() => {
    if (isAdmin) return apps.length
    return apps.filter((a) => a.stage === cycle.current_stage).length
  }, [apps, isAdmin, cycle])

  const selected = apps.find((a) => a.id === selectedId) ?? null

  // Colour marks a decision, which only admins are shown.
  const rowStyle = (app: Application) => STATUS_ROW_STYLES[isAdmin ? app.status : 'in_progress']

  const layout = rosterLayout(columns, useMediaQuery(COMPACT_QUERY))
  const moreToTheRight = useMoreToTheRight(parentRef, layout.minWidth)

  const rowVirtualizer = useVirtualizer({
    count: isMobile ? 0 : ordered.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 61,
    overscan: 5,
  })

  /**
   * Click a header to sort by it; click the same one again to reverse. Always
   * scrolls back to the top: reordering under a reader parked at row 200 leaves
   * them somewhere arbitrary in a list they did not ask to move.
   */
  function toggleSort(key: SortKey) {
    // Compares against activeSort, not the raw state. They diverge after the
    // score sort falls back — the header would show Applicant ascending while
    // `sort` still said score, so the first click recomputed to ascending again
    // and nothing moved.
    setSort({
      key,
      dir: activeSort.key === key && activeSort.dir === 'asc' ? 'desc' : 'asc',
    })
    parentRef.current?.scrollTo({ top: 0 })
  }

  const notScored = <span className="text-xs text-slate-400">Not scored</span>
  /**
   * The score a round holds for a candidate, in that round's own unit, or null
   * if it holds none. Split out of renderScore so the same reading can be taken
   * of a round the candidate has already left.
   */
  function scoreAt(app: Application, stage: Stage) {
    if (stage === 'application') {
      const bt = btByApp.get(app.id)
      if (!bt) return null
      return {
        value: bt.score,
        body: <ScoreNumber value={bt.score.toFixed(2)} />,
        caption: 'BT strength',
      }
    }
    if (isAdmin && isLiveRound(stage)) {
      const adj = adjustedByStage.get(`${app.id}:${stage}`)
      if (adj && adj.raw_mean !== null) {
        const adjusted = adj.adjusted_mean !== null ? `adj ${adj.adjusted_mean.toFixed(1)} · ` : ''
        return {
          value: adj.raw_mean,
          body: <ScoreNumber value={adj.raw_mean.toFixed(1)} />,
          caption: `${adjusted}${adj.n_reviews} review${adj.n_reviews === 1 ? '' : 's'}`,
        }
      }
    }
    const m = meanByStage.get(`${app.id}:${stage}`)
    if (!m) return null
    return {
      value: m.mean,
      body: <ScoreNumber value={m.mean.toFixed(1)} />,
      caption: `${m.count} review${m.count === 1 ? '' : 's'}`,
    }
  }

  /**
   * The Score cell. Normally the candidate's current round, but the decision
   * round holds no reviews of its own — grading is finished by the time anyone
   * reaches it — so a candidate who was scored through every round would read
   * "Not scored" the moment they were accepted or rejected. That is wrong
   * rather than merely unhelpful, and it shows up on every decided row now that
   * this column is no longer hidden on the All rounds view.
   *
   * So a candidate parked in a round that never scores falls back to the last
   * round that did. The caption becomes that round's name, which is the one
   * thing you need to not misread the number as current; the review count moves
   * to the tooltip, because "Group Showcase · 3 reviews" measures 136px against
   * a 112px cell while the round alone measures 82px.
   *
   * A candidate still IN a scoring round keeps reading "Not scored" when they
   * have no reviews yet. That is not the same fact and should not look like it:
   * it means someone still has to grade them.
   *
   * The walk reaches back as far as the application round. That depends on
   * application_rankings() ranking everyone who was in the round rather than
   * only those still in it (migration 20260921000000): the round is
   * pairwise-only, so its Bradley-Terry strength is the one score a candidate
   * who reached decision without a completed interview review has at all.
   */
  function resolveScore(app: Application) {
    const own = scoreAt(app, app.stage)
    if (own) return own
    if (SCORED_ROUNDS.includes(app.stage)) return null

    for (let i = SCORED_ROUNDS.length - 1; i >= 0; i--) {
      const earlier = SCORED_ROUNDS[i]
      const found = scoreAt(app, earlier)
      if (found) {
        return {
          ...found,
          caption: STAGE_LABELS[earlier],
          title: `${STAGE_LABELS[earlier]} · ${found.caption}`,
        }
      }
    }
    return null
  }

  function renderScore(app: Application) {
    const resolved = resolveScore(app)
    if (!resolved) return notScored
    return (
      <ScoreCell
        body={resolved.body}
        caption={resolved.caption}
        title={'title' in resolved ? resolved.title : undefined}
      />
    )
  }

  /**
   * The number behind the cell, for sorting. Deliberately the same resolution
   * the cell uses — including the fallback — so the order you get is the order
   * of the figures you can see.
   */
  // A declaration, not a `const` arrow: the sort memo above calls this during
  // render, long before this line is reached. As an arrow it sat in the
  // temporal dead zone and threw on every render.
  function scoreOf(app: Application) {
    return resolveScore(app)?.value ?? null
  }


  return (
    <>
      <Card className={ROSTER_CARD}>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-white px-5 py-4">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, email, or major"
              className="w-72 max-w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs outline-none placeholder:text-slate-400 focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800 transition"
            />
            {/* Filtering by round is admin-only; members only see the current cycle round. */}
            {isAdmin && (
              <select
                aria-label="Filter by round"
                value={reached && stageFilter !== 'all' ? `reached:${stageFilter}` : stageFilter}
                onChange={(e) => {
                  const value = e.target.value
                  onStageFilterChange(
                    value.replace('reached:', '') as StageFilter,
                    value.startsWith('reached:'),
                  )
                }}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800 transition cursor-pointer font-medium text-slate-700"
              >
                <option value="all">All rounds</option>
                <optgroup label="Currently in">
                  {COHORT_STAGES.map((stage) => (
                    <option key={stage} value={stage}>
                      {roundLabel(stage)}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Reached">
                  {COHORT_STAGES.map((stage) => (
                    <option key={stage} value={`reached:${stage}`}>
                      Reached {roundLabel(stage)}
                    </option>
                  ))}
                </optgroup>
              </select>
            )}
            {referralFilterOn && (
              <select
                aria-label="Filter by referral"
                value={activeReferralFilter}
                onChange={(e) => {
                  setReferralFilter(e.target.value as ReferralFilter)
                  parentRef.current?.scrollTo({ top: 0 })
                }}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800 transition cursor-pointer font-medium text-slate-700"
              >
                <option value="all">All referrals</option>
                <option value="any">Has a referral ({referredCount})</option>
                {referralAuthors.length > 0 && (
                  <optgroup label="Referred by">
                    {referralAuthors.map((a) => (
                      <option key={a.id} value={`by:${a.id}`}>
                        {a.name} ({a.count})
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            )}
            {show && (
              <button
                type="button"
                onClick={onClearShow}
                aria-label={`Stop showing only: ${SHOW_LABELS[show]}`}
                className="rounded-xl border border-bruin-300 bg-bruin-50 px-3 py-2 text-xs font-medium text-bruin-900 transition cursor-pointer hover:bg-bruin-100"
              >
                {SHOW_LABELS[show]} <span aria-hidden>×</span>
              </button>
            )}
            {isAdmin && autoRejectedCount > 0 && (
              <button
                type="button"
                aria-pressed={autoRejectedFilterOn}
                onClick={() => {
                  setOnlyAutoRejected((on) => !on)
                  parentRef.current?.scrollTo({ top: 0 })
                }}
                title="Juniors and seniors rejected as they applied. Reset anyone rejected by mistake."
                className={`rounded-xl border px-3 py-2 text-xs font-medium transition cursor-pointer ${
                  autoRejectedFilterOn
                    ? 'border-warning/40 bg-warning-bg text-warning-fg'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                Auto-rejected ({autoRejectedCount})
              </button>
            )}
            {/* The same sort the headers drive. It exists because the phone
                layout is a card list with no headers to click, and because a
                select is a plainer keyboard target than a row of buttons. */}
            <select
              aria-label="Sort applicants"
              value={`${activeSort.key}:${activeSort.dir}`}
              onChange={(e) => {
                const [key, dir] = e.target.value.split(':') as [SortKey, RosterSort['dir']]
                setSort({ key, dir })
                parentRef.current?.scrollTo({ top: 0 })
              }}
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:border-bruin-800 focus:ring-1 focus:ring-bruin-800 transition cursor-pointer font-medium text-slate-700"
            >
              {SORT_OPTIONS.filter(
                (o) => o.key !== 'score' || canSortByScore,
              ).map((o) => (
                <option key={`${o.key}:${o.dir}`} value={`${o.key}:${o.dir}`}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-3">
            <ShowPhotosToggle
              checked={showPhotos}
              onToggle={toggleShowPhotos}
              count={visible.filter((app) => app.headshot_url).length}
            />
            <span className="text-xs font-medium text-slate-500 tabular">
              {visible.length} of {totalInScope} applicants
            </span>
          </div>
        </div>

        {/* The virtualizer measures against this box, so above `md` it has to be
            the scroll element — but it is now sized by the card rather than by
            a fixed cap, so it is the *only* thing on the page that scrolls.
            Below `md` the card list is not virtualized, wants no bounded
            scroller, and scrolls with the page. */}
        <div
          className={`${ROSTER_SCROLLER} ${moreToTheRight ? 'mask-r-from-[calc(100%-4rem)]' : ''}`}
          ref={parentRef}
        >
          {isMobile ? (
            <ul className="divide-y divide-slate-100">
              {ordered.length === 0 ? (
                <li>
                  <EmptyState
                    title="No applicants match"
                    hint={
                      isAdmin
                        ? 'Try clearing the search, round or referral filter.'
                        : 'Try clearing your search query.'
                    }
                  />
                </li>
              ) : (
                ordered.map((app) => (
                  <li key={app.id} className="bg-white">
                    <button
                      type="button"
                      onClick={() => setSelectedId(app.id)}
                      className={`flex w-full items-center gap-3 border-l-[3px] px-5 py-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-bruin-800 ${rowStyle(app)}`}
                    >
                      <Avatar
                        name={app.full_name}
                        size="md"
                        headshotUrl={showPhotos ? app.headshot_url : undefined}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold text-slate-900">
                          {app.full_name}
                        </div>
                        <div className="mt-0.5 truncate text-xs text-slate-500">
                          &rsquo;{String(app.grad_year).slice(2)} · {app.major}
                        </div>
                        <div className="mt-1.5 flex items-center gap-2">
                          <StagePill stage={app.stage} />
                        </div>
                        {isAdmin && <span className="sr-only">Status: {statusLabel(app.status)}</span>}
                      </div>
                    </button>
                  </li>
                ))
              )}
            </ul>
          ) : (
            <table className="w-full table-fixed text-left text-sm" style={{ minWidth: layout.minWidth }}>
              {layout.colgroup}
              <thead className="sticky top-0 z-10 border-b border-slate-100 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <tr>
                  <SortableTh label="Applicant" sortKey="applicant" sort={activeSort} onSort={toggleSort} />
                  <SortableTh label="Year / Major" sortKey="yearMajor" sort={activeSort} onSort={toggleSort} />
                  <SortableTh label="Round" sortKey="round" sort={activeSort} onSort={toggleSort} />
                  {showScore && (
                    <SortableTh
                      label="Score"
                      sortKey="score"
                      sort={activeSort}
                      onSort={toggleSort}
                      // Across rounds this column mixes a Bradley-Terry strength
                      // with a 1-to-5 mean; ordering by it would read as a
                      // ranking of two different scales.
                      disabledReason={
                        canSortByScore ? undefined : 'Pick a round to sort by score'
                      }
                    />
                  )}
                  {showReviewers && <th className="px-5 py-3.5">Reviewers</th>}
                  {showReferrals && <th className="px-5 py-3.5">Referrals</th>}
                  {/* Spacer: holds the leftover width so no content column has
                      to. Hidden from assistive tech along with the cells under
                      it — it labels nothing, and an empty header cell is
                      otherwise announced as a blank column. */}
                  <th aria-hidden />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ordered.length === 0 ? (
                  <tr>
                    <td colSpan={layout.colSpan} className="p-0 border-b-0">
                      <EmptyState
                        title="No applicants match"
                        hint={
                          isAdmin
                            ? 'Try clearing the search, round or referral filter.'
                            : 'Try clearing your search query.'
                        }
                      />
                    </td>
                  </tr>
                ) : (
                  <>
                    {rowVirtualizer.getVirtualItems().length > 0 && (
                      <tr>
                        <td
                          style={{ height: `${rowVirtualizer.getVirtualItems()[0].start}px` }}
                          colSpan={layout.colSpan}
                        />
                      </tr>
                    )}
                    {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                      const app = ordered[virtualRow.index]
                      return (
                        <tr
                          key={app.id}
                          data-index={virtualRow.index}
                          ref={rowVirtualizer.measureElement}
                          onClick={() => setSelectedId(app.id)}
                          className={`cursor-pointer border-l-[3px] transition-colors focus-within:bg-slate-50/80 ${rowStyle(app)}`}
                        >
                          <td className="overflow-hidden px-5 py-3.5">
                            <div className="flex min-w-0 items-center gap-3">
                              <Avatar
                                name={app.full_name}
                                size="sm"
                                headshotUrl={showPhotos ? app.headshot_url : undefined}
                              />
                              <div className="min-w-0">
                                {/* The row's onClick is the mouse affordance; this
                                    button is the keyboard and screen-reader one.
                                    A focusable <tr> would have to claim
                                    role="button", which costs the cell semantics
                                    of every column beside it. */}
                                <button
                                  type="button"
                                  onClick={() => setSelectedId(app.id)}
                                  title={app.full_name}
                                  className="block max-w-full truncate rounded text-left text-xs font-semibold text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bruin-800"
                                >
                                  {app.full_name}
                                </button>
                                <div className="truncate text-[11px] text-slate-400" title={app.email}>
                                  {app.email}
                                </div>
                                {/* The row tint carries status visually; this is
                                    the same fact for screen readers, which see
                                    no colour at all. */}
                                {isAdmin && <span className="sr-only">Status: {statusLabel(app.status)}</span>}
                              </div>
                            </div>
                          </td>
                          <td
                            className="overflow-hidden truncate px-5 py-3.5 text-xs text-slate-600"
                            title={`’${String(app.grad_year).slice(2)} · ${app.major}`}
                          >
                            &rsquo;{String(app.grad_year).slice(2)} · {app.major}
                          </td>
                          <td className="overflow-hidden px-5 py-3.5">
                            <StagePill stage={app.stage} />
                          </td>
                          {showScore && <td className="overflow-hidden px-5 py-3.5">{renderScore(app)}</td>}
                          {showReviewers && (
                            <td className="overflow-hidden px-5 py-3.5">
                              {reviewersVisibleFor(app.stage) && (
                                <div className="flex flex-wrap gap-1.5">
                                  {app.assigned_reviewer_ids.map((id) => {
                                    const name = userById.get(id)?.full_name
                                    return (
                                      <span key={id} title={name}>
                                        <Avatar name={name ?? '?'} size="sm" />
                                      </span>
                                    )
                                  })}
                                </div>
                              )}
                            </td>
                          )}
                          {showReferrals && (
                            <td className="overflow-hidden px-5 py-3.5">
                              {app.stage === 'application' && user && (
                                <ReferralCell
                                  app={app}
                                  cycleId={cycle.id}
                                  currentUserId={user.id}
                                  referrals={referrals}
                                  forApp={referralsByApp.get(app.id) ?? []}
                                  onChanged={refetchReferrals}
                                />
                              )}
                            </td>
                          )}
                          <td aria-hidden />
                        </tr>
                      )
                    })}
                    {rowVirtualizer.getVirtualItems().length > 0 && (
                      <tr>
                        <td
                          style={{
                            height: `${
                              rowVirtualizer.getTotalSize() -
                              rowVirtualizer.getVirtualItems()[
                                rowVirtualizer.getVirtualItems().length - 1
                              ].end
                            }px`,
                          }}
                          colSpan={layout.colSpan}
                        />
                      </tr>
                    )}
                  </>
                )}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      {selected && (
        <ApplicationDrawer
          application={selected}
          users={users}
          onClose={() => setSelectedId(null)}
        />
      )}
    </>
  )
}

/**
 * Stand-in while the roster's queries are in flight. Laid out from the same
 * `Columns` the real table will use, so the header does not shift when the data
 * lands. The placeholders are aria-hidden, so without the live region this reads
 * as an empty table — the announcement the Spinner used to make with its label.
 */
function RosterSkeleton({ columns }: { columns: Columns }) {
  const { showReviewers, showReferrals, showScore } = columns
  const layout = rosterLayout(columns, useMediaQuery(COMPACT_QUERY))
  return (
    <Card className={ROSTER_CARD}>
      <p role="status" className="sr-only">
        Loading applicants…
      </p>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-white px-5 py-4">
        <Skeleton className="h-8 w-72 max-w-full rounded-xl" />
        <Skeleton className="h-4 w-24" />
      </div>
      {/* Same box the real roster will claim, so the card does not resize under
          the reader when the data lands. The placeholder rows overflow it
          rather than scrolling — there is nothing here worth scrolling to. */}
      <div className="md:min-h-0 md:flex-1 overflow-hidden" aria-busy>
        <table className="w-full table-fixed text-left text-sm" style={{ minWidth: layout.minWidth }}>
          {layout.colgroup}
          <tbody className="divide-y divide-slate-100">
            {Array.from({ length: 15 }).map((_, i) => (
              <tr key={i}>
                <td className="px-5 py-3.5">
                  <div className="flex items-center gap-3">
                    <Skeleton className="h-8 w-8 rounded-full shrink-0" />
                    <div className="space-y-1.5 flex-1">
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-3 w-24" />
                    </div>
                  </div>
                </td>
                <td className="px-5 py-3.5">
                  <Skeleton className="h-4 w-24" />
                </td>
                <td className="px-5 py-3.5">
                  <Skeleton className="h-5 w-16 rounded-full" />
                </td>
                {showScore && (
                  <td className="px-5 py-3.5">
                    <Skeleton className="h-4 w-16" />
                  </td>
                )}
                {showReviewers && (
                  <td className="px-5 py-3.5">
                    <div className="flex -space-x-1.5">
                      <Skeleton className="h-6 w-6 rounded-full" />
                      <Skeleton className="h-6 w-6 rounded-full" />
                    </div>
                  </td>
                )}
                {showReferrals && (
                  <td className="px-5 py-3.5">
                    <Skeleton className="h-4 w-12" />
                  </td>
                )}
                <td aria-hidden />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

/**
 * A sortable column header.
 *
 * The control is a button inside the cell rather than a clickable `<th>`: the
 * cell keeps its header semantics, and the button is reachable by keyboard
 * without the row having to claim a role it does not have. Matches the choice
 * already made for the applicant-name button in the body.
 */
function SortableTh({
  label,
  sortKey,
  sort,
  onSort,
  disabledReason,
}: {
  label: string
  sortKey: SortKey
  sort: RosterSort
  onSort: (key: SortKey) => void
  disabledReason?: string
}) {
  const active = sort.key === sortKey
  return (
    <th
      className="px-5 py-3.5"
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        disabled={!!disabledReason}
        title={disabledReason}
        className={`group inline-flex items-center gap-1 rounded uppercase tracking-wider focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bruin-800 ${
          disabledReason
            ? 'cursor-not-allowed text-slate-300'
            : active
              ? 'text-bruin-800'
              : 'text-slate-500 hover:text-slate-700'
        }`}
      >
        {label}
        <span aria-hidden className={active ? '' : 'opacity-0 group-hover:opacity-40'}>
          {active && sort.dir === 'desc' ? '\u25BE' : '\u25B4'}
        </span>
      </button>
    </th>
  )
}

/** Whether columns are hidden past the table's right edge; a Mac shows no scrollbar to say so. */
function useMoreToTheRight(ref: RefObject<HTMLDivElement | null>, minWidth: string) {
  const [more, setMore] = useState(false)
  useEffect(() => {
    const box = ref.current
    if (!box) return
    const check = () => setMore(box.scrollWidth - box.clientWidth - box.scrollLeft > 1)
    check()
    const observer = new ResizeObserver(check)
    observer.observe(box)
    box.addEventListener('scroll', check, { passive: true })
    return () => {
      observer.disconnect()
      box.removeEventListener('scroll', check)
    }
  }, [ref, minWidth])
  return more
}

/**
 * The one numeric treatment every score in the roster's Score column uses.
 *
 * The column deliberately shows no stars. A five-glyph rating reads as a
 * verdict and invites comparison between rows the numbers do not support —
 * a Bradley-Terry strength and a 1-to-5 mean are different scales, and four
 * filled stars look the same in both. A bare figure over its caption states
 * what the number is and leaves the judging to the reader. (Stars are still
 * right where a single round is the whole context: the drawer and Rankings.)
 */
function ScoreNumber({ value }: { value: string }) {
  return <div className="text-sm font-semibold tabular text-slate-800">{value}</div>
}

/** A score and the one line that says what unit it is in. */
function ScoreCell({ body, caption, title }: { body: ReactNode; caption: string; title?: string }) {
  return (
    <div title={title}>
      {body}
      <div className="mt-0.5 truncate text-[10px] tabular text-slate-400">{caption}</div>
    </div>
  )
}

/**
 * Inline progress pill: shows position in the funnel, not just the label.
 *
 * The dots are the fixed part and the label is the part that gives: in the
 * roster's fixed-width Round column the longest label ("Showcase & Final Round")
 * wraps to a second line and the dots keep their size.
 */
function StagePill({ stage }: { stage: Stage }) {
  const index = COHORT_STAGES.indexOf(stage)
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="flex shrink-0 gap-0.5" aria-hidden>
        {COHORT_STAGES.map((_, i) => (
          <span
            key={i}
            className={`h-1.5 w-3.5 rounded-full ${
              i <= index ? 'bg-bruin-800' : 'bg-slate-200'
            }`}
          />
        ))}
      </span>
      <span className="text-xs font-medium leading-tight text-slate-700">{roundLabel(stage)}</span>
    </div>
  )
}
