import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { planGroups } from '../lib/groupPlan'

const people = (fresh: number, soph: number) => [
  ...Array.from({ length: fresh }, () => ({ pool: 'freshman' as const })),
  ...Array.from({ length: soph }, () => ({ pool: 'sophomore_plus' as const })),
]
/** [freshman groups, sophomore+ groups] */
const split = (fresh: number, soph: number, wanted: number | null) => {
  const of = (pool: string) => planGroups(people(fresh, soph), wanted)?.pools.find((p) => p.pool === pool)?.groups ?? 0
  return [of('freshman'), of('sophomore_plus')]
}

describe('planGroups — mirrors generate_pnm_groups', () => {
  it('shares the count between the pools by headcount', () => {
    assert.deepEqual(split(12, 11, 6), [3, 3])
    assert.deepEqual(split(30, 10, 8), [6, 2])
  })

  it('gives a small pool a group of its own', () => {
    assert.deepEqual(split(40, 1, 5), [4, 1])
  })

  it('starts at about five to a group', () => {
    assert.deepEqual(split(12, 11, null), [2, 2])
    assert.deepEqual(split(13, 2, null), [3, 1])
  })

  it('keeps every group between 2 and 12 people, bringing the count into range', () => {
    const plan = planGroups(people(25, 10), 1)!
    assert.deepEqual([plan.min, plan.max, plan.groups], [4, 17, 4])
    assert.equal(planGroups(people(25, 10), 99)!.groups, 17)
  })

  it('reports the sizes each pool would get', () => {
    assert.deepEqual(planGroups(people(12, 11), 5)!.pools, [
      { pool: 'freshman', groups: 3, smallest: 4, largest: 4 },
      { pool: 'sophomore_plus', groups: 2, smallest: 5, largest: 6 },
    ])
  })

  it('leaves out a pool with nobody in it, and is null with nobody at all', () => {
    assert.deepEqual(planGroups(people(0, 10), 2)!.pools.map((p) => p.pool), ['sophomore_plus'])
    assert.equal(planGroups([], 3), null)
  })
})
