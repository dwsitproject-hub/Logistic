import * as XLSX from 'xlsx';
import {
  normClaimDataHeader,
  parseClaimDataDate,
  type ClaimDataClaimType,
  type ClaimDataKind,
  type ClaimDataMutu,
  type ClaimDataParseResult,
  type ClaimDataRow,
} from './claimDataWorkbook';

/**
 * The flat SAP claim report ("OS Claim from 01 Jan 2026 to 09 Dec 2026.xlsx", written by the macro team every night at 22:00).
 *
 * One sheet, one header row, every claim in it. It is NOT the OSCLAIM / REALCLAIM layout (several sheets, two-row banner headers):
 *   - `TYPE CLAIM` says MUTU (quality) or SUSUT (shortage) - the split Quality Claim and Shortage Claim need. Checked on 2,477 CR numbers
 *     KLIP already held from the old files: the type agrees on every one.
 *   - `Status` is the claim's stage: CR = Claim Request (outstanding), CM = Claim Memo (already claimed = realised). X and XX are claims
 *     SAP cancelled / wrote off; they are neither outstanding nor realised, so they are skipped and the uploader is told how many.
 *   - Numbers are text with padding and thousands commas ("     7,890.490"), dates are text `dd.mm.yyyy`.
 *   - The file has no commodity, destination, KETERANGAN, traders, kebun, created-by or quality-parameter columns. Those stay empty here.
 *   - The approved quantity column is empty on every row, so a realised claim's quantity is the claimed quantity; its amount is the approved
 *     (DISETUJUI) IDR amount, falling back to the claimed one.
 *
 * Pure - no database.
 */

export interface ClaimFlatParseResult {
  /** CR rows: they replace the outstanding snapshot. */
  os: ClaimDataParseResult;
  /** CM rows: they are upserted into the realised claims. */
  real: ClaimDataParseResult;
  /** CR numbers of the X / XX rows: a realised claim held under one of these is withdrawn. */
  withdrawnCrNos: string[];
  statusCounts: Record<string, number>;
}

const H = {
  vendorCode: 'VENDOR CODE',
  vendorName: 'VENDOR NAME',
  groupOfVendor: 'GROUP OF VENDOR',
  groupKey: 'GROUP KEY',
  vendorType: 'VENDOR TYPE',
  cargoSource: 'CARGO SOURCE',
  status: 'STATUS',
  crNo: 'CR NO CLAIM',
  crDate: 'CR DATE CLAIM',
  po: 'NO PO',
  contract: 'NO KONTRAK',
  currency: 'CURRENCY',
  company: 'COMPANY CODE',
  type: 'TYPE CLAIM',
  qty: 'JLH CLAIM DIAJUKAN QUANTITY',
  uom: 'JLH CLAIM DIAJUKAN UOM',
  claimedBefore: 'JLH CLAIM DIAJUKAN AMOUNT BEFORE TAX (IDR)',
  claimedAfter: 'JLH CLAIM DIAJUKAN AMOUNT AFTER TAX (IDR)',
  approvedBefore: 'JLH CLAIM DISETUJUI AMOUNT BEFORE TAX (IDR)',
  approvedAfter: 'JLH CLAIM DISETUJUI AMOUNT AFTER TAX (IDR)',
} as const;

/** Header label -> first column carrying it (the repeated TAX labels are read by position, see the tax lookup below). */
function headerIndex(headerRow: unknown[]): Map<string, number> {
  const index = new Map<string, number>();
  headerRow.forEach((cell, i) => {
    const name = normClaimDataHeader(cell);
    if (name && !index.has(name)) index.set(name, i);
  });
  return index;
}

/** Is this workbook the flat report? (Checked on the first sheet's first rows, so the old OSCLAIM files are never taken for it.) */
export function isClaimFlatWorkbook(wb: XLSX.WorkBook): boolean {
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws || !ws['!ref']) return false;
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, blankrows: false, raw: true, range: 0 }) as unknown[][];
  const first = (rows[0] || []).map(normClaimDataHeader);
  return first.includes(H.crNo) && first.includes(H.status) && first.includes(H.type);
}

const text = (v: unknown): string | null => {
  if (v == null) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s ? s : null;
};

const num = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).replace(/,/g, '').trim();
  if (!s || s === '-') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

const NO_MUTU = (): ClaimDataMutu => ({ ffa: null, mi: null, dns: null, dobi: null });

function emptyResult(kind: ClaimDataKind): ClaimDataParseResult {
  return {
    kind,
    rows: [],
    errors: [],
    warnings: [],
    sheetsRead: 1,
    sheetsSkipped: [],
    subtotalRowsSkipped: 0,
    reportedTotals: null,
    rowTotals: { qty: 0, amountAfterTax: 0 },
  };
}

export function parseClaimFlatWorkbook(wb: XLSX.WorkBook): ClaimFlatParseResult {
  const os = emptyResult('os');
  const real = emptyResult('real');
  const out: ClaimFlatParseResult = { os, real, withdrawnCrNos: [], statusCounts: {} };

  const sheetName = wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  const rows = (ws ? XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, blankrows: false, raw: true }) : []) as unknown[][];
  const index = headerIndex(rows[0] || []);
  const missing = [H.crNo, H.crDate, H.type, H.status, H.po, H.qty, H.claimedAfter].filter((h) => !index.has(h));
  if (missing.length > 0) {
    const msg = `Missing columns: ${missing.join(', ')}.`;
    os.errors.push(msg);
    real.errors.push(msg);
    return out;
  }
  const col = (h: string) => index.get(h) ?? -1;
  const at = (row: unknown[], h: string) => {
    const c = col(h);
    return c >= 0 ? row[c] : null;
  };

  let badType = 0;
  let noCr = 0;
  let unknownStatus = 0;
  const seen = new Map<string, number>();
  let dupes = 0;
  const wd = new Set<string>();

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i] || [];
    if (row.every((x) => x == null || String(x).trim() === '')) continue;
    const crRaw = at(row, H.crNo);
    const crNo = crRaw == null ? '' : String(typeof crRaw === 'number' ? Math.trunc(crRaw) : crRaw).trim();
    if (!/^\d{6,}$/.test(crNo)) {
      noCr++;
      continue;
    }
    const status = (text(at(row, H.status)) ?? '').toUpperCase();
    out.statusCounts[status || '(blank)'] = (out.statusCounts[status || '(blank)'] ?? 0) + 1;
    const typeRaw = text(at(row, H.type));
    const typeUp = typeRaw ? typeRaw.toUpperCase() : null;
    const claimType: ClaimDataClaimType | null = typeUp === 'MUTU' || typeUp === 'SUSUT' ? typeUp : null;

    if (status === 'X' || status === 'XX') {
      wd.add(crNo);
      continue;
    }
    const target = status === 'CR' ? os : status === 'CM' ? real : null;
    if (!target) {
      unknownStatus++;
      continue;
    }
    if (!claimType) {
      badType++;
      continue;
    }

    const isReal = target.kind === 'real';
    const claimedBefore = num(at(row, H.claimedBefore));
    const claimedAfter = num(at(row, H.claimedAfter));
    const approvedAfter = num(at(row, H.approvedAfter));
    const useApproved = isReal && approvedAfter != null;
    const amountAfterTax = useApproved ? approvedAfter : claimedAfter;
    const amountBeforeTax = useApproved ? num(at(row, H.approvedBefore)) : claimedBefore;
    // The TAX label repeats (US$ block, IDR block): the IDR tax sits right after its BEFORE TAX (IDR) column.
    const taxAfter = (h: string) => (col(h) >= 0 ? num(row[col(h) + 1]) : null);
    const tax = useApproved ? taxAfter(H.approvedBefore) : taxAfter(H.claimedBefore);

    const raw: Record<string, unknown> = {};
    (rows[0] || []).forEach((label, c) => {
      const v = row[c];
      if (v == null || String(v).trim() === '') return;
      const key = normClaimDataHeader(label) || `COL ${c}`;
      const k = key in raw ? `${key} #${c}` : key;
      raw[k] = typeof v === 'string' ? v.trim() : v;
    });

    const rec: ClaimDataRow = {
      kind: target.kind,
      sheetName,
      sheetRow: i + 1,
      claimType,
      typeRaw,
      vendorCode: text(at(row, H.vendorCode)),
      vendorName: text(at(row, H.vendorName)),
      groupOfVendor: text(at(row, H.groupOfVendor)),
      groupKey: text(at(row, H.groupKey)),
      vendorType: text(at(row, H.vendorType)),
      cargoSource: text(at(row, H.cargoSource)),
      traders: null,
      kebun: null,
      createdBy: null,
      sta: status,
      crNo,
      crDate: parseClaimDataDate(at(row, H.crDate)),
      cmNo: null,
      cmDate: null,
      poCnDate: null,
      osDaysFile: null,
      dest: null,
      poNumber: text(at(row, H.po)),
      contractExtNo: text(at(row, H.contract)),
      comm: null,
      commodity: null,
      materialDescription: null,
      companyCode: text(at(row, H.company)),
      currency: 'IDR',
      uom: text(at(row, H.uom)) ?? 'KG',
      keterangan: null,
      transportGroup: null,
      mutuKontrak: NO_MUTU(),
      mutuKlaim: NO_MUTU(),
      qty: num(at(row, H.qty)),
      qtySubmitted: isReal ? num(at(row, H.qty)) : null,
      amountBeforeTax,
      tax,
      amountAfterTax,
      raw,
    };
    const key = `${claimType}|${crNo}`;
    const earlier = seen.get(`${target.kind}|${key}`);
    if (earlier !== undefined) {
      const old = target.rows[earlier];
      target.rowTotals.qty -= old.qty ?? 0;
      target.rowTotals.amountAfterTax -= old.amountAfterTax ?? 0;
      target.rows[earlier] = rec;
      dupes++;
    } else {
      seen.set(`${target.kind}|${key}`, target.rows.length);
      target.rows.push(rec);
    }
    target.rowTotals.qty += rec.qty ?? 0;
    target.rowTotals.amountAfterTax += rec.amountAfterTax ?? 0;
  }

  out.withdrawnCrNos = [...wd];
  const note = (msg: string) => {
    os.warnings.push(msg);
    real.warnings.push(msg);
  };
  if (wd.size > 0) {
    const x = out.statusCounts['X'] ?? 0;
    const xx = out.statusCounts['XX'] ?? 0;
    note(`${wd.size} claim(s) with status X (${x}) or XX (${xx}) were skipped: they are neither outstanding nor realised.`);
  }
  if (unknownStatus > 0) note(`${unknownStatus} row(s) with a Status other than CR / CM / X / XX were skipped.`);
  if (badType > 0) note(`${badType} row(s) with a TYPE CLAIM other than MUTU / SUSUT were skipped.`);
  if (noCr > 0) note(`${noCr} row(s) without a valid CR number were skipped.`);
  if (dupes > 0) note(`${dupes} claim(s) appear more than once in the file; the last occurrence was used.`);
  if (os.rows.length + real.rows.length === 0) {
    os.errors.push('The file has no claim rows.');
    real.errors.push('The file has no claim rows.');
  }
  return out;
}
