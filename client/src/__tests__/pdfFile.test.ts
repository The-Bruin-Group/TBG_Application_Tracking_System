import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { pdfProblem } from '../lib/pdfFile'

const file = (content: string) => new File([content], 'resume.pdf', { type: 'application/pdf' })

describe('pdfProblem', () => {
  it('accepts a PDF, even with a little before its marker', async () => {
    assert.equal(await pdfProblem(file('%PDF-1.7\n...')), null)
    assert.equal(await pdfProblem(file('\ufeff\n%PDF-1.4\n...')), null)
  })
  it('refuses an empty file and a renamed one, whatever its type says', async () => {
    assert.match((await pdfProblem(file('')))!, /empty/)
    assert.match((await pdfProblem(file('plain text renamed to .pdf')))!, /not a PDF/)
  })
})
