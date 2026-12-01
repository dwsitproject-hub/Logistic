/**
 * express-session store on PostgreSQL (table http_sessions, migration 276), so every backend node sees the same login sessions.
 *
 * Costs, because a session is read on every request that carries the cookie: one primary-key SELECT per request, and a write only when the session changed (login, logout,
 * the OIDC handshake) or, at most once per TOUCH_EVERY_MS per session, when the sliding 7-day expiry is extended. A request with a Bearer token and no cookie never reads it.
 */
import session from 'express-session';

export interface SessionDb {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
}

const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** A session is re-written for expiry at most this often, so a busy user is not one UPDATE per request. */
const TOUCH_EVERY_MS = 5 * 60 * 1000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;

type Callback<T = void> = (error?: unknown, result?: T) => void;

export class PgSessionStore extends session.Store {
  private ready: Promise<void> | null = null;
  private pruneTimer: NodeJS.Timeout | null = null;

  constructor(private readonly db: SessionDb, options: { prune?: boolean } = {}) {
    super();
    if (options.prune !== false) {
      this.pruneTimer = setInterval(() => void this.prune(), PRUNE_EVERY_MS);
      this.pruneTimer.unref?.();
    }
  }

  /** Creates the table when the migration has not run (idempotent, once per process); never blocks a later call after a failure. */
  private ensureTable(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        await this.db.query(`CREATE TABLE IF NOT EXISTS http_sessions (sid VARCHAR(255) PRIMARY KEY, sess JSONB NOT NULL, expire TIMESTAMPTZ NOT NULL)`);
        await this.db.query(`CREATE INDEX IF NOT EXISTS ix_http_sessions_expire ON http_sessions (expire)`);
      })().catch((error) => {
        this.ready = null;
        throw error;
      });
    }
    return this.ready;
  }

  private expiry(sess: session.SessionData): Date {
    const expires = sess?.cookie?.expires;
    const at = expires ? new Date(expires as unknown as string | number | Date) : null;
    return at && !Number.isNaN(at.getTime()) ? at : new Date(Date.now() + DEFAULT_TTL_MS);
  }

  get(sid: string, callback: Callback<session.SessionData | null>): void {
    this.ensureTable()
      .then(() => this.db.query(`SELECT sess FROM http_sessions WHERE sid = $1 AND expire > NOW()`, [sid]))
      .then((res) => callback(null, (res.rows[0]?.sess as session.SessionData | undefined) ?? null))
      .catch((error) => callback(error));
  }

  set(sid: string, sess: session.SessionData, callback?: Callback): void {
    this.ensureTable()
      .then(() =>
        this.db.query(
          `INSERT INTO http_sessions (sid, sess, expire) VALUES ($1, $2::jsonb, $3)
           ON CONFLICT (sid) DO UPDATE SET sess = EXCLUDED.sess, expire = EXCLUDED.expire`,
          [sid, JSON.stringify(sess), this.expiry(sess)],
        ),
      )
      .then(() => callback?.())
      .catch((error) => callback?.(error));
  }

  destroy(sid: string, callback?: Callback): void {
    this.ensureTable()
      .then(() => this.db.query(`DELETE FROM http_sessions WHERE sid = $1`, [sid]))
      .then(() => callback?.())
      .catch((error) => callback?.(error));
  }

  /** Sliding expiry: written only when the stored expiry is more than TOUCH_EVERY_MS behind the new one, so most requests cost no write. */
  touch(sid: string, sess: session.SessionData, callback?: Callback): void {
    this.ensureTable()
      .then(() =>
        this.db.query(`UPDATE http_sessions SET expire = $2 WHERE sid = $1 AND expire < $2::timestamptz - ($3::int * INTERVAL '1 millisecond')`, [
          sid,
          this.expiry(sess),
          TOUCH_EVERY_MS,
        ]),
      )
      .then(() => callback?.())
      .catch((error) => callback?.(error));
  }

  /** Removes expired rows. Best effort: a failed prune is retried at the next interval. */
  async prune(): Promise<void> {
    try {
      await this.ensureTable();
      await this.db.query(`DELETE FROM http_sessions WHERE expire < NOW()`);
    } catch {
      // Expired rows are ignored on read; a missed prune only leaves them a little longer.
    }
  }
}
