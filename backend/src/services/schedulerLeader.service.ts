/**
 * Which backend node runs the schedules (HA: two or more backends behind a load balancer).
 *
 * Every node registers the cron expressions, but a tick only does its work on the LEADER: the one node that holds a Postgres session-level advisory lock. Two backends
 * would otherwise both send the 07:00 ETA reminder mail, both pull SAP at 06:00, both poll JPS and DHM, and both rebuild the same snapshots. The lock lives on a connection
 * of its own (not the pool, which recycles connections and would silently drop it): when the leader's process dies the database frees the lock and the next node to retry
 * takes over, so there is no failover to operate and nothing to configure per node.
 *
 * What stays on EVERY node: in-memory page-cache warmers (each node has its own memory) and the SAP-folder reachability check (each node has its own mount).
 * What moves to the leader: everything that writes shared state or has an outside effect (mail, SAP import, JPS/DHM calls, snapshot rebuilds) - see `onSchedulerLeaderStartup`
 * for the work that used to run once at boot.
 *
 * Environment (all optional):
 *   SCHEDULER_ENABLED=false           this node never leads and runs no schedule (a node that must not run jobs, e.g. a standby or DR node)
 *   SCHEDULER_LEADER_ELECTION=false   the old behaviour: this node is always the leader (the rollback switch; only ever correct with ONE backend)
 *   SCHEDULER_LEADER_RETRY_MS         how often a non-leader retries and the leader checks its connection (default 15000)
 */
import type { Client } from 'pg';
import { createDedicatedClient } from '../database/connection';
import logger from '../utils/logger';

/** The advisory-lock key. One constant for the whole application; no other code takes this key. */
export const SCHEDULER_LEADER_LOCK_KEY = 726001001;

const DEFAULT_RETRY_MS = 15_000;

interface StartupTask {
  name: string;
  run: () => void | Promise<void>;
}

let leader = false;
let started = false;
let stopped = false;
let busy = false;
let client: Client | null = null;
let timer: NodeJS.Timeout | null = null;
let startupTasksRan = false;
const startupTasks: StartupTask[] = [];

function envFlag(name: string, fallback: boolean): boolean {
  const raw = String(process.env[name] ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  return !(raw === 'false' || raw === '0' || raw === 'off' || raw === 'no');
}

/** False on a node that must run no schedule at all (SCHEDULER_ENABLED=false). */
export function isSchedulerEnabled(): boolean {
  return envFlag('SCHEDULER_ENABLED', true);
}

function retryMs(): number {
  const n = parseInt(process.env.SCHEDULER_LEADER_RETRY_MS || '', 10);
  return Number.isFinite(n) && n >= 1000 ? n : DEFAULT_RETRY_MS;
}

/** True while THIS node holds the leader lock (or leader election is switched off and it is the only node). */
export function isSchedulerLeader(): boolean {
  return leader;
}

/**
 * Wraps the body of a cron tick so it runs only on the leader. A node that is not the leader skips the tick silently (debug level): with two nodes that is every tick on one of them.
 */
export function leaderOnly<T>(name: string, fn: () => Promise<T> | T): () => Promise<T | undefined> {
  return async () => {
    if (!leader) {
      logger.debug('Scheduler tick skipped, this node is not the leader', { job: name });
      return undefined;
    }
    return fn();
  };
}

/**
 * Work that used to run once at boot and touches shared state (marking interrupted SAP imports failed, rebuilding stale snapshots, the pre-planned groups). It now runs ONCE per
 * process, the first time this node becomes the leader - so with two nodes only one runs it, and a node that takes over from a dead leader still does. Registered before
 * the election starts; one registered later runs at once when the node already leads.
 */
export function onSchedulerLeaderStartup(name: string, run: () => void | Promise<void>): void {
  startupTasks.push({ name, run });
  if (leader && startupTasksRan) void runTask({ name, run });
}

async function runTask(task: StartupTask): Promise<void> {
  try {
    await task.run();
  } catch (error) {
    // A startup task must never stop the leader or the boot; each one logs its own failures.
    logger.warn('Scheduler leader startup task failed', { task: task.name, error: error instanceof Error ? error.message : String(error) });
  }
}

function runStartupTasks(): void {
  if (startupTasksRan) return;
  startupTasksRan = true;
  // Together, as they ran at boot before: each was already an independent background job.
  for (const task of startupTasks) void runTask(task);
}

function becomeLeader(): void {
  leader = true;
  logger.info('Scheduler leader: this node now runs the schedules');
  runStartupTasks();
}

function loseLeadership(reason: unknown): void {
  const wasLeader = leader;
  leader = false;
  const dead = client;
  client = null;
  if (dead) {
    dead.removeAllListeners('error');
    dead.on('error', () => undefined);
    void dead.end().catch(() => undefined);
  }
  if (wasLeader) {
    logger.warn('Scheduler leader: lock lost, this node stops running the schedules until it takes the lock again', {
      reason: reason instanceof Error ? reason.message : String(reason),
    });
  }
}

async function attempt(): Promise<void> {
  if (stopped || busy) return;
  busy = true;
  try {
    if (!client) {
      const fresh = createDedicatedClient('klip-scheduler-leader');
      // A dropped connection ends the session, which frees the lock on the database side: the next node to try becomes the leader.
      fresh.on('error', (error) => {
        if (client === fresh) loseLeadership(error);
      });
      await fresh.connect();
      client = fresh;
    }
    if (!leader) {
      const res = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [SCHEDULER_LEADER_LOCK_KEY]);
      if (res.rows[0]?.ok === true) becomeLeader();
    } else {
      // Heartbeat: a connection that died without an event shows here, within one interval.
      await client.query('SELECT 1');
    }
  } catch (error) {
    loseLeadership(error);
  } finally {
    busy = false;
  }
}

/**
 * Starts the election. Resolves after the first attempt, so on a single node the schedules are live (and the startup tasks running) before the caller goes on. Never throws: a
 * database that is down at boot just means this node retries every interval.
 */
export async function startSchedulerLeaderElection(): Promise<void> {
  if (started) return;
  started = true;
  stopped = false;
  if (!isSchedulerEnabled()) {
    logger.info('Scheduler is disabled on this node (SCHEDULER_ENABLED=false): no schedule runs here');
    return;
  }
  if (!envFlag('SCHEDULER_LEADER_ELECTION', true)) {
    logger.warn('Scheduler leader election is OFF (SCHEDULER_LEADER_ELECTION=false): this node always runs the schedules. Correct only with ONE backend.');
    becomeLeader();
    return;
  }
  await attempt();
  timer = setInterval(() => void attempt(), retryMs());
  timer.unref?.();
}

/** Gives the lock back at shutdown, so the other node takes over at its next attempt instead of waiting for the connection to time out. */
export async function stopSchedulerLeaderElection(): Promise<void> {
  stopped = true;
  if (timer) clearInterval(timer);
  timer = null;
  const wasLeader = leader;
  leader = false;
  const closing = client;
  client = null;
  if (closing) {
    closing.removeAllListeners('error');
    closing.on('error', () => undefined);
    await closing.end().catch(() => undefined);
  }
  if (wasLeader) logger.info('Scheduler leader: lock released at shutdown');
}

/** For tests: forget everything. */
export function resetSchedulerLeaderForTests(): void {
  leader = false;
  started = false;
  stopped = false;
  busy = false;
  client = null;
  if (timer) clearInterval(timer);
  timer = null;
  startupTasksRan = false;
  startupTasks.length = 0;
}
