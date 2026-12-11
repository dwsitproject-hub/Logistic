'use client'

import { useEffect, useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import api from '@/lib/api'
import {
  DAILY_INCOMING_MAX_DAYS,
  buildDailyIncomingRows,
  clampDailyIncomingRange,
  dailyIncomingRowsFromSummary,
  dayHeader,
  daysOfRange,
  totalDailyIncoming,
  type DailyIncomingSummaryRow,
  type OperationIncomingKg,
  type TruckingViewRow,
} from '@/lib/truckingSupplierViews'

const mt = (v: number) => Math.round(v).toLocaleString('en-US')

/** Trucking > Daily Incoming: MT received at the mill per supplier and day (WB Receive), for a range of at most 14 days (default: the last 14). */
export function TruckingDailyIncomingView({
  range,
  onRangeChange,
  summary,
  summaryLoading,
  rows,
  loading,
  error,
  truncated,
}: {
  range: { from: string; to: string }
  onRangeChange: (range: { from: string; to: string }) => void
  /** Per supplier + group, from the server's snapshot read; null when the server could not answer (then `rows` are used). */
  summary: DailyIncomingSummaryRow[] | null
  summaryLoading: boolean
  rows: TruckingViewRow[]
  loading: boolean
  error: string | null
  truncated: boolean
}) {
  const days = useMemo(() => daysOfRange(range), [range])
  const [incoming, setIncoming] = useState<Record<string, OperationIncomingKg>>({})
  const [incomingLoading, setIncomingLoading] = useState(false)
  const [incomingError, setIncomingError] = useState<string | null>(null)

  const operationIds = useMemo(() => rows.map((r) => String(r.id ?? '')).filter(Boolean), [rows])

  useEffect(() => {
    // Only the fallback path (the live list) needs the per-operation incoming.
    if (summary) return
    if (operationIds.length === 0) {
      setIncoming({})
      return
    }
    let cancelled = false
    setIncomingLoading(true)
    setIncomingError(null)
    api
      .post('/trucking/daily-incoming', { operationIds, from: range.from, to: range.to })
      .then((res) => {
        if (!cancelled) setIncoming((res.data?.data ?? {}) as Record<string, OperationIncomingKg>)
      })
      .catch(() => {
        if (!cancelled) setIncomingError('Failed to load the daily incoming')
      })
      .finally(() => {
        if (!cancelled) setIncomingLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [summary, operationIds, range.from, range.to])

  const table = useMemo(
    () => (summary ? dailyIncomingRowsFromSummary(summary, days) : buildDailyIncomingRows(rows, incoming, days)),
    [summary, rows, incoming, days],
  )
  const total = useMemo(() => totalDailyIncoming(table, days), [table, days])
  const busy = loading || incomingLoading || summaryLoading

  return (
    <div className="min-h-[480px]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 px-4 py-2 text-xs text-gray-600">
        <span className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1">
            From
            <input
              type="date"
              className="rounded border border-gray-300 px-1.5 py-1 text-xs"
              value={range.from}
              onChange={(e) => e.target.value && onRangeChange(clampDailyIncomingRange({ ...range, from: e.target.value }, 'from'))}
            />
          </label>
          <label className="flex items-center gap-1">
            To
            <input
              type="date"
              className="rounded border border-gray-300 px-1.5 py-1 text-xs"
              value={range.to}
              onChange={(e) => e.target.value && onRangeChange(clampDailyIncomingRange({ ...range, to: e.target.value }, 'to'))}
            />
          </label>
          <span className="text-gray-400">Up to {DAILY_INCOMING_MAX_DAYS} days · MT received (WB Receive) · MTD / YTD up to the last day</span>
        </span>
        {busy ? <Loader2 className="h-4 w-4 animate-spin text-gray-400" aria-hidden /> : null}
      </div>
      {error || incomingError ? <div className="px-4 py-6 text-sm text-red-600">{error ?? incomingError}</div> : null}
      {truncated ? <div className="px-4 py-2 text-xs text-amber-700">Showing the first 20,000 rows only; narrow the filters.</div> : null}
      <div className="max-h-[70vh] overflow-auto">
        <table className="w-full border-collapse text-sm">
          <thead className="sticky top-0 z-10 bg-gray-50 shadow-[0_1px_0_0_#e5e7eb]">
            <tr className="text-xs text-gray-500">
              <th className="px-2 py-2 text-left font-medium">Supplier</th>
              <th className="px-2 py-2 text-left font-medium">Group</th>
              <th className="px-2 py-2 text-left font-medium">Transport Mode</th>
              <th className="px-2 py-2 text-right font-medium">MTD</th>
              <th className="px-2 py-2 text-right font-medium">YTD</th>
              <th className="px-2 py-2 text-right font-semibold">Σ {days.length} Days</th>
              <th className="px-2 py-2 text-right font-medium">Outstanding Qty</th>
              {days.map((d) => {
                const h = dayHeader(d)
                return (
                  <th key={d} className={`px-2 py-1 text-center font-medium ${h.weekend ? 'bg-indigo-50' : ''}`}>
                    <div>{h.dm}</div>
                    <div className="text-[10px] text-gray-400">{h.weekday}</div>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {table.length === 0 && !busy ? (
              <tr>
                <td colSpan={7 + days.length} className="px-4 py-10 text-center text-gray-500">
                  No trucking rows for these filters.
                </td>
              </tr>
            ) : null}
            {table.map((r) => (
              <tr key={r.key} className="border-b border-gray-100">
                <td className="px-2 py-1.5">{r.supplier}</td>
                <td className="px-2 py-1.5">{r.group}</td>
                <td className="px-2 py-1.5">
                  <span className="rounded-full bg-sky-50 px-2 py-0.5 text-sky-700">Truck</span>
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums">{mt(r.mtdMt)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{mt(r.ytdMt)}</td>
                <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{mt(r.rangeMt)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{mt(r.osMt)}</td>
                {days.map((d) => (
                  <td key={d} className={`px-2 py-1.5 text-center tabular-nums ${dayHeader(d).weekend ? 'bg-indigo-50/60' : ''}`}>
                    {mt(r.dailyMt[d] ?? 0)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {table.length > 0 ? (
            <tfoot>
              <tr className="border-t-2 border-gray-200 bg-gray-50 font-semibold">
                <td className="px-2 py-1.5" colSpan={3}>
                  TOTAL
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums">{mt(total.mtdMt)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{mt(total.ytdMt)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{mt(total.rangeMt)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{mt(total.osMt)}</td>
                {days.map((d) => (
                  <td key={d} className="px-2 py-1.5 text-center tabular-nums">
                    {mt(total.dailyMt[d] ?? 0)}
                  </td>
                ))}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
    </div>
  )
}
