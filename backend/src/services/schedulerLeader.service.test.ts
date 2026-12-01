import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { clients, makeClient, failConnects } = vi.hoisted(() => {
  const clients: any[] = [];
  const failConnects = { count: 0 };
  const makeClient = () => {
    const handlers: Record<string, (e: unknown) => void> = {};
    const c: any = {
      lockAnswers: [] as boolean[],
      connect: vi.fn(async () => {
        if (failConnects.count > 0) {
          failConnects.count -= 1;
          throw new Error('ECONNREFUSED');
        }
      }),
      end: vi.fn(async () => undefined),
      removeAllListeners: vi.fn(),
      on: vi.fn((event: string, fn: (e: unknown) => void) => {
        handlers[event] = fn;
      }),
      emit: (event: string, arg: unknown) => handlers[event]?.(arg),
      query: vi.fn(async (sql: string) => {
        if (sql.includes('pg_try_advisory_lock')) return { rows: [{ ok: c.lockAnswers.length ? c.lockAnswers.shift() : false }] };
        return { rows: [{ '?column?': 1 }] };
      }),
    };
    clients.push(c);
    return c;
  };
  return { clients, makeClient, failConnects };
});

vi.mock('../database/connection', () => ({ createDedicatedClient: () => makeClient() }));
vi.mock('../utils/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import {
  SCHEDULER_LEADER_LOCK_KEY,
  isSchedulerLeader,
  leaderOnly,
  onSchedulerLeaderStartup,
  resetSchedulerLeaderForTests,
  startSchedulerLeaderElection,
  stopSchedulerLeaderElection,
} from './schedulerLeader.service';

const env = { ...process.env };

beforeEach(() => {
  vi.useFakeTimers();
  clients.length = 0;
  failConnects.count = 0;
  resetSchedulerLeaderForTests();
  delete process.env.SCHEDULER_ENABLED;
  delete process.env.SCHEDULER_LEADER_ELECTION;
  process.env.SCHEDULER_LEADER_RETRY_MS = '1000';
});

afterEach(async () => {
  await stopSchedulerLeaderElection();
  resetSchedulerLeaderForTests();
  vi.useRealTimers();
  process.env = { ...env };
});

/** The first client created by the election, with its answers to pg_try_advisory_lock set before the first attempt reads them. */
async function start(answers: boolean[]): Promise<void> {
  const original = clients.length;
  const promise = startSchedulerLeaderElection();
  clients[original].lockAnswers.push(...answers);
  await promise;
}

describe('scheduler leader election', () => {
  it('takes the lock with the application key and leads', async () => {
    const pending = startSchedulerLeaderElection();
    // The client is created synchronously inside the first attempt; give it its answer before the query runs.
    clients[0].lockAnswers.push(true);
    await pending;
    expect(isSchedulerLeader()).toBe(true);
    expect(clients[0].query).toHaveBeenCalledWith('SELECT pg_try_advisory_lock($1) AS ok', [SCHEDULER_LEADER_LOCK_KEY]);
  });

  it('stays a follower while another node holds the lock, and takes over when it is released', async () => {
    await start([false, false, true]);
    expect(isSchedulerLeader()).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(isSchedulerLeader()).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(isSchedulerLeader()).toBe(true);
  });

  it('runs the startup tasks once, on the first time this node leads, and not on a node that never leads', async () => {
    const run = vi.fn();
    onSchedulerLeaderStartup('task', run);
    await start([false]);
    expect(run).not.toHaveBeenCalled();
    clients[0].lockAnswers.push(true);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    // losing and taking the lock again does not repeat boot work
    clients[0].emit('error', new Error('connection terminated'));
    expect(isSchedulerLeader()).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    clients[1].lockAnswers.push(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a failing startup task does not stop the others or the leader', async () => {
    const second = vi.fn();
    onSchedulerLeaderStartup('bad', () => {
      throw new Error('boom');
    });
    onSchedulerLeaderStartup('good', second);
    await start([true]);
    await vi.advanceTimersByTimeAsync(0);
    expect(isSchedulerLeader()).toBe(true);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('loses leadership when the connection drops, and a new connection can lead again', async () => {
    await start([true]);
    expect(isSchedulerLeader()).toBe(true);
    clients[0].emit('error', new Error('terminating connection'));
    expect(isSchedulerLeader()).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(clients).toHaveLength(2);
    clients[1].lockAnswers.push(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(isSchedulerLeader()).toBe(true);
  });

  it('notices a dead connection at the heartbeat even when no error event arrives', async () => {
    await start([true]);
    clients[0].query.mockRejectedValueOnce(new Error('Connection terminated unexpectedly'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(isSchedulerLeader()).toBe(false);
  });

  it('a database that is down at boot does not throw; the node retries', async () => {
    failConnects.count = 1;
    await expect(startSchedulerLeaderElection()).resolves.toBeUndefined();
    expect(isSchedulerLeader()).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(clients.length).toBeGreaterThanOrEqual(2);
  });

  it('SCHEDULER_ENABLED=false: never connects, never leads', async () => {
    process.env.SCHEDULER_ENABLED = 'false';
    await startSchedulerLeaderElection();
    await vi.advanceTimersByTimeAsync(5000);
    expect(clients).toHaveLength(0);
    expect(isSchedulerLeader()).toBe(false);
  });

  it('SCHEDULER_LEADER_ELECTION=false: the old behaviour, leads at once without the database', async () => {
    process.env.SCHEDULER_LEADER_ELECTION = 'false';
    const run = vi.fn();
    onSchedulerLeaderStartup('task', run);
    await startSchedulerLeaderElection();
    expect(isSchedulerLeader()).toBe(true);
    expect(clients).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('gives the lock back at shutdown by closing its connection', async () => {
    await start([true]);
    await stopSchedulerLeaderElection();
    expect(clients[0].end).toHaveBeenCalled();
    expect(isSchedulerLeader()).toBe(false);
  });
});

describe('leaderOnly', () => {
  it('runs the work on the leader and skips it elsewhere', async () => {
    const work = vi.fn(async () => 'done');
    const tick = leaderOnly('job', work);
    expect(await tick()).toBeUndefined();
    expect(work).not.toHaveBeenCalled();
    await start([true]);
    expect(await tick()).toBe('done');
    expect(work).toHaveBeenCalledTimes(1);
  });
});
