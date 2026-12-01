/**
 * BACKEND_API_ONLY (HA, guideline v4 rule R3): behind the load balancer the backend answers /api, the OIDC login routes (/auth/oidc/*, the frontend proxies them) and the health
 * checks, and nothing else. A documentation page on a backend port is a page nobody should reach from outside the app. With the switch on, /api-docs (Swagger UI) is not mounted
 * and answers 404 like any other unknown path. Left unset, the backend serves everything it always did.
 */
export function isBackendApiOnly(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = String(env.BACKEND_API_ONLY ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
}
