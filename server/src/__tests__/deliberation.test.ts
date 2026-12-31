import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { app } from '../index'
import { clearActorCache } from '../authz/actor'

const JWT_SECRET = 'super-secret-jwt-key-for-test-suite-only-12345'

const ENV = {
  SUPABASE_URL: 'https://stub.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_JWT_SECRET: JWT_SECRET,
  RESEND_API_KEY: 're_test_resend_api_key_123',
  ALLOWED_ORIGINS: '',
}

function makeToken(user: { id: string; email: string; role?: string }): string {
  const header = { alg: 'HS256', typ: 'JWT' }
  const b64 = (obj: any) => Buffer.from(JSON.stringify(obj)).toString('base64url')
  const h = b64(header)
  const p = b64({
    aud: 'authenticated',
    sub: user.id,
    email: user.email,
    role: user.role ?? 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url')
  return `${h}.${p}.${sig}`
}

const ADMIN_USER = { id: crypto.randomUUID(), email: 'admin@ucla.edu' }
const MEMBER_USER = { id: crypto.randomUUID(), email: 'member@ucla.edu' }

const CYCLE_ID = crypto.randomUUID()
const CYCLE_NAME = 'Fall 2026 Recruitment'

interface Captured {
  applicationsUpdated: any[]
  events: any[]
  notifications: any[]
  notificationReads: URL[]
  resendBatchCalls: any[]
  resendSingleCalls: any[]
}

let captured: Captured
const realFetch = globalThis.fetch

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function installStub(options: {
  userRole?: string
  apps?: any[]
  templates?: any[]
  resendBatchFail?: boolean
  resendSingleFail?: boolean
  /** Decision emails already on record. */
  notices?: { application_id: string; stage: string; decision: string | null }[]
  notificationFail?: boolean
  templatesFail?: boolean
} = {}) {
  captured = {
    applicationsUpdated: [],
    events: [],
    notifications: [],
    notificationReads: [],
    resendBatchCalls: [],
    resendSingleCalls: [],
  }

  const role = options.userRole ?? 'admin'
  const apps = options.apps ?? []
  const templates = options.templates ?? []
  const resendBatchFail = options.resendBatchFail ?? false
  const resendSingleFail = options.resendSingleFail ?? false
  const { notices = [], notificationFail = false, templatesFail = false } = options

  globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.url
    const method = (init?.method || 'GET').toUpperCase()
    const body = init?.body ? JSON.parse(init.body as string) : undefined

    // Resend Batch API
    if (url.includes('api.resend.com/emails/batch')) {
      if (resendBatchFail) {
        return new Response('Batch error simulated', { status: 500 })
      }
      captured.resendBatchCalls.push(body)
      return json({ data: body.map((_: any, idx: number) => ({ id: `email-batch-${idx}` })) })
    }

    // Resend Single API
    if (url.includes('api.resend.com/emails')) {
      if (resendSingleFail) {
        return new Response('Single send error simulated', { status: 500 })
      }
      captured.resendSingleCalls.push(body)
      return json({ id: 'email-single-1' })
    }

    // Actor lookup (authz/actor) for routes already on the data layer, e.g.
    // /api/templates. Answers with the stub's role for whichever user asked.
    if (url.includes('/rest/v1/users?select=id%2Crole%2Cis_active')) {
      const id = new URL(url).searchParams.get('id')?.replace(/^eq\./, '')
      return json([{ id, role, is_active: true }])
    }

    // User role check in requireAdminMiddleware
    if (url.includes('/rest/v1/users?select=role')) {
      return json({ role })
    }

    // Cycle lookup
    if (url.includes('/rest/v1/cycles?select=name')) {
      return json({ name: CYCLE_NAME })
    }

    // Email templates query
    if (method === 'GET' && url.includes('/rest/v1/email_templates')) {
      if (templatesFail) return json({ message: 'simulated' }, 500)
      return json(templates)
    }

    // Email templates update/insert
    if (url.includes('/rest/v1/email_templates')) {
      return json(body || {})
    }

    if (url.includes('/rest/v1/application_notifications')) {
      if (method === 'POST') {
        if (notificationFail) return json({ message: 'simulated' }, 500)
        captured.notifications.push(...body)
        return json([])
      }
      captured.notificationReads.push(new URL(url))
      return json(notices.map((n) => ({ sent_at: '2026-10-01T00:00:00Z', ...n })))
    }

    // Applications query
    if (url.includes('/rest/v1/applications?select=')) {
      return json(apps)
    }

    // Applications update (decision_notified_at)
    if (url.includes('/rest/v1/applications')) {
      if (method === 'PATCH') {
        captured.applicationsUpdated.push(body)
        return json({ id: 'app-updated' })
      }
      return json([])
    }

    // Application events insert
    if (url.includes('/rest/v1/application_events')) {
      if (method === 'POST') {
        captured.events.push(...(Array.isArray(body) ? body : [body]))
      }
      return json([])
    }

    return json({ detail: 'not found' }, 404)
  }) as typeof fetch
}

describe('POST /api/deliberation/notify-round', () => {
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('rejects unauthenticated requests with 401', async () => {
    installStub()
    const res = await app.request('/api/deliberation/notify-round', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        stage: 'application',
        advancing_app_ids: [crypto.randomUUID()],
      }),
    }, ENV)

    assert.equal(res.status, 401)
  })

  it('rejects non-admin requests with 403', async () => {
    installStub({ userRole: 'member' })
    const token = makeToken(MEMBER_USER)
    const res = await app.request('/api/deliberation/notify-round', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        stage: 'application',
        advancing_app_ids: [crypto.randomUUID()],
      }),
    }, ENV)

    assert.equal(res.status, 403)
  })

  it('rejects requests missing RESEND_API_KEY with 500', async () => {
    installStub()
    const token = makeToken(ADMIN_USER)
    const envWithoutResend = { ...ENV, RESEND_API_KEY: '' }
    const res = await app.request('/api/deliberation/notify-round', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        stage: 'application',
        advancing_app_ids: [crypto.randomUUID()],
      }),
    }, envWithoutResend)

    assert.equal(res.status, 500)
    const data = (await res.json()) as any
    assert.match(data.detail, /missing RESEND_API_KEY/)
  })

  it('rejects payload when candidate is in both advancing and rejected lists with 422', async () => {
    installStub()
    const token = makeToken(ADMIN_USER)
    const conflictId = crypto.randomUUID()

    const res = await app.request('/api/deliberation/notify-round', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        stage: 'application',
        advancing_app_ids: [conflictId],
        rejected_app_ids: [conflictId],
      }),
    }, ENV)

    assert.equal(res.status, 422)
  })

  it('returns sent: 0 when both candidate lists are empty', async () => {
    installStub()
    const token = makeToken(ADMIN_USER)

    const res = await app.request('/api/deliberation/notify-round', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        stage: 'application',
        advancing_app_ids: [],
        rejected_app_ids: [],
      }),
    }, ENV)

    assert.equal(res.status, 200)
    const data = (await res.json()) as any
    assert.deepEqual(data, { success: true, sent: 0, errors: 0, unrecorded: 0, already_notified: 0, no_email: 0, changed: 0, skipped: 0 })
  })

  it('sends emails with hardcoded default template fallback when no templates exist in DB', async () => {
    const advAppId = crypto.randomUUID()
    const rejAppId = crypto.randomUUID()

    const testApps = [
      {
        id: advAppId,
        cycle_id: CYCLE_ID,
        email: 'alice@ucla.edu',
        first_name: 'Alice',
        last_name: 'Bruin',
        full_name: 'Alice Bruin',
        stage: 'coffee_chat',
        status: 'in_progress',
      },
      {
        id: rejAppId,
        cycle_id: CYCLE_ID,
        email: 'bob@ucla.edu',
        first_name: 'Bob',
        last_name: 'Bruin',
        full_name: 'Bob Bruin',
        stage: 'application',
        status: 'rejected',
      },
    ]

    installStub({ apps: testApps, templates: [] })
    const token = makeToken(ADMIN_USER)

    const res = await app.request('/api/deliberation/notify-round', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        cycle_id: CYCLE_ID,
        stage: 'application',
        advancing_app_ids: [advAppId],
        rejected_app_ids: [rejAppId],
      }),
    }, ENV)

    assert.equal(res.status, 200)
    const data = (await res.json()) as any
    assert.equal(data.sent, 2)
    assert.equal(data.skipped, 0)
    assert.equal(data.errors, 0)

    // Check Resend batch was sent
    assert.equal(captured.resendBatchCalls.length, 1)
    const batch = captured.resendBatchCalls[0]
    assert.equal(batch.length, 2)
    assert.equal(batch[0].to, 'alice@ucla.edu')
    assert.equal(batch[0].reply_to, 'thebruingroup@gmail.com')
    assert.match(batch[0].subject, /Invitation to TBG Coffee Chats/)
    assert.match(batch[0].html, /Alice/)
    assert.equal(batch[1].to, 'bob@ucla.edu')
    assert.match(batch[1].subject, /Update regarding your application/)

    // Check audit logging in application_events
    assert.equal(captured.events.length, 2)
    assert.equal(captured.events[0].application_id, advAppId)
    assert.match(captured.events[0].note, /advancing/)
    assert.equal(captured.events[1].application_id, rejAppId)
    assert.match(captured.events[1].note, /rejected/)

    // Check decision_notified_at was updated
    assert.equal(captured.applicationsUpdated.length, 1)
    assert.ok(captured.applicationsUpdated[0].decision_notified_at)
  })

  it('prefers cycle-specific templates over global templates over defaults', async () => {
    const advAppId = crypto.randomUUID()
    const rejAppId = crypto.randomUUID()

    const testApps = [
      {
        id: advAppId,
        cycle_id: CYCLE_ID,
        email: 'alice@ucla.edu',
        first_name: 'Alice',
        last_name: 'Bruin',
        full_name: 'Alice Bruin',
        stage: 'group_showcase',
        // Advanced: at the next round with status reset, as advancing leaves it.
        status: 'in_progress',
      },
      {
        id: rejAppId,
        cycle_id: CYCLE_ID,
        email: 'bob@ucla.edu',
        first_name: 'Bob',
        last_name: 'Bruin',
        full_name: 'Bob Bruin',
        stage: 'coffee_chat',
        status: 'rejected',
      },
    ]

    const templates = [
      // Global rejected template
      {
        id: crypto.randomUUID(),
        cycle_id: null,
        template_type: 'rejected',
        subject: 'Global Rejection Subject for {{first_name}}',
        html_body: '<p>Global rejection body</p>',
      },
      // Cycle-specific group_showcase template
      {
        id: crypto.randomUUID(),
        cycle_id: CYCLE_ID,
        template_type: 'group_showcase',
        subject: 'Cycle Custom Showcase for {{first_name}}',
        html_body: '<p>Cycle custom showcase body</p>',
      },
    ]

    installStub({ apps: testApps, templates })
    const token = makeToken(ADMIN_USER)

    const res = await app.request('/api/deliberation/notify-round', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        cycle_id: CYCLE_ID,
        stage: 'coffee_chat',
        advancing_app_ids: [advAppId],
        rejected_app_ids: [rejAppId],
      }),
    }, ENV)

    assert.equal(res.status, 200)
    const batch = captured.resendBatchCalls[0]
    // Advancing candidate got the cycle-specific template
    assert.equal(batch[0].subject, 'Cycle Custom Showcase for Alice')
    // Rejected candidate got the global template fallback
    assert.equal(batch[1].subject, 'Global Rejection Subject for Bob')
  })

  it('respects skip_already_notified and skips candidates already emailed this round', async () => {
    const notifiedAppId = crypto.randomUUID()
    const freshAppId = crypto.randomUUID()

    const testApps = [
      {
        id: notifiedAppId,
        cycle_id: CYCLE_ID,
        email: 'already@ucla.edu',
        first_name: 'Already',
        last_name: 'Notified',
        stage: 'coffee_chat',
        status: 'in_progress',
      },
      {
        id: freshAppId,
        cycle_id: CYCLE_ID,
        email: 'fresh@ucla.edu',
        first_name: 'Fresh',
        last_name: 'Candidate',
        stage: 'coffee_chat',
        status: 'in_progress',
      },
    ]

    installStub({ apps: testApps, templates: [], notices: [{ application_id: notifiedAppId, stage: 'application', decision: 'advancing' }] })
    const token = makeToken(ADMIN_USER)

    const res = await app.request('/api/deliberation/notify-round', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        cycle_id: CYCLE_ID,
        stage: 'application',
        advancing_app_ids: [notifiedAppId, freshAppId],
        skip_already_notified: true,
      }),
    }, ENV)

    assert.equal(res.status, 200)
    const data = (await res.json()) as any
    assert.equal(data.sent, 1)
    assert.equal(data.skipped, 1)
    assert.equal(data.errors, 0)
    assert.equal(captured.resendBatchCalls[0].length, 1)
    assert.equal(captured.resendBatchCalls[0][0].to, 'fresh@ucla.edu')
  })

  it('falls back gracefully to individual sends when batch sending fails', async () => {
    const advAppId = crypto.randomUUID()
    const testApps = [
      {
        id: advAppId,
        cycle_id: CYCLE_ID,
        email: 'fallback@ucla.edu',
        first_name: 'Fallback',
        last_name: 'Candidate',
        stage: 'coffee_chat',
        status: 'in_progress',
      },
    ]

    // Simulate batch send failure, but single send success
    installStub({ apps: testApps, templates: [], resendBatchFail: true, resendSingleFail: false })
    const token = makeToken(ADMIN_USER)

    const res = await app.request('/api/deliberation/notify-round', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        cycle_id: CYCLE_ID,
        stage: 'application',
        advancing_app_ids: [advAppId],
      }),
    }, ENV)

    assert.equal(res.status, 200)
    const data = (await res.json()) as any
    assert.equal(data.sent, 1)
    assert.equal(data.errors, 0)
    assert.equal(captured.resendSingleCalls.length, 1)
    assert.equal(captured.resendSingleCalls[0].to, 'fallback@ucla.edu')
    assert.equal(captured.resendSingleCalls[0].reply_to, 'thebruingroup@gmail.com')
    assert.equal(captured.events.length, 1)
  })
})

describe('a round\'s decision emails', () => {
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  const candidate = (over: Record<string, unknown> = {}) => ({
    id: crypto.randomUUID(),
    cycle_id: CYCLE_ID,
    email: 'pat@ucla.edu',
    first_name: 'Pat',
    last_name: '<b>',
    full_name: 'Pat <b>',
    stage: 'coffee_chat',
    status: 'in_progress',
    ...over,
  })
  const post = async (body: Record<string, unknown>, path = '/api/deliberation/notify-round') => {
    const res = await app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeToken(ADMIN_USER)}` },
      body: JSON.stringify({ cycle_id: CYCLE_ID, stage: 'application', ...body }),
    }, ENV)
    return (await res.json()) as any
  }
  const NONE = { success: true, sent: 0, errors: 0, unrecorded: 0, already_notified: 0, no_email: 0, changed: 0, skipped: 0 }

  it('escapes only the HTML body, and records the round for the admin who sent it', async () => {
    const one = candidate()
    installStub({
      apps: [one],
      templates: [{ cycle_id: null, template_type: 'coffee_chat', subject: '{{full_name}}: {{stage}}', html_body: '<p>{{full_name}} {{status}}</p>', text_body: null }],
    })
    assert.deepEqual(await post({ advancing_app_ids: [one.id] }), { ...NONE, sent: 1 })
    assert.equal(captured.resendBatchCalls[0][0].subject, 'Pat <b>: Coffee Chat')
    assert.match(captured.resendBatchCalls[0][0].html, /Pat &lt;b&gt; Advanced/)
    assert.equal(captured.events[0].note, 'Decision email sent (advancing) for round application via Resend')
    assert.equal(captured.events[0].actor_id, ADMIN_USER.id)
    const { sent_at: _, ...row } = captured.notifications[0]
    assert.deepEqual(row, { application_id: one.id, stage: 'application', sent_by: ADMIN_USER.id, decision: 'advancing' })
  })

  it('final round and decision share the showcase\'s record, so nobody is accepted twice', async () => {
    const one = candidate({ stage: 'decision', status: 'accepted' })
    for (const stage of ['group_showcase', 'final_round', 'decision']) {
      installStub({ apps: [one] })
      await post({ stage, advancing_app_ids: [one.id] })
      assert.equal(captured.notifications[0].stage, 'group_showcase', stage)

      installStub({ apps: [one], notices: [{ application_id: one.id, stage: 'group_showcase', decision: 'advancing' }] })
      assert.deepEqual(await post({ stage, advancing_app_ids: [one.id] }), { ...NONE, already_notified: 1, skipped: 1 }, stage)
    }
  })

  it('emails nobody whose decision is not the one the page thought', async () => {
    const undecided = candidate({ stage: 'application' })
    const withdrawn = candidate({ status: 'withdrawn' })
    const rejected = candidate({ status: 'rejected' })
    const advanced = candidate()
    installStub({ apps: [undecided, withdrawn, rejected, advanced] })
    const res = await post({ advancing_app_ids: [undecided.id, withdrawn.id, rejected.id], rejected_app_ids: [advanced.id, crypto.randomUUID()] })
    assert.deepEqual(res, { ...NONE, changed: 5, skipped: 5 })
    assert.deepEqual(captured.resendBatchCalls, [])
  })

  it('a decision corrected after its email went out is emailed, and recorded as the new one', async () => {
    // Rejecting someone already advanced leaves them at the next round's stage.
    const nowRejected = candidate({ status: 'rejected' })
    const nowAdvancing = candidate()
    const apps = [nowRejected, nowAdvancing]
    const notices = [
      { application_id: nowRejected.id, stage: 'application', decision: 'advancing' },
      { application_id: nowAdvancing.id, stage: 'application', decision: 'rejected' },
    ]
    const body = { advancing_app_ids: [nowAdvancing.id], rejected_app_ids: [nowRejected.id] }
    installStub({ apps, notices })
    assert.equal((await post(body, '/api/deliberation/notify-round/preview')).corrected, 2)
    assert.deepEqual(await post(body), { ...NONE, sent: 2 })
    assert.deepEqual(
      new Map(captured.notifications.map((n) => [n.application_id, n.decision])),
      new Map([[nowRejected.id, 'rejected'], [nowAdvancing.id, 'advancing']]),
    )

    installStub({ apps, notices: captured.notifications })
    assert.deepEqual(await post(body), { ...NONE, already_notified: 2, skipped: 2 }, 'and only once')
  })

  it('an old email with no record of what it said still counts as sent', async () => {
    const one = candidate({ status: 'rejected' })
    installStub({ apps: [one], notices: [{ application_id: one.id, stage: 'application', decision: null }] })
    assert.deepEqual(await post({ rejected_app_ids: [one.id] }), { ...NONE, already_notified: 1, skipped: 1 })
  })

  it('a rejection in a later round is not a correction of an earlier one', async () => {
    const one = candidate({ status: 'rejected' })
    installStub({
      apps: [one],
      notices: [
        { application_id: one.id, stage: 'application', decision: 'advancing' },
        { application_id: one.id, stage: 'coffee_chat', decision: 'rejected' },
      ],
    })
    assert.deepEqual(await post({ rejected_app_ids: [one.id] }), { ...NONE, already_notified: 1, skipped: 1 })
  })

  it('a missing address is counted, not sent', async () => {
    const one = candidate({ email: null })
    installStub({ apps: [one] })
    assert.deepEqual(await post({ advancing_app_ids: [one.id] }), { ...NONE, no_email: 1, skipped: 1 })
  })

  it('a candidate whose email could not be sent is an error and is not recorded', async () => {
    const one = candidate()
    installStub({ apps: [one], resendBatchFail: true, resendSingleFail: true })
    assert.deepEqual(await post({ advancing_app_ids: [one.id] }), { ...NONE, errors: 1 })
    assert.deepEqual([captured.events, captured.notifications, captured.applicationsUpdated], [[], [], []])
  })

  it('says so when emails went out but could not be recorded', async () => {
    const one = candidate()
    installStub({ apps: [one], notificationFail: true })
    assert.deepEqual(await post({ advancing_app_ids: [one.id] }), { ...NONE, sent: 1, unrecorded: 1 })
  })

  it('sends nothing if the templates cannot be read, rather than the built-in copy', async () => {
    const one = candidate()
    installStub({ apps: [one], templatesFail: true })
    assert.deepEqual(await post({ advancing_app_ids: [one.id] }), { detail: 'Internal Server Error' })
    assert.deepEqual(captured.resendBatchCalls, [])
  })

  it('looks up a long list in several requests', async () => {
    installStub({ apps: [] })
    await post({ advancing_app_ids: Array.from({ length: 400 }, () => crypto.randomUUID()) })
    assert.equal(captured.notificationReads.length, 3)
  })

  it('the preview is exactly the email that is then sent, and sends nothing itself', async () => {
    const one = candidate()
    const body = { advancing_app_ids: [one.id], advancing_template_override: { subject: 'Hi {{first_name}}', html_body: '<p>{{full_name}}</p>' } }
    installStub({ apps: [one] })
    const preview = await post(body, '/api/deliberation/notify-round/preview')
    assert.deepEqual([captured.resendBatchCalls, captured.events, captured.notifications], [[], [], []])
    assert.equal(preview.to_send, 1)
    assert.equal(preview.rejected, null)

    await post(body)
    const { to, subject, html } = captured.resendBatchCalls[0][0]
    assert.deepEqual(preview.advancing, { to, subject, html })
  })

  it('a variable that does not exist stops the preview and the send, but only in an email being sent', async () => {
    const one = candidate()
    const bad = { subject: 'Hi {{frist_name}}', html_body: '<p>Welcome</p>' }
    installStub({ apps: [one] })
    for (const path of ['/api/deliberation/notify-round/preview', undefined]) {
      const refused = await post({ advancing_app_ids: [one.id], advancing_template_override: bad }, path)
      assert.match(refused.detail, /\{\{frist_name\}\}, which isn’t a variable/)
    }
    assert.deepEqual([captured.resendBatchCalls, captured.notifications], [[], []])

    const unused = await post({ advancing_app_ids: [one.id], rejected_template_override: bad }, '/api/deliberation/notify-round/preview')
    assert.equal(unused.to_send, 1)
  })
})

describe('Templates routes (/api/templates)', () => {
  // The actor cache would otherwise carry a role from one case into the next.
  beforeEach(() => clearActorCache())

  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('rejects unauthenticated requests to GET /api/templates/:cycleId with 401', async () => {
    installStub()
    const res = await app.request('/api/templates/global', { method: 'GET' }, ENV)
    assert.equal(res.status, 401)
  })

  it('rejects non-admin requests to GET /api/templates/:cycleId with 403', async () => {
    installStub({ userRole: 'member' })
    const token = makeToken(MEMBER_USER)
    const res = await app.request('/api/templates/global', {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    }, ENV)
    assert.equal(res.status, 403)
  })

  it('allows admin to GET global and cycle templates', async () => {
    const templates = [
      { id: '1', cycle_id: null, template_type: 'rejected', subject: 'Global Rejection', html_body: '<p>Body</p>' },
    ]
    installStub({ templates })
    const token = makeToken(ADMIN_USER)
    const res = await app.request('/api/templates/global', {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    }, ENV)
    assert.equal(res.status, 200)
    const data = (await res.json()) as any
    assert.equal(data.length, 4, 'one per type, the built-in copy where nothing is saved')
    assert.equal(data.find((t: any) => t.template_type === 'rejected').subject, 'Global Rejection')
  })

  it('allows admin to PUT /api/templates/:cycleId/:type to save a template', async () => {
    installStub()
    const token = makeToken(ADMIN_USER)
    const res = await app.request(`/api/templates/${CYCLE_ID}/coffee_chat`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        cycle_id: CYCLE_ID,
        template_type: 'coffee_chat',
        subject: 'Custom Coffee Chat Invite',
        html_body: '<p>Custom invite body</p>',
      }),
    }, ENV)

    assert.equal(res.status, 200)
  })
})

