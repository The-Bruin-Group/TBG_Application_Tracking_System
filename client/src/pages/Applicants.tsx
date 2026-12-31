import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQueryClient, useSuspenseQueries } from '@tanstack/react-query'
import { useVirtualizer } from '@tanstack/react-virtual'
import { applicationsQuery, rankingsQuery, referralsQuery, scoresQuery, usersQuery } from '../lib/queries'
import {
  getAdjustedScores,
  type AdjustedScore,
} from '../api/scoring'
import { toCohortStage } from '../api/deliberation'
import { useCycle } from '../context/CycleContext'
import { useSession } from '../context/SessionContext'
import type { Application, Cycle, Referral, Stage } from '../types'
import { COHORT_STAGES, LIVE_ROUNDS, STAGE_LABELS, isLiveRound, roundLabel } from '../types'
import { DEFAULT_SORT, sortRoster, type RosterSort, type SortKey } from '../lib/rosterSort'
import {
  columnsFor,
  inTab,
  outcomeIn,
  type Column,
  type ColumnKey,
  type RosterScope,
  type RosterTab,
} from '../lib/rosterView'
import ApplicationDrawer from '../components/ApplicationDrawer'
import DuplicateWarnings from '../components/DuplicateWarnings'
import ReferralCell from '../components/ReferralCell'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { MOBILE_QUERY, useMediaQuery } from '../lib/useMediaQuery'
import { matchesPerson } from '../lib/personSearch'
import { SearchIcon } from '../components/icons'
import { Avatar, EmptyState, Skeleton, statusLabel } from '../components/ui'

const TABS: RosterTab[] = ['all', ...COHORT_STAGES]

/** `?show=`, comma separated. The admin home links to `undecided` and `unassigned`. */
type Filter = 'undecided' | 'unassigned' | 'referred' | 'auto'

/** Fixed layout: only the rows near the screen exist, so widths can't come from what they hold. */
const TABLE = 'w-full min-w-[44rem] table-fixed text-left text-sm'

/** Rounds that hold scores, newest first. `decision` holds none of its own. */
const SCORED_ROUNDS: Stage[] = ['final_round', 'group_showcase', 'coffee_chat', 'application']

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
 * alone: the title, tabs and filters sit above it. A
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
const ROSTER_PAGE = 'flex flex-col gap-4 md:h-[calc(100dvh-3rem)]'

const ROSTER_CARD = 'overflow-hidden rounded-2xl bg-white md:flex md:flex-col md:min-h-0 md:flex-1'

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
 * Everyone who applied, a tab per round for admins, and the drawer where
 * advance/accept/reject happen. Members get the current round alone.
 *
 * This outer half owns everything that can be decided without a network round
 * trip: the cycle, the tab, the search box and the columns they imply. `Roster`
 * suspends, so it only ever renders with a real cycle and loaded data.
 */
export default function Applicants() {
  const { cycle, loading: cycleLoading } = useCycle()
  const { role } = useSession()
  const isAdmin = role === 'admin'
  const [query, setQuery] = useState('')
  const [params, setParams] = useSearchParams()

  const currentTab = toCohortStage(cycle?.current_stage ?? 'application')
  /**
   * `?stage=` is the tab, with `&later=1` for the people who moved on from it.
   * `?reached=` comes from the admin home's counts, and matches them exactly.
   * With neither, it opens on the current round, unless `?show=` says who to
   * list: the admin home's links there count people in every round.
   */
  const reached = params.has('reached')
  const asked = params.get(reached ? 'reached' : 'stage')
  const tab: RosterTab = !isAdmin
    ? currentTab
    : TABS.includes(asked as RosterTab)
      ? (asked as RosterTab)
      : params.has('show')
        ? 'all'
        : currentTab
  const scope: RosterScope = reached ? 'reached' : params.has('later') ? 'later' : 'here'
  const filters = new Set((isAdmin ? (params.get('show') ?? '') : '').split(',').filter(Boolean) as Filter[])

  const pickTab = (next: RosterTab) => setParams({ stage: next })
  const setView = (nextScope: RosterScope, nextFilters: Set<Filter>) =>
    setParams({
      [nextScope === 'reached' ? 'reached' : 'stage']: tab,
      ...(nextScope === 'later' && { later: '1' }),
      ...(nextFilters.size > 0 && { show: [...nextFilters].join() }),
    })
  const toggleFilter = (filter: Filter) => {
    const next = new Set(filters)
    if (!next.delete(filter)) next.add(filter)
    setView(scope, next)
  }

  // React Query keeps a failed load, and would throw it straight back on the
  // next try, or on coming back to this page.
  const queryClient = useQueryClient()
  const forgetFailedLoads = () =>
    queryClient.removeQueries({ type: 'inactive', predicate: (q) => q.state.status === 'error' })

  const columns = useMemo(() => columnsFor(isAdmin, tab), [isAdmin, tab])

  return (
    <div className={ROSTER_PAGE}>
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h2 className="text-[26px] font-semibold leading-tight tracking-tight text-slate-900">Applicants</h2>
        <label className="flex h-11 w-full items-center gap-2.5 rounded-full bg-white px-4 text-slate-500 shadow-sm focus-within:ring-2 focus-within:ring-bruin-500 md:max-w-[30rem] md:flex-1">
          <SearchIcon />
          <input
            type="search"
            aria-label="Search applicants"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, email or major"
            className="min-w-0 flex-1 bg-transparent text-base text-slate-900 outline-none focus-visible:shadow-none md:text-sm"
          />
        </label>
      </header>

      {cycleLoading ? (
        <RosterSkeleton columns={columns} />
      ) : !cycle ? (
        // Loading finished and there is still no cycle: a genuinely empty
        // install, not a slow one.
        <section className="rounded-2xl bg-white">
          <EmptyState
            title="No cycle yet"
            hint="Create a recruitment cycle on the Cycles screen to start taking applications."
          />
        </section>
      ) : (
        <ErrorBoundary title="Couldn't load the applicants" onReset={forgetFailedLoads}>
          <Suspense fallback={<RosterSkeleton columns={columns} />}>
            <Roster
              cycle={cycle}
              isAdmin={isAdmin}
              tab={tab}
              currentTab={currentTab}
              onTab={pickTab}
              scope={scope}
              onScope={(next) => setView(next, filters)}
              filters={filters}
              onFilter={toggleFilter}
              query={query}
              columns={columns}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  )
}

/** One candidate's result in the round being looked at. */
interface RoundScore {
  value: number
  /** As shown: a strength has two decimals, a mean of 1 to 5 has one. */
  text: string
  adjusted: number | null
  reviews: number
  stage: Stage
}

function Roster({
  cycle,
  isAdmin,
  tab,
  currentTab,
  onTab,
  scope,
  onScope,
  filters,
  onFilter,
  query,
  columns,
}: {
  cycle: Cycle
  isAdmin: boolean
  tab: RosterTab
  currentTab: Stage
  onTab: (tab: RosterTab) => void
  scope: RosterScope
  onScope: (scope: RosterScope) => void
  filters: Set<Filter>
  onFilter: (filter: Filter) => void
  query: string
  columns: Column[]
}) {
  const { user } = useSession()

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

  const [sort, setSort] = useState<RosterSort>(DEFAULT_SORT)
  /** Another tab may not have the column that was sorted on. Derived, so no render is ever ordered by a hidden column. */
  const activeSort = columns.some((c) => c.sort === sort.key) ? sort : DEFAULT_SORT
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const parentRef = useRef<HTMLDivElement>(null)

  /** Below Tailwind's `md`, the card list replaces the table outright. Rendering
   * both and hiding one costs a full second pass over the roster, which is
   * exactly what the virtualizer below exists to avoid. */
  const isMobile = useMediaQuery(MOBILE_QUERY)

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

  /** Everyone this viewer can be shown. Members only see the cycle's current round. */
  const inScope = useMemo(
    () => (isAdmin ? apps : apps.filter((a) => a.stage === cycle.current_stage)),
    [apps, isAdmin, cycle.current_stage],
  )

  /** Names two people share, which then need their email to be told apart. */
  const sharedNames = useMemo(() => {
    const seen = new Set<string>()
    const shared = new Set<string>()
    for (const { full_name } of inScope) {
      if (seen.has(full_name)) shared.add(full_name)
      seen.add(full_name)
    }
    return shared
  }, [inScope])

  const chips = useMemo(() => {
    if (!isAdmin) return []
    const here = inScope.filter((a) => inTab(a, tab, 'here'))
    const auto = here.filter((a) => a.auto_rejected).length
    const all: { key: Filter; label: string; title?: string; offered: boolean; test: (a: Application) => boolean }[] = [
      { key: 'undecided', label: 'Undecided', offered: true, test: (a) => outcomeIn(a, tab) === null },
      { key: 'unassigned', label: 'No reviewer yet', offered: here.some((a) => a.needs_reviewer), test: (a) => !!a.needs_reviewer },
      { key: 'referred', label: 'Referred', offered: tab === 'application', test: (a) => referralsByApp.has(a.id) },
      {
        key: 'auto',
        label: `Auto-rejected (${auto})`,
        title: 'Juniors and seniors rejected as they applied. Reset anyone rejected by mistake.',
        offered: auto > 0,
        test: (a) => !!a.auto_rejected,
      },
    ]
    return all.filter((c) => c.offered)
  }, [isAdmin, inScope, tab, referralsByApp])
  // Only what is on screen filters, so nothing hidden can empty the list.
  const activeChips = chips.filter((c) => filters.has(c.key))
  const activeKeys = activeChips.map((c) => c.key).join()

  const visible = useMemo(
    () =>
      inScope.filter(
        (app) =>
          (!isAdmin || inTab(app, tab, scope)) && activeChips.every((c) => c.test(app)) && matchesPerson(app, query),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- activeKeys stands for activeChips, new every render
    [inScope, isAdmin, tab, scope, chips, activeKeys, query],
  )

  /** The score a round holds for a candidate, in that round's own unit, or null if it holds none. */
  function scoreAt(app: Application, stage: Stage): RoundScore | null {
    if (stage === 'application') {
      const bt = btByApp.get(app.id)
      return bt ? { value: bt.score, text: bt.score.toFixed(2), adjusted: null, reviews: 0, stage } : null
    }
    if (isAdmin && isLiveRound(stage)) {
      const adj = adjustedByStage.get(`${app.id}:${stage}`)
      if (adj && adj.raw_mean !== null) {
        return { value: adj.raw_mean, text: adj.raw_mean.toFixed(1), adjusted: adj.adjusted_mean, reviews: adj.n_reviews, stage }
      }
    }
    const m = meanByStage.get(`${app.id}:${stage}`)
    return m ? { value: m.mean, text: m.mean.toFixed(1), adjusted: null, reviews: m.count, stage } : null
  }

  /**
   * Their score in the round on screen, wherever they are now. The decision
   * round holds no reviews, so there it is the last round that scored them,
   * which the "Scored in" column names. That reaches back to the application
   * round: someone can be decided without one finished interview review.
   */
  function scoreOf(app: Application): RoundScore | null {
    if (tab === 'all') return null
    if (tab !== 'decision') return scoreAt(app, tab)
    for (const stage of SCORED_ROUNDS) {
      const found = scoreAt(app, stage)
      if (found) return found
    }
    return null
  }

  // `scoreOf` is new every render, so the maps it reads are listed instead.
  const ordered = useMemo(
    () => sortRoster(visible, activeSort, (app, key) => scoreOf(app)?.[key === 'score' ? 'value' : 'adjusted'] ?? null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visible, activeSort, tab, btByApp, adjustedByStage, meanByStage, isAdmin],
  )

  const selected = apps.find((a) => a.id === selectedId) ?? null

  // A new list starts at its top, not wherever the last one was scrolled to.
  useEffect(() => {
    parentRef.current?.scrollTo({ top: 0 })
  }, [tab, scope, activeKeys, activeSort])

  const moreToTheRight = useMoreToTheRight(parentRef, columns)

  const rowVirtualizer = useVirtualizer({
    count: isMobile ? 0 : ordered.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 48,
    overscan: 5,
  })

  /** Click a header to sort by it, and again to reverse. Best scores come first. */
  function toggleSort(key: SortKey) {
    const first = key === 'score' || key === 'adjusted' ? 'desc' : 'asc'
    setSort({ key, dir: activeSort.key !== key ? first : activeSort.dir === 'asc' ? 'desc' : 'asc' })
  }

  function cell(key: ColumnKey, app: Application): ReactNode {
    switch (key) {
      case 'applicant':
        return (
          <div className="flex min-w-0 items-center gap-3">
            <Avatar name={app.full_name} size="sm" headshotUrl={app.headshot_thumb_url} />
            <div className="min-w-0">
              {/* The row's onClick is the mouse affordance; this button is the
                  keyboard and screen-reader one. A focusable <tr> would have to
                  claim role="button", which costs every cell its semantics. */}
              <button
                type="button"
                onClick={() => setSelectedId(app.id)}
                title={app.full_name}
                className="block max-w-full cursor-pointer truncate rounded text-left font-semibold text-slate-900"
              >
                {app.full_name}
              </button>
              {sharedNames.has(app.full_name) && (
                <div className="truncate text-[13px] text-slate-500" title={app.email}>
                  {app.email}
                </div>
              )}
            </div>
          </div>
        )
      case 'round':
        return roundLabel(app.stage)
      case 'major':
        return <span title={app.major}>{app.major}</span>
      case 'year':
        return app.grad_year
      case 'score':
        return <span className="font-semibold text-slate-900">{scoreOf(app)?.text ?? '–'}</span>
      case 'adjusted':
        return scoreOf(app)?.adjusted?.toFixed(1) ?? '–'
      case 'reviews':
        return scoreOf(app)?.reviews ?? 0
      case 'scoredIn': {
        const score = scoreOf(app)
        return score ? STAGE_LABELS[score.stage] : 'Not scored'
      }
      case 'referrals':
        return (
          user && (
            <ReferralCell
              app={app}
              cycleId={cycle.id}
              currentUserId={user.id}
              forApp={referralsByApp.get(app.id) ?? []}
              onChanged={refetchReferrals}
            />
          )
        )
      case 'decision':
        return <Outcome app={app} tab={tab} />
    }
  }

  const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`
  const narrowed = query.trim() !== '' || activeChips.length > 0
  const empty = (
    <EmptyState
      title={narrowed ? 'No applicants match' : 'No one is in this round'}
      hint={
        !narrowed
          ? undefined
          : isAdmin && tab !== 'all'
            ? 'Try clearing the search or a filter, or look in All.'
            : 'Try clearing the search or a filter.'
      }
    />
  )
  const items = rowVirtualizer.getVirtualItems()

  return (
    <>
      {isAdmin ? (
        <>
          <div role="group" aria-label="Round" className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-300">
            {TABS.map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={t === tab}
                onClick={() => onTab(t)}
                className={`flex h-11 shrink-0 cursor-pointer items-center gap-2 border-b-[3px] px-3.5 font-medium whitespace-nowrap ${
                  t === tab ? 'border-bruin-700 text-bruin-800' : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                {t === 'all' ? 'All' : roundLabel(t)}
                <span className="tabular font-normal text-slate-600">{apps.filter((a) => inTab(a, t, 'here')).length}</span>
                {t === currentTab && <span className="rounded-lg bg-gold-200 px-2 text-xs text-bruin-900">Now</span>}
              </button>
            ))}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {/* One row that slides sideways on a phone, so the list stays near the top. */}
            <div className="flex gap-2 max-md:w-full max-md:overflow-x-auto md:contents">
              {chips.map((c) => (
                <Chip key={c.key} on={filters.has(c.key)} title={c.title} onClick={() => onFilter(c.key)}>
                  {c.label}
                </Chip>
              ))}
              {tab !== 'all' && tab !== 'decision' && (
                <Chip on={scope !== 'here'} onClick={() => onScope(scope === 'here' ? 'later' : 'here')}>
                  Include people who moved on
                </Chip>
              )}
            </div>
            <span role="status" className="px-1 text-slate-600">
              {narrowed || scope !== 'here' ? people(ordered.length) : ''}
            </span>
            <div className="md:ml-auto">
              <DuplicateWarnings key={cycle.id} cycleId={cycle.id} />
            </div>
          </div>
        </>
      ) : (
        <p role="status" className="text-[15px] text-slate-700">
          {people(ordered.length)} {narrowed ? 'found' : ''} in the {roundLabel(cycle.current_stage)} round
        </p>
      )}

      {/* The phone list has no headers to click. */}
      {isMobile && (
        <label className="flex items-center gap-2 text-slate-600">
          Sort by
          <select
            value={`${activeSort.key}:${activeSort.dir}`}
            onChange={(e) => {
              const [key, dir] = e.target.value.split(':') as [SortKey, RosterSort['dir']]
              setSort({ key, dir })
            }}
            className="h-11 bg-transparent text-base font-medium text-bruin-700"
          >
            {columns.flatMap(({ sort: key, label }) =>
              !key
                ? []
                : (['asc', 'desc'] as const).map((dir) => (
                    <option key={`${key}:${dir}`} value={`${key}:${dir}`}>
                      {label}, {key === 'applicant' || key === 'major' ? (dir === 'asc' ? 'A to Z' : 'Z to A') : key === 'year' || key === 'round' ? (dir === 'asc' ? 'earliest first' : 'latest first') : dir === 'asc' ? 'lowest first' : 'highest first'}
                    </option>
                  )),
            )}
          </select>
        </label>
      )}

      <section aria-label="Applicant list" className={ROSTER_CARD}>
        <div className={`${ROSTER_SCROLLER} ${moreToTheRight ? 'mask-r-from-[calc(100%-4rem)]' : ''}`} ref={parentRef}>
          {ordered.length === 0 ? (
            empty
          ) : isMobile ? (
            <ul className="divide-y divide-slate-100">
              {ordered.map((app) => (
                <li key={app.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(app.id)}
                    className="flex min-h-16 w-full items-center gap-3 px-4 py-2.5 text-left"
                  >
                    <Avatar name={app.full_name} size="md" headshotUrl={app.headshot_thumb_url} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base font-semibold text-slate-900">{app.full_name}</span>
                      <span className="block truncate text-slate-500">
                        &rsquo;{String(app.grad_year).slice(2)} · {app.major}
                      </span>
                      {sharedNames.has(app.full_name) && (
                        <span className="block truncate text-[13px] text-slate-500">{app.email}</span>
                      )}
                      {tab === 'all' && <span className="block text-[13px] text-slate-600">{roundLabel(app.stage)}</span>}
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-0.5">
                      {columns.some((c) => c.key === 'score') && (
                        <span className="tabular text-base font-semibold text-slate-900">{scoreOf(app)?.text}</span>
                      )}
                      {isAdmin && <Outcome app={app} tab={tab} />}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <table className={TABLE}>
              <ColumnWidths columns={columns} />
              <thead className="sticky top-0 z-10 bg-white text-slate-600">
                <tr>
                  {columns.map((c) => (
                    <HeaderCell key={c.key} column={c} sort={activeSort} onSort={toggleSort} />
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.length > 0 && (
                  <tr aria-hidden>
                    <td className="p-0" style={{ height: items[0].start }} colSpan={columns.length} />
                  </tr>
                )}
                {items.map((row) => {
                  const app = ordered[row.index]
                  return (
                    <tr
                      key={app.id}
                      data-index={row.index}
                      ref={rowVirtualizer.measureElement}
                      onClick={() => setSelectedId(app.id)}
                      className="group cursor-pointer hover:bg-slate-50"
                    >
                      {columns.map((c) => (
                        <td
                          key={c.key}
                          className={`h-12 truncate border-b border-slate-100 px-3 py-1 text-slate-700 first:pl-6 max-xl:px-2 max-xl:first:pl-4 ${c.numeric ? 'tabular text-right xl:pr-6' : ''}`}
                        >
                          {cell(c.key, app)}
                        </td>
                      ))}
                    </tr>
                  )
                })}
                {items.length > 0 && (
                  <tr aria-hidden>
                    <td
                      className="p-0"
                      style={{ height: rowVirtualizer.getTotalSize() - items[items.length - 1].end }}
                      colSpan={columns.length}
                    />
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </section>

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

function ColumnWidths({ columns }: { columns: Column[] }) {
  const total = columns.reduce((sum, c) => sum + c.width, 0)
  return (
    <colgroup>
      {columns.map((c) => (
        <col key={c.key} style={{ width: `${(c.width / total) * 100}%` }} />
      ))}
    </colgroup>
  )
}

/**
 * Stand-in while the roster's queries are in flight, on the columns the real
 * table will use. The placeholders are aria-hidden, so without the live region
 * this reads as an empty table.
 */
function RosterSkeleton({ columns }: { columns: Column[] }) {
  return (
    <section className={ROSTER_CARD}>
      <p role="status" className="sr-only">
        Loading applicants…
      </p>
      <div className="overflow-hidden md:min-h-0 md:flex-1" aria-busy>
        <table className={TABLE}>
          <ColumnWidths columns={columns} />
          <tbody>
            {Array.from({ length: 18 }).map((_, i) => (
              <tr key={i}>
                {columns.map((c) => (
                  <td key={c.key} className="h-12 border-b border-slate-100 px-3 first:pl-6">
                    <Skeleton className="h-4 w-3/5" />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/** The button is inside the cell rather than being it, so the cell stays a header and the keyboard can reach the control. */
function HeaderCell({ column, sort, onSort }: { column: Column; sort: RosterSort; onSort: (key: SortKey) => void }) {
  const { label, numeric, sort: key } = column
  const active = key !== undefined && sort.key === key
  return (
    <th
      scope="col"
      className={`h-11 border-b border-slate-200 px-3 font-medium whitespace-nowrap first:pl-6 max-xl:px-2 max-xl:first:pl-4 ${numeric ? 'text-right xl:pr-6' : ''}`}
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      {key ? (
        <button
          type="button"
          onClick={() => onSort(key)}
          className={`inline-flex cursor-pointer items-center gap-1 rounded py-1 hover:text-slate-900 ${active ? 'text-slate-900' : ''}`}
        >
          {label}
          {active && <span aria-hidden>{sort.dir === 'asc' ? '↑' : '↓'}</span>}
        </button>
      ) : (
        label
      )}
    </th>
  )
}

function Chip({ on, onClick, title, children }: { on: boolean; onClick: () => void; title?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      title={title}
      className={`h-11 shrink-0 cursor-pointer rounded-lg border px-3.5 font-medium whitespace-nowrap md:h-[34px] ${
        on ? 'border-bruin-100 bg-bruin-100 text-bruin-800' : 'border-slate-400 text-slate-700 hover:bg-white'
      }`}
    >
      {on && <span aria-hidden>✓ </span>}
      {children}
    </button>
  )
}

const OUTCOME_STYLES = {
  advanced: 'bg-success-bg text-success-fg',
  accepted: 'bg-success-bg text-success-fg',
  rejected: 'bg-danger-bg text-danger-fg',
  withdrawn: 'bg-slate-100 text-slate-600',
}

/** What was decided about someone in the round on screen. Admins only. */
function Outcome({ app, tab }: { app: Application; tab: RosterTab }) {
  const outcome = outcomeIn(app, tab)
  if (!outcome) return null
  return (
    <span className={`inline-block rounded-lg px-2.5 py-0.5 text-[13px] font-medium ${OUTCOME_STYLES[outcome]}`}>
      {outcome === 'advanced' ? 'Advanced' : statusLabel(outcome)}
    </span>
  )
}

/** Whether columns are hidden past the table's right edge; a Mac shows no scrollbar to say so. */
function useMoreToTheRight(ref: RefObject<HTMLDivElement | null>, columns: Column[]) {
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
  }, [ref, columns])
  return more
}
