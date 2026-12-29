import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { presentNow, withCheckIn } from '../lib/attendance'
import { cyclesQuery } from '../lib/queries'

const at = '2026-10-01T18:00:00Z'
const row = (id: string) => ({ application_id: id, stage: 'coffee_chat' as const, checked_in_at: at })

describe('check-in', () => {
  it('a tap that fails takes back only itself', () => {
    const saving = new Map([['a', at], ['b', at]])
    // a is saved while b is still going, then b fails.
    const saved = withCheckIn([row('c')], row('a'))
    saving.delete('a')
    assert.deepEqual([...presentNow(saved, saving).keys()].sort(), ['a', 'b', 'c'])
    saving.delete('b')
    assert.deepEqual([...presentNow(saved, saving).keys()].sort(), ['a', 'c'])
  })

  it('a refresh that predates a tap does not undo it', () => {
    assert.equal(presentNow([], new Map([['a', at]])).get('a'), at)
    assert.equal(presentNow([row('a')], new Map([['a', null]])).has('a'), false)
  })

  it('saving twice keeps one record, and undoing removes it', () => {
    const twice = withCheckIn(withCheckIn([], row('a')), row('a'))
    assert.equal(twice.length, 1)
    assert.deepEqual(withCheckIn(twice, { ...row('a'), checked_in_at: null }), [])
  })
})

describe('open tabs', () => {
  it('notice a round or phase change without a reload', () => {
    assert.equal(cyclesQuery('u', 'member').refetchOnWindowFocus, true)
    assert.equal(cyclesQuery('u', 'member').refetchInterval, 60_000)
    assert.equal(cyclesQuery('u', 'admin').refetchInterval, 60_000)
  })

  it('applicants only check when they come back to the tab', () => {
    assert.equal(cyclesQuery('u', 'applicant').refetchOnWindowFocus, true)
    assert.equal(cyclesQuery('u', 'applicant').refetchInterval, 60_000)
    assert.equal(cyclesQuery(undefined, null).refetchInterval, false)
  })
})
