import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readPersistedToggle } from '../components/usePersistedToggle'
import { ROSTER_HEADSHOTS_KEY } from '../lib/headshots'

/**
 * usePersistedToggle is a hook, and these tests run under `tsx --test` with no
 * DOM — so they exercise readPersistedToggle, the half that touches storage.
 * What matters for the roster is that a browser which cannot store anything
 * still lands on the default (photos off) instead of throwing on first render.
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
    assert.equal(readPersistedToggle(ROSTER_HEADSHOTS_KEY, () => false), false)
    assert.equal(readPersistedToggle(ROSTER_HEADSHOTS_KEY, () => true), true)
  })

  it('honours a stored value over the default', () => {
    install({ getItem: () => 'true' })
    assert.equal(readPersistedToggle(ROSTER_HEADSHOTS_KEY, () => false), true)
    install({ getItem: () => 'false' })
    assert.equal(readPersistedToggle(ROSTER_HEADSHOTS_KEY, () => true), false)
  })

  it('falls back to the default when storage throws', () => {
    install({
      getItem: () => {
        throw new Error('The operation is insecure.')
      },
    })
    // Private mode, or a browser with site data blocked. Photos stay off
    // rather than the roster failing to render at all.
    assert.equal(readPersistedToggle(ROSTER_HEADSHOTS_KEY, () => false), false)
  })

  it('treats any value other than "true" as off', () => {
    install({ getItem: () => 'yes' })
    assert.equal(readPersistedToggle(ROSTER_HEADSHOTS_KEY, () => true), false)
  })
})
