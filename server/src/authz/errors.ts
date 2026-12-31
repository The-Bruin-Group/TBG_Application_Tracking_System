/**
 * An error that already knows its HTTP answer.
 *
 * Authorization lives in plain functions (authz/policies, authz/phase) that the
 * data layer calls, far from any Hono context — so they throw this instead of
 * returning a Response, and the global onError in index.ts turns it into
 * `{ detail }` with the right status. Anything else thrown still becomes a
 * generic 500, so a real bug never leaks its message to the client.
 */
export class HttpError extends Error {
  constructor(
    readonly status: 401 | 403 | 404 | 409 | 422,
    readonly detail: string,
    /** Set where the client has to tell this refusal from others with the same status. */
    readonly code?: 'stale',
  ) {
    super(detail)
    this.name = 'HttpError'
  }
}

export const unauthorized = (detail = 'Invalid or missing authentication token') =>
  new HttpError(401, detail)

export const forbidden = (detail: string) => new HttpError(403, detail)

export const notFound = (detail: string) => new HttpError(404, detail)

/** The request is allowed in principle but not in the current state (e.g. wrong phase). */
export const conflict = (detail: string) => new HttpError(409, detail)

/** Saving from a page that is out of date: writing would undo someone's newer work. */
export const stale = (detail: string) => new HttpError(409, detail, 'stale')
