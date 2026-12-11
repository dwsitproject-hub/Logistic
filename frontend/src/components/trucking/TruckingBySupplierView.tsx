'use client'

import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react'
import api from '@/lib/api'
import { formatDateDMY } from '@/lib/dateFormat'
import {
  buildSupplierTree,
  collectNodeKeys,
  flattenSupplierTree,
  selectSupplierViewRows,
  type SupplierTreeNode,
  type TruckingViewRow,
} from '@/lib/truckingSupplierViews'

const kg = (v: number) => Math.round(v).toLocaleString('en-US')

const LEVEL_STYLE: Record<SupplierTreeNode['level'], string> = {
  incoterm: 'bg-gray-100 font-semibold',
  group: 'bg-gray-50 font-semibold',
  supplier: 'bg-white font-medium',
  po: 'bg-white',
}
const INDENT: Record<SupplierTreeNode['level'], string> = { incoterm: 'pl-2', group: 'pl-6', supplier: 'pl-10', po: 'pl-14' }

/** Trucking > By Supplier: Franco / Loco POs that are still open, as Incoterm > Group > Supplier > PO with Contract Qty and Outstanding Qty subtotals (kg). */
export function TruckingBySupplierView({
  rows,
  loading,
  error,
  truncated,
}: {
  rows: TruckingViewRow[]
  loading: boolean
  error: string | null
  truncated: boolean
}) {
  const tree = useMemo(() => buildSupplierTree(selectSupplierViewRows(rows)), [rows])
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  // Default: Incoterm and Group open, Supplier folded (the subtotal per supplier is the first thing to read).
  useEffect(() => {
    setCollapsed(new Set(collectNodeKeys(tree, ['supplier'])))
  }, [tree])

  const visible = useMemo(() => flattenSupplierTree(tree, collapsed), [tree, collapsed])
  const [dueByContract, setDueByContract] = useState<Record<string, string | null>>({})

  // Due Date Payment of the contracts that are on screen.
  const wanted = useMemo(
    () => [...new Set(visible.filter((n) => n.level === 'po').map((n) => String(n.row?.contract_number ?? '')).filter(Boolean))],
    [visible],
  )
  useEffect(() => {
    const missing = wanted.filter((n) => !(n in dueByContract))
    if (missing.length === 0) return
    let cancelled = false
    ;(async () => {
      const found: Record<string, string | null> = {}
      for (let i = 0; i < missing.length; i += 200) {
        const part = missing.slice(i, i + 200)
        try {
          const res = await api.get('/contracts/payment-status', { params: { numbers: part.join(','), withDue: '1' } })
          const due = (res.data?.dueDates ?? {}) as Record<string, string | null>
          for (const n of part) found[n] = due[n] ?? null
        } catch {
          // leave them unknown; they are asked again on the next change
        }
      }
      if (!cancelled && Object.keys(found).length > 0) setDueByContract((prev) => ({ ...prev, ...found }))
    })()
    return () => {
      cancelled = true
    }
  }, [wanted, dueByContract])

  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  const expandAll = () => setCollapsed(new Set())
  const collapseAll = () => setCollapsed(new Set(collectNodeKeys(tree, ['incoterm', 'group', 'supplier'])))

  const total = useMemo(
    () => tree.reduce((a, n) => ({ qty: a.qty + n.contractQtyKg, os: a.os + n.outstandingKg, po: a.po + n.poCount }), { qty: 0, os: 0, po: 0 }),
    [tree],
  )

  return (
    <div className="min-h-[480px]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 px-4 py-2 text-xs text-gray-600">
        <span>
          Franco and Loco POs that are still open · <span className="font-semibold tabular-nums">{total.po.toLocaleString('en-US')}</span> POs ·
          Contract Qty {kg(total.qty)} kg · OS {kg(total.os)} kg
        </span>
        <span className="flex items-center gap-3">
          {loading ? <Loader2 className="h-4 w-4 animate-spin text-gray-400" aria-hidden /> : null}
          <button type="button" className="text-blue-700 hover:underline" onClick={expandAll}>
            Expand all
          </button>
          <button type="button" className="text-blue-700 hover:underline" onClick={collapseAll}>
            Collapse all
          </button>
        </span>
      </div>
      {error ? <div className="px-4 py-6 text-sm text-red-600">{error}</div> : null}
      {truncated ? <div className="px-4 py-2 text-xs text-amber-700">Showing the first 20,000 rows only; narrow the filters.</div> : null}
      <div className="max-h-[70vh] overflow-auto">
        <table className="w-full min-w-[1000px] border-collapse text-sm">
          <thead className="sticky top-0 z-10 bg-gray-50 shadow-[0_1px_0_0_#e5e7eb]">
            <tr className="text-left text-xs text-gray-500">
              <th className="px-2 py-2 font-medium">Incoterm / Group / Supplier</th>
              <th className="px-2 py-2 align-bottom font-medium leading-tight whitespace-normal max-w-[6.5rem]">Contract Ext No</th>
              <th className="px-2 py-2 align-bottom font-medium leading-tight whitespace-normal max-w-[6.5rem]">PO</th>
              <th className="px-2 py-2 align-bottom font-medium leading-tight whitespace-normal max-w-[6.5rem]">Trucking Owner</th>
              <th className="px-2 py-2 align-bottom font-medium leading-tight whitespace-normal max-w-[6.5rem]">Due Date Delivery End</th>
              <th className="px-2 py-2 align-bottom font-medium leading-tight whitespace-normal max-w-[6.5rem]">Contract Date</th>
              <th className="px-2 py-2 align-bottom font-medium leading-tight whitespace-normal max-w-[6.5rem]">Cargo Readiness</th>
              <th className="px-2 py-2 align-bottom font-medium leading-tight whitespace-normal max-w-[6.5rem]">Last Receive Date</th>
              <th className="px-2 py-2 align-bottom font-medium leading-tight whitespace-normal max-w-[6.5rem]">Due Date Payment</th>
              <th className="px-2 py-2 text-right align-bottom font-medium leading-tight whitespace-normal max-w-[6.5rem]">Contract Qty (Kg)</th>
              <th className="px-2 py-2 text-right align-bottom font-medium leading-tight whitespace-normal max-w-[6.5rem]">Outstanding Qty (Kg)</th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 && !loading && !error ? (
              <tr>
                <td colSpan={11} className="px-4 py-10 text-center text-gray-500">
                  No open Franco / Loco POs for these filters.
                </td>
              </tr>
            ) : null}
            {visible.map((n) => {
              const r = n.row
              const isPo = n.level === 'po'
              const expandable = n.children.length > 0
              return (
                <tr key={n.key} className={`border-b border-gray-100 ${LEVEL_STYLE[n.level]}`}>
                  <td className={`px-2 py-1.5 ${INDENT[n.level]}`}>
                    {isPo ? null : (
                      <button type="button" className="mr-1 inline-flex align-middle text-gray-500" onClick={() => toggle(n.key)} aria-label={collapsed.has(n.key) ? 'Expand' : 'Collapse'}>
                        {expandable && collapsed.has(n.key) ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      </button>
                    )}
                    {isPo ? null : n.label}
                    {!isPo ? <span className="ml-1 font-normal text-gray-400">({n.poCount})</span> : null}
                  </td>
                  <td className="px-2 py-1.5">{isPo ? n.label : ''}</td>
                  <td className="px-2 py-1.5">{isPo ? (r?.po_number ?? '-') : ''}</td>
                  <td className="px-2 py-1.5">{isPo ? (String(r?.trucking_owner ?? '').trim() || '-') : ''}</td>
                  <td className="px-2 py-1.5">{isPo ? formatDateDMY(r?.delivery_end_date) : ''}</td>
                  <td className="px-2 py-1.5">{isPo ? formatDateDMY(r?.contract_date) : ''}</td>
                  <td className="px-2 py-1.5">{isPo ? formatDateDMY(r?.cargo_readiness_date) : ''}</td>
                  <td className="px-2 py-1.5">{isPo ? formatDateDMY(r?.ata_end_date ?? r?.trucking_completion_date) : ''}</td>
                  <td className="px-2 py-1.5">
                    {isPo ? formatDateDMY(dueByContract[String(r?.contract_number ?? '')] ?? null) : ''}
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{kg(n.contractQtyKg)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{kg(n.outstandingKg)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
