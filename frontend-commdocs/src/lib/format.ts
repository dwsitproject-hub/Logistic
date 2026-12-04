const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const pad = (n: number) => String(n).padStart(2, '0')

/**
 * The calendar date of an API value. Postgres DATE columns arrive as '2026-07-23' or as midnight UTC
 * ('2026-07-23T00:00:00.000Z'); both are read as that calendar day, never shifted by the viewer's timezone.
 */
function dateParts(value: string | null | undefined): { y: number; m: number; d: number } | null {
  if (!value) return null
  const plain = /^(\d{4})-(\d{2})-(\d{2})(?:$|T00:00:00(?:\.000)?Z$)/.exec(value)
  if (plain) return { y: +plain[1], m: +plain[2], d: +plain[3] }
  const t = new Date(value)
  if (Number.isNaN(t.getTime())) return null
  return { y: t.getFullYear(), m: t.getMonth() + 1, d: t.getDate() }
}

/** dd/mm/yy - used ONLY for the dates in the Documents table (Ryan, 2026-10-26). */
export function ddmmyy(value: string | null | undefined): string {
  const p = dateParts(value)
  return p ? `${pad(p.d)}/${pad(p.m)}/${String(p.y).slice(2)}` : '-'
}

/** dd/mm/yyyy - the Tanda Terima Send Date, as in KLIP. */
export function ddmmyyyy(value: string | null | undefined): string {
  const p = dateParts(value)
  return p ? `${pad(p.d)}/${pad(p.m)}/${p.y}` : '-'
}

/** "22 Oct 2026" */
export function longDate(value: string | null | undefined): string {
  const p = dateParts(value)
  return p ? `${pad(p.d)} ${MONTHS[p.m - 1]} ${p.y}` : '-'
}

/** "22 Oct 2026 09:14" in the viewer's local time - history and audit entries. */
export function dateTime(value: string | null | undefined): string {
  if (!value) return '-'
  const t = new Date(value)
  if (Number.isNaN(t.getTime())) return '-'
  return `${pad(t.getDate())} ${MONTHS[t.getMonth()]} ${t.getFullYear()} ${pad(t.getHours())}:${pad(t.getMinutes())}`
}

/** Local calendar date as YYYY-MM-DD (what the API's dateFrom / dateTo / sendDate expect). */
export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** "dd/mm/yyyy" typed by a user -> YYYY-MM-DD, or null when it is not a real date. */
export function parseDdMmYyyy(value: string): string | null {
  const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*$/.exec(value)
  if (!m) return null
  const d = +m[1]
  const mo = +m[2]
  const y = +m[3]
  const t = new Date(y, mo - 1, d)
  if (t.getFullYear() !== y || t.getMonth() !== mo - 1 || t.getDate() !== d) return null
  return `${y}-${pad(mo)}-${pad(d)}`
}

const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

export function num(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '-'
  const n = Number(value)
  return Number.isFinite(n) ? nf.format(n) : '-'
}

/**
 * Unit / Total Price: the amount and the currency code of the row (a blank currency is IDR). The code is always shown in the value, never in the column header,
 * because the rows are not all in the same currency (USD, MYR, IDR).
 */
export function priceParts(value: number | null | undefined, currency: string | null | undefined): { amount: string; currency: string } | null {
  const n = Number(value)
  if (value === null || value === undefined || !Number.isFinite(n)) return null
  return { amount: n.toLocaleString('en-US', { maximumFractionDigits: 0 }), currency: (String(currency || '').trim() || 'IDR').toUpperCase() }
}

export function priceCell(value: number | null | undefined, currency: string | null | undefined): string {
  const p = priceParts(value, currency)
  return p ? `${p.amount} ${p.currency}` : '-'
}

/** Percentage to one decimal. */
export function pct(part: number, whole: number): number {
  if (!whole) return 0
  return Math.round((part / whole) * 1000) / 10
}

export function initials(name: string | null | undefined): string {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase()
}

/** Page buttons with gaps: 1 … 4 5 6 … 20 */
export function pageList(page: number, pages: number): Array<number | 'gap'> {
  const out: Array<number | 'gap'> = []
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 1) out.push(p)
    else if (out[out.length - 1] !== 'gap') out.push('gap')
  }
  return out
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
}

/** Date ranges offered by the Contract date filter. */
/** 'yYYYY' is one calendar year (e.g. 'y2024'). There is no "all dates": a range across years makes the list slow. */
export type DatePreset = 'ytd' | 'last30' | 'last90' | `y${number}` | 'custom'

/** The earliest calendar year offered (POs of 2024 live in the archive table). */
export const FIRST_PRESET_YEAR = 2023

/** Calendar years offered after "This year": last year back to FIRST_PRESET_YEAR. */
export function presetYears(today = new Date()): number[] {
  const out: number[] = []
  for (let y = today.getFullYear() - 1; y >= FIRST_PRESET_YEAR; y--) out.push(y)
  return out
}

/** The dropdown choices of the Contract date filter (without "Custom range"). */
export function datePresetOptions(today = new Date()): Array<[DatePreset, string]> {
  return [
    ['ytd', 'This year'],
    ['last30', 'Last 30 days'],
    ['last90', 'Last 90 days'],
    ...presetYears(today).map((y): [DatePreset, string] => [`y${y}`, String(y)]),
  ]
}

export function presetRange(preset: DatePreset, today = new Date()): { dateFrom: string; dateTo: string } | null {
  const y = today.getFullYear()
  const back = (days: number) => {
    const d = new Date(today)
    d.setDate(d.getDate() - days)
    return isoDate(d)
  }
  switch (preset) {
    case 'ytd':
      return { dateFrom: `${y}-01-01`, dateTo: isoDate(today) }
    case 'last30':
      return { dateFrom: back(30), dateTo: isoDate(today) }
    case 'last90':
      return { dateFrom: back(90), dateTo: isoDate(today) }
    default: {
      const m = /^y(\d{4})$/.exec(preset)
      return m ? { dateFrom: `${m[1]}-01-01`, dateTo: `${m[1]}-12-31` } : null
    }
  }
}

/** POs before this date are in the archive; a range may not cross it (it joins two sources and is slow). Same date as the backend's COMMERCIAL_ARCHIVE_BEFORE. */
export const ARCHIVE_CUTOFF = '2025-01-01'

/** Why a custom range cannot be used, or '' when it is fine (or not complete yet). */
export function customRangeError(from: string, to: string): string {
  if (!from || !to) return ''
  if (from > to) return 'The From date is after the To date.'
  if (from < ARCHIVE_CUTOFF && to >= ARCHIVE_CUTOFF) return 'A custom range cannot cross 1 Jan 2025. Pick dates in 2024 or earlier, or from 1 Jan 2025 on.'
  return ''
}

/** A Region/Plant name as it is shown anywhere in the app: in capitals (the stored value, which filters use, is left as it is). */
export function plantLabel(name: string | null | undefined): string {
  return String(name ?? '').trim().toUpperCase()
}

/**
 * The Dashboard's "uploaded", counted in POs: a PO is uploaded when it has at least one document (it is not weighed by the 11 document types).
 * Returns those POs and their share of all POs, to one decimal. (POs with nothing yet are the rest.)
 */
export function poUploaded(contractCount: number, emptyCount: number): { withDocs: number; pct: number } {
  const withDocs = Math.max(0, contractCount - emptyCount)
  return { withDocs, pct: pct(withDocs, contractCount) }
}
