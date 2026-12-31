import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readPersistedToggle } from '../components/usePersistedToggle'

const KEY = 'tbg_test_toggle'

/**
 * usePersistedToggle is a hook, and these tests run under `tsx --test` with no
 * DOM — so they exercise readPersistedToggle, the half that touches storage.
 * What matters is that a browser which cannot store anything still lands on
 * the default instead of throwing on first render.
 */

const original = Reflect.getOwnPropertyDescriptor(globalThis, 'localStorage')

function install(store: Partial<Storage>) {
  Object.defineProperty(globalThis, 'localStorage', { value: store, configurable: true })
}

afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'localStorage', original)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

describe('persisted toggle', () => {
  it('uses the default when nothing is stored', () => {
    install({ getItem: () => null })
    assert.equal(readPersistedToggle(KEY, () => false), false)
    assert.equal(readPersistedToggle(KEY, () => true), true)
  })

  it('honours a stored value over the default', () => {
    install({ getItem: () => 'true' })
    assert.equal(readPersistedToggle(KEY, () => false), true)
    install({ getItem: () => 'false' })
    assert.equal(readPersistedToggle(KEY, () => true), false)
  })

  it('falls back to the default when storage throws', () => {
    install({
      getItem: () => {
        throw new Error('The operation is insecure.')
      },
    })
    // Private mode, or a browser with site data blocked. The default,
    // rather than the screen failing to render at all.
    assert.equal(readPersistedToggle(KEY, () => false), false)
  })

  it('treats any value other than "true" as off', () => {
    install({ getItem: () => 'yes' })
    assert.equal(readPersistedToggle(KEY, () => true), false)
  })
})
