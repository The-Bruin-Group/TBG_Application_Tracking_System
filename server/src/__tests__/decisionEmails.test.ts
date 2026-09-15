import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  advancingTemplateType,
  decisionTemplateType,
  deliverDecisionEmails,
  renderDecisionEmail,
  resolveTemplate,
  DEFAULT_EMAIL_TEMPLATES,
  type OutgoingDecisionEmail,
} from '../lib/decisionEmails'

describe('which template a candidate gets', () => {
  it('advancing out of a round invites them to the next, or admits them after the showcase', () => {
    assert.equal(advancingTemplateType('application'), 'coffee_chat')
    assert.equal(advancingTemplateType('coffee_chat'), 'group_showcase')
    for (const stage of ['group_showcase', 'final_round', 'decision']) {
      assert.equal(advancingTemplateType(stage), 'accepted', stage)
    }
  })

  it('a recorded decision maps to its own template; a withdrawal to none', () => {
    assert.equal(decisionTemplateType('rejected', 'coffee_chat'), 'rejected')
    assert.equal(decisionTemplateType('accepted', 'decision'), 'accepted')
    assert.equal(decisionTemplateType('advanced', 'coffee_chat'), 'coffee_chat')
    assert.equal(decisionTemplateType('in_progress', 'final_round'), 'group_showcase')
    assert.equal(decisionTemplateType('withdrawn', 'coffee_chat'), null)
  })

  it('prefers the editor override, then the cycle or global template, then the default', () => {
    const cycle = { subject: 'Cycle', html_body: '<p>cycle</p>' }
    const override = { subject: 'Override', html_body: '<p>override</p>' }
    const templates = new Map([['rejected', cycle]])
    assert.equal(resolveTemplate(templates, 'rejected', override), override)
    assert.equal(resolveTemplate(templates, 'rejected'), cycle)
    assert.equal(resolveTemplate(new Map(), 'rejected'), DEFAULT_EMAIL_TEMPLATES.rejected)
    assert.equal(resolveTemplate(templates, null), null)
  })
})

describe('renderDecisionEmail', () => {
  it('escapes what it puts into the HTML body, but not the subject or plain text', () => {
    const email = renderDecisionEmail(
      { subject: 'Hi {{first_name}}', html_body: '<p>{{first_name}}, {{stage}}</p>', text_body: '{{first_name}} / {{status}}' },
      'x@ucla.edu',
      { first_name: '<b>Jo</b>', last_name: null, full_name: null, stage: 'coffee_chat' },
      'Advanced',
      'Fall 2026',
    )
    assert.equal(email.subject, 'Hi <b>Jo</b>')
    assert.equal(email.html, '<p>&lt;b&gt;Jo&lt;/b&gt;, Coffee Chat</p>')
    assert.equal(email.text, '<b>Jo</b> / Advanced')
  })
})

describe('deliverDecisionEmails', () => {
  const realFetch = globalThis.fetch
  let batchCalls: number[]
  let singleCalls: string[]
  let failBatch: boolean
  let failSingleTo: Set<string>

  const emails = (n: number): OutgoingDecisionEmail[] =>
    Array.from({ length: n }, (_, i) => ({
      appId: `app-${i}`,
      message: { to: `c${i}@ucla.edu`, subject: 's', html: '<p>h</p>' },
      note: `note ${i}`,
    }))

  beforeEach(() => {
    batchCalls = []
    singleCalls = []
    failBatch = false
    failSingleTo = new Set()
    globalThis.fetch = (async (input: any, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.url
      const body = JSON.parse(init!.body as string)
      if (url.endsWith('/emails/batch')) {
        batchCalls.push(body.length)
        return failBatch ? new Response('refused', { status: 500 }) : Response.json({ data: body.map(() => ({ id: 'e' })) })
      }
      singleCalls.push(body.to)
      return failSingleTo.has(body.to) ? new Response('refused', { status: 500 }) : Response.json({ id: 'e' })
    }) as typeof fetch
  })
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('sends in batches of 100 and records each batch once', async () => {
    const recorded: number[] = []
    const result = await deliverDecisionEmails('key', emails(150), async (delivered) => {
      recorded.push(delivered.length)
    })
    assert.deepEqual(result, { sent: 150, errors: 0 })
    assert.deepEqual(batchCalls.sort(), [100, 50].sort())
    assert.deepEqual(recorded.sort(), [100, 50].sort())
    assert.deepEqual(singleCalls, [])
  })

  it('falls back to single sends when a batch is refused, recording only what went out', async () => {
    failBatch = true
    failSingleTo = new Set(['c1@ucla.edu'])
    const recorded: { appId: string; note: string }[] = []
    const result = await deliverDecisionEmails('key', emails(3), async (delivered) => {
      recorded.push(...delivered)
    })
    assert.deepEqual(result, { sent: 2, errors: 1 })
    assert.equal(singleCalls.length, 3)
    assert.deepEqual(recorded, [
      { appId: 'app-0', note: 'note 0' },
      { appId: 'app-2', note: 'note 2' },
    ])
  })

  it('counts a whole chunk as errors when recording it fails, and still finishes the others', async () => {
    let calls = 0
    const result = await deliverDecisionEmails('key', emails(150), async () => {
      calls++
      if (calls === 1) throw new Error('database down')
    })
    assert.equal(calls, 2)
    assert.equal(result.sent + result.errors, 150)
    assert.ok(result.errors === 100 || result.errors === 50, `one chunk's worth of errors, got ${result.errors}`)
  })

  it('sends nothing for an empty list', async () => {
    const result = await deliverDecisionEmails('key', [], async () => assert.fail('nothing to record'))
    assert.deepEqual(result, { sent: 0, errors: 0 })
    assert.deepEqual(batchCalls, [])
  })
})
