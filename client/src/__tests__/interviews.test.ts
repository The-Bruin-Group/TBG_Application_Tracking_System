import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { byInterviewDay, fromCampusTime, interviewDay, interviewStarts, interviewTimeRange } from '../lib/interviews'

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
