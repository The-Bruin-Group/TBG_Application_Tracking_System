import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { gradYearRange, isPhoneNumber } from '../lib/applicationForm'
import { UCLA_MAJORS } from '../lib/uclaData'

/** The people in qa/season, who every test season is built from. */
const season = new URL('../../../qa/season/', import.meta.url)
const read = (file: string) => JSON.parse(readFileSync(new URL(file, season), 'utf8'))
const people: Record<string, string>[] = read('applicants.json')

describe('the test season', () => {
  it('has the club’s real mix, with juniors and seniors in it', () => {
    const count = (c: string) => people.filter((p) => p.class === c).length
    assert.deepEqual(
      ['freshman', 'sophomore', 'transfer', 'junior', 'senior'].map(count), [16, 16, 5, 2, 1],
    )
  })

  it('belongs to nobody real: reserved email domain and phone numbers', () => {
    for (const p of people) {
      assert.match(p.email, /^[a-z0-9.]+@example\.test$/)
      assert.match(p.phone.replace(/\D/g, ''), /^31055501\d\d$/)
    }
    assert.equal(new Set(people.map((p) => p.email)).size, people.length)
  })

  it('has every file, and answers the form would accept', () => {
    const essays = read('answers.json')
    const { min, max } = gradYearRange(2026)
    for (const p of people) {
      for (const file of [`resumes/${p.id}.pdf`, `blocked/${p.id}.pdf`, `headshots/${p.id}.jpg`]) {
        assert.ok(existsSync(new URL(file, season)), `${file} is missing: run qa/season/build.sh`)
      }
      for (const key of ['why_tbg', 'why_consulting']) {
        const words = essays[p.id][key].split(/\s+/).length
        assert.ok(words > 0 && words <= 150, `${p.id} ${key}: ${words} words`)
      }
      assert.ok(UCLA_MAJORS.includes(p.major), p.major)
      assert.ok(isPhoneNumber(p.phone))
      assert.ok(Number(p.grad_year) >= min && Number(p.grad_year) <= max)
    }
  })
})
