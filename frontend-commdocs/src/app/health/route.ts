/**
 * Load balancer health check for the Commercial Documents frontend (HA): the ALB sends `HEAD /health` and expects 200 while this Next.js server is up. It touches nothing
 * else, so a slow backend or database never takes a frontend node out of rotation. Not authenticated, not cached, and it carries no data.
 * Same contract as frontend/src/app/health/route.ts (the KLIP frontend).
 */
export const dynamic = 'force-dynamic'

const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }

export function GET(): Response {
  return new Response('OK', { status: 200, headers })
}

export function HEAD(): Response {
  return new Response(null, { status: 200, headers })
}
