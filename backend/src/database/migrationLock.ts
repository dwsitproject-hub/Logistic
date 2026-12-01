/**
 * One migration run at a time, across every backend node (HA).
 *
 * docker-entrypoint.sh runs the migrations at every container start. Two nodes started together (a deploy, a failover, an autoscale) would both read "not applied yet" and both
 * run the same DDL: a unique-violation at best, a half-applied migration at worst. A session-level advisory lock makes the second wait; when it gets the lock the first run
 * has recorded its files, so it finds nothing left to apply. The lock is held on one pooled client for the whole run and released with the session when the process exits.
 */
import type { Pool, PoolClient } from 'pg';

/** The advisory-lock key of the migration runner. One constant; no other code takes this key. */
export const MIGRATION_LOCK_KEY = 726001002;

export async function withMigrationLock<T>(
  pool: Pick<Pool, 'connect'>,
  fn: () => Promise<T>,
  log: { info: (message: string) => void } = { info: () => undefined },
): Promise<T> {
  const client: PoolClient = await pool.connect();
  try {
    const free = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [MIGRATION_LOCK_KEY]);
    if (free.rows[0]?.ok !== true) {
      log.info('Another node is running the database migrations; waiting for it to finish...');
      await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    }
    try {
      return await fn();
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => undefined);
    }
  } finally {
    client.release();
  }
}
