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
   * egress failure of 2026-10-03. Every screen that lists people must put its
   * headshotUrl behind the preference; the one-photo-at-a-time screens (the
   * drawer, the lightbox, the deliberation panel, the in-person grading sheets)
   * may pass it outright, so they are not in scope here.
   *
   * A composed gate counts: `revealName && showPhotos ? …` satisfies this, so
   * an identity gate and the cost gate can both apply to the same avatar.
   *
   * Matching on the prop expression rather than on a call graph keeps this
   * honest about what it checks: a gate named something else fails it, which is
   * the right way round for a guard that exists to be noticed.
   */
  it('every list of people gates its headshots behind the photo preference', () => {
    const listScreens = [
      'pages/Applicants.tsx',
      'components/rankings/RankingsTable.tsx',
      // Both render a whole round's cohort and neither is virtualized, so they
      // cost what the roster used to. Their stageRevealsIdentity gates decide
      // whether a face may be shown, which is not the same question.
      'pages/CheckIn.tsx',
      'pages/Groups.tsx',
    ]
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

  /**
   * The roster and the staff list are read by several screens. They share a
   * cache entry only while every caller produces the SAME query key, and a
   * screen that spells its key slightly differently gets its own entry and
   * shares nothing — with no error, no warning, and no symptom beyond the app
   * being as slow as it was before. So the keys live in lib/queries.ts and
   * nowhere else.
   */
  it('shared reads name their query key in one place', () => {
    const offenders = files
      // Screens are where React Query is used; api/ is the transport layer and
      // defines no keys, while its indexed-access types (Snapshot['applications'])
      // read like key literals.
      .filter((f) => f.path.startsWith('pages/') || f.path.startsWith('components/'))
      // Deliberately matches the ARRAY, not `queryKey:` — a key is also written
      // as a bare literal to hand to getQueryState or invalidateQueries, and
      // the drawer had exactly that: a second spelling of the roster's key,
      // which this guard missed until it was tightened.
      .filter((f) => /\[\s*'(applications|users|attendance|groups|referrals|adjusted-scores)'\s*[,\]]/.test(f.code))
      .map((f) => f.path)
    assert.deepEqual(offenders, [])
  })

  it('screens read the shared data through the shared queries, not the api directly', () => {
    // A direct call in a screen is an uncached fetch on mount, which is what
    // the shared queries exist to stop. Each of these is read by three or four
    // screens, so a direct call is also a second cache entry nobody notices.
    //
    // One entry per fetcher lib/queries.ts wraps, so the guard and the module
    // can't drift: a fetcher added there and forgotten here is one this never
    // checks, which is how getAdjustedScores stayed directly called on two
    // screens after it was given a shared query.
    const shared =
      /\b(listApplications|listAttendance|listPnmGroups|listUsers|listReferrals|getAdjustedScores)\s*\(/g
    // Exemptions by file AND function, rather than by leaving the fetcher out of
    // the pattern: the roster builds an every-round aggregate out of
    // getAdjustedScores — a differently shaped payload under its own key
    // (`adjusted-scores-by-round`) that no shared query covers. Scoped this
    // tightly so a direct call to anything else in that same file still fails.
    const exempt: Record<string, RegExp> = {
      'pages/Applicants.tsx': /^getAdjustedScores$/,
    }
    const offenders = files
      .filter((f) => f.path.startsWith('pages/') || f.path.startsWith('components/'))
      .filter((f) =>
        [...f.code.matchAll(shared)].some(([, name]) => !exempt[f.path]?.test(name)),
      )
      .map((f) => f.path)
    assert.deepEqual(offenders, [])
  })

  it('the photo preference is one key, so the screens cannot disagree', () => {
    const keys = files
      .filter((f) => f.path !== 'lib/headshots.ts')
      .filter((f) => f.code.includes('tbg_roster_show_headshots'))
      .map((f) => f.path)
    // Everyone reads the exported constant; nobody re-types the string.
    assert.deepEqual(keys, [])
  })

  /**
   * useAsync fetches on every mount and keeps nothing, so a screen built on it
   * re-downloads its whole payload on each visit and shares none of it — the
   * egress failure of 2026-10-03. These screens have moved to React Query
   * (lib/queries.ts); this keeps them there. Add a screen when it moves over.
   */
  it('cached screens do not go back to useAsync', () => {
    const cached = [
      'pages/AdminHome.tsx',
      'pages/Applicants.tsx',
      'pages/ApplicationCompare.tsx',
      'pages/ApplicationRankings.tsx',
      'pages/CheckIn.tsx',
      'pages/Deliberation.tsx',
      'pages/GradingScreen.tsx',
      'pages/Groups.tsx',
      'pages/MemberHome.tsx',
      'pages/Team.tsx',
      'components/ApplicationDrawer.tsx',
    ]
    const offenders = cached.filter((path) =>
      /import\s*\{[^}]*\buseAsync\b[^}]*\}\s*from/.test(files.find((f) => f.path === path)!.code),
    )
    assert.deepEqual(offenders, [])
  })

  /**
   * One name, one definition (#188). Copies of a helper drift: one of the
   * five applicant searches survived a missing email and four threw, and two
   * different RubricBand types shared a name. Need it in a second file? Export
   * it from the first. If the two really mean different things, name them so.
   */
  it('no top-level name is defined in two files', () => {
    // Every component file may have its own Props.
    const allowed = new Set(['Props'])
    const homes = new Map<string, string[]>()
    for (const { path, code } of files) {
      // App.tsx binds each lazy-loaded page to that page's own name.
      if (path === 'App.tsx') continue
      const declared = code.matchAll(
        /^(?:export )?(?:default )?(?:async )?(?:function|const|interface|type|class) ([A-Za-z_]\w*)/gm,
      )
      for (const name of new Set([...declared].map((m) => m[1]))) {
        homes.set(name, [...(homes.get(name) ?? []), path])
      }
    }
    const repeated = [...homes].filter(([name, paths]) => paths.length > 1 && !allowed.has(name))
    assert.deepEqual(repeated, [])
  })

  it('applicant search and the live-round check are not written out inline', () => {
    // Inline copies have no name for the rule above to catch.
    const inline = [
      { pattern: /full_name\.toLowerCase\(\)\.includes/, home: 'lib/personSearch.ts' },
      { pattern: /'coffee_chat' \|\| \w+ === 'group_showcase' \|\| \w+ === 'final_round'/, home: 'types/index.ts' },
    ]
    const offenders = inline.flatMap(({ pattern, home }) =>
      files.filter((f) => f.path !== home && pattern.test(f.code)).map((f) => `${f.path}: use ${home}`),
    )
    assert.deepEqual(offenders, [])
  })
})
