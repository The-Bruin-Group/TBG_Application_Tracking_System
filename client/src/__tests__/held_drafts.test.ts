import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  failedDrafts,
  hasHeldDrafts,
  heldDraft,
  holdDraft,
  markHeldFailed,
  releaseDraft,
  subscribeHeldDrafts,
} from '../lib/heldDrafts'
import { failedLoads } from '../lib/failedLoads'

const owner = (appId: string, reviewerId = 'me') => ({ reviewerId, stage: 'final_round', appId })
const values = (text: string) => ({ scores: { overall: 4 }, notes: { notes: text } })

describe('review edits held after their editor closes', () => {
  it('gives an edit back to its own reviewer only, until it is saved', () => {
    const mine = values('kept')
    holdDraft(owner('a'), 'Ann', mine)
    assert.equal(heldDraft(owner('a')), mine)
    assert.equal(heldDraft(owner('a', 'them')), undefined)
    releaseDraft(owner('a'), mine)
    assert.equal(heldDraft(owner('a')), undefined)
    assert.equal(hasHeldDrafts(), false)
  })

  it('a slow save of older text neither releases nor fails newer text', () => {
    const older = values('older')
    const newer = values('newer')
    holdDraft(owner('b'), 'Bo', older)
    holdDraft(owner('b'), 'Bo', newer)
    releaseDraft(owner('b'), older)
    markHeldFailed(owner('b'), older)
    assert.equal(heldDraft(owner('b')), newer)
    assert.deepEqual(failedDrafts(), [])
    releaseDraft(owner('b'), newer)
  })

  it('lists only failed saves, and tells the screen when that changes', () => {
    let calls = 0
    const stop = subscribeHeldDrafts(() => { calls += 1 })
    const text = values('x')
    holdDraft(owner('c'), 'Cy', text)
    assert.deepEqual(failedDrafts(), [])
    markHeldFailed(owner('c'), text)
    assert.deepEqual(failedDrafts().map((d) => d.name), ['Cy'])
    releaseDraft(owner('c'), text)
    assert.deepEqual(failedDrafts(), [])
    assert.equal(calls, 3)
    stop()
  })
})

describe('failedLoads', () => {
  const load = (isError: boolean, data: unknown) => ({ isError, data, refetch: () => undefined })

  it('counts a failure with no data, not a failed refresh or an empty answer', () => {
    const lost = load(true, undefined)
    assert.deepEqual(failedLoads([lost, load(true, []), load(false, []), load(false, undefined)]), [lost])
  })
})
