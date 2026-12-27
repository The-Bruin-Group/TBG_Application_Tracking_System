import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { sessionAtDoor } from '../api/sessions'
import {
  byInterviewDay,
  fromCampusTime,
  interviewDay,
  interviewStarts,
  interviewTimeRange,
  interviewerNeed,
  interviewsOverlap,
  ownInterviewsFirst,
} from '../lib/interviews'

describe('interview times', () => {
  it('are Los Angeles time on either side of the clock change', () => {
    assert.equal(fromCampusTime('2026-10-15', '14:00'), '2026-10-15T21:00:00.000Z')
    assert.equal(fromCampusTime('2026-12-15', '14:00'), '2026-12-15T22:00:00.000Z')
    assert.equal(fromCampusTime('2026-12-15', '00:00'), '2026-12-15T08:00:00.000Z')
    // Skipped when the clocks go forward.
    assert.equal(fromCampusTime('2027-03-14', '02:30'), null)
    assert.equal(fromCampusTime('', '14:00'), null)
  })

  it('fill the window without running past its end', () => {
    assert.equal(interviewStarts('2026-10-15', '14:00', '16:00', 30).length, 4)
    assert.deepEqual(interviewStarts('2026-10-15', '14:00', '15:15', 30), [
      '2026-10-15T21:00:00.000Z',
      '2026-10-15T21:30:00.000Z',
    ])
    assert.deepEqual(interviewStarts('2026-10-15', '16:00', '14:00', 30), [])
    assert.deepEqual(interviewStarts('2026-10-15', '14:00', '16:00', 0), [])
  })

  it('read the same whatever zone the device is in', () => {
    // 11 PM in Los Angeles is already the next day in UTC.
    assert.equal(interviewDay('2026-10-16T06:00:00.000Z'), 'Thursday, October 15')
    assert.match(interviewTimeRange('2026-10-15T21:00:00.000Z', 30), /^2:00\s–\s2:30\sPM$/u)
    const days = byInterviewDay([
      { starts_at: '2026-10-15T21:00:00.000Z' },
      { starts_at: '2026-10-16T06:00:00.000Z' },
      { starts_at: '2026-10-16T21:00:00.000Z' },
    ])
    assert.deepEqual(days.map(([day, slots]) => [day, slots.length]), [
      ['Thursday, October 15', 2],
      ['Friday, October 16', 1],
    ])
  })
})

describe('sessions', () => {
  it('check-in opens on the session under way, then the next, then stays on the last', () => {
    const at = (id: string, time: string) => ({ id, starts_at: `2027-01-05T${time}:00Z`, minutes: 60 })
    const sessions = [at('a', '18:00'), at('b', '20:00')]
    const door = (time: string) => sessionAtDoor(sessions, Date.parse(`2027-01-05T${time}:00Z`))
    assert.deepEqual(['12:00', '18:59', '19:00', '20:30', '23:00'].map(door), ['a', 'a', 'b', 'b', 'b'])
    assert.equal(sessionAtDoor([], 0), null)
  })
})

describe('interviewers', () => {
  it('says what an interview still needs', () => {
    assert.deepEqual([0, 1, 2, 3, 4].map((n) => interviewerNeed(n, 2, 3).text), ['Needs 2', 'Needs 1', 'Room for 1', 'Full', 'Full'])
    assert.deepEqual([1, 2].map((n) => interviewerNeed(n, 2, 3).short), [true, false])
  })

  it('back to back is not an overlap', () => {
    const at = (time: string) => ({ starts_at: `2026-10-15T${time}:00.000Z`, minutes: 30 })
    assert.equal(interviewsOverlap(at('21:00'), at('21:30')), false)
    assert.equal(interviewsOverlap(at('21:30'), at('21:00')), false)
    assert.equal(interviewsOverlap(at('21:00'), at('21:15')), true)
    assert.equal(interviewsOverlap(at('21:00'), at('21:00')), true)
  })

  it('puts your own interviews first and keeps everyone else in order', () => {
    const rows = ['a', 'b', 'c', 'd'].map((id) => ({ app: { id } }))
    const ids = (own: string[]) => ownInterviewsFirst(rows, own).map((r) => r.app.id).join('')
    assert.equal(ids(['d', 'b']), 'dbac')
    assert.equal(ids(['gone']), 'abcd')
    assert.equal(ids([]), 'abcd')
  })
})
