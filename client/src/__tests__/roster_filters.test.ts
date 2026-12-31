import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  COHORT_ORDER,
  countByCohort,
  matchesCohort,
  matchesSearchAndStatus,
  keepVisibleSelection,
  rankCandidates,
  selectAllState,
  type CohortFilter,
  type StatusFilter,
} from '../lib/rosterFilters.ts'
import type { DeliberationCandidate } from '../api/deliberation.ts'
import type { GradeCohort, Stage } from '../types/index.ts'

function candidate(
  full_name: string,
  overrides: {
    cohort?: GradeCohort | undefined
    stage?: Stage
    status?: string
    major?: string
    email?: string
  } = {},
): DeliberationCandidate {
  // `in`, not a destructuring default: a default fires on an explicit
  // `cohort: undefined` too, which is exactly the cohortless case under test.
  const { cohort: _cohort, ...appOverrides } = overrides
  const cohort = 'cohort' in overrides ? overrides.cohort : 'freshman'
  return {
    application: {
      id: full_name,
      full_name,
      email: `${full_name.split(' ')[0].toLowerCase()}@ucla.edu`,
      grad_year: 2028,
      major: 'Economics',
      stage: 'application',
      status: 'in_progress',
      cohort,
      ...appOverrides,
    },
    meanScore: null,
    lowScore: null,
    highScore: null,
    reviewsCount: 0,
  } as DeliberationCandidate
}

const names = (list: DeliberationCandidate[]) => list.map((c) => c.application.full_name)

/** The roster's own two-step filter, as Deliberation.tsx applies it. */
function roster(
  all: DeliberationCandidate[],
  opts: {
    searchQuery?: string
    statusFilter?: StatusFilter
    cohortFilter?: CohortFilter
    currentStage?: Stage
  } = {},
) {
  const {
    searchQuery = '',
    statusFilter = 'all',
    cohortFilter = 'all',
    currentStage = 'application',
  } = opts
  const searched = all.filter((c) => matchesSearchAndStatus(c, { searchQuery, statusFilter, currentStage }))
  return {
    searched,
    counts: countByCohort(searched),
    visible: searched.filter((c) => matchesCohort(c, cohortFilter)),
  }
}

describe('rosterFilters', () => {
  describe('countByCohort', () => {
    it('survives the cohort filter being set', () => {
      // The whole reason the predicate is split in two. Counts come from the
      // search/status pass only, so narrowing to one cohort must not zero the
      // others — otherwise the number next to every other option is a lie.
      const all = [
        candidate('Ana', { cohort: 'freshman' }),
        candidate('Ben', { cohort: 'freshman' }),
        candidate('Cam', { cohort: 'senior' }),
        candidate('Dee', { cohort: 'junior_transfer' }),
      ]

      const unfiltered = roster(all)
      assert.equal(unfiltered.counts.freshman, 2)
      assert.equal(unfiltered.counts.senior, 1)
      assert.equal(unfiltered.counts.junior_transfer, 1)

      const narrowed = roster(all, { cohortFilter: 'freshman' })
      assert.deepEqual(names(narrowed.visible), ['Ana', 'Ben'])
      // Counts are identical: picking a cohort changes the list, not the tallies.
      assert.deepEqual(narrowed.counts, unfiltered.counts)
    })

    it('lists every cohort, including the empty ones', () => {
      const counts = countByCohort([candidate('Solo', { cohort: 'senior' })])
      for (const cohort of COHORT_ORDER) {
        assert.equal(typeof counts[cohort], 'number', `${cohort} missing`)
      }
      assert.equal(counts.freshman, 0)
      assert.equal(counts.senior, 1)
    })

    it('counts a cohortless candidate in the total but in no cohort', () => {
      // An imported row can arrive without a cohort. It still exists, so the
      // total has to include it even though no bucket claims it.
      const counts = countByCohort([
        candidate('Known', { cohort: 'junior' }),
        candidate('Unknown', { cohort: undefined }),
      ])
      assert.equal(counts.total, 2)
      assert.equal(counts.junior, 1)
      assert.equal(
        COHORT_ORDER.reduce((sum, c) => sum + counts[c], 0),
        1,
        'the cohortless candidate should not land in a bucket',
      )
    })

    it('narrows with the search box', () => {
      const all = [
        candidate('Ana Lopez', { cohort: 'freshman' }),
        candidate('Ben Ortiz', { cohort: 'senior', major: 'Linguistics' }),
      ]
      assert.equal(roster(all, { searchQuery: 'linguistics' }).counts.total, 1)
      assert.equal(roster(all, { searchQuery: 'ana' }).counts.freshman, 1)
      assert.equal(roster(all, { searchQuery: 'ana' }).counts.senior, 0)
    })
  })

  describe('matchesSearchAndStatus', () => {
    const at = (status: string, stage: Stage = 'application') =>
      candidate('X', { status, stage })

    it('treats undecided as in this round and still open', () => {
      const opts = { searchQuery: '', statusFilter: 'undecided' as StatusFilter, currentStage: 'application' as Stage }
      assert.equal(matchesSearchAndStatus(at('in_progress'), opts), true)
      assert.equal(matchesSearchAndStatus(at('rejected'), opts), false)
      // Already moved on, so no longer this round's decision to make.
      assert.equal(matchesSearchAndStatus(at('in_progress', 'coffee_chat'), opts), false)
    })

    it('takes the showcase as decided only when someone is accepted or rejected', () => {
      const matches = (statusFilter: StatusFilter, status: string, stage: Stage) =>
        matchesSearchAndStatus(at(status, stage), { searchQuery: '', statusFilter, currentStage: 'group_showcase' })
      assert.equal(matches('undecided', 'in_progress', 'group_showcase'), true)
      assert.equal(matches('undecided', 'in_progress', 'decision'), true, 'reset there, so nothing is decided')
      assert.equal(matches('advancing', 'in_progress', 'decision'), false)
      assert.equal(matches('advancing', 'accepted', 'decision'), true)
      assert.equal(matches('rejected', 'rejected', 'decision'), true)
    })

    it('counts a later stage as advancing, and rejected never is', () => {
      const opts = { searchQuery: '', statusFilter: 'advancing' as StatusFilter, currentStage: 'application' as Stage }
      assert.equal(matchesSearchAndStatus(at('in_progress', 'coffee_chat'), opts), true)
      assert.equal(matchesSearchAndStatus(at('accepted'), opts), true)
      assert.equal(matchesSearchAndStatus(at('in_progress'), opts), false)
      assert.equal(matchesSearchAndStatus(at('rejected', 'coffee_chat'), opts), false)
    })

    it('Flagged shows only candidates flagged this round, whatever the decision (#165)', () => {
      const opts = { searchQuery: '', statusFilter: 'flagged' as StatusFilter, currentStage: 'application' as Stage }
      assert.equal(matchesSearchAndStatus({ ...at('rejected'), flagged: true }, opts), true)
      assert.equal(matchesSearchAndStatus({ ...at('in_progress'), flagged: false }, opts), false)
      assert.equal(matchesSearchAndStatus(at('in_progress'), opts), false, 'no flag field means not flagged')
    })

    it('searches name, email and major, case-insensitively', () => {
      const c = candidate('Ana Lopez', { major: 'Applied Math', email: 'ana@ucla.edu' })
      const opts = (q: string) => ({ searchQuery: q, statusFilter: 'all' as StatusFilter, currentStage: 'application' as Stage })
      assert.equal(matchesSearchAndStatus(c, opts('LOPEZ')), true)
      assert.equal(matchesSearchAndStatus(c, opts('applied')), true)
      assert.equal(matchesSearchAndStatus(c, opts('ana@ucla')), true)
      assert.equal(matchesSearchAndStatus(c, opts('  ')), true, 'blank query matches everything')
      assert.equal(matchesSearchAndStatus(c, opts('chemistry')), false)
    })
  })

  describe('matchesCohort', () => {
    it("lets everything through on 'all'", () => {
      assert.equal(matchesCohort(candidate('A', { cohort: 'senior' }), 'all'), true)
      assert.equal(matchesCohort(candidate('B', { cohort: undefined }), 'all'), true)
    })

    it('excludes a cohortless candidate from every named cohort', () => {
      const c = candidate('B', { cohort: undefined })
      for (const cohort of COHORT_ORDER) assert.equal(matchesCohort(c, cohort), false)
    })
  })
})

describe('rankCandidates', () => {
  const withMean = (name: string, meanScore: number | null, cohort: GradeCohort = 'freshman') => ({
    ...candidate(name, { cohort }),
    meanScore,
  })
  const withStrength = (name: string, score: number | null) => ({
    ...candidate(name),
    ranking: score === null ? undefined : ({ score } as DeliberationCandidate['ranking']),
  })

  it('ranks by mean score, best first, after the application round', () => {
    const ranks = rankCandidates([withMean('A', 3.1), withMean('B', 4.6), withMean('C', 2.0)], 'coffee_chat')
    assert.deepEqual([...ranks], [['A', 2], ['B', 1], ['C', 3]])
  })

  it('ranks by Bradley-Terry strength in the application round, ignoring any mean', () => {
    const a = { ...withStrength('A', 0.4), meanScore: 5 }
    const b = { ...withStrength('B', 1.7), meanScore: 1 }
    const ranks = rankCandidates([a, b], 'application')
    assert.equal(ranks.get('B'), 1)
    assert.equal(ranks.get('A'), 2)
  })

  it('shares a rank on a tie and skips the next (1, 2, 2, 4)', () => {
    const ranks = rankCandidates(
      [withMean('A', 4.5), withMean('B', 4.0), withMean('C', 4.0), withMean('D', 3.0)],
      'group_showcase',
    )
    assert.deepEqual(['A', 'B', 'C', 'D'].map((id) => ranks.get(id)), [1, 2, 2, 4])
  })

  it('gives an unscored candidate no rank instead of last place', () => {
    const ranks = rankCandidates([withMean('A', null), withMean('B', 3.0)], 'coffee_chat')
    assert.equal(ranks.get('A'), null)
    assert.equal(ranks.get('B'), 1)
  })

  it('ranks across every cohort at once, so a filter cannot renumber anyone', () => {
    const ranks = rankCandidates(
      [withMean('Fresh', 3.0, 'freshman'), withMean('Senior', 4.0, 'senior')],
      'coffee_chat',
    )
    assert.equal(ranks.get('Senior'), 1)
    assert.equal(ranks.get('Fresh'), 2)
  })
})

describe('bulk selection (#170)', () => {
  it('reads the Select all box off the visible rows only', () => {
    assert.equal(selectAllState(new Set(), ['a', 'b']), 'none')
    assert.equal(selectAllState(new Set(['a']), ['a', 'b']), 'some')
    assert.equal(selectAllState(new Set(['a', 'b']), ['a', 'b']), 'all')
    assert.equal(selectAllState(new Set(['a']), []), 'none', 'an empty list is never "all"')
  })

  it('drops ticks the filters hide, and leaves the rest', () => {
    assert.deepEqual(keepVisibleSelection(new Set(['a', 'b', 'c']), ['a', 'c', 'd']), new Set(['a', 'c']))
  })

  it('reports no change when every tick is visible, so no state update is needed', () => {
    assert.equal(keepVisibleSelection(new Set(['a']), ['a', 'b']), null)
    assert.equal(keepVisibleSelection(new Set(), ['a']), null)
  })
})
