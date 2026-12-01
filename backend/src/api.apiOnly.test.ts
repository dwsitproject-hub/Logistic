import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

// Each case loads the whole server again (route scan for the documentation page included), which takes seconds.
vi.setConfig({ testTimeout: 60_000 });

/**
 * HA rule R3: the backend answers /api, /auth/oidc/* and the health checks, nothing else. `/` must be a 404, and with BACKEND_API_ONLY=true so must the documentation page.
 * server.ts reads the switch when it is imported, so each case imports a fresh copy. No database is touched on these paths.
 */
async function loadApp(apiOnly: boolean) {
  vi.resetModules();
  if (apiOnly) process.env.BACKEND_API_ONLY = 'true';
  else delete process.env.BACKEND_API_ONLY;
  return (await import('./server')).default;
}

afterEach(() => {
  delete process.env.BACKEND_API_ONLY;
});

describe('backend surface', () => {
  it('serves the documentation page by default', async () => {
    const app = await loadApp(false);
    const res = await request(app).get('/api-docs/');
    expect(res.status).toBe(200);
  });

  it('BACKEND_API_ONLY=true: /api-docs is a 404, like any unknown path', async () => {
    const app = await loadApp(true);
    expect((await request(app).get('/api-docs/')).status).toBe(404);
    expect((await request(app).get('/api-docs')).status).toBe(404);
  });

  it('the root is a 404 either way (a backend port is not a web page)', async () => {
    expect((await request(await loadApp(false)).get('/')).status).toBe(404);
    expect((await request(await loadApp(true)).get('/')).status).toBe(404);
  });

  it('BACKEND_API_ONLY=true keeps the health checks and the API', async () => {
    const app = await loadApp(true);
    expect((await request(app).get('/health')).status).toBe(200);
    expect((await request(app).get('/health/live')).status).toBe(200);
    expect((await request(app).get('/api/health/live')).status).toBe(200);
    expect((await request(app).get('/api/contracts')).status).toBe(401);
  });
});
