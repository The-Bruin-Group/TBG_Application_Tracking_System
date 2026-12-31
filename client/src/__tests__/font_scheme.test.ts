import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Two typefaces (index.css says which goes where), five sizes, three weights: docs/DESIGN_SYSTEM.md §4. Tailwind
// ignores a class it doesn't know, so an off-scheme size would otherwise fail
// silently, as text at the wrong size.

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')

const OFF_SCHEME = [
  // Any size but text-xs, sm, base, xl and 2xl.
  /(?<![\w-])text-(?:lg|[3-9]xl|\[(?:length:)?[\d.]+(?:px|rem|em)\])(?![\w-])/g,
  /(?<![\w-])font-(?:display|serif|thin|extralight|light|bold|extrabold|black|\[[^\]]+\])(?![\w-])/g,
  // Labels are written in sentence case, not shouted.
  /(?<![\w-])(?:uppercase|tracking-(?:wide|wider|widest))(?=[\s'"`])/g,
]

describe('font scheme', () => {
  it('every screen uses only the sizes, weights and typeface in the scheme', () => {
    const offenders = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((path) => path.endsWith('.tsx'))
      .flatMap((path) => {
        const code = readFileSync(join(SRC, path), 'utf8')
        return OFF_SCHEME.flatMap((rule) => [...code.matchAll(rule)].map((m) => `${path}: ${m[0]}`))
      })
    assert.deepEqual(offenders, [])
  })
})
