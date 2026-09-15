import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createFormReader, readApplicant, readDocuments, type FormPayload } from '../lib/formSubmission'

const FALL_2026 = { year: 2026, season: 'fall' }
const BASE: FormPayload = { 'Email Address': 'Jo@UCLA.edu', 'UCLA ID': '123456789' }

function applicant(extra: FormPayload, cycle = FALL_2026) {
  const parsed = readApplicant(createFormReader({ ...BASE, ...extra }), cycle)
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.error)
  return parsed.applicant
}

describe('readApplicant', () => {
  it('requires an email and a 9-digit UCLA UID', () => {
    assert.deepEqual(readApplicant(createFormReader({ 'UCLA ID': '123456789' }), FALL_2026), {
      ok: false,
      error: 'Email and UCLA UID are required',
    })
    assert.deepEqual(readApplicant(createFormReader({ ...BASE, 'UCLA ID': '12345' }), FALL_2026), {
      ok: false,
      error: 'Invalid UCLA UID format (must be 9 digits)',
    })
  })

  it('lower-cases the email and falls back for the fields a form may leave out', () => {
    const a = applicant({})
    assert.equal(a.email, 'jo@ucla.edu')
    assert.equal(a.first_name, 'jo')
    assert.equal(a.last_name, 'Applicant')
    assert.equal(a.majors, 'Undeclared')
    assert.equal(a.middle_name, null)
    assert.equal(a.grad_year, 2030)
  })

  it('takes standing from what the applicant said, else from years to graduation', () => {
    assert.equal(applicant({ 'Graduation Year': 'Class of 2030' }).standing, 'freshman')
    assert.equal(applicant({ 'Graduation Year': '2029' }).standing, 'sophomore')
    assert.equal(applicant({ 'Graduation Year': '2028' }).standing, 'junior')
    assert.equal(applicant({ 'Graduation Year': '2027' }).standing, 'senior')
    assert.equal(applicant({ 'Graduation Year': '2030', 'Year in school': '3rd year' }).standing, 'junior')
    assert.equal(applicant({ 'Graduation Year': '2027', Standing: 'Sophomore' }).standing, 'sophomore')
  })

  it('gives a fall freshman a high-school GPA, and everyone else a college one', () => {
    assert.equal(applicant({ 'Graduation Year': '2030' }).gpa_type, 'high_school')
    assert.equal(applicant({ 'Graduation Year': '2029' }).gpa_type, 'college')
    assert.equal(applicant({ 'Graduation Year': '2030' }, { year: 2026, season: 'winter' }).gpa_type, 'college')
  })

  it('reads a GPA out of free text, defaulting a missing one and capping an impossible one', () => {
    assert.equal(applicant({ GPA: 'about 3.87 unweighted' }).gpa, 3.87)
    assert.equal(applicant({ GPA: 3.2 }).gpa, 3.2)
    assert.equal(applicant({}).gpa, 3.5)
    assert.equal(applicant({ GPA: '5.0' }).gpa, 4.0)
  })

  it('never reads a bare Drive file id into a scalar field', () => {
    assert.equal(applicant({ 'file:Phone upload': '1AbCdEf', Phone: '310-555-0100' }).phone, '310-555-0100')
  })
})

describe('FormReader.answer', () => {
  it('matches a cycle question by its key, then by the start of its prompt', () => {
    const form = createFormReader({ why_tbg: '  Because.  ', 'Why consulting, and why now?': 'Impact.' })
    assert.equal(form.answer({ key: 'why_tbg', prompt: 'Why The Bruin Group?' }), 'Because.')
    assert.equal(form.answer({ key: 'q2', prompt: 'Why consulting, and why now?' }), 'Impact.')
    assert.equal(form.answer({ key: 'q3', prompt: 'Anything else?' }), undefined)
  })
})

describe('readDocuments', () => {
  it('keeps the two resumes apart whichever order they arrive in', () => {
    for (const payload of [
      { 'file:Resume': 'plain-id', 'file:Name-blocked resume': 'blind-id' },
      { 'file:Name-blocked resume': 'blind-id', 'file:Resume': 'plain-id' },
    ]) {
      assert.deepEqual(readDocuments(createFormReader(payload)), [
        { kind: 'resume', fileId: 'plain-id' },
        { kind: 'name_blocked_resume', fileId: 'blind-id' },
      ])
    }
  })

  it('keeps a non-Drive link with no file id, and drops an answer that is not a link', () => {
    assert.deepEqual(
      readDocuments(createFormReader({ 'Resume link': 'https://example.com/me.pdf', Headshot: 'see email' })),
      [{ kind: 'resume', fileId: null }],
    )
  })
})
