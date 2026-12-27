import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { yesPercent } from '../lib/deliberationVotes.ts'

describe('deliberation votes (#198)', () => {
  it('shows Yes as a share of all votes, and N/A when nobody has voted', () => {
    assert.equal(yesPercent({ yes: 2, no: 1 }), '67%')
    assert.equal(yesPercent({ yes: 0, no: 3 }), '0%')
    assert.equal(yesPercent({ yes: 3, no: 0 }), '100%')
    assert.equal(yesPercent({ yes: 0, no: 0 }), 'N/A')
  })
})
