import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  FLAGS_KEY_PREFIX,
  flagsKey,
  passesFlagFilter,
  readFlags,
  visibleFlagCount,
  writeFlags,
} from '../lib/deliberationFlags.ts'

/**
 * Candidate flags are saved in localStorage, and these tests run under
 * `tsx --test` with no DOM — so storage is stubbed per test, the way
 * persisted_toggle.test.ts does it. What matters for a deliberation meeting is
 * that a browser which cannot store anything still renders the roster: every
 * failure here has to read as "no flags", never as a throw.
 */

const original = Reflect.getOwnPropertyDescriptor(globalThis, 'localStorage')

function install(store: Partial<Storage>) {
  Object.defineProperty(globalThis, 'localStorage', { value: store, configurable: true })
}

/** A storage stub backed by a plain Map, for round-trip tests. */
function memoryStore(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed))
  return {
    store: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    } as Partial<Storage>,
    map,
  }
}

afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'localStorage', original)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

const CYCLE = '7a000000-0000-4000-8000-0000000000c1'
const APP_A = 'aaaaaaaa-0000-4000-8000-000000000001'
const APP_B = 'bbbbbbbb-0000-4000-8000-000000000002'

describe('Deliberation candidate flags', () => {
  describe('Suite 1: Storage key', () => {
    it('scopes a key to one cycle and one round', () => {
      assert.equal(flagsKey(CYCLE, 'application'), `${FLAGS_KEY_PREFIX}:${CYCLE}:application`)
    })

    it('gives each round its own key, so Round 1 flags do not follow candidates forward', () => {
      // The whole point of keying by stage: advancing the cycle starts clean.
      assert.notEqual(flagsKey(CYCLE, 'application'), flagsKey(CYCLE, 'coffee_chat'))
    })

    it('gives each cycle its own key', () => {
      assert.notEqual(flagsKey(CYCLE, 'application'), flagsKey('other-cycle', 'application'))
    })
  })

  describe('Suite 2: Round trip', () => {
    it('reads back what it wrote', () => {
      const { store } = memoryStore()
      install(store)
      const key = flagsKey(CYCLE, 'application')
      writeFlags(key, new Set([APP_A, APP_B]))
      assert.deepEqual([...readFlags(key)].sort(), [APP_A, APP_B].sort())
    })

    it('reads nothing from an untouched key', () => {
      install(memoryStore().store)
      assert.equal(readFlags(flagsKey(CYCLE, 'application')).size, 0)
    })

    it('writes an empty set rather than removing the key, so clearing persists', () => {
      const { store, map } = memoryStore()
      install(store)
      const key = flagsKey(CYCLE, 'application')
      writeFlags(key, new Set([APP_A]))
      writeFlags(key, new Set())
      assert.equal(map.get(key), '[]')
      assert.equal(readFlags(key).size, 0)
    })

    it('keeps one round\'s flags out of another\'s', () => {
      const { store } = memoryStore()
      install(store)
      writeFlags(flagsKey(CYCLE, 'application'), new Set([APP_A]))
      assert.equal(readFlags(flagsKey(CYCLE, 'coffee_chat')).size, 0)
    })
  })

  describe('Suite 3: Hostile and absent storage', () => {
    it('falls back to no flags when the read throws', () => {
      // Private mode, or a browser with site data blocked.
      install({
        getItem: () => {
          throw new Error('The operation is insecure.')
        },
      })
      assert.equal(readFlags(flagsKey(CYCLE, 'application')).size, 0)
    })

    it('does not throw when the write fails', () => {
      install({
        getItem: () => null,
        setItem: () => {
          throw new Error('QuotaExceededError')
        },
      })
      // The flag still works for the visit; it just doesn't outlive it.
      assert.doesNotThrow(() => writeFlags(flagsKey(CYCLE, 'application'), new Set([APP_A])))
    })

    it('treats malformed JSON as no flags', () => {
      install(memoryStore({ [flagsKey(CYCLE, 'application')]: '["aaa' }).store)
      assert.equal(readFlags(flagsKey(CYCLE, 'application')).size, 0)
    })

    it('treats a JSON object as no flags rather than spreading it into nothing', () => {
      // An object parses cleanly, so without the Array check this would read as
      // an empty set either way — but it would do so silently for a payload
      // that is actually the wrong shape.
      install(memoryStore({ [flagsKey(CYCLE, 'application')]: '{"a":1}' }).store)
      assert.equal(readFlags(flagsKey(CYCLE, 'application')).size, 0)
    })

    it('drops non-string and empty entries but keeps the valid ids beside them', () => {
      install(memoryStore({ [flagsKey(CYCLE, 'application')]: `[null,1,"",${JSON.stringify(APP_A)}]` }).store)
      assert.deepEqual([...readFlags(flagsKey(CYCLE, 'application'))], [APP_A])
    })
  })

  describe('Suite 4: Filter predicate', () => {
    it('passes everyone when flagged-only is off', () => {
      assert.equal(passesFlagFilter(new Set(), APP_A, false), true)
    })

    it('keeps a flagged candidate and drops an unflagged one', () => {
      const flags = new Set([APP_A])
      assert.equal(passesFlagFilter(flags, APP_A, true), true)
      assert.equal(passesFlagFilter(flags, APP_B, true), false)
    })

    it('is orthogonal to the decision filter: a flagged candidate who is also advancing survives', () => {
      // The invariant behind keeping this a separate toggle instead of a fourth
      // StatusFilter value. "The flagged people I am about to advance" has to
      // stay expressible — as one filter it would not be.
      const flags = new Set([APP_A])
      const advancing = { id: APP_A, status: 'in_progress', stage: 'coffee_chat' }
      const isAdvancing = advancing.status !== 'rejected' && advancing.stage !== 'application'
      assert.equal(isAdvancing && passesFlagFilter(flags, advancing.id, true), true)
    })
  })

  describe('Suite 5: Visible count', () => {
    const roster = [{ application: { id: APP_A } }, { application: { id: APP_B } }]

    it('counts only flags whose candidate is on the roster', () => {
      const flags = new Set([APP_A, 'cccccccc-0000-4000-8000-000000000003'])
      // The third id is a candidate who left the round. Counting the raw set
      // would advertise "Flagged · 2" against one visible row.
      assert.equal(visibleFlagCount(flags, roster), 1)
    })

    it('counts every flag when all of them are showing', () => {
      assert.equal(visibleFlagCount(new Set([APP_A, APP_B]), roster), 2)
    })

    it('counts nothing with no flags, and nothing against an empty roster', () => {
      assert.equal(visibleFlagCount(new Set(), roster), 0)
      assert.equal(visibleFlagCount(new Set([APP_A]), []), 0)
    })
  })
})
