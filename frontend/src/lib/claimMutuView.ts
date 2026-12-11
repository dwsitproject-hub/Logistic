/**
 * Claim Mutu page: columns, filters and the orderings the claim team's workbook uses.
 *
 * Every summary is recomputed by the backend from the imported OS_Claim / Real_Claim rows
 * (backend/src/controllers/claimMutu.controller.ts); this file only shapes them for display.
 */

// v3: the column set changed (Unit / Aging dropped, Status Claim / CM columns added). A saved v2 list
// would hide Status Claim - saved choices replace the defaults - so everyone starts from the new ones.
export const CLAIM_MUTU_VIEW_PREF_KEY = 'claim_mutu.view.v3'
export const CLAIM_MUTU_COLUMN_ORDER_KEY = 'claimMutu.columnOrder.v3'
export const CLAIM_MUTU_BLANK = '(Blank)'

/**
 * Exclude is the scope of the Pivot, Summary Per Komoditi and Rekap Klaim Per Lokasi sheets, and
 * what the page opens with. Include is the scope of the Summary Per Unit sheet.
 */
export type ClaimMutuB2bScope = 'exclude' | 'include'
export const CLAIM_MUTU_DEFAULT_B2B: ClaimMutuB2bScope = 'exclude'

export type ClaimMutuApiFilters = {
  importId?: string
  b2b: ClaimMutuB2bScope
  dateFrom?: string
  dateTo?: string
  commodities?: string[]
  units?: string[]
  vendorTypes?: string[]
  claimGroups?: string[]
  metodePayments?: string[]
  /** View table only: Claimed (Real_Claim) / Not Claimed (Os_Claim). */
  claimStatuses?: string[]
  /** B2B / Direct / Unmatched, from the Logistics Report. When set it replaces the Include / Exclude B2B scope. */
  b2bStatuses?: string[]
}

export function appendClaimMutuFilterParams(
  params: URLSearchParams,
  f: ClaimMutuApiFilters,
  opts?: { omitImport?: boolean },
): URLSearchParams {
  if (f.importId && !opts?.omitImport) params.set('importId', f.importId)
  params.set('b2b', f.b2b)
  for (const v of f.b2bStatuses ?? []) params.append('b2bStatuses', v)
  if (f.dateFrom) params.set('dateFrom', f.dateFrom)
  if (f.dateTo) params.set('dateTo', f.dateTo)
  const list = (key: string, values?: string[]) => {
    for (const v of values ?? []) params.append(key, v)
  }
  list('commodities', f.commodities)
  list('units', f.units)
  list('vendorTypes', f.vendorTypes)
  list('claimGroups', f.claimGroups)
  list('metodePayments', f.metodePayments)
  list('claimStatus', f.claimStatuses)
  return params
}

/** Commodity order of the Summary Per Komoditi sheet; anything new follows alphabetically. */
export const CLAIM_MUTU_COMMODITY_ORDER: readonly string[] = [
  'CPO',
  'CPKO',
  'PK',
  'RBDPS',
  'RPO',
  'SHELL PALM',
  'WASTE OIL (POME)',
]

/** Unit (discharge) order of the Summary Per Unit sheet; anything new follows alphabetically. */
export const CLAIM_MUTU_UNIT_ORDER: readonly string[] = [
  'BAGENDANG',
  'BONTANG',
  'TANJUNG PURA',
  'LUBUK GAUNG',
  'TANJUNG MORAWA',
  'SALO PALAI',
  'KARAWANG',
  'JAKARTA (TRADING PLANT)',
  'TANJUNG BUTON',
  'BEKASI',
  'TANGERANG',
  'MERAUKE',
  'RIAU',
  'SUNGAI GUNTUNG',
  'KUMAI',
  'BATAM',
  'PALEMBANG',
  'JAMBI',
]

/** Sorts by a reference order, then alphabetically, with (Blank) last. */
export function orderBy(reference: readonly string[]) {
  const rank = new Map(reference.map((v, i) => [v, i]))
  return (a: string, b: string): number => {
    if (a === b) return 0
    if (a === CLAIM_MUTU_BLANK) return 1
    if (b === CLAIM_MUTU_BLANK) return -1
    const ra = rank.get(a.trim().toUpperCase())
    const rb = rank.get(b.trim().toUpperCase())
    if (ra != null && rb != null) return ra - rb
    if (ra != null) return -1
    if (rb != null) return 1
    return a.localeCompare(b)
  }
}

export const compareCommodity = orderBy(CLAIM_MUTU_COMMODITY_ORDER)
export const compareUnit = orderBy(CLAIM_MUTU_UNIT_ORDER)

export type ClaimMutuSidePair = { os_qty: number; os_amount: number; real_qty: number; real_amount: number }

export const addPair = (a: ClaimMutuSidePair, b: ClaimMutuSidePair): ClaimMutuSidePair => ({
  os_qty: a.os_qty + (Number(b.os_qty) || 0),
  os_amount: a.os_amount + (Number(b.os_amount) || 0),
  real_qty: a.real_qty + (Number(b.real_qty) || 0),
  real_amount: a.real_amount + (Number(b.real_amount) || 0),
})

export const ZERO_PAIR: ClaimMutuSidePair = { os_qty: 0, os_amount: 0, real_qty: 0, real_amount: 0 }

export type ClaimMutuCommodityUnitRow = ClaimMutuSidePair & { commodity: string; unit: string }

export type ClaimMutuCommodityGroup = {
  commodity: string
  units: ClaimMutuCommodityUnitRow[]
  subtotal: ClaimMutuSidePair
}

/**
 * Summary Per Komoditi: commodities in the sheet's order, units within each in the unit order,
 * with a sub total per commodity. Cells that are zero on both sides are dropped, as the sheet does.
 */
export function groupByCommodity(rows: ClaimMutuCommodityUnitRow[]): {
  groups: ClaimMutuCommodityGroup[]
  total: ClaimMutuSidePair
} {
  const byCommodity = new Map<string, ClaimMutuCommodityUnitRow[]>()
  for (const r of rows) {
    if (!r.os_qty && !r.os_amount && !r.real_qty && !r.real_amount) continue
    byCommodity.set(r.commodity, [...(byCommodity.get(r.commodity) ?? []), r])
  }
  const groups = [...byCommodity.entries()]
    .sort(([a], [b]) => compareCommodity(a, b))
    .map(([commodity, units]) => ({
      commodity,
      units: [...units].sort((a, b) => compareUnit(a.unit, b.unit)),
      subtotal: units.reduce(addPair, ZERO_PAIR),
    }))
  return { groups, total: groups.reduce((s, g) => addPair(s, g.subtotal), ZERO_PAIR) }
}

export type ClaimMutuTrendRow = ClaimMutuSidePair & { month: string; unit: string }

/** Summary Per Unit: units (columns) that have any value in any month, in the sheet's order. */
export function trendUnits(rows: ClaimMutuTrendRow[]): string[] {
  const units = new Set<string>()
  for (const r of rows) if (r.os_qty || r.os_amount || r.real_qty || r.real_amount) units.add(r.unit)
  return [...units].sort(compareUnit)
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** "2026-08-01" -> "August 2026". */
export function formatClaimMutuMonth(iso: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(iso || '')
  if (!m) return iso || '-'
  return `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}`
}

export function formatClaimMutuIdr(n: number | undefined | null): string {
  const v = Number(n || 0)
  return v.toLocaleString('id-ID', { maximumFractionDigits: 0 })
}

/** Kilograms, as every Claim Mutu sheet reports quantity. */
export function formatClaimMutuKg(n: number | undefined | null): string {
  const v = Number(n || 0)
  return v.toLocaleString('id-ID', { maximumFractionDigits: 2 })
}

/** Which side of a pair the recap shows: the value (default, as the Pivot sums it) or the quantity. */
export type ClaimMutuMeasure = 'amount' | 'qty'

export const pairValue = (p: ClaimMutuSidePair, side: 'os' | 'real', m: ClaimMutuMeasure): number =>
  Number(side === 'os' ? (m === 'amount' ? p.os_amount : p.os_qty) : m === 'amount' ? p.real_amount : p.real_qty) || 0

// Shared with Shortage Claim; re-exported so existing imports keep working.
export { formatClaimCompact as formatClaimMutuCompact, formatShare } from './claimRecapFormat'

export type ClaimMutuColumnDef = {
  id: string
  label: string
  sortKey: string
  align?: 'left' | 'right'
  kind?: 'date' | 'idr' | 'kg' | 'number' | 'b2b' | 'status' | 'aging'
}

/**
 * Only columns the Os_Claim / Real_Claim sheets hold, checked on the August 2026 file (321 OS rows,
 * 216 Real rows): Unit (DEST mapped to a site, not a sheet column) and the Aging bucket column were
 * dropped - OS Days is the one Aging (Days) column, with its bucket beside it. The table lists Os_Claim
 * rows (Status Claim "Not Claimed") and Real_Claim rows ("Claimed") together; CM No, CM Date and Kebun
 * exist on Real_Claim only, GROUP, METODE PAYMENT, KETERANGAN, TYPE OF COMP and CREATED BY on
 * Os_Claim only.
 */
export const CLAIM_MUTU_COLUMNS: ClaimMutuColumnDef[] = [
  { id: 'crno', label: 'CR No', sortKey: 'crno' },
  { id: 'cr_date', label: 'CR Date', sortKey: 'cr_date', kind: 'date' },
  { id: 'claim_status', label: 'Status Claim', sortKey: 'claim_status', kind: 'status' },
  { id: 'claim_group', label: 'Group', sortKey: 'claim_group' },
  { id: 'group_of_transport', label: 'Group of Transport', sortKey: 'group_of_transport' },
  { id: 'vendor_name', label: 'Vendor Name', sortKey: 'vendor_name' },
  { id: 'commodity', label: 'Product', sortKey: 'commodity' },
  { id: 'dest', label: 'Dest', sortKey: 'dest' },
  { id: 'po_number', label: 'PO Number', sortKey: 'po_number' },
  { id: 'qty_claim_kg', label: 'Qty Claim (Kg)', sortKey: 'qty_claim_kg', align: 'right', kind: 'kg' },
  { id: 'amount_after_tax_idr', label: 'Amount After Tax (IDR)', sortKey: 'amount_after_tax_idr', align: 'right', kind: 'idr' },
  { id: 'os_days', label: 'Aging (Days)', sortKey: 'os_days', align: 'right', kind: 'aging' },
  { id: 'metode_payment', label: 'Payment Method', sortKey: 'metode_payment' },
  { id: 'is_b2b', label: 'B2B', sortKey: 'b2b_status', kind: 'b2b' },
  { id: 'cm_no', label: 'CM No', sortKey: 'cm_no' },
  { id: 'cm_date', label: 'CM Date', sortKey: 'cm_date', kind: 'date' },
  { id: 'kebun', label: 'Kebun', sortKey: 'kebun' },
  { id: 'vendor_code', label: 'Vendor Code', sortKey: 'vendor_code' },
  { id: 'vendor_type', label: 'Vendor Type', sortKey: 'vendor_type' },
  { id: 'group_of_vendor', label: 'Group of Vendor', sortKey: 'group_of_vendor' },
  { id: 'cargo_source', label: 'Cargo Source', sortKey: 'cargo_source' },
  { id: 'keterangan', label: 'Remarks', sortKey: 'keterangan' },
  { id: 'type_of_comp', label: 'Type of Comp', sortKey: 'type_of_comp' },
  { id: 'traders', label: 'Traders', sortKey: 'traders' },
  { id: 'created_by', label: 'Created By', sortKey: 'created_by' },
  { id: 'sta', label: 'STA', sortKey: 'sta' },
  { id: 'contract_ext_no', label: 'Contract Ext No', sortKey: 'contract_ext_no' },
  { id: 'comm', label: 'COMM', sortKey: 'comm' },
  { id: 'material_description', label: 'Material Description', sortKey: 'material_description' },
  { id: 'company_code', label: 'Company Code', sortKey: 'company_code' },
  { id: 'claim_type', label: 'Claim Type', sortKey: 'claim_type' },
  { id: 'mutu_kontrak_ffa', label: 'Contract FFA', sortKey: 'mutu_kontrak_ffa', align: 'right', kind: 'number' },
  { id: 'mutu_kontrak_mi', label: 'Contract M&I', sortKey: 'mutu_kontrak_mi', align: 'right', kind: 'number' },
  { id: 'mutu_kontrak_dns', label: 'Contract DNS', sortKey: 'mutu_kontrak_dns', align: 'right', kind: 'number' },
  { id: 'mutu_kontrak_dobi', label: 'Contract DOBI', sortKey: 'mutu_kontrak_dobi', align: 'right', kind: 'number' },
  { id: 'mutu_klaim_ffa', label: 'Claim FFA', sortKey: 'mutu_klaim_ffa', align: 'right', kind: 'number' },
  { id: 'mutu_klaim_mi', label: 'Claim M&I', sortKey: 'mutu_klaim_mi', align: 'right', kind: 'number' },
  { id: 'mutu_klaim_dns', label: 'Claim DNS', sortKey: 'mutu_klaim_dns', align: 'right', kind: 'number' },
  { id: 'mutu_klaim_dobi', label: 'Claim DOBI', sortKey: 'mutu_klaim_dobi', align: 'right', kind: 'number' },
  { id: 'uom', label: 'UOM', sortKey: 'uom' },
  { id: 'amount_before_tax_idr', label: 'Amount Before Tax (IDR)', sortKey: 'amount_before_tax_idr', align: 'right', kind: 'idr' },
  { id: 'tax', label: 'Tax', sortKey: 'tax', align: 'right', kind: 'idr' },
]

export const CLAIM_MUTU_DEFAULT_VISIBLE_IDS: readonly string[] = [
  'crno',
  'cr_date',
  'claim_status',
  'claim_group',
  'group_of_transport',
  'vendor_name',
  'commodity',
  'po_number',
  'qty_claim_kg',
  'amount_after_tax_idr',
  'os_days',
  'metode_payment',
]

export const CLAIM_MUTU_NUMERIC_SORT_KEYS = new Set(
  CLAIM_MUTU_COLUMNS.filter((c) => c.align === 'right').map((c) => c.sortKey),
)
