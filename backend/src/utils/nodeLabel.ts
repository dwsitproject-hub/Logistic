import os from 'os';

/**
 * The name of this backend node, written on every log line (HA). With two backends behind the load balancer a log line is useless for "which node sent that email" without it.
 * KLIP_NODE_NAME wins (set it per node: klip-be-1, klip-be-2); without it the machine name is used, which inside Docker is the container id, still enough to tell two nodes apart.
 */
export function resolveNodeLabel(env: NodeJS.ProcessEnv = process.env, hostname: () => string = os.hostname): string {
  const configured = String(env.KLIP_NODE_NAME ?? '').trim();
  if (configured) return configured;
  try {
    const host = String(hostname() ?? '').trim();
    return host || 'unknown';
  } catch {
    return 'unknown';
  }
}
