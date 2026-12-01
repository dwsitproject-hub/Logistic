/**
 * Liveness and readiness for a load balancer (ALB health check, API Gateway).
 *
 *   /health/live   the process answers. Static on purpose: a database outage must NOT make the balancer restart or drop every node (they would all fail together).
 *   /health/ready  this node can serve a request: the database answers within the timeout, uploads sit on the shared store (production), and the node is not shutting down.
 *                  503 takes the node out of rotation without killing it; it comes back by itself when the cause is gone.
 *   /health        unchanged (the deploy scripts and the Docker HEALTHCHECK read it).
 *
 * A node that received SIGTERM answers 503 on /health/ready from that moment, so the balancer stops sending traffic while in-flight requests finish.
 */

let shuttingDown = false;

export function beginShutdown(): void {
  shuttingDown = true;
}

export function isShuttingDown(): boolean {
  return shuttingDown;
}

/** For tests. */
export function resetShutdownForTests(): void {
  shuttingDown = false;
}

export interface ReadinessDeps {
  /** Resolves when the database answered; rejects when it cannot. */
  pingDatabase: () => Promise<unknown>;
  /** The marker check only applies in production; elsewhere uploads are not part of readiness. */
  uploadsRequired: () => boolean;
  /** A non-empty value means uploads are NOT on the shared store. */
  uploadsProblem: () => unknown;
  timeoutMs?: number;
}

export interface ReadinessResult {
  status: 200 | 503;
  body: { status: 'READY' | 'NOT_READY'; checks: { database: 'ok' | 'down' | 'timeout'; uploads: 'ok' | 'NOT_ON_SHARE' | 'n/a'; shutdown: boolean } };
}

export async function checkReadiness(deps: ReadinessDeps): Promise<ReadinessResult> {
  const timeoutMs = deps.timeoutMs ?? 2000;
  let database: ReadinessResult['body']['checks']['database'] = 'ok';
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      deps.pingDatabase(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } catch (error) {
    database = error instanceof Error && error.message === 'timeout' ? 'timeout' : 'down';
  } finally {
    if (timer) clearTimeout(timer);
  }
  const uploads: ReadinessResult['body']['checks']['uploads'] = deps.uploadsRequired() ? (deps.uploadsProblem() ? 'NOT_ON_SHARE' : 'ok') : 'n/a';
  const ready = database === 'ok' && uploads !== 'NOT_ON_SHARE' && !shuttingDown;
  return { status: ready ? 200 : 503, body: { status: ready ? 'READY' : 'NOT_READY', checks: { database, uploads, shutdown: shuttingDown } } };
}
