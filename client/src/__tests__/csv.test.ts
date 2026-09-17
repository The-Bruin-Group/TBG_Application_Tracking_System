import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { escapeCsvCell, parseCsv, toCsv } from '../lib/csv.ts'

describe('CSV Parser (RFC 4180)', () => {
  it('parses standard comma-separated values', () => {
    const csv = `UID,First Name,Last Name,Email
123456789,Jane,Doe,jane@ucla.edu
987654321,John,Smith,john@ucla.edu`
    const res = parseCsv(csv)
    assert.deepEqual(res.headers, ['UID', 'First Name', 'Last Name', 'Email'])
    assert.equal(res.rows.length, 2)
    assert.deepEqual(res.rows[0], {
      UID: '123456789',
      'First Name': 'Jane',
      'Last Name': 'Doe',
      Email: 'jane@ucla.edu',
    })
    assert.deepEqual(res.rows[1], {
      UID: '987654321',
      'First Name': 'John',
      'Last Name': 'Smith',
      Email: 'john@ucla.edu',
    })
    assert.equal(res.errors.length, 0)
  })

  it('handles tab-delimited values (TSV) automatically', () => {
    const tsv = `UID\tFirst Name\tLast Name\tEmail\n123456789\tJane\tDoe\tjane@ucla.edu`
    const res = parseCsv(tsv)
    assert.deepEqual(res.headers, ['UID', 'First Name', 'Last Name', 'Email'])
    assert.equal(res.rows.length, 1)
    assert.equal(res.rows[0].UID, '123456789')
    assert.equal(res.rows[0]['First Name'], 'Jane')
  })

  it('handles quoted fields with commas and leading/trailing spaces', () => {
    const csv = `Name,Major,Notes\n"Smith, John","Business Economics, Minor Accounting","Interested in tech & consulting"`
    const res = parseCsv(csv)
    assert.deepEqual(res.headers, ['Name', 'Major', 'Notes'])
    assert.equal(res.rows.length, 1)
    assert.equal(res.rows[0].Name, 'Smith, John')
    assert.equal(res.rows[0].Major, 'Business Economics, Minor Accounting')
    assert.equal(res.rows[0].Notes, 'Interested in tech & consulting')
  })

  it('handles escaped quotes ("") correctly', () => {
    const csv = `Question,Answer\nWhy TBG?,"He said, ""I want to lead real consulting projects."""`
    const res = parseCsv(csv)
    assert.equal(res.rows.length, 1)
    assert.equal(res.rows[0].Answer, 'He said, "I want to lead real consulting projects."')
  })

  it('handles multiline cells across newlines within quotes', () => {
    const csv = `UID,Essay\n123456789,"Paragraph one.\n\nParagraph two with more details.\nLine 3."`
    const res = parseCsv(csv)
    assert.equal(res.rows.length, 1)
    assert.equal(res.rows[0].UID, '123456789')
    assert.equal(
      res.rows[0].Essay,
      'Paragraph one.\n\nParagraph two with more details.\nLine 3.'
    )
  })

  it('handles CRLF (Windows) newlines cleanly', () => {
    const csv = "UID,Name\r\n111111111,Alice\r\n222222222,Bob\r\n"
    const res = parseCsv(csv)
    assert.equal(res.rows.length, 2)
    assert.equal(res.rows[0].Name, 'Alice')
    assert.equal(res.rows[1].Name, 'Bob')
  })

  it('strips UTF-8 BOM headers', () => {
    const csv = `\uFEFFUID,Name\n123456789,Jane`
    const res = parseCsv(csv)
    assert.deepEqual(res.headers, ['UID', 'Name'])
    assert.equal(res.rows[0].UID, '123456789')
  })

  it('skips completely empty lines and whitespace lines', () => {
    const csv = `UID,Name\n\n123456789,Jane\n   \n\n987654321,Bob\n\n`
    const res = parseCsv(csv)
    assert.equal(res.rows.length, 2)
  })

  it('flags unclosed quotes in errors array gracefully', () => {
    const csv = `UID,Name\n123456789,"Unclosed Jane`
    const res = parseCsv(csv)
    assert.ok(res.errors.length > 0)
    assert.ok(res.errors[0].includes('Unclosed quote'))
    assert.equal(res.rows.length, 1)
  })

  it('returns empty result for empty or whitespace-only input', () => {
    const res1 = parseCsv('')
    assert.deepEqual(res1.headers, [])
    assert.deepEqual(res1.rows, [])

    const res2 = parseCsv('   \n\n  ')
    assert.deepEqual(res2.headers, [])
    assert.deepEqual(res2.rows, [])
  })
})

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

  it('round-trips through the parser', () => {
    const rows = [
      ['Name', 'Email', 'Class', 'Major'],
      ['Smith, John', 'john@ucla.edu', 'Class of 2027', 'Business Economics'],
      ['Jane "JJ" Doe', 'jane@ucla.edu', 'Class of 2028', 'Economics, Statistics'],
    ]
    const parsed = parseCsv(toCsv(rows))
    assert.deepEqual(parsed.rawRows, rows)
  })
})
