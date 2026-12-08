import type { DocumentFile, DocumentRow } from './types'

/** The eleven checklist types, in checklist order. Same keys and labels as the backend (utils/commercialDocumentsConstants.ts). */
export const DOCUMENT_TYPES = [
  'draft_contract',
  'contract',
  'addendum_contract',
  'berita_acara',
  'bea_cukai',
  'sppb',
  'sppd',
  'delivery_order',
  'invoice_fp_dp',
  'invoice_fp_payoff',
  'invoice_fp_full',
] as const

export type DocumentType = (typeof DOCUMENT_TYPES)[number]

export const DOCUMENT_LABELS: Record<DocumentType, string> = {
  draft_contract: 'Draft Contract',
  contract: 'Contract',
  addendum_contract: 'Addendum Contract',
  berita_acara: 'Berita Acara (BA)',
  bea_cukai: 'Bea Cukai',
  sppb: 'SPPB',
  sppd: 'SPPD',
  delivery_order: 'DO',
  invoice_fp_dp: 'Invoice + FP Down Payment (DP)',
  invoice_fp_payoff: 'Invoice + FP Payoff (PO)',
  invoice_fp_full: 'Invoice + FP (Full Receive)',
}

/** Older stored document_type values and the checklist type they now count as. */
const LEGACY: Record<string, DocumentType> = {
  dp: 'invoice_fp_dp',
  invoice_dp: 'invoice_fp_dp',
  ep_pelunasan: 'invoice_fp_payoff',
  invoice_pelunasan: 'invoice_fp_full',
}

export function isDocumentType(value: unknown): value is DocumentType {
  return typeof value === 'string' && (DOCUMENT_TYPES as readonly string[]).includes(value)
}

export function canonicalType(value: string): DocumentType | null {
  if (isDocumentType(value)) return value
  return LEGACY[value] ?? null
}

export function typeLabel(value: string): string {
  const t = canonicalType(value)
  return t ? DOCUMENT_LABELS[t] : value
}

export function hasType(row: DocumentRow, type: DocumentType): boolean {
  return Boolean(row[`doc_${type}` as keyof DocumentRow])
}

/** Shipment Docs: the BL / SI uploaded in KLIP. Not one of the eleven COD types: it is the twelfth slot of a PO classified as a shipment (sea), never of a trucking PO. */
export const SHIPMENT_DOCS_LABEL = 'Shipment Docs'

export function isShipmentPo(row: Pick<DocumentRow, 'transport_mode'>): boolean {
  const mode = String(row.transport_mode || '').trim().toUpperCase()
  return mode === 'SEA' || mode === 'MIX'
}

/** The slots of a PO's checklist: 12 for a shipment PO, 11 for any other (a trucking PO has no BL / SI and can still be complete). */
export function slotsFor(row: Pick<DocumentRow, 'transport_mode'>): number {
  return DOCUMENT_TYPES.length + (isShipmentPo(row) ? 1 : 0)
}

/** Slots with a file: the eleven types and, for a shipment PO, Shipment Docs. */
export function typesDone(row: DocumentRow): number {
  return DOCUMENT_TYPES.filter((t) => hasType(row, t)).length + (isShipmentPo(row) && row.doc_shipment_docs ? 1 : 0)
}

/** Versions of one checklist type, oldest first (the API returns files ordered by created_at). */
export function versionsOf(files: DocumentFile[], type: DocumentType): DocumentFile[] {
  return files.filter((f) => canonicalType(f.document_type) === type)
}

/** Images are accepted only for Invoice + FP (Full Receive); everything else is PDF. Mirrors the backend upload filter. */
export function acceptsImages(type: DocumentType): boolean {
  return type === 'invoice_fp_full'
}

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024

/** Client-side check before uploading, so the user is told at once. The server checks again. */
/** Every type takes several files (each one is the next version of the type) except Contract: its upload replaces the current contract (backend replacePreviousContractFiles). */
export function allowsManyFiles(type: DocumentType): boolean {
  return type !== 'contract'
}

/**
 * A table header shown on two lines: a label of several words breaks before its last word ("Contract Qty / (kg)"), and a few are set by hand where that
 * reads better. A one-word label stays on one line. The column picker keeps the single-line label.
 */
const HEADER_BREAK: Record<string, [string, string]> = {
  'Contract Ext No': ['Contract', 'Ext No'],
  'Payment Due Date': ['Payment', 'Due Date'],
  'Region/Plant': ['Region/', 'Plant'],
}
export function headerLines(label: string): [string, string] | null {
  if (HEADER_BREAK[label]) return HEADER_BREAK[label]
  const i = label.lastIndexOf(' ')
  return i > 0 ? [label.slice(0, i), label.slice(i + 1)] : null
}

export function uploadProblem(type: DocumentType, file: { name: string; type: string; size: number }): string | null {
  if (file.size > MAX_UPLOAD_BYTES) return 'The file is larger than 20 MB.'
  const name = file.name.toLowerCase()
  const isPdf = file.type === 'application/pdf' || name.endsWith('.pdf')
  const isImage = /^image\/(png|jpe?g|webp)$/.test(file.type) || /\.(png|jpe?g|webp)$/.test(name)
  if (isPdf) return null
  if (isImage && acceptsImages(type)) return null
  return acceptsImages(type) ? 'Only PDF, PNG, JPG or WEBP files can be uploaded here.' : 'Only PDF files can be uploaded here.'
}

/** The key the backend files a PO's documents under: the PO, or the contract id when SAP sent no PO. */
export function documentKey(row: Pick<DocumentRow, 'po_number' | 'contract_id'>): string {
  return String(row.po_number || row.contract_id || '').trim()
}

/** A B2B origin contract (its children are listed in the drawer). Same rule as KLIP. */
export function isB2bOrigin(row: Pick<DocumentRow, 'b2b_flag' | 'contract_reference_po'>): boolean {
  const flag = String(row.b2b_flag || '').trim().toUpperCase()
  return (flag === 'B2B' || flag === 'YES' || flag === 'Y') && !String(row.contract_reference_po || '').trim()
}
