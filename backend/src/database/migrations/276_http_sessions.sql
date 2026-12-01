-- Login sessions in the database instead of one server's memory (HA: two or more backends behind a load balancer).
--
-- express-session kept the session (cookie klip.sid) in the process, so a request that landed on the OTHER backend had no session (a 401 or a failed SSO callback, because the
-- OIDC state and nonce live in the session too). The sessions now live here and every node reads the same rows. The same table is also what a DR node starts from, as it
-- is copied with the rest of the database.
--
-- sid is the session id express-session issues; sess is its JSON (userId, the OIDC state while a login is in flight); expire is when the cookie lapses. The store (middleware/
-- pgSessionStore.ts) prunes expired rows on a timer and ignores them on read. SESSION_STORE=memory keeps the old behaviour on a host that must not use this table.
-- IF NOT EXISTS: the store also creates it on first use, so a database that skipped this migration still works.

CREATE TABLE IF NOT EXISTS http_sessions (
  sid    VARCHAR(255) PRIMARY KEY,
  sess   JSONB       NOT NULL,
  expire TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_http_sessions_expire ON http_sessions (expire);
