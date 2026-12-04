import { describe, expect, it } from 'vitest'
import { accessFor, homePath, navKeyForPath } from './access'
import { fileNameFromDisposition, toQuery } from './api'
import { auditGroupFilter, describeAudit } from './audit'
import { allowsManyFiles, canonicalType, headerLines, documentKey, isB2bOrigin, slotsFor, typesDone, uploadProblem, versionsOf } from './documentTypes'
import { customRangeError, datePresetOptions, ddmmyy, ddmmyyyy, pageList, parseDdMmYyyy, pct, presetRange, priceCell } from './format'
import { toCsv } from './files'
import { ssoErrorMessage } from './sso'
import type { AuditEntry, DocumentFile, DocumentRow } from './types'

const flags = { canView: true, canCreate: false, canEdit: false, canDelete: false }

describe('access mirrors the API gates', () => {
  it('a document-only role sees Documents, uploads only its granted types, cannot delete or administer', () => {
    const a = accessFor('BC', {
      'page.commercial_documents': flags,
      'data.commercial_documents.upload.bea_cukai': { ...flags, canCreate: true },
    })
    expect(a.documents).toBe(true)
    expect(a.dashboard).toBe(false)
    expect(a.upload('bea_cukai')).toBe(true)
    expect(a.upload('contract')).toBe(false)
    expect(a.deleteFiles).toBe(false)
    expect([a.users, a.roles, a.audit]).toEqual([false, false, false])
    expect(homePath(a)).toBe('/documents')
  })

  it('edit on an upload key is enough, as in the controller', () => {
    expect(accessFor('X', { 'data.commercial_documents.upload.contract': { ...flags, canEdit: true } }).upload('contract')).toBe(true)
  })

  it('ADMIN passes everything; SUPPORT and ADMIN_SUPPORT get the audit trail only', () => {
    const admin = accessFor('ADMIN', {})
    expect([admin.documents, admin.dashboard, admin.users, admin.roles, admin.audit, admin.deleteFiles]).toEqual([
      true, true, true, true, true, true,
    ])
    expect(accessFor('ADMIN_SUPPORT', {}).audit).toBe(true)
    expect(accessFor('SUPPORT', {}).users).toBe(false)
  })

  it('a role with no page here has no home', () => {
    expect(homePath(accessFor('LOGISTICS', { 'page.shipments': flags }))).toBeNull()
  })

  it('maps paths to pages', () => {
    expect(navKeyForPath('/documents')).toBe('documents')
    expect(navKeyForPath('/roles')).toBe('roles')
    expect(navKeyForPath('/elsewhere')).toBeNull()
  })
})

describe('dates', () => {
  it('reads a DATE column as that calendar day in any timezone', () => {
    expect(ddmmyy('2026-07-23')).toBe('23/07/26')
    expect(ddmmyy('2026-07-23T00:00:00.000Z')).toBe('23/07/26')
    expect(ddmmyy(null)).toBe('-')
    expect(ddmmyyyy('2026-10-26')).toBe('26/10/2026')
  })

  it('parses a typed dd/mm/yyyy Send Date and rejects impossible dates', () => {
    expect(parseDdMmYyyy('26/10/2026')).toBe('2026-10-26')
    expect(parseDdMmYyyy('1/2/2026')).toBe('2026-02-01')
    expect(parseDdMmYyyy('31/02/2026')).toBeNull()
    expect(parseDdMmYyyy('2026-10-26')).toBeNull()
  })

  it('a custom range may not cross 1 Jan 2025', () => {
    expect(customRangeError('2024-03-01', '2024-12-31')).toBe('')
    expect(customRangeError('2025-01-01', '2026-06-30')).toBe('')
    expect(customRangeError('2024-12-01', '2025-01-15')).toMatch(/cannot cross/)
    expect(customRangeError('2023-01-01', '2026-12-31')).toMatch(/cannot cross/)
    expect(customRangeError('2025-05-01', '2025-04-01')).toMatch(/after/)
    expect(customRangeError('', '2025-04-01')).toBe('')
  })

  it('presets resolve to YYYY-MM-DD ranges', () => {
    const today = new Date(2026, 9, 26)
    expect(presetRange('ytd', today)).toEqual({ dateFrom: '2026-01-01', dateTo: '2026-10-26' })
    expect(presetRange('y2025', today)).toEqual({ dateFrom: '2025-01-01', dateTo: '2025-12-31' })
    expect(presetRange('y2024', today)).toEqual({ dateFrom: '2024-01-01', dateTo: '2024-12-31' })
    expect(datePresetOptions(today).map((o) => o[0])).toEqual(['ytd', 'last30', 'last90', 'y2025', 'y2024', 'y2023'])
    expect(presetRange('last30', today)?.dateFrom).toBe('2026-09-26')
    expect(presetRange('custom', today)).toBeNull()
  })
})

describe('numbers and pages', () => {
  it('prices: the amount with its currency code, a blank currency is IDR', () => {
    expect(priceCell(15690, 'IDR')).toBe('15,690 IDR')
    expect(priceCell(15690, null)).toBe('15,690 IDR')
    expect(priceCell(820, 'usd')).toBe('820 USD')
    expect(priceCell(null, 'IDR')).toBe('-')
  })

  it('percent to one decimal, zero total is 0', () => {
    expect(pct(1, 3)).toBe(33.3)
    expect(pct(5, 0)).toBe(0)
  })

  it('page buttons with gaps', () => {
    expect(pageList(1, 1)).toEqual([1])
    expect(pageList(5, 10)).toEqual([1, 'gap', 4, 5, 6, 'gap', 10])
    expect(pageList(2, 4)).toEqual([1, 2, 3, 4])
  })
})

describe('documents', () => {
  const row = (over: Partial<DocumentRow> = {}) =>
    ({ po_number: '1001', contract_id: 'c1', doc_contract: true, doc_bea_cukai: true, b2b_flag: null, contract_reference_po: null, ...over }) as DocumentRow

  it('counts the nine flags', () => {
    expect(typesDone(row())).toBe(2)
  })

  it('gives a shipment PO twelve slots (Shipment Docs is the twelfth) and a trucking PO eleven', () => {
    expect(slotsFor(row({ transport_mode: 'SEA' }))).toBe(12);
    expect(slotsFor(row({ transport_mode: 'mix' }))).toBe(12);
    expect(slotsFor(row({ transport_mode: 'LAND' }))).toBe(11);
    expect(slotsFor(row({ transport_mode: null }))).toBe(11);
    expect(typesDone(row({ transport_mode: 'SEA', doc_shipment_docs: true }))).toBe(3);
    // a trucking PO never counts Shipment Docs, even if a flag were set
    expect(typesDone(row({ transport_mode: 'LAND', doc_shipment_docs: true }))).toBe(2);
  });

  it('maps legacy stored types onto the checklist', () => {
    expect(canonicalType('ep_pelunasan')).toBe('invoice_fp_payoff')
    expect(canonicalType('faktur_pajak')).toBeNull()
    const files = [
      { id: '1', document_type: 'invoice_dp' },
      { id: '2', document_type: 'invoice_fp_dp' },
      { id: '3', document_type: 'contract' },
    ] as DocumentFile[]
    expect(versionsOf(files, 'invoice_fp_dp').map((f) => f.id)).toEqual(['1', '2'])
  })

  it('files are keyed by PO, or the contract id without one', () => {
    expect(documentKey(row())).toBe('1001')
    expect(documentKey(row({ po_number: null }))).toBe('c1')
  })

  it('only PDF, except images for Invoice + FP (Full Receive); 15 MB max', () => {
    const pdf = { name: 'a.pdf', type: 'application/pdf', size: 1000 }
    const png = { name: 'a.png', type: 'image/png', size: 1000 }
    expect(uploadProblem('contract', pdf)).toBeNull()
    expect(uploadProblem('contract', png)).toMatch(/Only PDF/)
    expect(uploadProblem('invoice_fp_full', png)).toBeNull()
    expect(uploadProblem('contract', { ...pdf, size: 16 * 1024 * 1024 })).toMatch(/15 MB/)
  })

  it('B2B origin = flagged B2B without a reference PO', () => {
    expect(isB2bOrigin(row({ b2b_flag: 'Yes' }))).toBe(true)
    expect(isB2bOrigin(row({ b2b_flag: 'B2B', contract_reference_po: '9' }))).toBe(false)
  })
})

describe('api helpers', () => {
  it('repeats array keys and drops empty values', () => {
    expect(toQuery({ product: ['CPO', 'PK'], plant: [], search: '', page: 1, x: null })).toBe('?product=CPO&product=PK&page=1')
    expect(toQuery({})).toBe('')
  })

  it('reads the file name of a download', () => {
    expect(fileNameFromDisposition('attachment; filename="Tanda_Terima_2026-10-26.pdf"')).toBe('Tanda_Terima_2026-10-26.pdf')
    expect(fileNameFromDisposition("attachment; filename*=UTF-8''A%20B.pdf")).toBe('A B.pdf')
    expect(fileNameFromDisposition(null)).toBeNull()
  })

  it('CSV quotes and neutralises formulas', () => {
    expect(toCsv(['a', 'b'], [['x,y', '=SUM(A1)'], [-5, 'say "hi"']])).toBe('a,b\r\n"x,y",\'=SUM(A1)\r\n-5,"say ""hi"""')
  })
})

describe('audit trail wording', () => {
  const entry = (over: Partial<AuditEntry>): AuditEntry =>
    ({ id: '1', user_id: 'u', username: 'rina', full_name: 'Rina', role: 'BC', entity_id: null, before_data: null, after_data: null, timestamp: '', ...over }) as AuditEntry

  it('describes a document upload', () => {
    const d = describeAudit(
      entry({ action: 'UPLOAD', entity_type: 'COMMERCIAL_DOCUMENT', after_data: { po_number: '1001', document_type: 'bea_cukai', file_name: 'B.pdf', action_type: 'EDIT' } }),
    )
    expect(d).toEqual({ action: 'Uploaded new version', tone: 'ok', what: 'Bea Cukai', details: 'PO 1001 · B.pdf' })
  })

  it('describes a Tanda Terima download and names a changed role', () => {
    expect(
      describeAudit(entry({ action: 'DOWNLOAD_TANDA_TERIMA', entity_type: 'COMMERCIAL_DOCUMENT', after_data: { contract_ext_nos: ['A', 'B'], send_date: '2026-10-26' } })).details,
    ).toBe('2 contracts · send date 2026-10-26 · A, B')
    expect(describeAudit(entry({ action: 'UPDATE', entity_type: 'ROLE_PERMISSIONS', entity_id: 'r1' }), { r1: 'Bea Cukai' }).what).toBe('Bea Cukai')
  })

  it('groups filter on action and entity type', () => {
    expect(auditGroupFilter('deleted')).toEqual({ action: ['DELETE'], entityType: ['COMMERCIAL_DOCUMENT'] })
    expect(auditGroupFilter('all').action).toBeUndefined()
  })
})

describe('Hub SSO error codes on the login page', () => {
  it('names a refused account and a failed hand-off, and stays quiet for anything else', () => {
    expect(ssoErrorMessage('sso_no_access')).toContain('not registered for SSO access')
    expect(ssoErrorMessage('sso_failed')).toContain('SSO login failed')
    expect(ssoErrorMessage('sso_not_configured')).toBe(ssoErrorMessage('sso_failed'))
    expect(ssoErrorMessage(null)).toBe('')
    expect(ssoErrorMessage('whatever')).toBe('')
  })
})

describe('several files in one upload', () => {
  it('every type takes several files except Contract, whose upload replaces the current one', () => {
    expect(allowsManyFiles('contract')).toBe(false)
    for (const t of ['draft_contract', 'addendum_contract', 'berita_acara', 'bea_cukai', 'sppb', 'sppd', 'delivery_order', 'invoice_fp_dp', 'invoice_fp_payoff', 'invoice_fp_full'] as const) {
      expect(allowsManyFiles(t)).toBe(true)
    }
  })
})

describe('table header on two lines', () => {
  it('breaks a label before its last word, sets a few by hand, and leaves a one-word label alone', () => {
    expect(headerLines('Contract Qty (kg)')).toEqual(['Contract Qty', '(kg)'])
    expect(headerLines('Total Price')).toEqual(['Total', 'Price'])
    expect(headerLines('Contract Date')).toEqual(['Contract', 'Date'])
    expect(headerLines('Contract Ext No')).toEqual(['Contract', 'Ext No'])
    expect(headerLines('Region/Plant')).toEqual(['Region/', 'Plant'])
    expect(headerLines('Supplier')).toBeNull()
  })
})
