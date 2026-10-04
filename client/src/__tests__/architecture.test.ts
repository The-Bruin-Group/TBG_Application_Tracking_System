import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// Stage 2 put every read and write behind the Worker. These pin that shape so
// a later change can't quietly bring a direct database call back to the browser.

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : sourceFiles(full)
    return /\.(ts|tsx)$/.test(name) ? [full] : []
  })
}

const files = sourceFiles(SRC).map((full) => ({
  path: relative(SRC, full).split(sep).join('/'),
  code: readFileSync(full, 'utf8'),
}))

describe('client architecture', () => {
  it('only lib/supabase.ts creates a Supabase client (type-only imports are fine)', () => {
    const offenders = files
      .filter((f) => f.path !== 'lib/supabase.ts')
      // [^'"]*? stops at the first quote — this import's own module string — so
      // one statement never runs on into the next.
      .filter((f) =>
        [...f.code.matchAll(/import\s+(type\s+)?[^'"]*?from\s+['"]@supabase\/supabase-js['"]/g)].some((m) => !m[1]),
      )
      .map((f) => f.path)
    assert.deepEqual(offenders, [])
  })

  it('lib/supabase.ts exposes auth and signed uploads, not the whole client', () => {
    const lib = files.find((f) => f.path === 'lib/supabase.ts')!.code
    assert.match(lib, /export const supabase = \{ auth: client\.auth \}/)
    assert.doesNotMatch(lib, /export const supabase = createClient/)
  })

  it('no screen talks to the database, a database function or storage directly', () => {
    const offenders = files
      .filter((f) => f.path !== 'lib/supabase.ts')
      .filter((f) => /supabase\s*\.\s*(from|rpc|storage|functions|channel)\b/.test(f.code))
      .map((f) => f.path)
    assert.deepEqual(offenders, [])
  })

  /**
   * A headshot URL is a full-size upload (lib/headshots.ts), so a list of
   * people that passes one per row asks Storage for hundreds of megabytes — the
   * egress failure of 2026-10-03. The list screens must put every headshotUrl
   * behind the preference; the one-photo-at-a-time screens (the drawer, the
   * lightbox, the deliberation panel, the in-person grading sheets) may pass it
   * outright, so they are not in scope here.
   *
   * Matching on the prop expression rather than on a call graph keeps this
   * honest about what it checks: a gate named something else fails it, which is
   * the right way round for a guard that exists to be noticed.
   */
  it('the roster and rankings tables gate every headshot behind the photo preference', () => {
    const listScreens = ['pages/Applicants.tsx', 'components/rankings/RankingsTable.tsx']
    const ungated: string[] = []

    for (const path of listScreens) {
      const file = files.find((f) => f.path === path)
      assert.ok(file, `${path} not found — update this test if it moved`)
      for (const [expression] of file.code.matchAll(/headshotUrl=\{([^}]*)\}/g)) {
        if (!/show(Photos|Headshots)\s*\?/.test(expression)) ungated.push(`${path}: ${expression}`)
      }
    }

    assert.deepEqual(ungated, [])
  })

  it('the photo preference is one key, so the screens cannot disagree', () => {
    const keys = files
      .filter((f) => f.path !== 'lib/headshots.ts')
      .filter((f) => f.code.includes('tbg_roster_show_headshots'))
      .map((f) => f.path)
    // Everyone reads the exported constant; nobody re-types the string.
    assert.deepEqual(keys, [])
  })
})
