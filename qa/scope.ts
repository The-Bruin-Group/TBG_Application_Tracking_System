import { readFileSync } from 'node:fs'
import { build } from 'esbuild'

/** What a change touches: from the files in a diff to the features in FEATURES.md. */

export interface Feature { id: string; name: string; steps: number[]; code: string[] }

/** "19 to 21, 30" → [19, 20, 21, 30] */
const numbers = (text: string) => [...text.matchAll(/(\d+)(?: to (\d+))?/g)]
  .flatMap(([, from, to]) => Array.from({ length: Number(to ?? from) - Number(from) + 1 }, (_, i) => Number(from) + i))

export const features: Feature[] = [...readFileSync(new URL('FEATURES.md', import.meta.url), 'utf8')
  .matchAll(/^\| ([A-Z]\d+) \| (.+?) \| (.+?) \| (.+?) \|$/gm)]
  .map(([, id, name, steps, code]) => ({ id, name, steps: numbers(steps), code: code.split(', ') }))

/** Does FEATURES.md's "sessions" or "pages/Sessions" mean this file? */
export function names(code: string, file: string) {
  const path = file.replace(/\.tsx?$/, '')
  return code.includes('/') ? path.endsWith(`/${code}`) : path.endsWith(`/${code}`) && !path.includes('/pages/')
}
const startsAt = (file: string) => features.filter((f) => f.code.some((c) => names(c, file)))

/** Who imports each file of the app at `root`. */
async function importers(root: string) {
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: ['client/src/main.tsx', 'server/src/index.ts'],
    bundle: true, write: false, metafile: true, packages: 'external', outdir: 'unused', logLevel: 'silent',
    plugins: [{
      name: 'only-code',
      setup: (b) => b.onResolve({ filter: /\.(css|svg|png|jpe?g|gif|webp|woff2?)$/ }, ({ path }) => ({ path, external: true })),
    }],
  })
  const by: Record<string, string[]> = {}
  for (const [file, { imports }] of Object.entries(metafile.inputs)) for (const i of imports) (by[i.path] ??= []).push(file)
  return by
}

export interface Scope {
  /** Most changed first. */
  features: { feature: Feature; files: string[]; lines: number }[]
  /** Used all over the app, or by nothing FEATURES.md names. */
  shared: string[]
  /** Database functions the Worker doesn't call by name, so no feature is known. */
  sqlFunctions: string[]
  migrations: string[]
}

/** Above this many features, a file belongs to the whole app. */
const EVERYWHERE = 8

const isApp = (file: string) => /^(client|server)\/(src|public)\//.test(file) && !file.includes('/__tests__/')

/**
 * `changed` is lines changed by file, `sql` the migrations' new lines, and `root`
 * a copy of the code after the change.
 */
export async function scopeOf(root: string, changed: Record<string, number>, sql: string): Promise<Scope> {
  const by = await importers(root)
  /** The features a file starts, or else those of whatever imports it. */
  const reach = (file: string, seen = new Set<string>()): Set<Feature> => {
    if (seen.has(file)) return new Set()
    seen.add(file)
    const own = startsAt(file)
    return new Set(own.length ? own : (by[file] ?? []).flatMap((f) => [...reach(f, seen)]))
  }

  const found = new Map<Feature, { files: Set<string>; lines: number }>()
  const add = (feature: Feature, file: string, lines: number) => {
    const at = found.get(feature) ?? { files: new Set(), lines: 0 }
    at.files.add(file)
    at.lines += lines
    found.set(feature, at)
  }
  const shared: string[] = []
  for (const [file, lines] of Object.entries(changed).filter(([f]) => isApp(f))) {
    const reached = reach(file)
    if (reached.size === 0 || reached.size > EVERYWHERE) shared.push(file)
    else for (const feature of reached) add(feature, file, lines / reached.size)
  }

  const callers = Object.keys(by).concat(Object.values(by).flat()).filter((f) => f.startsWith('server/src/data/'))
  const code = new Map([...new Set(callers)].map((f) => [f, readFileSync(`${root}/${f}`, 'utf8')]))
  const functions = [...new Set([...sql.matchAll(/^\+\s*create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?(\w+)/gim)].map((m) => m[1]))]
  const sqlFunctions = functions.filter((name) => {
    const files = [...code].filter(([, text]) => text.includes(`'${name}'`)).map(([f]) => f)
    for (const f of files) for (const feature of reach(f)) add(feature, `${name}() in the database`, 1)
    return !files.length
  })

  return {
    features: [...found].sort((a, b) => b[1].lines - a[1].lines).map(([feature, { files, lines }]) => ({ feature, files: [...files], lines })),
    shared,
    sqlFunctions,
    migrations: Object.keys(changed).filter((f) => f.startsWith('db/migrations/')),
  }
}

export const touchesTheApp = (s: Scope) => !!(s.features.length || s.shared.length || s.migrations.length)
