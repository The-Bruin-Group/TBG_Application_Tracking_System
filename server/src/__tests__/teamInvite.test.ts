import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { TeamInviteSchema } from '../types'

/**
 * The invite used to collect one free-text name and split it at signup, which
 * mangled anyone without exactly one space in their name. These cases are the
 * regression guard: a mononym must never grow a surname.
 */
describe('TeamInviteSchema name handling', () => {
  const base = { email: 'Person@BruinGroup.org', role: 'member' as const }

  function parse(extra: Record<string, unknown>) {
    return TeamInviteSchema.parse({ ...base, ...extra })
  }

  it('keeps an explicit first and last name exactly as given', () => {
    const out = parse({ firstName: 'Jane', lastName: 'Smith' })
    assert.equal(out.first_name, 'Jane')
    assert.equal(out.last_name, 'Smith')
    assert.equal(out.full_name, 'Jane Smith')
  })

  it('accepts a first name with no surname', () => {
    const out = parse({ firstName: 'Cher', lastName: '' })
    assert.equal(out.first_name, 'Cher')
    assert.equal(out.last_name, '')
    assert.equal(out.full_name, 'Cher')
  })

  it('does not duplicate a single-word legacy name into the surname', () => {
    // The original bug: substr(name, strpos(name, ' ') + 1) returned the whole
    // string when there was no space, storing "Cher Cher".
    const out = parse({ fullName: 'Cher' })
    assert.equal(out.first_name, 'Cher')
    assert.equal(out.last_name, '')
  })

  it('treats everything after the first space as the surname', () => {
    const out = parse({ fullName: 'Mary Anne Wong' })
    assert.equal(out.first_name, 'Mary')
    assert.equal(out.last_name, 'Anne Wong')
  })

  it('collapses stray whitespace instead of producing an empty first name', () => {
    const out = parse({ fullName: '  Jose  Ruiz ' })
    assert.equal(out.first_name, 'Jose')
    assert.equal(out.last_name, 'Ruiz')
  })

  it('leaves both names empty when the invite carries no name', () => {
    const out = parse({})
    assert.equal(out.first_name, '')
    assert.equal(out.last_name, '')
    assert.equal(out.full_name, null)
  })

  it('prefers the explicit fields over a legacy full name', () => {
    const out = parse({ firstName: 'Ada', lastName: 'Lovelace', fullName: 'Wrong Person' })
    assert.equal(out.first_name, 'Ada')
    assert.equal(out.last_name, 'Lovelace')
  })

  it('normalises the email regardless of the name path taken', () => {
    assert.equal(parse({ firstName: 'Ada' }).email, 'person@bruingroup.org')
  })

  it('trims surrounding whitespace on the explicit fields', () => {
    const out = parse({ firstName: '  Ada  ', lastName: '  Lovelace ' })
    assert.equal(out.first_name, 'Ada')
    assert.equal(out.last_name, 'Lovelace')
  })
})
