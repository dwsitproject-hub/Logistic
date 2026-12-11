/**
 * Pure helpers for the Trucking "By Supplier" and "Daily Incoming" table modes.
 * Both read the same rows as the By PO table (so every page filter, Qty and OS already agree) and only regroup them.
 */

export type TruckingViewRow = {
  id?: string
  supplier?: string | null
  group_name?: string | null
  incoterm?: string | null
  contract_number?: string | null
  contract_ext_no?: string | null
  po_number?: string | null
  trucking_owner?: string | null
  contract_date?: string | null
  delivery_end_date?: string | null
  cargo_readiness_date?: string | null
  ata_end_date?: string | null
  trucking_completion_date?: string | null
  contract_qty?: number | string | null
  outstanding_quantity?: number | string | null
  status?: string | null
}

export const SUPPLIER_VIEW_INCOTERMS = ['FRC', 'LCO'] as const
const INCOTERM_LABEL: Record<string, string> = { FRC: 'Franco', LCO: 'Loco' }

const num = (v: unknown): number => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

const text = (v: unknown, fallback = 'Blank'): string => {
  const s = String(v ?? '').trim()
  return s || fallback
}

export function incotermCode(v: unknown): string {
  return String(v ?? '').trim().toUpperCase().split(/[\s-]+/)[0] ?? ''
}

/** A row still has something to deliver: not Completed and not Cancelled. */
export function isOpenTruckingRow(row: Pick<TruckingViewRow, 'status'>): boolean {
  const s = String(row.status ?? '').toUpperCase()
  return !(s.includes('COMPLETE') || s.includes('CANCEL'))
}

/** Rows of the By Supplier view: Franco / Loco only, still open. */
export function selectSupplierViewRows(rows: TruckingViewRow[]): TruckingViewRow[] {
  return rows.filter((r) => (SUPPLIER_VIEW_INCOTERMS as readonly string[]).includes(incotermCode(r.incoterm)) && isOpenTruckingRow(r))
}

export type SupplierTreeNode = {
  key: string
  level: 'incoterm' | 'group' | 'supplier' | 'po'
  label: string
  contractQtyKg: number
  outstandingKg: number
  poCount: number
  children: SupplierTreeNode[]
  row?: TruckingViewRow
}

const cmp = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true })

/** Incoterm > Group > Supplier > PO, each level carrying the sum of Contract Qty and OS of the POs under it (kg). */
export function buildSupplierTree(rows: TruckingViewRow[]): SupplierTreeNode[] {
  const roots = new Map<string, SupplierTreeNode>()
  const child = (parent: Map<string, SupplierTreeNode>, key: string, level: SupplierTreeNode['level'], label: string) => {
    let n = parent.get(key)
    if (!n) {
      n = { key, level, label, contractQtyKg: 0, outstandingKg: 0, poCount: 0, children: [] }
      parent.set(key, n)
    }
    return n
  }
  const groups = new Map<string, Map<string, SupplierTreeNode>>()
  const suppliers = new Map<string, Map<string, SupplierTreeNode>>()

  for (const row of rows) {
    const inc = incotermCode(row.incoterm) || 'Blank'
    const grp = text(row.group_name)
    const sup = text(row.supplier)
    const qty = num(row.contract_qty)
    const os = Math.max(0, num(row.outstanding_quantity))

    const iNode = child(roots, `i:${inc}`, 'incoterm', INCOTERM_LABEL[inc] ?? inc)
    const gMap = groups.get(iNode.key) ?? new Map<string, SupplierTreeNode>()
    groups.set(iNode.key, gMap)
    const gNode = child(gMap, `g:${inc}|${grp}`, 'group', grp)
    const sMap = suppliers.get(gNode.key) ?? new Map<string, SupplierTreeNode>()
    suppliers.set(gNode.key, sMap)
    const sNode = child(sMap, `s:${inc}|${grp}|${sup}`, 'supplier', sup)

    sNode.children.push({
      key: `p:${row.id ?? `${row.contract_number}|${row.po_number}`}`,
      level: 'po',
      label: text(row.contract_ext_no ?? row.contract_number, '-'),
      contractQtyKg: qty,
      outstandingKg: os,
      poCount: 1,
      children: [],
      row,
    })
    for (const n of [iNode, gNode, sNode]) {
      n.contractQtyKg += qty
      n.outstandingKg += os
      n.poCount += 1
    }
    iNode.children = [...gMap.values()]
    gNode.children = [...sMap.values()]
  }

  const sortTree = (nodes: SupplierTreeNode[]) => {
    nodes.sort((a, b) =>
      a.level === 'po'
        ? cmp(String(a.row?.contract_date ?? ''), String(b.row?.contract_date ?? '')) || cmp(a.label, b.label)
        : cmp(a.label, b.label),
    )
    nodes.forEach((n) => sortTree(n.children))
    return nodes
  }
  return sortTree([...roots.values()])
}

/** Visible rows of the tree in order, given the set of collapsed node keys. */
export function flattenSupplierTree(nodes: SupplierTreeNode[], collapsed: ReadonlySet<string>): SupplierTreeNode[] {
  const out: SupplierTreeNode[] = []
  const walk = (list: SupplierTreeNode[]) => {
    for (const n of list) {
      out.push(n)
      if (n.children.length > 0 && !collapsed.has(n.key)) walk(n.children)
    }
  }
  walk(nodes)
  return out
}

/** Keys of every node that has children at or below `level`s listed (used for the default collapsed state and Expand/Collapse all). */
export function collectNodeKeys(nodes: SupplierTreeNode[], levels: ReadonlyArray<SupplierTreeNode['level']>): string[] {
  const out: string[] = []
  const walk = (list: SupplierTreeNode[]) => {
    for (const n of list) {
      if (levels.includes(n.level) && n.children.length > 0) out.push(n.key)
      walk(n.children)
    }
  }
  walk(nodes)
  return out
}

// ---------------------------------------------------------------------------------------------------------------------

export type OperationIncomingKg = { daily: Record<string, number>; mtdKg: number; ytdKg: number }

export type DailyIncomingRow = {
  key: string
  supplier: string
  group: string
  mtdMt: number
  ytdMt: number
  rangeMt: number
  osMt: number
  /** MT per ISO day of the range. */
  dailyMt: Record<string, number>
}

const toMt = (kg: number) => kg / 1000

/** One row per Supplier + Group: incoming of all its operations (MTD, YTD, the range and each day) and the OS of its open POs, all in MT. */
export function buildDailyIncomingRows(
  rows: TruckingViewRow[],
  incoming: Readonly<Record<string, OperationIncomingKg>>,
  days: readonly string[],
): DailyIncomingRow[] {
  const map = new Map<string, DailyIncomingRow>()
  for (const row of rows) {
    const supplier = text(row.supplier)
    const group = text(row.group_name)
    const key = `${supplier}|${group}`
    let r = map.get(key)
    if (!r) {
      r = { key, supplier, group, mtdMt: 0, ytdMt: 0, rangeMt: 0, osMt: 0, dailyMt: {} }
      for (const d of days) r.dailyMt[d] = 0
      map.set(key, r)
    }
    if (isOpenTruckingRow(row)) r.osMt += toMt(Math.max(0, num(row.outstanding_quantity)))
    const inc = row.id ? incoming[String(row.id)] : undefined
    if (!inc) continue
    r.mtdMt += toMt(inc.mtdKg)
    r.ytdMt += toMt(inc.ytdKg)
    for (const d of days) {
      const v = toMt(inc.daily[d] ?? 0)
      r.dailyMt[d] += v
      r.rangeMt += v
    }
  }
  return [...map.values()].sort((a, b) => b.ytdMt - a.ytdMt || cmp(a.supplier, b.supplier))
}

export function totalDailyIncoming(rows: DailyIncomingRow[], days: readonly string[]): DailyIncomingRow {
  const t: DailyIncomingRow = { key: 'total', supplier: 'TOTAL', group: '', mtdMt: 0, ytdMt: 0, rangeMt: 0, osMt: 0, dailyMt: {} }
  for (const d of days) t.dailyMt[d] = 0
  for (const r of rows) {
    t.mtdMt += r.mtdMt
    t.ytdMt += r.ytdMt
    t.rangeMt += r.rangeMt
    t.osMt += r.osMt
    for (const d of days) t.dailyMt[d] += r.dailyMt[d] ?? 0
  }
  return t
}

// -- date range ---------------------------------------------------------------------------------------------------------

export const DAILY_INCOMING_MAX_DAYS = 14

export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1))
  dt.setUTCDate(dt.getUTCDate() + days)
  return dt.toISOString().slice(0, 10)
}

export function todayLocalIso(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/** Last 14 days ending today. */
export function defaultDailyIncomingRange(today = todayLocalIso()): { from: string; to: string } {
  return { from: addDaysIso(today, -(DAILY_INCOMING_MAX_DAYS - 1)), to: today }
}

/** Keeps a range valid and at most 14 days: the end the user did NOT touch moves. */
export function clampDailyIncomingRange(
  range: { from: string; to: string },
  changed: 'from' | 'to',
): { from: string; to: string } {
  let { from, to } = range
  if (!from || !to) return range
  if (changed === 'from') {
    if (from > to) to = from
    if (to > addDaysIso(from, DAILY_INCOMING_MAX_DAYS - 1)) to = addDaysIso(from, DAILY_INCOMING_MAX_DAYS - 1)
  } else {
    if (to < from) from = to
    if (from < addDaysIso(to, -(DAILY_INCOMING_MAX_DAYS - 1))) from = addDaysIso(to, -(DAILY_INCOMING_MAX_DAYS - 1))
  }
  return { from, to }
}

/** Days of the range, newest first (the column order of the reference). */
export function daysOfRange(range: { from: string; to: string }): string[] {
  const out: string[] = []
  for (let d = range.to; d >= range.from && out.length < DAILY_INCOMING_MAX_DAYS; d = addDaysIso(d, -1)) out.push(d)
  return out
}

const DAY_ABBR = ['MIN', 'SEN', 'SEL', 'RAB', 'KAM', 'JUM', 'SAB']

export function dayHeader(iso: string): { dm: string; weekday: string; weekend: boolean } {
  const [y, m, d] = iso.split('-').map(Number)
  const wd = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1)).getUTCDay()
  return { dm: `${d}/${m}`, weekday: DAY_ABBR[wd] ?? '', weekend: wd === 0 || wd === 6 }
}

// -- the server-side summary (snapshot) form of Daily Incoming -------------------------------------------------------------

export type DailyIncomingSummaryRow = {
  supplier: string | null
  group: string | null
  osKg: number
  mtdKg: number
  ytdKg: number
  dailyKg: Record<string, number>
}

/** The rows /trucking/daily-incoming-summary returns (kg, per supplier + group) as table rows in MT, ranked by YTD like buildDailyIncomingRows. */
export function dailyIncomingRowsFromSummary(summary: readonly DailyIncomingSummaryRow[], days: readonly string[]): DailyIncomingRow[] {
  return summary
    .map((s) => {
      const supplier = text(s.supplier)
      const group = text(s.group)
      const dailyMt: Record<string, number> = {}
      let rangeMt = 0
      for (const d of days) {
        const v = toMt(s.dailyKg[d] ?? 0)
        dailyMt[d] = v
        rangeMt += v
      }
      return { key: `${supplier}|${group}`, supplier, group, mtdMt: toMt(s.mtdKg), ytdMt: toMt(s.ytdKg), rangeMt, osMt: toMt(s.osKg), dailyMt }
    })
    .sort((a, b) => b.ytdMt - a.ytdMt || cmp(a.supplier, b.supplier))
}
