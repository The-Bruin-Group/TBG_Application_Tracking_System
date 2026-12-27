import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { escapeCsvCell, toCsv } from '../lib/csv.ts'

describe('CSV Writer', () => {
  it('leaves plain values untouched', () => {
    assert.equal(escapeCsvCell('Jane Doe'), 'Jane Doe')
    assert.equal(escapeCsvCell('jane@ucla.edu'), 'jane@ucla.edu')
    assert.equal(escapeCsvCell('Class of 2028'), 'Class of 2028')
  })

  it('quotes values containing delimiters, quotes, or newlines', () => {
    assert.equal(escapeCsvCell('Economics, Statistics'), '"Economics, Statistics"')
    assert.equal(escapeCsvCell('Jane "JJ" Doe'), '"Jane ""JJ"" Doe"')
    assert.equal(escapeCsvCell('line one\nline two'), '"line one\nline two"')
  })

  it('neutralises values a spreadsheet would run as a formula', () => {
    for (const lead of ['=', '+', '-', '@']) {
      assert.ok(escapeCsvCell(`${lead}HYPERLINK("x")`).includes(`'${lead}`), `leading ${lead}`)
    }
  })

  it('writes a BOM, CRLF row endings and escaped cells', () => {
    const rows = [
      ['Name', 'Major'],
      ['Smith, John', 'Business Economics'],
      ['Jane "JJ" Doe', 'Economics, Statistics'],
    ]
    assert.equal(
      toCsv(rows),
      '\ufeffName,Major\r\n"Smith, John",Business Economics\r\n"Jane ""JJ"" Doe","Economics, Statistics"',
    )
  })
})
