/**
 * Wait before the next try of GET /roles/my-permissions after it failed (a 502 while a backend node restarts, a network drop, a slow answer).
 * Grows from 2 s to a 10 s ceiling, so a short outage is picked up within seconds and a long one does not hammer the API.
 * attempt is 0 for the first retry.
 */
export function permissionsRetryDelayMs(attempt: number): number {
  const steps = [2000, 3000, 5000, 8000, 10000]
  const i = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0
  return steps[Math.min(i, steps.length - 1)]
}
