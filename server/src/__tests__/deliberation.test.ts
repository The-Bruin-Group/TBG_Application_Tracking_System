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
} = {}) {
  captured = {
    applicationsUpdated: [],
    events: [],
    resendBatchCalls: [],
    resendSingleCalls: [],
  }

  const role = options.userRole ?? 'admin'
  const apps = options.apps ?? []
  const templates = options.templates ?? []
  const resendBatchFail = options.resendBatchFail ?? false
  const resendSingleFail = options.resendSingleFail ?? false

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
    if (url.includes('/rest/v1/email_templates?select=')) {
      return json(templates)
    }

    // Email templates update/insert
    if (url.includes('/rest/v1/email_templates')) {
      return json(body || {})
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
    assert.deepEqual(data, { success: true, sent: 0, skipped: 0, errors: 0 })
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
        stage: 'application',
        status: 'in_progress',
        decision_notified_at: null,
      },
      {
        id: rejAppId,
        cycle_id: CYCLE_ID,
        email: 'bob@ucla.edu',
        first_name: 'Bob',
        last_name: 'Bruin',
        full_name: 'Bob Bruin',
        stage: 'application',
        status: 'in_progress',
        decision_notified_at: null,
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
        stage: 'coffee_chat',
        // Advanced: at the next round with status reset, as advancing leaves it.
        status: 'in_progress',
        decision_notified_at: null,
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
        decision_notified_at: null,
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

  it('respects skip_already_notified and skips candidates with non-null decision_notified_at', async () => {
    const notifiedAppId = crypto.randomUUID()
    const freshAppId = crypto.randomUUID()

    const testApps = [
      {
        id: notifiedAppId,
        cycle_id: CYCLE_ID,
        email: 'already@ucla.edu',
        first_name: 'Already',
        last_name: 'Notified',
        stage: 'application',
        status: 'in_progress',
        decision_notified_at: '2026-09-01T00:00:00Z',
      },
      {
        id: freshAppId,
        cycle_id: CYCLE_ID,
        email: 'fresh@ucla.edu',
        first_name: 'Fresh',
        last_name: 'Candidate',
        stage: 'application',
        status: 'in_progress',
        decision_notified_at: null,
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
        stage: 'application',
        status: 'in_progress',
        decision_notified_at: null,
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

describe('POST /api/deliberation/notify', () => {
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('sends decision email with fallback to default templates and writes application_events audit log', async () => {
    const advAppId = crypto.randomUUID()
    const testApps = [
      {
        id: advAppId,
        cycle_id: CYCLE_ID,
        email: 'adv@ucla.edu',
        first_name: 'Adv',
        last_name: 'User',
        stage: 'coffee_chat',
        // Advanced: at the next round with status reset, as advancing leaves it.
        status: 'in_progress',
        decision_notified_at: null,
      },
    ]

    installStub({ apps: testApps, templates: [] })
    const token = makeToken(ADMIN_USER)

    const res = await app.request('/api/deliberation/notify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        app_ids: [advAppId],
      }),
    }, ENV)

    assert.equal(res.status, 200)
    const data = (await res.json()) as any
    assert.equal(data.sent, 1)
    assert.equal(data.skipped, 0)
    assert.equal(data.errors, 0)
    assert.equal(captured.events.length, 1)
    assert.equal(captured.events[0].application_id, advAppId)
    // Attributed to the admin who sent it, from the actor — not left null.
    assert.equal(captured.events[0].actor_id, ADMIN_USER.id)
  })
})

describe('both notify routes send and record the same way', () => {
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  const candidate = (over: Record<string, unknown>) => ({
    id: crypto.randomUUID(),
    cycle_id: CYCLE_ID,
    email: 'pat@ucla.edu',
    first_name: 'Pat',
    last_name: '<b>',
    full_name: 'Pat <b>',
    stage: 'coffee_chat',
    status: 'in_progress',
    decision_notified_at: null,
    ...over,
  })
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${makeToken(ADMIN_USER)}` },
      body: JSON.stringify(body),
    }, ENV)
  const template = {
    cycle_id: null,
    template_type: 'coffee_chat',
    subject: '{{full_name}}: {{stage}}',
    html_body: '<p>{{full_name}} {{status}}</p>',
    text_body: null,
  }

  it('escapes only the HTML body, and each route words its own status and audit note', async () => {
    const one = candidate({})
    installStub({ apps: [one], templates: [template] })
    await post('/api/deliberation/notify', { app_ids: [one.id] })
    assert.equal(captured.resendBatchCalls[0][0].subject, 'Pat <b>: Coffee Chat')
    assert.match(captured.resendBatchCalls[0][0].html, /Pat &lt;b&gt; In Progress/)
    assert.equal(captured.events[0].note, 'Decision email sent for stage coffee_chat via Resend')

    installStub({ apps: [one], templates: [template] })
    await post('/api/deliberation/notify-round', { cycle_id: CYCLE_ID, stage: 'application', advancing_app_ids: [one.id] })
    assert.match(captured.resendBatchCalls[0][0].html, /Pat &lt;b&gt; Advanced/)
    assert.equal(captured.events[0].note, 'Decision email sent (advancing) for round application via Resend')
  })

  it('a candidate whose email could not be sent is an error and is not recorded', async () => {
    const one = candidate({})
    for (const [path, body] of [
      ['/api/deliberation/notify', { app_ids: [one.id] }],
      ['/api/deliberation/notify-round', { cycle_id: CYCLE_ID, stage: 'application', advancing_app_ids: [one.id] }],
    ] as const) {
      installStub({ apps: [one], resendBatchFail: true, resendSingleFail: true })
      const res = await post(path, body)
      assert.deepEqual(await res.json(), { success: true, sent: 0, skipped: 0, errors: 1 }, path)
      assert.deepEqual(captured.events, [], path)
      assert.deepEqual(captured.applicationsUpdated, [], path)
    }
  })

  it('a missing address is skipped by both, and also an error when closing a round', async () => {
    const one = candidate({ email: null })
    installStub({ apps: [one] })
    assert.deepEqual(await (await post('/api/deliberation/notify', { app_ids: [one.id] })).json(), { success: true, sent: 0, skipped: 1, errors: 0 })
    assert.deepEqual(
      await (await post('/api/deliberation/notify-round', { cycle_id: CYCLE_ID, stage: 'application', advancing_app_ids: [one.id] })).json(),
      { success: true, sent: 0, skipped: 1, errors: 1 },
    )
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
    assert.equal(data.length, 1)
    assert.equal(data[0].subject, 'Global Rejection')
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

