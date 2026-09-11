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

/**
 * Files still on the old per-user client (lib/supabase) while the migration is
 * in progress. Stage 1 moves each route onto data/ and deletes its line here;
 * the list only ever shrinks. When it is empty, lib/supabase.ts goes too.
 */
const LEGACY_SUPABASE_IMPORTERS = [
  'middleware/auth.ts',
  'queue/docSync.ts',
  'queue/reconcile.ts',
  'routes/account.ts',
  'routes/applications.ts',
  'routes/attendance.ts',
  'routes/deliberation.ts',
  'routes/groups.ts',
  'routes/pairwise.ts',
  'routes/referrals.ts',
  'routes/reviews.ts',
  'routes/team.ts',
  'routes/templates.ts',
  'routes/webhooks.ts',
]

describe('architecture', () => {
  it('only data/ may import the service-role client', () => {
    const offenders = files
      .filter((f) => !f.path.startsWith('data/'))
      .filter((f) => importsModule(f.code, /(^|\/)data\/client$/))
      .map((f) => f.path)
    assert.deepEqual(offenders, [], 'import a data/ function instead of data/client')
  })

  it('no new file reaches for lib/supabase', () => {
    const importers = files
      .filter((f) => importsModule(f.code, /(^|\/)lib\/supabase$/))
      .map((f) => f.path)
    const unexpected = importers.filter((p) => !LEGACY_SUPABASE_IMPORTERS.includes(p))
    assert.deepEqual(unexpected, [], 'new code goes through data/, not lib/supabase')
  })

  it('the legacy list holds no stale entries', () => {
    // A route that has moved to data/ must come off the list, so the list is
    // always an honest count of what is left to migrate.
    const importers = new Set(
      files.filter((f) => importsModule(f.code, /(^|\/)lib\/supabase$/)).map((f) => f.path),
    )
    const stale = LEGACY_SUPABASE_IMPORTERS.filter((p) => !importers.has(p))
    assert.deepEqual(stale, [], 'remove migrated files from LEGACY_SUPABASE_IMPORTERS')
  })
})
