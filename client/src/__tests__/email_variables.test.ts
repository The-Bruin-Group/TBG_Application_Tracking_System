import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as client from '../lib/emailVariables'
import * as server from '../../../server/src/lib/email'

describe('unknownVariables', () => {
  it('finds what would reach an applicant as typed, the same way on both sides', () => {
    const cases: [string, string[]][] = [
      ['<p>Dear {{first_name}}, {{ cycle_name }} {{full_name}}</p>', []],
      ['No variables, one {brace} and @media{a{color:red;}}', []],
      ['{{frist_name}} and {{frist_name}}', ['{{frist_name}}']],
      ['{{First_Name}}', ['{{First_Name}}']],
      ['Dear {{first_name}, welcome', ['{{first_name}, welcome']],
      ['Dear {first_name}}', ['{first_name}}']],
      ['{{<b>first</b>_name}}', ['{{first_name}}']],
      ['{{}}', ['{{}}']],
    ]
    for (const [text, expected] of cases) {
      assert.deepEqual(client.unknownVariables(text), expected, text)
      assert.deepEqual(server.unknownVariables(text), expected, text)
    }
  })

  it('both sides know the same variables', () => {
    assert.deepEqual(client.EMAIL_VARIABLES.map((v) => v.tag), server.EMAIL_VARIABLES.map((name) => `{{${name}}}`))
  })
})
