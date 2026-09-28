import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { validateAvatarFile } from '../lib/avatars'

/**
 * The bucket enforces its own mime/size limits and the storage policies pin the
 * path, but a rejection there surfaces as an opaque storage error. These checks
 * are what turn a bad file into a sentence someone can act on.
 */
function fakeFile(name: string, type: string, size: number): File {
  // node's File cannot cheaply hold megabytes, so size is overridden directly.
  const f = new File(['x'], name, { type })
  Object.defineProperty(f, 'size', { value: size })
  return f
}

const MB = 1024 * 1024

describe('validateAvatarFile', () => {
  it('accepts the formats the bucket allows', () => {
    for (const [name, type] of [
      ['me.jpg', 'image/jpeg'],
      ['me.jpeg', 'image/jpeg'],
      ['me.png', 'image/png'],
      ['me.webp', 'image/webp'],
    ]) {
      assert.equal(validateAvatarFile(fakeFile(name, type, 2 * MB)), null, name)
    }
  })

  it('rejects a PDF, which the documents bucket would have taken', () => {
    const msg = validateAvatarFile(fakeFile('resume.pdf', 'application/pdf', 1 * MB))
    assert.match(msg ?? '', /JPG, PNG, or WEBP/)
  })

  it('passes the HEIC warning through from the shared validator', () => {
    const msg = validateAvatarFile(fakeFile('IMG_1.HEIC', '', 1 * MB))
    assert.match(msg ?? '', /HEIC/)
  })

  it('rejects SVG, which can carry script', () => {
    assert.notEqual(validateAvatarFile(fakeFile('x.svg', 'image/svg+xml', 1024)), null)
  })

  it('rejects anything over the 5MB bucket limit', () => {
    const msg = validateAvatarFile(fakeFile('huge.png', 'image/png', 6 * MB))
    assert.match(msg ?? '', /6\.0MB.*limit is 5MB/)
  })

  it('accepts a file sitting exactly on the limit', () => {
    assert.equal(validateAvatarFile(fakeFile('edge.png', 'image/png', 5 * MB)), null)
  })

  it('falls back to the extension when the browser reports no mime type', () => {
    assert.equal(validateAvatarFile(fakeFile('me.png', '', 1 * MB)), null)
    assert.notEqual(validateAvatarFile(fakeFile('me.exe', '', 1 * MB)), null)
  })
})
