import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { numericOrNull, pick } from '../data/shape'
import { ApplicationUpdateSchema, ApplicationSubmissionSchema } from '../types'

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

describe('ApplicationUpdateSchema.gpa', () => {
  it('accepts null, to clear a GPA to "not reported"', () => {
    const parsed = ApplicationUpdateSchema.safeParse({ gpa: null })
    assert.equal(parsed.success, true)
    assert.equal(parsed.success && parsed.data.gpa, null)
  })

  it('accepts a real GPA and still holds it to 0-4.00', () => {
    assert.equal(ApplicationUpdateSchema.safeParse({ gpa: 3.85 }).success, true)
    assert.equal(ApplicationUpdateSchema.safeParse({ gpa: 4.0 }).success, true)
    // 4.01-4.30 was admitted until 20260927000100. A weighted high-school GPA
    // is a second scale in a column that is compared across candidates.
    assert.equal(ApplicationUpdateSchema.safeParse({ gpa: 4.3 }).success, false)
    assert.equal(ApplicationUpdateSchema.safeParse({ gpa: -1 }).success, false)
  })

  it('tells an omitted GPA apart from a null one', () => {
    // pick() drops undefined and keeps null, which is what makes "leave it
    // alone" and "clear it" two different requests rather than one.
    const omitted = ApplicationUpdateSchema.parse({ first_name: 'Ada' })
    assert.equal('gpa' in pick(omitted, ['gpa', 'first_name']), false)

    const cleared = ApplicationUpdateSchema.parse({ gpa: null })
    assert.deepEqual(pick(cleared, ['gpa']), { gpa: null })
  })
})

describe('ApplicationSubmissionSchema.gpa', () => {
  it('still requires a number from an applicant', () => {
    // Only an admin may record "not reported". The applicant-facing form has a
    // GPA field in front of the person who knows the answer, so a null there
    // would be a dropped input, not a fact.
    assert.equal(ApplicationSubmissionSchema.safeParse({ gpa: null }).success, false)
  })
})
