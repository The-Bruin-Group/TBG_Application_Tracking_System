import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { isVoteOpen, voteRound } from '../lib/deliberationVotes.ts'
import { roundBrief } from '../lib/memberQueue.ts'
import { isMissingChunk } from '../lib/missingChunk.ts'

describe('voteRound', () => {
  it('is the round being deliberated, even for someone already moved on', () => {
    assert.equal(voteRound('coffee_chat', 'coffee_chat'), 'coffee_chat')
    assert.equal(voteRound('group_showcase', 'coffee_chat'), 'coffee_chat')
  })
  it('stays with the earlier round for someone cut there', () => {
    assert.equal(voteRound('application', 'group_showcase'), 'application')
  })
  it('is the showcase through Final Round and Decision', () => {
    for (const stage of ['group_showcase', 'final_round', 'decision'] as const) {
      assert.equal(voteRound(stage, 'decision'), 'group_showcase')
      assert.equal(voteRound(stage, 'group_showcase'), 'group_showcase')
    }
  })
})

describe('isVoteOpen', () => {
  it('is only the round being deliberated, and Decision is still the showcase', () => {
    assert.equal(isVoteOpen('coffee_chat', 'coffee_chat'), true)
    assert.equal(isVoteOpen('application', 'group_showcase'), false)
    assert.equal(isVoteOpen('group_showcase', 'decision'), true)
  })
})

describe('roundBrief', () => {
  it('never says finished before there is any work', () => {
    for (const stats of [null, { assigned: 0, done: 0 }]) {
      assert.equal(roundBrief('application', stats).hint, 'They show up here once an admin hands them out.')
      assert.equal(roundBrief('coffee_chat', stats).cta, 'Pick your group')
      assert.equal(roundBrief('group_showcase', stats).cta, 'Pick your group')
    }
  })
  it('says finished once the work is done', () => {
    const done = { assigned: 4, done: 4 }
    assert.match(roundBrief('application', done).headline, /All 4 comparisons done/)
    assert.match(roundBrief('coffee_chat', done).headline, /Everyone in your groups is scored/)
    assert.match(roundBrief('group_showcase', done).hint, /Interviews are graded separately/)
  })
})

describe('isMissingChunk', () => {
  it('recognises each browser, and nothing else', () => {
    for (const message of [
      'Failed to fetch dynamically imported module: https://x/assets/Team-abc.js',
      'error loading dynamically imported module: https://x/assets/Team-abc.js',
      'Importing a module script failed.',
      'Unable to preload CSS for /assets/Team-abc.css',
      "'text/html' is not a valid JavaScript MIME type.",
    ]) assert.equal(isMissingChunk(new Error(message)), true, message)
    assert.equal(isMissingChunk(new Error('Failed to fetch')), false)
    assert.equal(isMissingChunk(new TypeError('x is undefined')), false)
    assert.equal(isMissingChunk(null), false)
  })
})
