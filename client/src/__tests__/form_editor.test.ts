import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { SavedForm, SavedQuestion } from '../api/questions'
import {
  addQuestion, addStep, changeType, formPayload, formProblem, hiddenQuestions, locate, missingFields, openForm,
  patchQuestion, placeBeside, placeField, removeField,
} from '../lib/formEditor'
import { formSteps } from '../lib/formLayout'

const question = (key: string, more: Partial<SavedQuestion> = {}): SavedQuestion => ({
  id: key, cycle_id: 'c', key, position: 0, prompt: `Q ${key}`, help_text: null, is_scored: true, is_required: true,
  blind_visible: true, word_limit: 250, type: 'text', options: [], archived_at: null, answered: false, ...more,
})
const saved = (more: Partial<SavedForm> = {}): SavedForm => ({
  layout: null, field_config: {}, applications: 0, questions: [question('why'), question('fun')], ...more,
})
const fieldsOf = (form: { steps: { fields: string[] }[] }) => form.steps.map((s) => s.fields)

describe('formSteps', () => {
  it('draws the standard three steps when nothing is laid out, without the fields switched off', () => {
    const [profile, written, documents] = formSteps(
      { form_layout: null, field_config: { phone: { enabled: false }, headshot: { enabled: false }, hear_about: { enabled: false } } },
      [{ key: 'why' }, { key: 'hear_about' }],
    )
    assert.equal(profile.fields.includes('phone'), false)
    assert.equal(profile.fields.at(-1), 'q:hear_about')
    assert.deepEqual(written.fields, ['q:why'])
    assert.deepEqual(documents.fields, ['resume', 'name_blocked_resume'])
  })
  it('drops what no longer exists, and never loses a question the layout forgot', () => {
    const layout = { steps: [{ id: 'a', title: 'A', description: '', fields: ['email', 'q:gone', 'ssn'] }] }
    assert.deepEqual(fieldsOf({ steps: formSteps({ form_layout: layout, field_config: {} }, [{ key: 'why' }]) }), [['email', 'q:why']])
    assert.deepEqual(layout.steps[0].fields, ['email', 'q:gone', 'ssn'], 'the saved layout is not touched')
  })
})

describe('editing the form', () => {
  const form = openForm(saved())

  it('opens unchanged: what it would save is what was saved', () => {
    const payload = formPayload(form)
    const again = openForm(saved({ layout: { steps: payload.steps, help: payload.help } }))
    assert.deepEqual(formPayload(again), payload)
    assert.deepEqual(payload.questions.map((q) => q.key), ['why', 'fun'])
  })

  it('moves a field within a step, across steps, and beside another', () => {
    assert.deepEqual(placeField(form, 'q:fun', 'written', 0).steps[1].fields, ['q:fun', 'q:why'])
    assert.deepEqual(placeField(form, 'q:why', 'written', 1).steps[1].fields, ['q:fun', 'q:why'])
    const moved = placeBeside(form, 'gpa', 'q:why', true)
    assert.deepEqual(moved.steps[1].fields, ['q:why', 'gpa', 'q:fun'])
    assert.equal(moved.steps[0].fields.includes('gpa'), false)
    assert.deepEqual(placeBeside(form, 'q:why', 'q:fun', true).steps[1].fields, ['q:fun', 'q:why'])
    assert.equal(placeBeside(form, 'q:why', 'q:why', true), form)
  })

  it('adds a question below another or at the end of a step', () => {
    const [below, ref] = addQuestion(form, { after: 'q:why' })
    assert.deepEqual(locate(below, ref), { step: 1, index: 1 })
    const [end, last] = addQuestion(form, { stepId: 'profile' })
    assert.equal(end.steps[0].fields.at(-1), last)
    assert.match(ref, /^q:[a-z0-9_]{1,60}$/)
  })

  it('leaves a removed question out of the save, and offers it back only if it was answered', () => {
    const without = removeField(form, 'q:why')
    assert.deepEqual(formPayload(without).questions.map((q) => q.key), ['fun'])
    assert.deepEqual(hiddenQuestions(without, new Set()), [])
    assert.deepEqual(hiddenQuestions(without, new Set(['why'])).map((q) => q.key), ['why'])
    assert.deepEqual(missingFields(removeField(form, 'phone'), 0), ['phone'])
    // On a form people have already used, "How did you hear about us?" can come back too.
    const old = removeField(form, 'hear_about')
    assert.deepEqual(missingFields(old, 5), ['hear_about'])
    assert.deepEqual(missingFields(old, 0), [])
    assert.deepEqual(missingFields({ ...old, questions: { hear_about: form.questions.why } }, 5), [])
  })

  it('opens an archived question as hidden, not on the form', () => {
    const f = openForm(saved({ questions: [question('why'), question('old', { archived_at: '2026-12-01', answered: true })] }))
    assert.equal(locate(f, 'q:old'), null)
    assert.deepEqual(hiddenQuestions(f, new Set(['old'])).map((q) => q.key), ['old'])
  })

  it('says what stops a save', () => {
    assert.equal(formProblem(form), null)
    assert.match(formProblem(patchQuestion(form, 'why', { prompt: ' ' }))!, /no text/)
    const choice = changeType(form, 'why', 'dropdown')
    assert.equal(formProblem(choice), null)
    assert.match(formProblem(patchQuestion(choice, 'why', { options: ['A', ''] }))!, /options filled in/)
    assert.match(formProblem(patchQuestion(choice, 'why', { options: ['A', 'A '] }))!, /same option twice/)
    assert.match(formProblem(patchQuestion(form, 'why', { word_limit: '0' }))!, /word limit/)
    const [stepped, id] = addStep(form)
    assert.match(formProblem({ ...stepped, steps: stepped.steps.map((s) => (s.id === id ? { ...s, title: '' } : s)) })!, /no name/)
  })

  it('hides a link or one-line answer from blind review, and saves no limit as none', () => {
    const link = changeType(form, 'why', 'link').questions.why
    assert.equal(link.blind_visible, false)
    const [q] = formPayload(patchQuestion(form, 'why', { word_limit: '' })).questions
    assert.equal(q.word_limit, null)
  })

  it('stores help text only when it differs from the standard wording', () => {
    const resume = 'Standard 1-page PDF resume with full details.'
    assert.deepEqual(formPayload({ ...form, help: { resume, phone: 'Cell' } }).help, { phone: 'Cell' })
    assert.deepEqual(formPayload({ ...form, help: { resume: '' } }).help, { resume: '' })
  })
})
