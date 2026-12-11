import { describe, expect, it } from 'vitest'
import {
  buildDailyIncomingRows,
  buildSupplierTree,
  clampDailyIncomingRange,
  daysOfRange,
  defaultDailyIncomingRange,
  flattenSupplierTree,
  selectSupplierViewRows,
  totalDailyIncoming,
} from './truckingSupplierViews'

const row = (o: Record<string, unknown>) => ({ id: 'x', status: 'IN_PROGRESS', ...o }) as never

describe('selectSupplierViewRows', () => {
  it('keeps only open Franco and Loco rows', () => {
    const rows = [
      row({ id: '1', incoterm: 'FRC' }),
      row({ id: '2', incoterm: 'lco' }),
      row({ id: '3', incoterm: 'FOB' }),
      row({ id: '4', incoterm: 'FRC', status: 'COMPLETED' }),
      row({ id: '5', incoterm: 'FRC', status: 'CANCELLED' }),
    ]
    expect(selectSupplierViewRows(rows).map((r) => r.id)).toEqual(['1', '2'])
  })
})

describe('buildSupplierTree', () => {
  const rows = [
    row({ id: 'a', incoterm: 'FRC', group_name: 'Agrina', supplier: 'PT A', contract_ext_no: 'C-1', contract_qty: 500000, outstanding_quantity: 147531 }),
    row({ id: 'b', incoterm: 'FRC', group_name: 'Agrina', supplier: 'PT A', contract_ext_no: 'C-2', contract_qty: 500000, outstanding_quantity: 500000 }),
    row({ id: 'c', incoterm: 'FRC', group_name: 'Agrina', supplier: 'PT B', contract_ext_no: 'C-3', contract_qty: 750000, outstanding_quantity: -10 }),
    row({ id: 'd', incoterm: 'LCO', group_name: 'Zeta', supplier: 'PT Z', contract_ext_no: 'C-4', contract_qty: 100, outstanding_quantity: 40 }),
  ]
  const tree = buildSupplierTree(rows)

  it('sums Qty and OS at every level (negative OS counts as 0)', () => {
    expect(tree.map((n) => [n.label, n.contractQtyKg, n.outstandingKg, n.poCount])).toEqual([
      ['Franco', 1750000, 647531, 3],
      ['Loco', 100, 40, 1],
    ])
    const agrina = tree[0].children[0]
    expect(agrina.children.map((s) => [s.label, s.contractQtyKg, s.outstandingKg])).toEqual([
      ['PT A', 1000000, 647531],
      ['PT B', 750000, 0],
    ])
  })

  it('flattens only what is not collapsed', () => {
    expect(flattenSupplierTree(tree, new Set()).length).toBe(2 + 2 + 3 + 4)
    const collapsed = new Set([tree[0].children[0].key])
    expect(flattenSupplierTree(tree, collapsed).map((n) => n.level)).toEqual(['incoterm', 'group', 'incoterm', 'group', 'supplier', 'po'])
  })
})

describe('buildDailyIncomingRows', () => {
  const days = ['2026-12-09', '2026-12-08']
  const rows = [
    row({ id: 'a', supplier: 'S1', group_name: 'G', outstanding_quantity: 500000 }),
    row({ id: 'b', supplier: 'S1', group_name: 'G', outstanding_quantity: 250000, status: 'COMPLETED' }),
    row({ id: 'c', supplier: 'S2', group_name: 'H', outstanding_quantity: 0 }),
  ]
  const incoming = {
    a: { daily: { '2026-12-09': 10000, '2026-12-08': 5000 }, mtdKg: 15000, ytdKg: 90000 },
    b: { daily: { '2026-12-09': 2000 }, mtdKg: 2000, ytdKg: 4000 },
  }
  const out = buildDailyIncomingRows(rows, incoming, days)

  it('sums operations per supplier and group, ranks by YTD, and takes OS only from open rows', () => {
    expect(out.map((r) => r.supplier)).toEqual(['S1', 'S2'])
    expect(out[0]).toMatchObject({ mtdMt: 17, ytdMt: 94, rangeMt: 17, osMt: 500 })
    expect(out[0].dailyMt).toEqual({ '2026-12-09': 12, '2026-12-08': 5 })
    expect(out[1]).toMatchObject({ ytdMt: 0, osMt: 0 })
  })

  it('totals the rows', () => {
    expect(totalDailyIncoming(out, days)).toMatchObject({ mtdMt: 17, ytdMt: 94, osMt: 500 })
  })
})

describe('date range', () => {
  it('defaults to the 14 days ending today', () => {
    expect(defaultDailyIncomingRange('2026-12-11')).toEqual({ from: '2026-11-28', to: '2026-12-11' })
    expect(daysOfRange({ from: '2026-11-28', to: '2026-12-11' })).toHaveLength(14)
    expect(daysOfRange({ from: '2026-11-28', to: '2026-12-11' })[0]).toBe('2026-12-11')
  })
  it('never lets the range pass 14 days: the untouched end moves', () => {
    expect(clampDailyIncomingRange({ from: '2026-11-01', to: '2026-12-11' }, 'from')).toEqual({ from: '2026-11-01', to: '2026-11-14' })
    expect(clampDailyIncomingRange({ from: '2026-11-01', to: '2026-12-11' }, 'to')).toEqual({ from: '2026-11-28', to: '2026-12-11' })
    expect(clampDailyIncomingRange({ from: '2026-12-12', to: '2026-12-11' }, 'from')).toEqual({ from: '2026-12-12', to: '2026-12-12' })
  })
})

import { dailyIncomingRowsFromSummary } from './truckingSupplierViews'

describe('dailyIncomingRowsFromSummary', () => {
  it('turns the server summary (kg) into MT rows, only counting the days shown, ranked by YTD', () => {
    const days = ['2026-12-09', '2026-12-08']
    const out = dailyIncomingRowsFromSummary(
      [
        { supplier: 'S2', group: null, osKg: 0, mtdKg: 0, ytdKg: 1000, dailyKg: {} },
        { supplier: 'S1', group: 'G', osKg: 500000, mtdKg: 17000, ytdKg: 94000, dailyKg: { '2026-12-09': 12000, '2026-12-08': 5000, '2026-12-01': 9999 } },
      ],
      days,
    )
    expect(out.map((r) => r.supplier)).toEqual(['S1', 'S2'])
    expect(out[0]).toMatchObject({ mtdMt: 17, ytdMt: 94, rangeMt: 17, osMt: 500, group: 'G' })
    expect(out[1].group).toBe('Blank')
  })
})
