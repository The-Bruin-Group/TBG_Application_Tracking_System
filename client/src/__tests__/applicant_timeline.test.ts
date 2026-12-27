import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildTimeline } from '../api/applications'

// The progress timeline is built from the application and its cycle, which the
// page already has, instead of two more reads.

describe('buildTimeline', () => {
  it('marks earlier rounds complete, the current one current, the rest upcoming', () => {
    const events = buildTimeline({ stage: 'coffee_chat', status: 'in_progress', submitted_at: '2026-09-02T00:00:00Z' })
    const states = Object.fromEntries(events.map((e) => [e.stage, e.state]))
    assert.equal(states.application, 'complete')
    assert.equal(states.coffee_chat, 'current')
    assert.equal(states.decision, 'upcoming')
    assert.equal(events[0].occurred_at, '2026-09-02T00:00:00Z')
  })

  it('shows showcase and final round as one step', () => {
    for (const stage of ['group_showcase', 'final_round'] as const) {
      const events = buildTimeline({ stage, status: 'in_progress', submitted_at: null })
      assert.deepEqual(events.map((e) => `${e.stage} ${e.state}`), [
        'application complete', 'coffee_chat complete', 'group_showcase current', 'decision upcoming',
      ])
    }
  })

  it('names the release date once the decision round is current', () => {
    const withDate = buildTimeline({ stage: 'decision', status: 'in_progress', submitted_at: null }, '2026-11-15T20:00:00Z')
    assert.match(withDate.at(-1)!.detail!, /^Decisions release /)
    const without = buildTimeline({ stage: 'decision', status: 'in_progress', submitted_at: null }, null)
    assert.equal(without.at(-1)!.detail, 'Decisions release soon')
  })

  it('promises no release date to someone who has their decision', () => {
    for (const status of ['accepted', 'rejected', 'withdrawn'] as const) {
      const events = buildTimeline({ stage: 'decision', status, submitted_at: null }, '2026-11-15T20:00:00Z')
      assert.equal(events.at(-1)!.detail, null)
    }
  })
})
