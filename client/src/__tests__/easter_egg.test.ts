import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EGG_THRESHOLD, earnedEgg, eggSeenKey, finishEggSeenKey } from '../lib/easterEgg.ts'

const base = { completed: EGG_THRESHOLD, total: 80, isOwnQueue: true }

describe('easterEgg', () => {
  describe('earnedEgg', () => {
    it('gives the halfway egg on the threshold, not before', () => {
      assert.equal(earnedEgg({ ...base, completed: 0 }), null)
      assert.equal(earnedEgg({ ...base, completed: EGG_THRESHOLD - 1 }), null)
      assert.equal(earnedEgg(base), 'halfway')
    })

    it('still gives it past the threshold', () => {
      // Someone who closed the tab before collecting should still get it.
      assert.equal(earnedEgg({ ...base, completed: 79 }), 'halfway')
    })

    it('gives the finishing egg on the last comparison, not before', () => {
      assert.equal(earnedEgg({ ...base, completed: 80 }), 'finished')
    })

    it('gives a short queue the finishing egg only', () => {
      assert.equal(earnedEgg({ ...base, completed: 11, total: 12 }), null)
      assert.equal(earnedEgg({ ...base, completed: 12, total: 12 }), 'finished')
      assert.equal(earnedEgg({ ...base, total: EGG_THRESHOLD }), 'finished')
    })

    it('gives nothing for an empty queue', () => {
      assert.equal(earnedEgg({ ...base, completed: 0, total: 0 }), null)
    })

    it("gives nothing for someone else's work", () => {
      // An admin can point this screen at the whole pool. The completed count
      // is then everyone's reviewing added together.
      assert.equal(earnedEgg({ ...base, isOwnQueue: false }), null)
      assert.equal(earnedEgg({ completed: 4000, total: 4000, isOwnQueue: false }), null)
    })
  })

  describe('eggSeenKey', () => {
    it('separates reviewers and cycles', () => {
      const a = eggSeenKey('cycle-1', 'user-a')
      assert.notEqual(a, eggSeenKey('cycle-1', 'user-b'), 'two people sharing a laptop')
      assert.notEqual(a, eggSeenKey('cycle-2', 'user-a'), 'the next recruitment cycle')
      assert.equal(a, eggSeenKey('cycle-1', 'user-a'), 'stable for the same pair')
    })

    it('remembers the two eggs separately', () => {
      assert.notEqual(eggSeenKey('c', 'u'), finishEggSeenKey('c', 'u'))
    })

    it('namespaces the key so it cannot collide with other stored flags', () => {
      assert.ok(eggSeenKey('c', 'u').startsWith('tbg:'))
    })
  })
})
