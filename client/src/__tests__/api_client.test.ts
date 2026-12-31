import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { ApiError, apiGet, isRetryable, onRefused, UNREACHABLE, uploadMessage } from '../lib/api'

// The Worker client: errors keep their HTTP status, validation errors read as a
// sentence, and only failures that could change on retry are retried.

const realFetch = globalThis.fetch
let lastHeaders: Headers | null = null

function respond(status: number, body: unknown) {
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    lastHeaders = new Headers(init?.headers)
    return new Response(JSON.stringify(body), {
      status,
      statusText: status === 422 ? 'Unprocessable Entity' : 'Error',
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
}

async function failure(): Promise<ApiError> {
  try {
    await apiGet('/api/anything', { token: 'tok' })
  } catch (err) {
    assert.ok(err instanceof ApiError)
    return err
  }
  throw new Error('expected the call to fail')
}

describe('lib/api', () => {
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('an error keeps its status and the server\'s detail, and is still an Error', async () => {
    respond(409, { detail: 'grading is closed' })
    const err = await failure()
    assert.equal(err.status, 409)
    assert.equal(err.message, 'grading is closed')
    assert.ok(err instanceof Error)
  })

  it('a validation failure names the fields instead of "422 Unprocessable Entity"', async () => {
    respond(422, {
      detail: [
        { path: ['gpa'], message: 'Number must be less than or equal to 4.3' },
        { path: ['responses', 0, 'answer'], message: 'Required' },
      ],
    })
    const err = await failure()
    assert.equal(err.message, 'gpa: Number must be less than or equal to 4.3; responses.0.answer: Required')
  })

  it('a body with no detail falls back to the status line', async () => {
    respond(500, { nope: true })
    assert.equal((await failure()).message, '500 Error')
  })

  it('uses a token it is handed without asking the session', async () => {
    respond(200, { ok: true })
    assert.deepEqual(await apiGet('/api/me', { token: 'handed-in' }), { ok: true })
    assert.equal(lastHeaders?.get('authorization'), 'Bearer handed-in')
  })

  it('says when a request is refused, but not the profile read that follows', async () => {
    let refused = 0
    const stop = onRefused(() => refused++)
    respond(403, { detail: 'staff only' })
    await assert.rejects(apiGet('/api/anything'), ApiError)
    assert.equal(refused, 1)
    await failure() // has its own token, as the profile read does
    assert.equal(refused, 1)
    respond(409, { detail: 'grading is closed' })
    await assert.rejects(apiGet('/api/anything'), ApiError)
    assert.equal(refused, 1)
    stop()
    respond(403, { detail: 'staff only' })
    await assert.rejects(apiGet('/api/anything'), ApiError)
    assert.equal(refused, 1)
  })

  it('says the same thing for no answer, however the browser words it', async () => {
    for (const words of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.']) {
      globalThis.fetch = (async () => { throw new TypeError(words) }) as typeof fetch
      await assert.rejects(apiGet('/api/anything', { token: 'tok' }), (err: Error) => {
        assert.equal(err.message, UNREACHABLE)
        return isRetryable(err)
      })
      assert.equal(uploadMessage(new Error(words)), UNREACHABLE)
    }
    assert.equal(uploadMessage(Object.assign(new Error('The object exceeded the maximum allowed size'), { status: 413 })), 'The object exceeded the maximum allowed size')
  })

  it('retries network failures and 5xx, never a 4xx', () => {
    assert.equal(isRetryable(new TypeError('Failed to fetch')), true)
    assert.equal(isRetryable(new ApiError(503, 'unavailable')), true)
    for (const status of [400, 401, 403, 404, 409, 422]) {
      assert.equal(isRetryable(new ApiError(status, 'no')), false, String(status))
    }
  })
})
