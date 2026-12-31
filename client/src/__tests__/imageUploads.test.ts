import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { IMAGE_ACCEPT, centreSquare, fitWithin, imageFormatError } from '../lib/imageUploads'

/**
 * The bucket enforces its own mime list, but it does so at the PUT — after the
 * Worker has signed the upload URL — and the rejection arrives as an opaque
 * storage error. These checks are what turn a bad file into a sentence someone
 * can act on, before any bytes move.
 */
function fakeFile(name: string, type = ''): File {
  return new File(['x'], name, { type })
}

describe('imageFormatError', () => {
  it('accepts the three formats both buckets allow', () => {
    for (const [name, type] of [
      ['me.jpg', 'image/jpeg'],
      ['me.jpeg', 'image/jpeg'],
      ['me.png', 'image/png'],
      ['me.webp', 'image/webp'],
    ]) {
      assert.equal(imageFormatError(fakeFile(name, type)), null, name)
    }
  })

  it('names HEIC specifically, and says what to change', () => {
    for (const name of ['IMG_0042.HEIC', 'photo.heic', 'burst.heif']) {
      const msg = imageFormatError(fakeFile(name))
      assert.match(msg ?? '', /HEIC/, name)
      assert.match(msg ?? '', /Most Compatible/, name)
    }
  })

  it('catches HEIC by mime type when the extension was renamed', () => {
    // Renaming a .heic to .jpg does not transcode it; the browser still reports
    // the real type, and the generic message would have been wrong here.
    const msg = imageFormatError(fakeFile('renamed.jpg', 'image/heic'))
    assert.match(msg ?? '', /HEIC/)
  })

  it('falls back to the generic message for other formats', () => {
    for (const [name, type] of [
      ['scan.pdf', 'application/pdf'],
      ['logo.svg', 'image/svg+xml'],
      ['old.bmp', 'image/bmp'],
      ['photo.tiff', 'image/tiff'],
    ]) {
      const msg = imageFormatError(fakeFile(name, type))
      assert.match(msg ?? '', /JPG, PNG, or WEBP/, name)
    }
  })

  it('falls back to the extension when the browser reports no mime type', () => {
    assert.equal(imageFormatError(fakeFile('me.png')), null)
    assert.notEqual(imageFormatError(fakeFile('me.exe')), null)
  })

  it('leaves HEIC out of the accept attribute, so iOS transcodes on selection', () => {
    assert.equal(IMAGE_ACCEPT.includes('heic'), false)
    for (const t of ['image/jpeg', 'image/png', 'image/webp']) {
      assert.ok(IMAGE_ACCEPT.includes(t), t)
    }
  })
})

describe('resizing photos', () => {
  it('caps the longer edge and keeps the shape', () => {
    assert.deepEqual(fitWithin(4032, 3024, 1600), { width: 1600, height: 1200 })
    assert.deepEqual(fitWithin(3024, 4032, 1600), { width: 1200, height: 1600 })
  })

  it('never enlarges, and never rounds an edge away', () => {
    assert.deepEqual(fitWithin(800, 600, 1600), { width: 800, height: 600 })
    assert.deepEqual(fitWithin(5000, 1, 1600), { width: 1600, height: 1 })
  })

  it('crops a thumbnail from the middle, as a round avatar shows it', () => {
    assert.deepEqual(centreSquare(400, 300), { x: 50, y: 0, side: 300 })
    assert.deepEqual(centreSquare(300, 400), { x: 0, y: 50, side: 300 })
  })
})
