import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  compareRoster,
  hasReached,
  sortRoster,
  type RosterSort,
  type ScoreOf,
} from '../lib/rosterSort.ts'
import type { Application, Stage } from '../types/index.ts'

function app(
  full_name: string,
  overrides: { stage?: Stage; status?: Application['status']; grad_year?: number; major?: string } = {},
): Application {
  return {
    id: full_name,
    full_name,
    email: `${full_name.split(' ')[0].toLowerCase()}@ucla.edu`,
    grad_year: 2028,
    major: 'Economics',
    stage: 'application',
    status: 'in_progress',
    ...overrides,
  } as Application
}

const names = (list: Application[]) => list.map((a) => a.full_name)
const noScores: ScoreOf = () => null
const asc = (key: RosterSort['key']): RosterSort => ({ key, dir: 'asc' })
const desc = (key: RosterSort['key']): RosterSort => ({ key, dir: 'desc' })

describe('rosterSort', () => {
  describe('round', () => {
    it('orders by funnel position, not by label', () => {
      // Alphabetically this is Application, Coffee Chat, Decision, Group
      // Showcase — which files Decision in the middle of the funnel.
      const apps = [
        app('D', { stage: 'decision' }),
        app('G', { stage: 'group_showcase' }),
        app('A', { stage: 'application' }),
        app('C', { stage: 'coffee_chat' }),
      ]
      assert.deepEqual(names(sortRoster(apps, asc('round'), noScores)), ['A', 'C', 'G', 'D'])
      assert.deepEqual(names(sortRoster(apps, desc('round'), noScores)), ['D', 'G', 'C', 'A'])
    })

    it('breaks ties alphabetically, ascending in both directions', () => {
      const apps = [
        app('Zoe', { stage: 'coffee_chat' }),
        app('Adam', { stage: 'coffee_chat' }),
        app('Mia', { stage: 'coffee_chat' }),
      ]
      assert.deepEqual(names(sortRoster(apps, asc('round'), noScores)), ['Adam', 'Mia', 'Zoe'])
      assert.deepEqual(names(sortRoster(apps, desc('round'), noScores)), ['Adam', 'Mia', 'Zoe'])
    })
  })

  describe('score', () => {
    const scores: Record<string, number | null> = { Low: 1.2, High: 4.8, Mid: 3.0, Unscored: null }
    const scoreOf: ScoreOf = (a) => scores[a.full_name] ?? null
    const apps = [app('Low'), app('Unscored'), app('High'), app('Mid')]

    it('sorts by value ascending', () => {
      assert.deepEqual(names(sortRoster(apps, asc('score'), scoreOf)), [
        'Low',
        'Mid',
        'High',
        'Unscored',
      ])
    })

    it('keeps unscored candidates last when descending too', () => {
      // The point of the rule: "worst first" must surface the genuinely low
      // scores, not everyone nobody has reviewed yet.
      assert.deepEqual(names(sortRoster(apps, desc('score'), scoreOf)), [
        'High',
        'Mid',
        'Low',
        'Unscored',
      ])
    })

    it('orders several unscored candidates alphabetically rather than arbitrarily', () => {
      const none: ScoreOf = () => null
      const tied = [app('Zoe'), app('Adam'), app('Mia')]
      assert.deepEqual(names(sortRoster(tied, asc('score'), none)), ['Adam', 'Mia', 'Zoe'])
      assert.deepEqual(names(sortRoster(tied, desc('score'), none)), ['Adam', 'Mia', 'Zoe'])
    })
  })

  it('sorts by year or by major, names breaking ties', () => {
    const apps = [
      app('Zoe', { grad_year: 2027, major: 'Art' }),
      app('Adam', { grad_year: 2029, major: 'Art' }),
      app('Mia', { grad_year: 2027, major: 'Zoology' }),
    ]
    assert.deepEqual(names(sortRoster(apps, asc('year'), noScores)), ['Mia', 'Zoe', 'Adam'])
    assert.deepEqual(names(sortRoster(apps, desc('major'), noScores)), ['Mia', 'Adam', 'Zoe'])
  })

  it('sorts by the adjusted score on its own', () => {
    const scoreOf: ScoreOf = (a, key) => ({ A: { score: 4, adjusted: 2 }, B: { score: 3, adjusted: 5 } })[a.full_name]![key]
    const apps = [app('A'), app('B')]
    assert.deepEqual(names(sortRoster(apps, desc('score'), scoreOf)), ['A', 'B'])
    assert.deepEqual(names(sortRoster(apps, desc('adjusted'), scoreOf)), ['B', 'A'])
  })

  describe('applicant', () => {
    it('sorts by name and reverses cleanly', () => {
      const apps = [app('Mia'), app('Adam'), app('Zoe')]
      assert.deepEqual(names(sortRoster(apps, asc('applicant'), noScores)), ['Adam', 'Mia', 'Zoe'])
      assert.deepEqual(names(sortRoster(apps, desc('applicant'), noScores)), ['Zoe', 'Mia', 'Adam'])
    })
  })

  it('does not mutate the array it is given', () => {
    const apps = [app('Zoe'), app('Adam')]
    const before = names(apps)
    sortRoster(apps, asc('applicant'), noScores)
    assert.deepEqual(names(apps), before)
  })

  it('is a total order — comparing a row with itself is zero', () => {
    const a = app('Adam')
    // Once with no score (the both-null path) and once with one, so the score
    // key exercises the numeric comparison and not just the null shortcut.
    for (const scoreOf of [noScores, (() => 3.5) as ScoreOf]) {
      for (const key of ['applicant', 'major', 'year', 'round', 'score', 'adjusted'] as const) {
        assert.equal(compareRoster(a, a, asc(key), scoreOf), 0, key)
        assert.equal(compareRoster(a, a, desc(key), scoreOf), 0, key)
      }
    }
  })

  describe('hasReached', () => {
    it('includes those at or past the stage, whatever their outcome, but not withdrawn', () => {
      assert.equal(hasReached(app('A'), 'coffee_chat'), false)
      assert.equal(hasReached(app('B', { stage: 'coffee_chat', status: 'rejected' }), 'coffee_chat'), true)
      assert.equal(hasReached(app('C', { stage: 'decision', status: 'accepted' }), 'coffee_chat'), true)
      assert.equal(hasReached(app('D', { stage: 'decision', status: 'withdrawn' }), 'coffee_chat'), false)
    })
  })
})
