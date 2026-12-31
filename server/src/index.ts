import { Hono } from 'hono'
import { cors } from 'hono/cors'
import type { AppContext, Bindings } from './types'
import { HttpError } from './authz/errors'

import accountRouter from './routes/account'
import applicationsRouter from './routes/applications'
import attendanceRouter from './routes/attendance'
import cyclesRouter from './routes/cycles'
import deliberationRouter from './routes/deliberation'
import documentsRouter from './routes/documents'
import groupsRouter from './routes/groups'
import interviewsRouter from './routes/interviews'
import sessionsRouter from './routes/sessions'
import meRouter from './routes/me'
import pairwiseRouter from './routes/pairwise'
import referralsRouter from './routes/referrals'
import reportsRouter from './routes/reports'
import reviewsRouter from './routes/reviews'
import roundSignupsRouter from './routes/roundSignups'
import scoringRouter from './routes/scoring'
import teamRouter from './routes/team'
import templatesRouter from './routes/templates'

const app = new Hono<AppContext>()

// Local dev origins the Vite client runs on. Production origins come from the
// ALLOWED_ORIGINS env var (comma-separated). Same-origin requests — the SPA is
// served by this same Worker — send no Origin header and are unaffected.
const DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173']

// CORS middleware — reflect only allowlisted origins, never a blanket '*'. This
// API returns applicant PII behind a Bearer token; a wildcard would let any site
// call it with a borrowed token.
app.use('*', (c, next) =>
  cors({
    origin: (origin) => {
      const configured = (c.env.ALLOWED_ORIGINS || '')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean)
      const allowed = [...DEV_ORIGINS, ...configured]
      return allowed.includes(origin) ? origin : ''
    },
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
  })(c, next)
)

// Global error handler — log the detail server-side, return a generic message so
// internal error text (Postgres constraints, stack context) never reaches clients.
app.onError((err, c) => {
  // Authorization refusals from authz/ carry their own status and a detail that
  // is safe to show; everything else stays a generic 500.
  if (err instanceof HttpError) {
    return c.json(err.code ? { detail: err.detail, code: err.code } : { detail: err.detail }, err.status)
  }
  console.error('Unhandled server error:', err)
  return c.json({ detail: 'Internal Server Error' }, 500)
})

let jwksHealthCache = { reachable: false, checkedAt: 0 }
const JWKS_HEALTH_TTL = 60 * 1000 // 1 minute

// Health + config readiness. Reports which required runtime config is present
// (booleans only — never the values) and whether the Supabase JWKS the auth
// middleware depends on is reachable, so a single `curl /health` diagnoses a
// misconfigured Worker instead of leaving you to infer it from downstream 401s.
app.get('/health', async (c) => {
  const url = (c.env.SUPABASE_URL || '').trim().replace(/\/+$/, '')
  const config = {
    supabase_url: Boolean(url),
    supabase_anon_key: Boolean((c.env.SUPABASE_ANON_KEY || '').trim()),
    // Presence only, never the value. Every read and write goes through data/
    // with this key, so without it the Worker can serve nothing but /health.
    supabase_service_role_key: Boolean((c.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()),
    allowed_origins: Boolean((c.env.ALLOWED_ORIGINS || '').trim()),
    jwks_reachable: false,
  }
  if (url) {
    const now = Date.now()
    if (now - jwksHealthCache.checkedAt < JWKS_HEALTH_TTL) {
      config.jwks_reachable = jwksHealthCache.reachable
    } else {
      try {
        const resp = await fetch(`${url}/auth/v1/.well-known/jwks.json`)
        config.jwks_reachable = resp.ok
        jwksHealthCache = { reachable: resp.ok, checkedAt: now }
      } catch {
        config.jwks_reachable = false
        jwksHealthCache = { reachable: false, checkedAt: now }
      }
    }
  }
  const ready =
    config.supabase_url && config.supabase_anon_key && config.supabase_service_role_key && config.jwks_reachable
  const version = c.env.DEPLOY_VERSION || null
  return c.json({ status: ready ? 'ok' : 'misconfigured', version, config }, ready ? 200 : 503)
})

// Mount API routes
app.route('/api/account', accountRouter)
app.route('/api/applications', applicationsRouter)
app.route('/api/attendance', attendanceRouter)
app.route('/api/cycles', cyclesRouter)
app.route('/api/deliberation', deliberationRouter)
app.route('/api/documents', documentsRouter)
app.route('/api/groups', groupsRouter)
app.route('/api/interviews', interviewsRouter)
app.route('/api/sessions', sessionsRouter)
app.route('/api/me', meRouter)
app.route('/api/pairwise', pairwiseRouter)
app.route('/api/referrals', referralsRouter)
app.route('/api/reports', reportsRouter)
app.route('/api/reviews', reviewsRouter)
app.route('/api/round-signups', roundSignupsRouter)
app.route('/api/scoring', scoringRouter)
app.route('/api/team', teamRouter)
app.route('/api/templates', templatesRouter)

// The Google Form sync is retired: applicants apply in the ATS. An Apps Script
// still attached to an old form must be told so. Without this the request falls
// through to the SPA below, whose 200 reads as "synced" while the submission is
// lost; a 410 makes the script throw, and Google emails the form's owner.
app.all('/api/webhooks/*', (c) =>
  c.json({ ok: false, error: 'Google Form sync has been retired. Applicants now apply in the ATS.' }, 410),
)

// Cloudflare serves the files that exist, so a request here is for one that
// doesn't. While a deploy spreads, a browser can ask the old version for a new
// file. Answering that with the SPA's HTML once left browsers with it saved as
// their stylesheet, so it must be an error nothing keeps. /assets/ is where
// builds lived before /static/; tabs from then still ask for it.
const missingFile = () =>
  new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
app.all('/static/*', missingFile)
app.all('/assets/*', missingFile)

// Any other path is a page of the SPA, which routes it in the browser.
app.all('*', async (c) => {
  if (c.env?.ASSETS) {
    return await c.env.ASSETS.fetch(new Request(new URL('/', c.req.url), c.req.raw))
  }
  return c.json({ detail: 'Not Found' }, 404)
})

// `app` is a named export because the route tests drive it directly with
// app.request().
export { app }

export default {
  fetch: (req, env, ctx) => app.fetch(req, env, ctx),
} satisfies ExportedHandler<Bindings>
