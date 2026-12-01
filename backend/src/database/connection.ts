import fs from 'fs';
import { Client, Pool, PoolClient, QueryResult } from 'pg';
import dotenv from 'dotenv';
import logger from '../utils/logger';
import { isTransientDbError, transientRetryDelayMs } from './transientDbError';

dotenv.config();

/** Warn or fail when production points at co-located Postgres (BE fork misconfig). */
export function assertProductionDbHost(): void {
  if (process.env.NODE_ENV !== 'production') return;

  const host = (process.env.DB_HOST || '').trim().toLowerCase();
  const localHosts = new Set(['postgres', 'klip-postgres', 'localhost', '127.0.0.1', '::1']);
  if (!localHosts.has(host)) return;

  const msg =
    `Production DB_HOST=${process.env.DB_HOST} points at co-located Postgres. ` +
    'SIT must use the dedicated remote DB (Aliyun RDS). ' +
    'Writes to klip-postgres on the BE host create a fork that requires manual migration.';

  logger.error(msg);
  if (process.env.KLIP_FAIL_ON_LOCAL_DB === 'true') {
    throw new Error(msg);
  }
}

assertProductionDbHost();

const poolMax = parseInt(process.env.DB_POOL_MAX || '40', 10);
const poolConnectionTimeoutMs = parseInt(
  process.env.DB_POOL_CONNECTION_TIMEOUT_MS ||
    process.env.DB_CONNECTION_TIMEOUT_MS ||
    '10000',
  10,
);

/**
 * TLS to the database, from DB_SSL (the libpq sslmode names): unset / disable = none (what every host did before); require / true = encrypted, certificate NOT checked
 * (libpq sslmode=require, what ApsaraDB expects); verify-ca / verify-full = encrypted and the certificate checked against DB_SSL_CA_FILE (a PEM path) or the system roots.
 * A managed database (ApsaraDB PostgreSQL HA) is reached over TLS; a container on the same Docker network is not.
 */
export function dbSslConfig(env: NodeJS.ProcessEnv = process.env): false | { rejectUnauthorized: boolean; ca?: string } {
  const mode = String(env.DB_SSL || '').trim().toLowerCase();
  if (!mode || mode === 'disable' || mode === 'false' || mode === '0' || mode === 'off') return false;
  if (mode === 'verify-ca' || mode === 'verify-full') {
    const caFile = String(env.DB_SSL_CA_FILE || '').trim();
    return { rejectUnauthorized: true, ...(caFile ? { ca: fs.readFileSync(caFile, 'utf8') } : {}) };
  }
  return { rejectUnauthorized: false };
}

const baseDbConfig = {
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432'),
  database: process.env.DB_NAME || 'klip_db',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD,
  max: Number.isFinite(poolMax) && poolMax > 0 ? poolMax : 40,
  idleTimeoutMillis: 30000,
  // Time allowed to acquire a pool slot AND finish the TCP + auth handshake.
  // 2s was written when Postgres was a container on the same Docker network
  // (sub-millisecond). On SIT the DB is Aliyun RDS (remote hostname :5432),
  // where a network hop plus any pool contention exceeds 2s and the
  // request fails with "Connection terminated due to connection timeout" - observed
  // on staging 2026-07-31. Env-overridable so a slow link can be tuned without a
  // code change; the default is generous rather than tight because the failure mode
  // of being too low is a user-visible 500, while being too high only delays an
  // error that was going to happen anyway.
  connectionTimeoutMillis:
    Number.isFinite(poolConnectionTimeoutMs) && poolConnectionTimeoutMs > 0
      ? poolConnectionTimeoutMs
      : 10000,
  // Keep idle sockets alive across the network hop. Without this, NAT / firewall
  // idle timeouts silently drop connections that the pool still believes are good;
  // the next use surfaces ECONNRESET on an idle client (see the 'error' handler).
  keepAlive: true,
  keepAliveInitialDelayMillis: 10000,
  // Disable PostgreSQL JIT compilation for this app's connections. The generated
  // list/report queries contain hundreds of expressions, which trips the JIT cost
  // thresholds and makes Postgres spend most of the query time LLVM-compiling them
  // on EVERY execution (measured: trucking list 11.7s -> 2.3s with jit off; JIT was
  // ~9.7s of it). JIT only changes how the executor evaluates expressions, never
  // query results or plans, so this is a pure latency win for our workload.
  options: '-c jit=off',
};

const pool = new Pool({ ...baseDbConfig, ssl: dbSslConfig() });

/**
 * A connection of its own, outside the pool, for what must live as long as the process: a session-level advisory lock (the scheduler leader), or LISTEN. A pooled client can
 * be recycled and would silently drop either. The caller owns it: connect(), handle 'error', and end() it.
 * `applicationName` shows in pg_stat_activity, so a person can tell which connection is the scheduler leader (docs/scripts/diag-ha-state.cjs).
 */
export function createDedicatedClient(applicationName = 'klip-dedicated'): Client {
  return new Client({ ...baseDbConfig, ssl: dbSslConfig(), application_name: applicationName });
}

pool.on('connect', () => {
  logger.info('Database connected successfully');
});

/**
 * Idle-client error handler.
 *
 * This used to call process.exit(-1), which killed the whole API whenever a single
 * pooled connection died while idle. That was survivable when Postgres was a
 * container on the same Docker network, because an idle socket there effectively
 * never breaks. With the DB on a separate VM, the network path drops idle
 * connections routinely, so every drop took the entire backend down; Docker
 * restarted it and every in-flight request failed, login included (observed on
 * staging 2026-07-31: 79 connection-error log entries across idle-client errors,
 * connection timeouts and ECONNRESETs, plus a process restart 13 minutes after
 * deploy, with the DB itself healthy and reachable throughout).
 *
 * `pg` already removes the failed client from the pool and creates a fresh one on
 * the next checkout, so there is nothing for the process to recover from - exiting
 * bought no safety and cost availability. We log at error level so the volume stays
 * visible: a steady stream here means the network path is dropping connections and
 * is worth investigating, even though it no longer causes an outage.
 */
export const handleIdlePoolError = (err: Error): void => {
  logger.error('Unexpected error on idle client (connection dropped, pool will recover)', err);
};

pool.on('error', handleIdlePoolError);

export const QUERY_TRANSIENT_MAX_ATTEMPTS = 3;

/** Retry pool.query on transient connection failures (staging DB is a separate VM). */
export async function runPoolQueryWithRetry(
  run: () => Promise<QueryResult>,
  options?: {
    maxAttempts?: number;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<QueryResult> {
  const maxAttempts = options?.maxAttempts ?? QUERY_TRANSIENT_MAX_ATTEMPTS;
  const sleep = options?.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !isTransientDbError(error)) {
        throw error;
      }
      const delay = transientRetryDelayMs(attempt);
      logger.warn(
        `Transient DB error on query (attempt ${attempt}/${maxAttempts}), retrying in ${delay}ms...`,
        { message: (error as Error).message },
      );
      await sleep(delay);
    }
  }

  throw lastError;
}

export const query = async (text: string, params?: any[]): Promise<QueryResult> => {
  const start = Date.now();
  try {
    const res = await runPoolQueryWithRetry(() => pool.query(text, params));
    const duration = Date.now() - start;
    logger.debug('Executed query', { text, duration, rows: res.rowCount });
    return res;
  } catch (error) {
    logger.error('Query error', { text, error });
    throw error;
  }
};

export const getClient = async (): Promise<PoolClient> => {
  const client = await pool.connect();
  // Checked-out clients can emit 'error' when the network drops mid-request; without a
  // listener Node treats it as fatal and the whole API exits (502 for every caller).
  client.on('error', (err) => {
    logger.error('Unexpected error on checked-out client (connection dropped)', err);
  });
  return client;
};

export default pool;

