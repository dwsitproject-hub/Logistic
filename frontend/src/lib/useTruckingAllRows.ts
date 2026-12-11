'use client'

import { useEffect, useState } from 'react'
import api from '@/lib/api'
import type { TruckingViewRow } from '@/lib/truckingSupplierViews'

const PAGE_SIZE = 500
const MAX_PAGES = 40

/**
 * Every row of the Trucking list for the page's current filters, fetched page by page (500 a page) from the same /trucking endpoint the By PO table
 * uses, with the full SAP join so Contract Qty and OS are the table's own. Refetches when `depKey` changes (the filters, not the sort or page).
 * `scopes` are fetched one after the other and merged (By Supplier asks for the three open stages only, which skips the Completed rows: ~85% of the list).
 */
export function useTruckingAllRows(
  enabled: boolean,
  depKey: string,
  scopes: readonly string[],
  buildPageParams: (scope: string, page: number) => URLSearchParams,
): { rows: TruckingViewRow[]; loading: boolean; error: string | null; truncated: boolean } {
  const [state, setState] = useState<{ rows: TruckingViewRow[]; loading: boolean; error: string | null; truncated: boolean }>({
    rows: [],
    loading: false,
    error: null,
    truncated: false,
  })

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    setState((s) => ({ ...s, loading: true, error: null }))
    ;(async () => {
      try {
        const all: TruckingViewRow[] = []
        const seen = new Set<string>()
        let truncated = false
        for (const scope of scopes) {
          let page = 1
          let totalPages = 1
          do {
            const res = await api.get(`/trucking?${buildPageParams(scope, page).toString()}`)
            const data = res.data?.data
            for (const row of (data?.truckingOperations as TruckingViewRow[]) ?? []) {
              const key = String(row.id ?? `${row.contract_number}|${row.po_number}`)
              if (seen.has(key)) continue
              seen.add(key)
              all.push(row)
            }
            totalPages = Number(data?.pagination?.totalPages ?? 1)
            page += 1
          } while (page <= totalPages && page <= MAX_PAGES && !cancelled)
          if (totalPages > MAX_PAGES) truncated = true
          if (cancelled) return
        }
        if (!cancelled) setState({ rows: all, loading: false, error: null, truncated })
      } catch (e) {
        if (!cancelled) setState({ rows: [], loading: false, error: 'Failed to load the trucking rows', truncated: false })
      }
    })()
    return () => {
      cancelled = true
    }
    // buildPageParams is rebuilt on every render; depKey carries the filters it reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, depKey])

  return state
}

export { PAGE_SIZE as TRUCKING_ALL_ROWS_PAGE_SIZE }
