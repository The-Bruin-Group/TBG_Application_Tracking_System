import { ApiError } from './api'

/**
 * Run a deletion the server answers with a 409 when group notes would go too,
 * and again once the admin agrees. False if they don't.
 */
export async function confirmingNotes(run: (deleteNotes: boolean) => Promise<unknown>): Promise<boolean> {
  try {
    await run(false)
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 409)) throw err
    if (!window.confirm(`${err.message} Delete the notes and go ahead?`)) return false
    await run(true)
  }
  return true
}
