import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildTimeline } from '../api/applications'
import type { Stage } from '../types'

// The progress timeline is built from the application and its cycle, which the
// page already has, instead of two more reads.

describe('buildTimeline', () => {
  it('marks earlier rounds complete, the current one current, the rest upcoming', () => {
    const events = buildTimeline({ stage: 'coffee_chat', submitted_at: '2026-09-02T00:00:00Z' })
    const states = Object.fromEntries(events.map((e) => [e.stage, e.state]))
    assert.equal(states.application, 'complete')
    assert.equal(states.coffee_chat, 'current')
    assert.equal(states.decision, 'upcoming')
    assert.equal(events[0].occurred_at, '2026-09-02T00:00:00Z')
  })

  it('names the release date once the decision round is current', () => {
    const withDate = buildTimeline({ stage: 'decision', submitted_at: null }, '2026-11-15T20:00:00Z')
    assert.match(withDate.at(-1)!.detail!, /^Decisions release /)
    const without = buildTimeline({ stage: 'decision', submitted_at: null }, null)
    assert.equal(without.at(-1)!.detail, 'Decisions release soon')
  })

  it('carries no release detail before the decision round', () => {
    const events = buildTimeline({ stage: 'final_round', submitted_at: null }, '2026-11-15T20:00:00Z')
    assert.equal(events.at(-1)!.detail, null)
  })

  it('leaves every round upcoming for a stage outside the funnel, rather than throwing', () => {
    const events = buildTimeline({ stage: 'not_a_stage' as Stage, submitted_at: null })
    assert.equal(events.length, 5)
    assert.ok(events.every((e) => e.state === 'upcoming'))
  })
})
