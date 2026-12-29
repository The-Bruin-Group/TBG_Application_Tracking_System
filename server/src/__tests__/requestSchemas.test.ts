import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import * as types from '../types'

describe('request schemas', () => {
  it('refuse a body they cannot use instead of throwing, which would be a 500', () => {
    const schemas = Object.entries<unknown>(types).flatMap(([name, s]) => (s instanceof z.ZodType ? [{ name, schema: s }] : []))
    assert.ok(schemas.length > 40)
    // Enough to pass every field check, so the transforms run too.
    const filled = {
      stage: 'coffee_chat', status: 'rejected', round: 'coffee_chat', target_stage: 'coffee_chat',
      winner: null, seen: {}, scores: {}, note: '',
    }
    for (const { name, schema } of schemas) {
      for (const body of [{}, filled]) assert.doesNotThrow(() => schema.safeParse(body), name)
    }
  })

  it('name every field that is missing', () => {
    const result = types.PairwiseReassignReviewerSchema.safeParse({})
    assert.deepEqual(result.error?.issues.map((i) => i.path[0]), ['cycleId', 'fromReviewerId', 'targetReviewerIds'])
    const partly = types.AttendanceCheckInSchema.safeParse({ cycle_id: crypto.randomUUID(), stage: 'coffee_chat' })
    assert.deepEqual(partly.error?.issues.map((i) => i.path[0]), ['applicationId'])
    assert.equal(types.ClaimGroupSchema.safeParse({ group_id: crypto.randomUUID() }).success, true)
  })
})
