'use client'

import { RefreshCw } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { dismissConnectionNotice, getConnectionState, subscribeConnection } from '@/lib/connectionMonitor'

/**
 * Top notice driven by the connection monitor (src/lib/connectionMonitor.ts): "can't reach the server" while it is away, and, once it is back, an offer to reload the page so
 * the lists and filters that failed to load while it was away are filled in again. Nothing reloads by itself (someone may be typing in a form).
 * `suppressLost`: the permissions banner already says it when the page could not even load its permissions, so the two never stack.
 */
export function ConnectionBanner({ suppressLost = false }: { suppressLost?: boolean }) {
  const state = useSyncExternalStore(subscribeConnection, getConnectionState, () => 'ok' as const)

  if (state === 'lost' && !suppressLost) {
    return (
      <div role="status" className="fixed inset-x-0 top-0 z-[70] border-b border-amber-300 bg-amber-50 py-1.5 text-center text-sm text-amber-900">
        Can&apos;t reach the server right now. Retrying automatically; you stay signed in.
      </div>
    )
  }

  if (state === 'restored') {
    return (
      <div
        role="status"
        className="fixed inset-x-0 top-0 z-[70] flex items-center justify-center gap-3 border-b border-emerald-300 bg-emerald-50 py-1.5 text-sm text-emerald-900"
      >
        <span>The connection is back. Some data on this page may be missing.</span>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="inline-flex items-center gap-1.5 rounded border border-emerald-400 bg-white px-2 py-0.5 font-medium hover:bg-emerald-100"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          Reload page
        </button>
        <button type="button" onClick={dismissConnectionNotice} className="text-emerald-800 underline hover:no-underline">
          Dismiss
        </button>
      </div>
    )
  }

  return null
}
