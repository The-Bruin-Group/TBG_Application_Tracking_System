import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  answerIsValid,
  applicationWindow,
  fieldEnabled,
  gradYearRange,
  majorOptions,
  selectedOptions,
  splitMajors,
  toggleOption,
} from '../lib/applicationForm'
import { UCLA_MAJORS } from '../lib/uclaData'

describe('applicationWindow', () => {
  const cycle = {
    is_active: true,
    applications_open_at: '2027-01-05T00:00:00Z',
    applications_close_at: '2027-01-15T00:00:00Z',
  }
  it('is upcoming, then open through the deadline, then closed', () => {
    assert.equal(applicationWindow(cycle, new Date('2027-01-04T23:59:59Z')), 'upcoming')
    assert.equal(applicationWindow(cycle, new Date('2027-01-05T00:00:00Z')), 'open')
    assert.equal(applicationWindow(cycle, new Date('2027-01-15T00:00:00Z')), 'open')
    assert.equal(applicationWindow(cycle, new Date('2027-01-15T00:00:01Z')), 'closed')
  })
  it('is none without a live cycle, whatever the dates say', () => {
    assert.equal(applicationWindow(null), 'none')
    assert.equal(applicationWindow({ ...cycle, is_active: false }, new Date('2027-01-10T00:00:00Z')), 'none')
  })
})

describe('fieldEnabled', () => {
  it('is on unless the designer switched it off', () => {
    assert.equal(fieldEnabled(undefined, 'gpa'), true)
    assert.equal(fieldEnabled({}, 'gpa'), true)
    assert.equal(fieldEnabled({ gpa: {} }, 'gpa'), true)
    assert.equal(fieldEnabled({ gpa: { enabled: false } }, 'gpa'), false)
  })
})

describe('splitMajors', () => {
  it('gives back every major, alone and as either half of a double major', () => {
    for (const m of UCLA_MAJORS) {
      assert.deepEqual(splitMajors(m), { primary: m, secondary: '' })
      assert.deepEqual(splitMajors(`${m}, Economics`), { primary: m, secondary: 'Economics' })
      assert.deepEqual(splitMajors(`Economics, ${m}`), { primary: 'Economics', secondary: m })
    }
  })
  it('keeps text it does not know whole, and the select can still show it', () => {
    assert.deepEqual(splitMajors('Underwater, Basketry'), { primary: 'Underwater, Basketry', secondary: '' })
    assert.equal(majorOptions('Underwater, Basketry')[0], 'Underwater, Basketry')
    assert.equal(majorOptions('Economics'), UCLA_MAJORS)
    assert.equal(majorOptions(''), UCLA_MAJORS)
  })
})

describe('gradYearRange', () => {
  it('runs from the cycle year to six years on', () => {
    assert.deepEqual(gradYearRange(2026), { min: 2026, max: 2032 })
  })
})

describe('checkbox answers', () => {
  const options = ['Tech, media', 'Finance', 'Health']
  it('round-trips options that contain commas, in the listed order', () => {
    const answer = toggleOption(toggleOption('', 'Health', options), 'Tech, media', options)
    assert.deepEqual(selectedOptions(answer), ['Tech, media', 'Health'])
    assert.deepEqual(selectedOptions(toggleOption(answer, 'Health', options)), ['Tech, media'])
  })
  it('drops options the admin has since removed', () => {
    assert.equal(toggleOption('Gone', 'Finance', options), 'Finance')
  })
})

describe('answerIsValid', () => {
  const text = { type: 'text' as const, options: [], is_required: true, word_limit: 3 }
  const choice = { type: 'multiple_choice' as const, options: ['A', 'B'], is_required: true, word_limit: null }

  it('holds written answers to the word limit, and required ones to having words', () => {
    assert.equal(answerIsValid(text, 'one two three'), true)
    assert.equal(answerIsValid(text, 'one two three four'), false)
    assert.equal(answerIsValid(text, '   '), false)
    assert.equal(answerIsValid(text, '...'), false)
    assert.equal(answerIsValid({ ...text, is_required: false }, ''), true)
    assert.equal(answerIsValid({ ...text, is_required: false }, 'one two three four'), false)
  })
  it('accepts only options that are still offered', () => {
    assert.equal(answerIsValid(choice, 'A'), true)
    assert.equal(answerIsValid(choice, 'C'), false)
    assert.equal(answerIsValid(choice, ''), false)
    assert.equal(answerIsValid({ ...choice, type: 'checkbox' }, 'A\nB'), true)
    assert.equal(answerIsValid({ ...choice, type: 'checkbox' }, 'A\nC'), false)
  })
})
