import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  answerIsValid,
  answersProblem,
  applicationWindow,
  fieldEnabled,
  filesProblem,
  fromApplication,
  gpaQuestion,
  gradYearRange,
  majorOptions,
  profileProblem,
  readDraft,
  selectedOptions,
  splitMajors,
  toggleOption,
} from '../lib/applicationForm'
import type { Application } from '../types'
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

describe('profileProblem', () => {
  const form = {
    first_name: 'Jo', middle_name: '', last_name: 'Bruin', email: 'jo@ucla.edu', phone: '310', standing: 'freshman',
    grad_year: 2030, primary_major: 'Economics', gpa: 3.5,
  }
  const ALL = ['first_name', 'middle_name', 'last_name', 'email', 'phone', 'standing', 'grad_year', 'major', 'gpa']
  const problem = (change: Partial<typeof form>, asked = ALL, saved?: number) =>
    profileProblem({ ...form, ...change }, asked, 2026, saved)?.message ?? null

  it('names the fields to mark, whether empty or wrong', () => {
    const fields = (change: Partial<typeof form>) => profileProblem({ ...form, ...change }, ALL, 2026)?.fields
    assert.deepEqual(fields({ first_name: ' ', primary_major: '' }), ['first_name', 'major'])
    assert.deepEqual(fields({ email: 'nope' }), ['email'])
    assert.deepEqual(fields({ grad_year: 1999 }), ['grad_year'])
    assert.equal(fields({}), undefined)
  })

  it('is null when step 1 is ready, including at the limits', () => {
    assert.equal(problem({}), null)
    assert.equal(problem({ gpa: 4, grad_year: 2032 }), null)
  })
  it('names every empty field, but not one the step does not ask for', () => {
    assert.equal(problem({ phone: ' ', primary_major: '', gpa: 0 }), 'Please fill in: phone number, primary major, GPA.')
    assert.equal(problem({ phone: '', gpa: 0 }, ALL.filter((f) => f !== 'phone' && f !== 'gpa')), null)
  })
  it('explains a value that is not allowed', () => {
    assert.match(problem({ gpa: 4.3 })!, /unweighted GPA.*4\.00/)
    assert.match(problem({ email: 'jo@ucla' })!, /valid email/)
    assert.match(problem({ grad_year: 2001 })!, /between 2026 and 2032/)
    assert.equal(problem({ grad_year: 2001 }, ALL, 2001), null)
    assert.equal(problem({ first_name: 'a'.repeat(100) }), null)
    assert.match(problem({ first_name: 'a'.repeat(101) })!, /first name is too long.*100/)
    assert.match(problem({ middle_name: 'a'.repeat(101) })!, /middle name is too long/)
  })
})

describe('readDraft', () => {
  const raw = (base?: string) => JSON.stringify({ form: { a: 1 }, responses: {}, currentStep: 2, base })
  it('restores a draft made against the same application, or against none', () => {
    assert.equal(readDraft(raw())?.currentStep, 2)
    assert.equal(readDraft(raw('v1'), 'v1')?.currentStep, 2)
  })
  it('ignores one made against an older version, a pre-submission one once submitted, and junk', () => {
    assert.equal(readDraft(raw('v1'), 'v2'), null)
    assert.equal(readDraft(raw(), 'v1'), null)
    assert.equal(readDraft(raw('v1')), null)
    assert.equal(readDraft('{nope'), null)
    assert.equal(readDraft(null), null)
  })
})

describe('gpaQuestion', () => {
  const ask = (season: 'fall' | 'winter', standing: string, gradYear: number) => {
    const { type, label } = gpaQuestion({ season, year: 2026 }, standing, gradYear)
    return [type, label]
  }
  it('asks fall freshmen for high school and fall transfers for community college', () => {
    assert.deepEqual(ask('fall', 'freshman', 2030), ['high_school', 'High school GPA'])
    assert.deepEqual(ask('fall', 'freshman', 2029), ['high_school', 'High school GPA'])
    assert.deepEqual(ask('fall', 'freshman', 2028), ['college', 'Community college GPA'])
  })
  it('asks everyone else for their college GPA', () => {
    assert.deepEqual(ask('fall', 'sophomore', 2028), ['college', 'Cumulative college GPA'])
    assert.deepEqual(ask('winter', 'freshman', 2028), ['college', 'Cumulative college GPA'])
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

describe('answersProblem', () => {
  const q = { id: 'a', prompt: 'Why us?', type: 'text' as const, options: [], is_required: true, word_limit: 3 }
  const long = { ...q, id: 'b', prompt: 'x'.repeat(200) }
  it('names the first question with a problem, and says what it is', () => {
    assert.equal(answersProblem([q, long], { a: 'one two', b: 'fine' }), null)
    assert.equal(answersProblem([q, long], { b: 'fine' }), 'Please answer \u201cWhy us?\u201d')
    assert.equal(
      answersProblem([q], { a: 'one two three four' }),
      'Your answer is 4 words, over the 3-word limit, for \u201cWhy us?\u201d',
    )
    assert.equal(answersProblem([q, long], { a: 'one' }), `Please answer \u201c${'x'.repeat(80)}\u2026\u201d`)
  })
  it('asks again when the chosen option is gone', () => {
    const choice = { ...q, type: 'dropdown' as const, options: ['A'] }
    assert.match(answersProblem([choice], { a: 'B' })!, /options have changed.*Why us/)
  })
})

describe('filesProblem', () => {
  const form = { resume_filename: 'r.pdf', name_blocked_resume_filename: '', headshot_filename: '' }
  it('names the missing files, but not one the step does not ask for', () => {
    const all = ['resume', 'name_blocked_resume', 'headshot']
    assert.deepEqual(filesProblem(form, all), {
      message: 'Please upload: name-blocked resume, headshot photo.',
      fields: ['name_blocked_resume', 'headshot'],
    })
    assert.equal(filesProblem(form, ['resume']), null)
    assert.equal(filesProblem({ ...form, name_blocked_resume_filename: 'b', headshot_filename: 'h' }, all), null)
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
  it('leaves a written answer unlimited when there is no word limit', () => {
    assert.equal(answerIsValid({ ...text, word_limit: null }, 'word '.repeat(900)), true)
  })
  it('checks links, dates and one-line answers', () => {
    const ask = (type: 'link' | 'date' | 'short_text', answer: string) => answerIsValid({ ...text, type }, answer)
    assert.equal(ask('link', 'https://linkedin.com/in/jo'), true)
    assert.equal(ask('link', 'linkedin.com/in/jo'), false)
    assert.equal(ask('link', 'javascript:alert(1)'), false)
    assert.equal(ask('date', '2027-01-15'), true)
    assert.equal(ask('date', 'soon'), false)
    assert.equal(ask('short_text', 'a'.repeat(300)), true)
    assert.equal(ask('short_text', 'a'.repeat(301)), false)
  })
  it('accepts only options that are still offered', () => {
    assert.equal(answerIsValid(choice, 'A'), true)
    assert.equal(answerIsValid(choice, 'C'), false)
    assert.equal(answerIsValid(choice, ''), false)
    assert.equal(answerIsValid({ ...choice, type: 'checkbox' }, 'A\nB'), true)
    assert.equal(answerIsValid({ ...choice, type: 'checkbox' }, 'A\nC'), false)
  })
})

describe('fromApplication', () => {
  const files = ['resume', 'name_blocked_resume', 'headshot']
  const app = (resume_sync_status?: string) =>
    ({
      first_name: 'Jo', majors: 'Economics', responses: [{ prompt_id: 'q1', prompt: 'Why?', answer: 'Because' }],
      resume_filename: 'cv.pdf', resume_url: 'a1/resume.pdf', resume_sync_status,
      name_blocked_resume_filename: 'cv-blocked.pdf', name_blocked_resume_url: 'a1/blocked.pdf',
      headshot_filename: 'me.jpg', headshot_url: 'a1/me.jpg',
    }) as unknown as Application

  it('starts an edit from what was submitted', () => {
    const { form, responses } = fromApplication(app('ready'))
    assert.equal(form.resume_filename, 'cv.pdf')
    assert.equal(form.resume_storage_path, 'a1/resume.pdf')
    assert.equal(responses.q1, 'Because')
    assert.equal(filesProblem(form, files), null)
  })

  it('asks again for a file an old import never copied, instead of calling it ready', () => {
    for (const status of ['pending', 'failed']) {
      const { form } = fromApplication(app(status))
      assert.equal(form.resume_storage_path, '')
      assert.deepEqual(filesProblem(form, files)?.fields, ['resume'], status)
    }
  })
})
