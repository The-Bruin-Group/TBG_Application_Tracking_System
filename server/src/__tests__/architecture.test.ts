import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

/**
 * Import boundaries that keep authorization impossible to skip.
 *
 * The service-role client bypasses every RLS policy, so the only thing standing
 * between a request and any row is the check a data/ function makes before it
 * queries. These rules make "query without checking" a build failure instead of
 * a code-review catch.
 */

const SRC = join(process.cwd(), 'server', 'src')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : sourceFiles(full)
    return name.endsWith('.ts') ? [full] : []
  })
}

const files = sourceFiles(SRC).map((full) => ({
  path: relative(SRC, full).split(sep).join('/'),
  code: readFileSync(full, 'utf8'),
}))

const importsModule = (code: string, target: RegExp) =>
  [...code.matchAll(/from\s+['"]([^'"]+)['"]/g)].some((m) => target.test(m[1]))

describe('architecture', () => {
  it('only data/ may import the service-role client', () => {
    const offenders = files
      .filter((f) => !f.path.startsWith('data/'))
      .filter((f) => importsModule(f.code, /(^|\/)data\/client$/))
      .map((f) => f.path)
    assert.deepEqual(offenders, [], 'import a data/ function instead of data/client')
  })

  it('only data/client.ts creates a Supabase client', () => {
    // Stage 1 retired lib/supabase and its per-user client; the service-role
    // client in data/client.ts is the only way to the database. A second
    // createClient anywhere would be a second, unaudited door.
    const creators = files
      .filter((f) => importsModule(f.code, /^@supabase\/supabase-js$/))
      .map((f) => f.path)
    assert.deepEqual(creators, ['data/client.ts'])
  })

  it('nothing outside data/ sends the service key as a credential', () => {
    // The raw Storage upload in data/documentSync.ts is the one place the key
    // travels without the client; it has to stay behind the same boundary.
    const offenders = files
      .filter((f) => !f.path.startsWith('data/'))
      .filter((f) => /(Bearer|apikey)[^\n]*SUPABASE_SERVICE_ROLE_KEY/.test(f.code))
      .map((f) => f.path)
    assert.deepEqual(offenders, [])
  })

  it('no top-level name is defined in two files', () => {
    // Every route file has its own `router`; anything else defined twice is a
    // copy that can drift (#189).
    const homes = new Map<string, string[]>()
    for (const f of files) {
      for (const m of f.code.matchAll(/^(?:export )?(?:async )?(?:function|const|interface|type|class) (\w+)/gm)) {
        if (m[1] === 'router') continue
        homes.set(m[1], [...(homes.get(m[1]) ?? []), f.path])
      }
    }
    const repeated = [...homes].filter(([, paths]) => paths.length > 1)
    assert.deepEqual(repeated, [], 'give it one home and import it')
  })
})
