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
})
