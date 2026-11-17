import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EGG_THRESHOLD, eggSeenKey, shouldShowEarnedEgg } from '../lib/easterEgg.ts'

const base = { completed: EGG_THRESHOLD, alreadySeen: false, isOwnQueue: true }

describe('easterEgg', () => {
  describe('shouldShowEarnedEgg', () => {
    it('fires on the threshold, not before', () => {
      assert.equal(shouldShowEarnedEgg({ ...base, completed: EGG_THRESHOLD - 1 }), false)
      assert.equal(shouldShowEarnedEgg({ ...base, completed: EGG_THRESHOLD }), true)
    })

    it('still fires past the threshold', () => {
      // A reviewer who was already well past 40 when this shipped, or who
      // closed the tab before collecting, should still get it.
      assert.equal(shouldShowEarnedEgg({ ...base, completed: EGG_THRESHOLD + 25 }), true)
    })

    it('never fires twice', () => {
      assert.equal(shouldShowEarnedEgg({ ...base, alreadySeen: true }), false)
      assert.equal(
        shouldShowEarnedEgg({ ...base, completed: EGG_THRESHOLD * 2, alreadySeen: true }),
        false,
        'collecting once is enough, however many more they do',
      )
    })

    it("does not fire on someone else's work", () => {
      // An admin can point this screen at the whole pool. The completed count
      // is then everyone's reviewing added together, which clears 40 on the
      // first load and would hand out a reward nobody on screen earned.
      assert.equal(shouldShowEarnedEgg({ ...base, isOwnQueue: false }), false)
      assert.equal(
        shouldShowEarnedEgg({ completed: 4000, alreadySeen: false, isOwnQueue: false }),
        false,
      )
    })

    it('holds at zero', () => {
      assert.equal(shouldShowEarnedEgg({ ...base, completed: 0 }), false)
    })
  })

  describe('eggSeenKey', () => {
    it('separates reviewers and cycles', () => {
      const a = eggSeenKey('cycle-1', 'user-a')
      assert.notEqual(a, eggSeenKey('cycle-1', 'user-b'), 'two people sharing a laptop')
      assert.notEqual(a, eggSeenKey('cycle-2', 'user-a'), 'the next recruitment cycle')
      assert.equal(a, eggSeenKey('cycle-1', 'user-a'), 'stable for the same pair')
    })

    it('namespaces the key so it cannot collide with other stored flags', () => {
      assert.ok(eggSeenKey('c', 'u').startsWith('tbg:'))
    })
  })
})
