/**
 * Connection monitor: one place that knows "the server could not be reached for a while" and "it is back", so every page benefits without each of them handling it.
 *
 * Why: the shared API layer (api.ts) already repeats a GET three times (about 7 s). A longer outage (both backends down) still lets some calls fail for good, and many
 * pages load their filter lists once on mount and keep an EMPTY list when that call fails (Region/Site, Product, Supplier, ...), with nothing on screen saying so. The user
 * then sees working-looking but empty filters until they press F5 (found in the HA pilot, 2026-12-08).
 *
 * How: when a GET has used up its retries, api.ts calls reportGiveUp(). We ask the health endpoint once. If it answers, the failure was a one-off (a slow request cut by the
 * proxy, for example) and nothing is shown. If it does not, the state becomes 'lost' (a banner says so) and we keep asking until it answers, then 'restored' (the banner offers
 * to reload the page, which refills everything that was loaded while the server was away). Nothing is reloaded by itself: a page may hold a form someone is typing in.
 */

export type ConnectionState = 'ok' | 'lost' | 'restored'

type Probe = () => Promise<boolean>

let state: ConnectionState = 'ok'
let probing = false
let timer: ReturnType<typeof setTimeout> | null = null
let probe: Probe = defaultProbe
const listeners = new Set<() => void>()

/** The health endpoint of the backend, through the same base the API calls use. */
async function defaultProbe(): Promise<boolean> {
  try {
    const base = (process.env.NEXT_PUBLIC_API_URL || '/api').replace(/\/$/, '')
    const res = await fetch(`${base}/health`, { cache: 'no-store', credentials: 'include' })
    return res.ok
  } catch {
    return false
  }
}

function setState(next: ConnectionState): void {
  if (state === next) return
  state = next
  listeners.forEach((l) => l())
}

/** Pause before probe number `n` (0 = the first one after a failed probe): every 3 s for a minute, then every 10 s. */
export function probeDelayMs(n: number): number {
  return Number.isFinite(n) && n >= 20 ? 10000 : 3000
}

async function runProbes(): Promise<void> {
  if (probing) return
  probing = true
  try {
    // The first probe decides whether this is an outage at all.
    if (await probe()) {
      if (state === 'lost') setState('restored')
      return
    }
    setState('lost')
    for (let n = 0; ; n += 1) {
      await new Promise<void>((resolve) => {
        timer = setTimeout(resolve, probeDelayMs(n))
      })
      timer = null
      if (await probe()) {
        setState('restored')
        return
      }
    }
  } finally {
    probing = false
  }
}

/** A GET failed for good (network drop, 502/503/504 after every retry). Cheap to call repeatedly: only one probe loop runs. */
export function reportGiveUp(): void {
  void runProbes()
}

export function getConnectionState(): ConnectionState {
  return state
}

export function subscribeConnection(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The user closed the "connection is back" notice without reloading. */
export function dismissConnectionNotice(): void {
  if (state === 'restored') setState('ok')
}

/** Tests only. */
export function __resetConnectionMonitorForTests(p: Probe = defaultProbe): void {
  if (timer) clearTimeout(timer)
  timer = null
  probing = false
  state = 'ok'
  probe = p
  listeners.clear()
}
