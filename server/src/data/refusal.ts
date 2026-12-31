import { conflict, HttpError, stale } from '../authz/errors'

/**
 * Turn a failed database function call into the error to throw. Our functions
 * refuse bad input with messages written for the admin, under P0001 or 22000
 * ("Applications must close after they open."), and those reach them as a 422.
 * PT409 is a refusal the admin can confirm their way past, so it is a 409.
 * PT412 is a save from a page that is out of date.
 * Anything else is unexpected: a generic 500 that never echoes Postgres.
 */
export function refusal(what: string, error: { code?: string; message: string }): Error {
  if (error.code === 'P0001' || error.code === '22000') return new HttpError(422, error.message)
  if (error.code === 'PT409') return conflict(error.message)
  if (error.code === 'PT412') return stale(error.message)
  return new Error(`${what} failed: ${error.message}`)
}
