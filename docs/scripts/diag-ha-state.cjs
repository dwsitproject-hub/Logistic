/*
 * READ-ONLY: the state of the backend nodes when more than one runs behind a load balancer (HA).
 *
 *   cd /opt/klip && git fetch origin SIT --quiet && git show origin/SIT:docs/scripts/diag-ha-state.cjs | docker exec -i klip-backend node -
 *   (production: the same with origin/main). Run it on ANY backend node; it reads the shared database, so every node gives the same answer.
 *
 * It answers, without touching anything:
 *   1. Who is the scheduler leader? (the one connection holding the advisory lock 726001001, with the address it connects from)
 *   2. How many nodes are listening for cache signals? (one connection per node, application_name klip-cache-sync)
 *   3. Are the login sessions in the database, and how many are live? (table http_sessions)
 *   4. Is a migration running right now? (advisory lock 726001002)
 *   5. How many connections each node holds, against max_connections (two nodes double the pool: DB_POOL_MAX is per node).
 * A healthy two-node setup shows exactly 1 leader, 2 cache listeners, sessions > 0, and a connection total well under max_connections.
 */
const path = require('path');
const dist = (p) => require(path.join(process.cwd(), 'dist', p));

const line = (s = '') => console.log(s);
const head = (s) => {
  line();
  line(`== ${s}`);
};

(async () => {
  const pool = dist('database/connection').default;
  try {
    head('1. scheduler leader (advisory lock 726001001)');
    const lock = await pool.query(
      `SELECT l.pid, a.client_addr::text AS client_addr, a.application_name, a.backend_start, a.state
         FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE l.locktype = 'advisory' AND l.objid = 726001001 AND l.granted
          AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
    );
    // Advisory locks belong to ONE database, but pg_locks and pg_stat_activity span the whole instance. On a shared RDS (the pilot's klip_pilot sits beside SIT's klip_db) a query
    // without this filter also counts SIT's leader and listener and reports a false "more than one holder" (seen 2026-12-08). Every query below is limited to this database.
    if (lock.rows.length === 0) line('  NO LEADER: no node holds the lock. Schedules are not running anywhere. (A node that boots, or the next retry within 15 s, takes it.)');
    for (const r of lock.rows) line(`  leader: pid ${r.pid} from ${r.client_addr || 'local'}  app=${r.application_name}  since ${new Date(r.backend_start).toISOString().slice(0, 19)}Z`);
    if (lock.rows.length > 1) line('  PROBLEM: more than one holder. The key is session-level exclusive, so this should be impossible; check for another application using the same key.');
    const waiting = await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = 'klip-scheduler-leader' AND datname = current_database()`);
    line(`  nodes competing for the lock (open klip-scheduler-leader connections): ${waiting.rows[0].n}   (expected: one per node with SCHEDULER_ENABLED not false)`);

    head('2. cache sync listeners');
    const listen = await pool.query(`SELECT client_addr::text AS client_addr, backend_start FROM pg_stat_activity WHERE application_name = 'klip-cache-sync' AND datname = current_database() ORDER BY backend_start`);
    line(`  ${listen.rows.length} listening   (expected: one per node)`);
    for (const r of listen.rows) line(`   - ${r.client_addr || 'local'} since ${new Date(r.backend_start).toISOString().slice(0, 19)}Z`);

    head('3. login sessions');
    const sessions = await pool.query(`SELECT to_regclass('public.http_sessions') AS t`);
    if (!sessions.rows[0].t) {
      line('  table http_sessions does not exist: migration 276 has not run (the store creates it on first use; if it still does not exist, sessions are in memory: SESSION_STORE=memory?)');
    } else {
      const s = await pool.query(`SELECT count(*) FILTER (WHERE expire > NOW())::int AS live, count(*) FILTER (WHERE expire <= NOW())::int AS expired FROM http_sessions`);
      line(`  live ${s.rows[0].live}, expired and waiting to be pruned ${s.rows[0].expired}`);
    }

    head('4. migration lock (726001002)');
    const mig = await pool.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid = 726001002 AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
    line(mig.rows[0].n > 0 ? '  a migration is running right now' : '  no migration running');

    head('5. connections');
    const max = await pool.query(`SHOW max_connections`);
    const conns = await pool.query(
      `SELECT COALESCE(client_addr::text, 'local') AS client, count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() GROUP BY 1 ORDER BY n DESC`,
    );
    const total = conns.rows.reduce((sum, r) => sum + r.n, 0);
    line(`  this database: ${total} connections, server max_connections ${max.rows[0].max_connections} (every application on the instance shares it)`);
    for (const r of conns.rows) line(`   - ${r.client}: ${r.n}`);
  } catch (error) {
    console.error('diag failed:', error && error.message);
    process.exitCode = 1;
  } finally {
    await pool.end().catch(() => undefined);
  }
})();
