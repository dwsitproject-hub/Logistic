import { afterEach, describe, expect, it, vi } from 'vitest';
import { beginShutdown, checkReadiness, isShuttingDown, resetShutdownForTests } from './healthState';

const ok = { pingDatabase: async () => 1, uploadsRequired: () => false, uploadsProblem: () => null };

afterEach(() => {
  resetShutdownForTests();
  vi.useRealTimers();
});

describe('readiness', () => {
  it('is ready when the database answers and uploads are not a concern', async () => {
    const r = await checkReadiness(ok);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'READY', checks: { database: 'ok', uploads: 'n/a', shutdown: false } });
  });

  it('is not ready when the database is down, and says so', async () => {
    const r = await checkReadiness({ ...ok, pingDatabase: async () => Promise.reject(new Error('ECONNREFUSED')) });
    expect(r.status).toBe(503);
    expect(r.body.checks.database).toBe('down');
  });

  it('is not ready when the database does not answer in time', async () => {
    vi.useFakeTimers();
    const pending = checkReadiness({ ...ok, pingDatabase: () => new Promise(() => undefined), timeoutMs: 500 });
    await vi.advanceTimersByTimeAsync(600);
    const r = await pending;
    expect(r.status).toBe(503);
    expect(r.body.checks.database).toBe('timeout');
  });

  it('production without the share is not ready (every document would say File not found)', async () => {
    const r = await checkReadiness({ ...ok, uploadsRequired: () => true, uploadsProblem: () => 'marker missing' });
    expect(r.status).toBe(503);
    expect(r.body.checks.uploads).toBe('NOT_ON_SHARE');
    expect((await checkReadiness({ ...ok, uploadsRequired: () => true, uploadsProblem: () => null })).status).toBe(200);
  });

  it('turns 503 as soon as shutdown begins, so the balancer drains the node', async () => {
    expect((await checkReadiness(ok)).status).toBe(200);
    beginShutdown();
    expect(isShuttingDown()).toBe(true);
    const r = await checkReadiness(ok);
    expect(r.status).toBe(503);
    expect(r.body.checks.shutdown).toBe(true);
  });
});
