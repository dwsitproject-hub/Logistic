import { ApiError } from './api'

/**
 * Whether a failed session load (GET /auth/me, GET /roles/my-permissions) only means "the server could not answer right now" (a 502/503/504 while a backend node
 * goes away behind the load balancer, a dropped connection, a rate limit) and NOT "this user is signed out". Only a real 401 or an answer from the application
 * itself may end the session: a transient failure must never clear the token and send the user to the login page (seen on KLIP 2026-12-08 when both backends were down).
 */
export function isTransientLoadError(err: unknown): boolean {
  if (err instanceof TypeError) return true
  if (err instanceof ApiError) return err.status === 429 || (err.status >= 502 && err.status <= 504)
  return false
}

/** Wait before the next try of the session load. Grows from 2 s to a 10 s ceiling; attempt is 0 for the first retry. Same steps as KLIP (frontend/src/lib/permissionsRetry.ts). */
export function sessionRetryDelayMs(attempt: number): number {
  const steps = [2000, 3000, 5000, 8000, 10000]
  const i = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0
  return steps[Math.min(i, steps.length - 1)]
}
