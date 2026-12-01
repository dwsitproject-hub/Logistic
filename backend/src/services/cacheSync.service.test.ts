import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { poolQuery, clients, makeClient, failConnects } = vi.hoisted(() => {
  const failConnects = { count: 0 };
  const poolQuery = vi.fn(async () => ({ rows: [] }));
  const clients: any[] = [];
  const makeClient = () => {
    const events: Record<string, (arg?: any) => void> = {};
    const c: any = {
      connect: vi.fn(async () => {
        if (failConnects.count > 0) {
          failConnects.count -= 1;
          throw new Error('ECONNREFUSED');
        }
      }),
      end: vi.fn(async () => undefined),
      removeAllListeners: vi.fn(),
      query: vi.fn(async () => ({ rows: [] })),
      on: vi.fn((event: string, fn: (arg?: any) => void) => {
        events[event] = fn;
      }),
      emit: (event: string, arg?: any) => events[event]?.(arg),
    };
    clients.push(c);
    return c;
  };
  return { poolQuery, clients, makeClient, failConnects };
});

vi.mock('../database/connection', () => ({ default: { query: poolQuery }, createDedicatedClient: () => makeClient() }));
vi.mock('../utils/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import {
  CACHE_SYNC_CHANNEL,
  CACHE_SYNC_NODE_ID,
  broadcastCacheInvalidation,
  handleCacheSyncPayload,
  onCacheSyncSignal,
  resetCacheSyncForTests,
  startCacheSyncListener,
  stopCacheSyncListener,
} from './cacheSync.service';

const env = { ...process.env };

beforeEach(() => {
  vi.useFakeTimers();
  clients.length = 0;
  failConnects.count = 0;
  poolQuery.mockClear();
  resetCacheSyncForTests();
  delete process.env.CACHE_SYNC_ENABLED;
  process.env.NODE_ENV = 'development';
});

afterEach(async () => {
  await stopCacheSyncListener();
  resetCacheSyncForTests();
  vi.useRealTimers();
  process.env = { ...env };
});

describe('cache sync: receiving', () => {
  it('a peer signal runs the handlers of its scope, only that scope', () => {
    const shipments = vi.fn();
    const trucking = vi.fn();
    onCacheSyncSignal('shipments', shipments);
    onCacheSyncSignal('trucking', trucking);
    expect(handleCacheSyncPayload(JSON.stringify({ node: 'other-node', scope: 'shipments' }))).toBe(true);
    expect(shipments).toHaveBeenCalledTimes(1);
    expect(trucking).not.toHaveBeenCalled();
  });

  it('ignores its own signal (it cleared already) and anything it cannot read', () => {
    const shipments = vi.fn();
    onCacheSyncSignal('shipments', shipments);
    expect(handleCacheSyncPayload(JSON.stringify({ node: CACHE_SYNC_NODE_ID, scope: 'shipments' }))).toBe(false);
    expect(handleCacheSyncPayload('not json')).toBe(false);
    expect(handleCacheSyncPayload(undefined)).toBe(false);
    expect(handleCacheSyncPayload(JSON.stringify({ node: 'x', scope: 'payments' }))).toBe(false);
    expect(shipments).not.toHaveBeenCalled();
  });

  it('a handler that throws does not stop the others', () => {
    const second = vi.fn();
    onCacheSyncSignal('shipments', () => {
      throw new Error('boom');
    });
    onCacheSyncSignal('shipments', second);
    handleCacheSyncPayload(JSON.stringify({ node: 'x', scope: 'shipments' }));
    expect(second).toHaveBeenCalled();
  });
});

describe('cache sync: sending', () => {
  it('sends the scope with this node id on the channel', () => {
    broadcastCacheInvalidation('trucking');
    expect(poolQuery).toHaveBeenCalledWith('SELECT pg_notify($1, $2)', [CACHE_SYNC_CHANNEL, JSON.stringify({ node: CACHE_SYNC_NODE_ID, scope: 'trucking' })]);
  });

  it('a failed signal is swallowed (it must never fail the edit)', async () => {
    poolQuery.mockRejectedValueOnce(new Error('db down'));
    expect(() => broadcastCacheInvalidation('shipments')).not.toThrow();
    await vi.advanceTimersByTimeAsync(0);
  });

  it('sends nothing when switched off or in tests', () => {
    process.env.CACHE_SYNC_ENABLED = 'false';
    broadcastCacheInvalidation('shipments');
    process.env.CACHE_SYNC_ENABLED = 'true';
    process.env.NODE_ENV = 'test';
    broadcastCacheInvalidation('shipments');
    expect(poolQuery).not.toHaveBeenCalled();
  });
});

describe('cache sync: listening', () => {
  it('LISTENs on a connection of its own and turns a notification into a handler call', async () => {
    const handler = vi.fn();
    onCacheSyncSignal('shipments', handler);
    await startCacheSyncListener();
    expect(clients[0].query).toHaveBeenCalledWith(`LISTEN ${CACHE_SYNC_CHANNEL}`);
    clients[0].emit('notification', { channel: CACHE_SYNC_CHANNEL, payload: JSON.stringify({ node: 'peer', scope: 'shipments' }) });
    expect(handler).toHaveBeenCalledTimes(1);
    clients[0].emit('notification', { channel: 'some_other_channel', payload: JSON.stringify({ node: 'peer', scope: 'shipments' }) });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('after a dropped connection it reconnects, and clears everything once because signals were missed', async () => {
    const shipments = vi.fn();
    const trucking = vi.fn();
    onCacheSyncSignal('shipments', shipments);
    onCacheSyncSignal('trucking', trucking);
    await startCacheSyncListener();
    expect(shipments).not.toHaveBeenCalled();
    clients[0].emit('error', new Error('connection terminated'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(clients).toHaveLength(2);
    expect(shipments).toHaveBeenCalledTimes(1);
    expect(trucking).toHaveBeenCalledTimes(1);
  });

  it('a database that is down at start does not throw; it keeps retrying', async () => {
    failConnects.count = 1;
    await expect(startCacheSyncListener()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(5000);
    expect(clients.length).toBeGreaterThanOrEqual(2);
  });

  it('CACHE_SYNC_ENABLED=false: no connection at all', async () => {
    process.env.CACHE_SYNC_ENABLED = 'false';
    await startCacheSyncListener();
    expect(clients).toHaveLength(0);
  });
});
