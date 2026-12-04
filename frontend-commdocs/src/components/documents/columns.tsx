import type { ReactNode } from 'react'
import { DOCUMENT_TYPES, hasType, isShipmentPo, slotsFor, typesDone } from '@/lib/documentTypes'
import { ddmmyy, num, plantLabel, priceParts } from '@/lib/format'
import type { DocumentRow } from '@/lib/types'

export type Column = {
  id: string
  label: string
  /** Always shown; cannot be hidden in the Columns menu. */
  fixed?: boolean
  /** Shown until the user hides it. */
  visibleByDefault: boolean
  /** The API's sortKey (backend utils/commercialDocumentsListSort.ts). */
  sortKey?: string
  numeric?: boolean
  cell: (row: DocumentRow) => ReactNode
  /** Plain value for the CSV export. */
  csv: (row: DocumentRow) => string | number | null
}

/** An amount with its currency code under it (USD, MYR, IDR): the header does not say the currency, since the rows are not all in one. */
function Money({ value, currency }: { value: number | null | undefined; currency: string | null | undefined }) {
  const p = priceParts(value, currency)
  if (!p) return <>-</>
  return (
    <span style={{ display: 'inline-block', textAlign: 'right', lineHeight: 1.25 }}>
      {p.amount}
      <br />
      {p.currency}
    </span>
  )
}

export function statusOf(row: DocumentRow): { label: string; tone: 'ok' | 'warn' | 'bad' } {
  const done = typesDone(row)
  if (done === slotsFor(row)) return { label: 'Complete', tone: 'ok' }
  if (done === 0) return { label: 'Nothing yet', tone: 'bad' }
  return { label: 'In progress', tone: 'warn' }
}

/** Dates here are dd/mm/yy - the only place in the app that uses that format (Ryan, 2026-10-26). */
export const COLUMNS: Column[] = [
  {
    id: 'po',
    label: 'PO',
    fixed: true,
    visibleByDefault: true,
    sortKey: 'po_number',
    cell: (r) => <span className="mono">{r.po_number || '-'}</span>,
    csv: (r) => r.po_number,
  },
  {
    id: 'ext',
    label: 'Contract Ext No',
    visibleByDefault: true,
    sortKey: 'contract_ext_no',
    cell: (r) => (
      // May wrap after a slash (001/SJN-EUP/CKG/XII/2026 on two lines), so the column stays narrow.
      <span className="mono ext">
        {String(r.contract_ext_no ?? '')
          .split('/')
          .map((part, i, all) => (
            <span key={i}>
              {part}
              {i < all.length - 1 ? (
                <>
                  /<wbr />
                </>
              ) : null}
            </span>
          ))}
      </span>
    ),
    csv: (r) => r.contract_ext_no,
  },
  {
    id: 'date',
    label: 'Contract Date',
    visibleByDefault: true,
    sortKey: 'contract_date',
    numeric: true,
    cell: (r) => ddmmyy(r.contract_date),
    csv: (r) => ddmmyy(r.contract_date),
  },
  { id: 'supplier', label: 'Supplier', visibleByDefault: true, sortKey: 'supplier', cell: (r) => r.supplier || '-', csv: (r) => r.supplier },
  { id: 'buyer', label: 'Buyer', visibleByDefault: false, sortKey: 'buyer', cell: (r) => r.buyer || '-', csv: (r) => r.buyer },
  { id: 'product', label: 'Product', visibleByDefault: true, sortKey: 'product', cell: (r) => r.product || '-', csv: (r) => r.product },
  { id: 'incoterm', label: 'Incoterm', visibleByDefault: true, sortKey: 'incoterm', cell: (r) => r.incoterm || '-', csv: (r) => r.incoterm },
  {
    id: 'plant',
    label: 'Region/Plant',
    visibleByDefault: true,
    sortKey: 'plant_site',
    cell: (r) => plantLabel(r.plant_site) || '-',
    csv: (r) => plantLabel(r.plant_site),
  },
  {
    id: 'qty',
    label: 'Contract Qty (kg)',
    visibleByDefault: true,
    sortKey: 'contract_qty',
    numeric: true,
    cell: (r) => num(r.quantity_ordered),
    csv: (r) => r.quantity_ordered,
  },
  {
    id: 'payDue',
    label: 'Payment Due Date',
    visibleByDefault: false,
    sortKey: 'payment_due_date',
    numeric: true,
    cell: (r) => ddmmyy(r.payment_due_date),
    csv: (r) => ddmmyy(r.payment_due_date),
  },
  {
    id: 'dp',
    label: 'DP Date',
    visibleByDefault: false,
    sortKey: 'dp_due_date',
    numeric: true,
    cell: (r) => ddmmyy(r.dp_due_date),
    csv: (r) => ddmmyy(r.dp_due_date),
  },
  {
    id: 'payoff',
    label: 'Payoff Date',
    visibleByDefault: false,
    sortKey: 'payoff_date',
    numeric: true,
    cell: (r) => ddmmyy(r.payoff_date),
    csv: (r) => ddmmyy(r.payoff_date),
  },
  {
    id: 'unitPrice',
    label: 'Unit Price',
    visibleByDefault: false,
    sortKey: 'unit_price',
    numeric: true,
    cell: (r) => <Money value={r.unit_price} currency={r.currency} />,
    csv: (r) => r.unit_price,
  },
  {
    id: 'totalPrice',
    label: 'Total Price',
    visibleByDefault: false,
    sortKey: 'total_price',
    numeric: true,
    cell: (r) => <Money value={r.total_price} currency={r.currency} />,
    csv: (r) => r.total_price,
  },
  { id: 'b2b', label: 'B2B', visibleByDefault: false, sortKey: 'b2b_flag', cell: (r) => r.b2b_flag || '-', csv: (r) => r.b2b_flag },
  {
    id: 'docs',
    label: 'Documents',
    fixed: true,
    visibleByDefault: true,
    cell: (r) => (
      <div className="prog">
        <div className="dots" aria-hidden>
          {DOCUMENT_TYPES.map((t) => (
            <span key={t} className={`dot${hasType(r, t) ? ' on' : ''}`} />
          ))}
          {isShipmentPo(r) ? <span className={`dot${r.doc_shipment_docs ? ' on' : ''}`} /> : null}
        </div>
        <span className="num" style={{ fontSize: 12.5, color: 'var(--ink-2)' }}>
          {typesDone(r)}/{slotsFor(r)}
        </span>
      </div>
    ),
    csv: (r) => `${typesDone(r)}/${slotsFor(r)}`,
  },
  {
    id: 'status',
    label: 'Status',
    visibleByDefault: true,
    cell: (r) => {
      const s = statusOf(r)
      return <span className={`pill ${s.tone}`}>{s.label}</span>
    },
    csv: (r) => statusOf(r).label,
  },
]

export const DEFAULT_VISIBLE: Record<string, boolean> = Object.fromEntries(COLUMNS.map((c) => [c.id, c.visibleByDefault]))
