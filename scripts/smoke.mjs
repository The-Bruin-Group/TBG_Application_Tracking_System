// Post-deploy smoke test.
//
// Polls the deployed Worker's /health until it reports itself configured
// (required env present + Supabase JWKS reachable). Polling — rather than a
// single request — tolerates the short window between `wrangler deploy` returning
// and the new version propagating to every edge PoP, which otherwise makes the
// check hit the previous version and fail spuriously. Exits non-zero only if the
// Worker never becomes healthy within the timeout, so a genuinely bad deploy
// still fails the run.
//
// EXPECTED_VERSION (the commit, in CI) must match the version the Worker reports,
// or the previous Worker would answer in that window and pass for the new one.
const base = (process.env.DEPLOY_URL || 'https://tbg-application-tracking-system.hsamala2.workers.dev')
  .replace(/\/+$/, '')
const ATTEMPTS = Number(process.env.SMOKE_ATTEMPTS || 12)
const DELAY_MS = Number(process.env.SMOKE_DELAY_MS || 5000)
// The service key is what the Worker reads and writes the database with; a deploy
// without it answers /health and nothing else.
const REQUIRED = ['supabase_url', 'supabase_anon_key', 'supabase_service_role_key', 'jwks_reachable']

const EXPECTED = process.env.EXPECTED_VERSION || ''

/**
 * What is wrong with the site's files, or null. /health can pass while pages are
 * broken, and a missing file answered with cacheable HTML breaks a browser for
 * good, so both are checked.
 */
async function fileProblem() {
  const page = await fetch(`${base}/home`)
  const html = await page.text()
  if (page.status !== 200) return `/home answered ${page.status}`
  const files = [...html.matchAll(/(?:src|href)="(\/static\/[^"]+\.(js|css))"/g)]
  for (const kind of ['js', 'css']) {
    if (!files.some((f) => f[2] === kind)) return `/home links no ${kind} file`
  }
  for (const [, path, kind] of files) {
    const resp = await fetch(base + path)
    const type = resp.headers.get('content-type') || ''
    if (resp.status !== 200 || !type.includes(kind === 'js' ? 'javascript' : 'css')) {
      return `${path} answered ${resp.status} ${type}`
    }
  }
  const missing = await fetch(`${base}/static/missing-${Date.now()}.css`)
  const cache = missing.headers.get('cache-control') || ''
  if (missing.status !== 404 || !cache.includes('no-store')) {
    return `a missing file answered ${missing.status}, cache-control "${cache}"`
  }
  return null
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let last = 'no response'
for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
  try {
    const resp = await fetch(`${base}/health`)
    let body = {}
    try {
      body = await resp.json()
    } catch {
      /* non-JSON body → treated as not-yet-ready below */
    }
    const config = body.config || {}
    const missing = REQUIRED.filter((key) => !config[key])
    if (EXPECTED && body.version !== EXPECTED) missing.push(`version ${EXPECTED.slice(0, 7)}`)
    last = `${resp.status} ${JSON.stringify(body)}`

    if (resp.status === 200 && missing.length === 0) {
      const problem = await fileProblem()
      if (problem) missing.push(problem)
    }

    if (resp.status === 200 && missing.length === 0) {
      console.log(`[smoke] OK — Worker healthy, configured and serving its files${EXPECTED ? ` at ${EXPECTED.slice(0, 7)}` : ''} (attempt ${attempt}).`)
      process.exit(0)
    }
    if (missing.length) last += ` (waiting on: ${missing.join(', ')})`
    console.log(`[smoke] attempt ${attempt}/${ATTEMPTS}: ${last}`)
  } catch (err) {
    last = `unreachable: ${err.message}`
    console.log(`[smoke] attempt ${attempt}/${ATTEMPTS}: ${last}`)
  }

  if (attempt < ATTEMPTS) await sleep(DELAY_MS)
}

console.error(`[smoke] FAILED after ${ATTEMPTS} attempts — last: ${last}`)
process.exit(1)
