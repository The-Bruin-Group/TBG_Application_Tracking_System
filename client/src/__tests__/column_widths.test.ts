import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NARROWEST, draggedWidth, parseColumnWidths } from '../lib/columnWidths.ts'

describe('dragging a Deliberation column', () => {
  const from = { width: 264, middle: 448 }

  it('follows the pointer, each column towards the middle', () => {
    assert.equal(draggedWidth('list', from, 40), 304)
    assert.equal(draggedWidth('list', from, -40), 224)
    assert.equal(draggedWidth('side', from, -40), 304)
    assert.equal(draggedWidth('side', from, 40), 224)
  })

  it('stops at its narrowest', () => {
    assert.equal(draggedWidth('list', from, -900), NARROWEST.list)
    assert.equal(draggedWidth('side', from, 900), NARROWEST.side)
  })

  it('leaves the middle column its narrowest', () => {
    assert.equal(draggedWidth('list', from, 900), 264 + 448 - NARROWEST.middle)
    assert.equal(draggedWidth('list', { width: 264, middle: 300 }, 50), 264, 'no room to give')
  })
})

describe('saved column widths', () => {
  it('reads back what was saved', () => {
    assert.deepEqual(parseColumnWidths('{"list":300,"side":250}'), { list: 300, side: 250 })
  })

  it('ignores anything that is not a width', () => {
    const none = { list: undefined, side: undefined }
    for (const saved of [null, '', 'null', '[]', '7', '{', '{"list":"wide","side":-4}']) {
      assert.deepEqual({ ...none, ...parseColumnWidths(saved) }, none, String(saved))
    }
  })
})
