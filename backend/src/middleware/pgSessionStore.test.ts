import { describe, expect, it, vi } from 'vitest';

vi.mock('../database/connection', () => ({ query: vi.fn() }));
vi.mock('../utils/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { PgSessionStore } from './pgSessionStore';
import { createSessionStore, parseTrustProxy, resolveSessionSecret } from './session';

function fakeDb() {
  const rows = new Map<string, { sess: any; expire: Date }>();
  const calls: Array<{ text: string; params?: unknown[] }> = [];
  const db = {
    calls,
    rows,
    query: vi.fn(async (text: string, params?: unknown[]) => {
      calls.push({ text, params });
      if (text.includes('INSERT INTO http_sessions')) {
        rows.set(String(params![0]), { sess: JSON.parse(String(params![1])), expire: params![2] as Date });
        return { rows: [] };
      }
      if (text.startsWith('SELECT sess')) {
        const r = rows.get(String(params![0]));
        return { rows: r && r.expire.getTime() > Date.now() ? [{ sess: r.sess }] : [] };
      }
      if (text.startsWith('DELETE FROM http_sessions WHERE sid')) {
        rows.delete(String(params![0]));
        return { rows: [] };
      }
      return { rows: [] };
    }),
  };
  return db;
}

const call = <T>(fn: (cb: (e?: unknown, r?: T) => void) => void) => new Promise<{ error?: unknown; result?: T }>((resolve) => fn((error, result) => resolve({ error, result })));

describe('PgSessionStore', () => {
  it('a session written by one node is read by another (the point of HA)', async () => {
    const db = fakeDb();
    const nodeA = new PgSessionStore(db, { prune: false });
    const nodeB = new PgSessionStore(db, { prune: false });
    const sess = { cookie: { expires: new Date(Date.now() + 60_000).toISOString(), httpOnly: true }, userId: 'u1' } as any;
    expect((await call((cb) => nodeA.set('sid-1', sess, cb))).error).toBeFalsy();
    const read = await call<any>((cb) => nodeB.get('sid-1', cb));
    expect(read.error).toBeNull();
    expect(read.result.userId).toBe('u1');
  });

  it('an unknown or expired session reads as no session, not as an error', async () => {
    const db = fakeDb();
    const store = new PgSessionStore(db, { prune: false });
    expect((await call<any>((cb) => store.get('nope', cb))).result).toBeNull();
    await call((cb) => store.set('old', { cookie: { expires: new Date(Date.now() - 1000).toISOString() } } as any, cb));
    expect((await call<any>((cb) => store.get('old', cb))).result).toBeNull();
  });

  it('destroy removes it (logout)', async () => {
    const db = fakeDb();
    const store = new PgSessionStore(db, { prune: false });
    await call((cb) => store.set('s', { cookie: { expires: new Date(Date.now() + 60_000).toISOString() } } as any, cb));
    await call((cb) => store.destroy('s', cb));
    expect((await call<any>((cb) => store.get('s', cb))).result).toBeNull();
  });

  it('stores the cookie expiry as the row expiry, and one week when the cookie has none', async () => {
    const db = fakeDb();
    const store = new PgSessionStore(db, { prune: false });
    const at = new Date(Date.now() + 3 * 3600_000);
    await call((cb) => store.set('a', { cookie: { expires: at.toISOString() } } as any, cb));
    expect(db.rows.get('a')!.expire.getTime()).toBe(at.getTime());
    await call((cb) => store.set('b', { cookie: {} } as any, cb));
    const week = db.rows.get('b')!.expire.getTime() - Date.now();
    expect(week).toBeGreaterThan(6.9 * 86400_000);
    expect(week).toBeLessThanOrEqual(7 * 86400_000);
  });

  it('touch only writes when the stored expiry is clearly behind (not one UPDATE per request)', async () => {
    const db = fakeDb();
    const store = new PgSessionStore(db, { prune: false });
    await call((cb) => store.touch('s', { cookie: { expires: new Date(Date.now() + 1000).toISOString() } } as any, cb));
    const update = db.calls.find((c) => c.text.startsWith('UPDATE http_sessions'));
    expect(update!.text).toContain('expire < $2::timestamptz - ($3::int * INTERVAL');
    expect(update!.params![2]).toBe(5 * 60 * 1000);
  });

  it('creates its table on first use (a database that skipped the migration still works), once', async () => {
    const db = fakeDb();
    const store = new PgSessionStore(db, { prune: false });
    await call<any>((cb) => store.get('x', cb));
    await call<any>((cb) => store.get('y', cb));
    expect(db.calls.filter((c) => c.text.startsWith('CREATE TABLE IF NOT EXISTS http_sessions'))).toHaveLength(1);
  });

  it('a database error reaches the callback; the next call tries the table again', async () => {
    const db = fakeDb();
    db.query.mockRejectedValueOnce(new Error('down'));
    const store = new PgSessionStore(db, { prune: false });
    expect((await call<any>((cb) => store.get('x', cb))).error).toBeInstanceOf(Error);
    expect((await call<any>((cb) => store.get('x', cb))).error).toBeNull();
  });
});

describe('session configuration', () => {
  it('trusts the number of proxy hops it is told, and nothing by default', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('0')).toBe(false);
    expect(parseTrustProxy('true')).toBe(1);
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('3')).toBe(3);
    expect(parseTrustProxy('loopback, 10.0.0.0/8')).toBe('loopback, 10.0.0.0/8');
  });

  it('production refuses to sign cookies with the built-in secret', () => {
    expect(() => resolveSessionSecret({ NODE_ENV: 'production' } as any)).toThrow(/SESSION_SECRET/);
    expect(resolveSessionSecret({ NODE_ENV: 'production', JWT_SECRET: 'j' } as any)).toBe('j');
    expect(resolveSessionSecret({ NODE_ENV: 'production', SESSION_SECRET: 's', JWT_SECRET: 'j' } as any)).toBe('s');
    expect(resolveSessionSecret({ NODE_ENV: 'development' } as any)).toBe('change-me-session-secret');
  });

  it('sessions go to the database except in tests or when SESSION_STORE=memory', () => {
    expect(createSessionStore({ NODE_ENV: 'production' } as any)).toBeInstanceOf(PgSessionStore);
    expect(createSessionStore({ NODE_ENV: 'development' } as any)).toBeInstanceOf(PgSessionStore);
    expect(createSessionStore({ NODE_ENV: 'test' } as any)).toBeUndefined();
    expect(createSessionStore({ NODE_ENV: 'production', SESSION_STORE: 'memory' } as any)).toBeUndefined();
  });
});
