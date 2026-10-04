import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { ROSTER_HEADSHOTS_KEY } from '../lib/headshots'

/**
 * usePersistedToggle is a hook, and these tests run under `tsx --test` with no
 * DOM — so they exercise the storage contract it depends on rather than React.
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

/** The read half of the hook, verbatim in behaviour. */
function readToggle(key: string, getDefault: () => boolean): boolean {
  try {
    const saved = localStorage.getItem(key)
    if (saved !== null) return saved === 'true'
  } catch {
    // fall through to the default
  }
  return getDefault()
}

describe('persisted toggle', () => {
  it('uses the default when nothing is stored', () => {
    install({ getItem: () => null })
    assert.equal(readToggle(ROSTER_HEADSHOTS_KEY, () => false), false)
    assert.equal(readToggle(ROSTER_HEADSHOTS_KEY, () => true), true)
  })

  it('honours a stored value over the default', () => {
    install({ getItem: () => 'true' })
    assert.equal(readToggle(ROSTER_HEADSHOTS_KEY, () => false), true)
    install({ getItem: () => 'false' })
    assert.equal(readToggle(ROSTER_HEADSHOTS_KEY, () => true), false)
  })

  it('falls back to the default when storage throws', () => {
    install({
      getItem: () => {
        throw new Error('The operation is insecure.')
      },
    })
    // Private mode, or a browser with site data blocked. Photos stay off
    // rather than the roster failing to render at all.
    assert.equal(readToggle(ROSTER_HEADSHOTS_KEY, () => false), false)
  })

  it('treats any value other than "true" as off', () => {
    install({ getItem: () => 'yes' })
    assert.equal(readToggle(ROSTER_HEADSHOTS_KEY, () => true), false)
  })
})
