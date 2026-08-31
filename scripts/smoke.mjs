// Post-deploy smoke test.
//
// Hits the deployed Worker's /health and asserts it reports itself configured
// (required env present + Supabase JWKS reachable). Exits non-zero if the Worker
// is unreachable or misconfigured, so `npm run deploy` fails loudly instead of
// leaving a broken deploy to be discovered as a 401 in the UI.
const base = (process.env.DEPLOY_URL || 'https://tbg-application-tracking-system.hsamala2.workers.dev')
  .replace(/\/+$/, '')

let resp
try {
  resp = await fetch(`${base}/health`)
} catch (err) {
  console.error(`[smoke] FAILED — ${base}/health unreachable: ${err.message}`)
  process.exit(1)
}

let body = {}
try {
  body = await resp.json()
} catch {
  /* non-JSON body falls through to the failure below */
}

console.log(`[smoke] GET ${base}/health -> ${resp.status} ${JSON.stringify(body)}`)

const config = body.config || {}
const required = ['supabase_url', 'supabase_anon_key', 'jwks_reachable']
const missing = required.filter((key) => !config[key])

if (resp.status !== 200 || missing.length > 0) {
  const why = missing.length ? `missing/false: ${missing.join(', ')}` : `status ${resp.status}`
  console.error(`[smoke] FAILED — ${why}`)
  process.exit(1)
}

console.log('[smoke] OK — Worker healthy and configured.')
