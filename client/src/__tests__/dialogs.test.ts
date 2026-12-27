import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Overlays built by hand kept missing parts of the keyboard contract: Escape,
 * Tab staying inside, focus going back. These are the only ones allowed to be.
 */
const BY_HAND = [
  'components/ui.tsx', // Dialog and Drawer themselves
  'components/HeadshotLightbox.tsx', // sits over a drawer and catches keys first
  'components/EasterEgg.tsx', // the egg that must be clicked: nothing to close
]

describe('dialogs', () => {
  it('are built on Dialog, Modal or Drawer', () => {
    const src = join(import.meta.dirname, '..')
    const found = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.tsx') && /fixed inset-0/.test(readFileSync(join(src, f), 'utf8')))
      .map((f) => f.replaceAll('\\', '/'))
    assert.deepEqual(found.sort(), [...BY_HAND].sort())
  })
})
