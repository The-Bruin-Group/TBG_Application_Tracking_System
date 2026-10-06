import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { numericOrNull } from '../data/shape'

// `applications.gpa` is nullable as of 20260927000000: null means the applicant
// reported no GPA. These pin the two ways that distinction gets destroyed --
// coercing the null to a number on read, and failing to tell "clear it" apart
// from "leave it alone" on write.

describe('numericOrNull', () => {
  it('keeps a missing GPA missing rather than turning it into 0.00', () => {
    // The whole point. Number(null) is 0, and 0.00 is a real, valid, terrible
    // GPA -- it passes the column's own check constraint, so nothing downstream
    // would ever flag it.
    assert.equal(Number(null), 0)
    assert.equal(numericOrNull(null), null)
    assert.equal(numericOrNull(undefined), null)
  })

  it('still coerces the numeric string PostgREST actually sends', () => {
    assert.equal(numericOrNull('3.85'), 3.85)
    assert.equal(numericOrNull('4.00'), 4)
    assert.equal(numericOrNull(3.7), 3.7)
  })

  it('does not confuse a reported 0.00 with an absent one', () => {
    // A reported 0.00 is a real answer and must survive as a number, or the
    // null-safety would quietly erase the one GPA nobody would think to check.
    assert.equal(numericOrNull('0.00'), 0)
    assert.equal(numericOrNull(0), 0)
    assert.notEqual(numericOrNull('0.00'), null)
  })
})
