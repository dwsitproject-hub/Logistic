'use client'

import { useEffect, useState } from 'react'
import api from '@/lib/api'

/**
 * Asks the server for a Trucking view it can answer from the stage snapshot (GET /trucking/supplier-view, /trucking/daily-incoming-summary).
 * `unavailable` means the snapshot cannot answer this scope (a filter it does not hold, snapshot not built yet) or the request failed: the page then
 * falls back to paging the live list. Refetches when `depKey` changes.
 */
export function useTruckingSnapshotView<T>(
  enabled: boolean,
  depKey: string,
  url: string,
): { rows: T[] | null; loading: boolean; unavailable: boolean } {
  const [state, setState] = useState<{ rows: T[] | null; loading: boolean; unavailable: boolean }>({ rows: null, loading: false, unavailable: false })

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    setState((s) => ({ ...s, loading: true, unavailable: false }))
    api
      .get(url)
      .then((res) => {
        if (cancelled) return
        const data = res.data?.data as { snapshot?: boolean; rows?: T[] } | undefined
        if (data?.snapshot && Array.isArray(data.rows)) setState({ rows: data.rows, loading: false, unavailable: false })
        else setState({ rows: null, loading: false, unavailable: true })
      })
      .catch(() => {
        if (!cancelled) setState({ rows: null, loading: false, unavailable: true })
      })
    return () => {
      cancelled = true
    }
    // `url` is derived from the same filters as depKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, depKey])

  return state
}
