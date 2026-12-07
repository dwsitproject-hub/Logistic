/**
 * How long the backend keeps an idle HTTP connection open (HA, guideline v4 "Platform lessons": the proxy's keepalive must be SHORTER than the server's idle timeout).
 *
 * Node closes an idle keep-alive connection after `keepAliveTimeout`, 5 s by default. The nginx in front keeps its idle upstream connections for 60 s unless told otherwise, so
 * it can write a request onto a connection Node has just closed. A GET is retried on the other backend; a POST (a save) is not, and the user sees one failed save.
 *
 * HTTP_KEEPALIVE_TIMEOUT_MS sets the server's idle timeout. Unset, 0 or not a number: Node's default is left alone (what every host did before). The HA setups set 65000,
 * longer than the nginx's `keepalive_timeout` (10 s in docs/nginx/klip-ha.conf.template) and than an ALB's 60 s default idle timeout.
 */

export interface KeepAliveTarget {
  keepAliveTimeout: number;
  headersTimeout: number;
}

export const MIN_KEEPALIVE_MS = 1_000;
export const MAX_KEEPALIVE_MS = 600_000;

/** The configured value in ms, or null when the setting is absent or unusable (then nothing is changed). */
export function parseKeepAliveMs(raw: string | undefined): number | null {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const ms = parseInt(text, 10);
  if (ms < MIN_KEEPALIVE_MS || ms > MAX_KEEPALIVE_MS) return null;
  return ms;
}

/**
 * Applies HTTP_KEEPALIVE_TIMEOUT_MS to a Node http.Server. `headersTimeout` must stay above `keepAliveTimeout`, or Node closes a connection that is still waiting for its next
 * request (nodejs/node#27363), so it is raised to keepAlive + 1 s when it is not already higher. Returns the value applied, or null when the default was kept.
 */
export function applyHttpKeepAlive(server: KeepAliveTarget, env: NodeJS.ProcessEnv = process.env): number | null {
  const ms = parseKeepAliveMs(env.HTTP_KEEPALIVE_TIMEOUT_MS);
  if (ms === null) return null;
  server.keepAliveTimeout = ms;
  if (server.headersTimeout <= ms) server.headersTimeout = ms + 1_000;
  return ms;
}
