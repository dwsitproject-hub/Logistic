import session from 'express-session';
import type { Application } from 'express';
import { query } from '../database/connection';
import logger from '../utils/logger';
import { PgSessionStore } from './pgSessionStore';

function parseSameSite(value: string | undefined): boolean | 'lax' | 'strict' | 'none' {
  const normalized = String(value || 'lax').trim().toLowerCase();
  if (normalized === 'strict') return 'strict';
  if (normalized === 'none') return 'none';
  return 'lax';
}

/**
 * What Express is told to trust as a proxy, from TRUST_PROXY. Behind Cloudflare, the WAF and the ALB the client address is several hops away; trusting the wrong number of hops
 * makes the audit log and the rate limiter see the proxy's address (too few) or lets a visitor forge theirs (too many).
 *   unset / false / 0 / off  no proxy is trusted (a host reached directly)
 *   true / 1                 one hop (what this setting always meant)
 *   2, 3, ...                that many hops, counted from the app
 *   anything else            a comma-separated list of addresses or CIDRs, or Express's names (loopback, linklocal, uniquelocal)
 */
export function parseTrustProxy(raw: string | undefined): number | string | false {
  const value = String(raw ?? '').trim();
  const lower = value.toLowerCase();
  if (!value || lower === 'false' || lower === '0' || lower === 'off' || lower === 'no') return false;
  if (lower === 'true' || lower === 'yes' || lower === 'on') return 1;
  if (/^\d+$/.test(value)) return parseInt(value, 10);
  return value;
}

export function configureTrustProxy(app: Application): void {
  const setting = parseTrustProxy(process.env.TRUST_PROXY);
  if (setting !== false) app.set('trust proxy', setting);
}

/**
 * The key that signs the session cookie. Production must supply SESSION_SECRET (or JWT_SECRET): a built-in fallback is a secret everybody can read in the repository, and a cookie
 * signed with it can be forged. Elsewhere the fallback stays so a fresh checkout starts without configuration.
 */
export function resolveSessionSecret(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.SESSION_SECRET || env.JWT_SECRET;
  if (configured) return configured;
  if (env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET (or JWT_SECRET) must be set in production: the session cookie cannot be signed with a built-in default.');
  }
  logger.warn('SESSION_SECRET and JWT_SECRET are not set; using the development default. Never run like this in production.');
  return 'change-me-session-secret';
}

/**
 * Where sessions live: the database by default, so any backend node can serve any request. SESSION_STORE=memory keeps them in the process (single backend only; a restart logs
 * everybody out). Tests use memory too, so they need no database.
 */
export function createSessionStore(env: NodeJS.ProcessEnv = process.env): session.Store | undefined {
  const choice = String(env.SESSION_STORE || '').trim().toLowerCase();
  if (choice === 'memory' || (!choice && env.NODE_ENV === 'test')) return undefined;
  return new PgSessionStore({ query: (text, params) => query(text, params as any[]) as any });
}

export function createSessionMiddleware(): ReturnType<typeof session> {
  const secret = resolveSessionSecret();
  const secure = process.env.SESSION_COOKIE_SECURE === 'true';
  const sameSite = parseSameSite(process.env.SESSION_COOKIE_SAMESITE);

  return session({
    name: 'klip.sid',
    secret,
    store: createSessionStore(),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure,
      sameSite,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  });
}
