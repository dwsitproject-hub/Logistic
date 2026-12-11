'use client'

import { useEffect, useMemo, useState } from 'react'
import api from '@/lib/api'
import type { ContractPaymentStatus } from '@/lib/contractPaymentStatus'

/**
 * Payment Status of the contracts on the page being shown. The list queries stay as they are: this asks for the contracts on screen only
 * (GET /contracts/payment-status), remembers what it learned, and fetches just the numbers it has not seen. A failed request leaves the cells empty.
 */
const known = new Map<string, ContractPaymentStatus>()
const CHUNK = 200

export function useContractPaymentStatuses(contractNumbers: string[]): Record<string, ContractPaymentStatus> {
  const [version, setVersion] = useState(0)
  const key = useMemo(() => [...new Set(contractNumbers.filter(Boolean))].sort().join('\u0001'), [contractNumbers])

  useEffect(() => {
    const wanted = key ? key.split('\u0001') : []
    const missing = wanted.filter((n) => !known.has(n))
    if (missing.length === 0) return
    let cancelled = false
    ;(async () => {
      for (let i = 0; i < missing.length; i += CHUNK) {
        const part = missing.slice(i, i + CHUNK)
        try {
          const res = await api.get('/contracts/payment-status', { params: { numbers: part.join(',') } })
          const data = (res.data as { data?: Record<string, ContractPaymentStatus> })?.data ?? {}
          for (const n of part) known.set(n, data[n] ?? '-')
        } catch {
          // leave them unknown; the next page or reload asks again
        }
      }
      if (!cancelled) setVersion((v) => v + 1)
    })()
    return () => {
      cancelled = true
    }
  }, [key])

  return useMemo(() => {
    void version
    const out: Record<string, ContractPaymentStatus> = {}
    for (const n of key ? key.split('\u0001') : []) {
      const v = known.get(n)
      if (v) out[n] = v
    }
    return out
  }, [key, version])
}
