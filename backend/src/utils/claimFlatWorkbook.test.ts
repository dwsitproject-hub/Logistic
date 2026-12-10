import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { isClaimFlatWorkbook, parseClaimFlatWorkbook } from './claimFlatWorkbook';

const HEAD = [
  'Vendor Code', 'Vendor Name', 'Group of Vendor Code', 'Group of Vendor', 'Group Key', 'Vendor Type', 'Cargo Source', 'Status', 'CR No Claim', 'CR Date Claim',
  'NO PO', 'NO KONTRAK', 'CURRENCY', 'COMPANY CODE', 'YIELD KTR', 'YIELD RLS', 'YIELD DIF', 'TYPE CLAIM',
  'JLH CLAIM DIAJUKAN QUANTITY', 'JLH CLAIM DIAJUKAN UOM',
  'JLH CLAIM DIAJUKAN AMOUNT BEFORE TAX (US$)', 'JLH CLAIM DIAJUKAN TAX', 'JLH CLAIM DIAJUKAN AMOUNT AFTER TAX (US$)',
  'JLH CLAIM DIAJUKAN AMOUNT BEFORE TAX (IDR)', 'JLH CLAIM DIAJUKAN TAX', 'JLH CLAIM DIAJUKAN AMOUNT AFTER TAX (IDR)',
  'JLH CLAIM DISETUJUI QUANTITY',
  'JLH CLAIM DISETUJUI AMOUNT BEFORE TAX (US$)', 'JLH CLAIM DISETUJUI TAX', 'JLH CLAIM DISETUJUI AMOUNT AFTER TAX (US$)',
  'JLH CLAIM DISETUJUI AMOUNT BEFORE TAX (IDR)', 'JLH CLAIM DISETUJUI TAX', 'JLH CLAIM DISETUJUI AMOUNT AFTER TAX (IDR)',
];

function row(o: { status: string; cr: string; type: string; qty?: string; uom?: string; claimed?: [string, string, string]; approved?: [string, string, string] }): unknown[] {
  const r: unknown[] = new Array(HEAD.length).fill('');
  const set = (h: string, v: unknown, nth = 0) => {
    let seen = -1;
    HEAD.forEach((x, i) => { if (x === h && ++seen === nth) r[i] = v; });
  };
  set('Vendor Code', 'AT1'); set('Vendor Name', 'ACME'); set('Status', o.status); set('CR No Claim', o.cr); set('CR Date Claim', '26.02.2026');
  set('NO PO', '1001027102'); set('NO KONTRAK', 'EXT-1'); set('COMPANY CODE', 'EU'); set('TYPE CLAIM', o.type);
  set('JLH CLAIM DIAJUKAN QUANTITY', o.qty ?? '     7,890.490'); set('JLH CLAIM DIAJUKAN UOM', o.uom ?? '');
  if (o.claimed) { set('JLH CLAIM DIAJUKAN AMOUNT BEFORE TAX (IDR)', o.claimed[0]); set('JLH CLAIM DIAJUKAN TAX', o.claimed[1], 1); set('JLH CLAIM DIAJUKAN AMOUNT AFTER TAX (IDR)', o.claimed[2]); }
  if (o.approved) { set('JLH CLAIM DISETUJUI AMOUNT BEFORE TAX (IDR)', o.approved[0]); set('JLH CLAIM DISETUJUI TAX', o.approved[1], 1); set('JLH CLAIM DISETUJUI AMOUNT AFTER TAX (IDR)', o.approved[2]); }
  return r;
}

const book = (rows: unknown[][]) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([HEAD, ...rows]), 'Sheet1');
  return wb;
};

describe('the flat claim report', () => {
  const wb = book([
    row({ status: 'CR', cr: '1005002001', type: 'SUSUT', uom: 'KG', claimed: ['  1,000.00', '110.00', '  1,110.00'] }),
    row({ status: 'CR', cr: '1005002002', type: 'MUTU', uom: 'KG', claimed: ['2,000.00', '', '2,000.00'] }),
    row({ status: 'CM', cr: '9085000260', type: 'MUTU', claimed: ['5,000.00', '550.00', '5,550.00'], approved: ['4,000.00', '440.00', '4,440.00'] }),
    row({ status: 'X', cr: '1005002382', type: 'MUTU', claimed: ['1.00', '', '1.00'] }),
    row({ status: 'XX', cr: '1005002383', type: 'SUSUT', claimed: ['1.00', '', '1.00'] }),
    row({ status: 'CR', cr: '1005002099', type: 'OTHER', claimed: ['1.00', '', '1.00'] }),
  ]);

  it('is recognised by its header, and the old multi-sheet OSCLAIM layout is not', () => {
    expect(isClaimFlatWorkbook(wb)).toBe(true);
    const old = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(old, XLSX.utils.aoa_to_sheet([['VENDOR CODE', 'CR NO', 'TYPE OF CLAIM']]), 'P1');
    expect(isClaimFlatWorkbook(old)).toBe(false);
  });

  it('splits by Status (CR outstanding, CM realised) and by TYPE CLAIM, and skips X / XX and unknown types', () => {
    const p = parseClaimFlatWorkbook(wb);
    expect(p.os.rows.map((r) => [r.crNo, r.claimType])).toEqual([['1005002001', 'SUSUT'], ['1005002002', 'MUTU']]);
    expect(p.real.rows.map((r) => [r.crNo, r.claimType])).toEqual([['9085000260', 'MUTU']]);
    expect(p.withdrawnCrNos.sort()).toEqual(['1005002382', '1005002383']);
    expect(p.os.warnings.join(' ')).toMatch(/2 claim\(s\) with status X \(1\) or XX \(1\)/);
    expect(p.os.warnings.join(' ')).toMatch(/1 row\(s\) with a TYPE CLAIM other than MUTU/);
  });

  it('reads padded text numbers and the IDR tax, and a realised claim takes the approved amount', () => {
    const p = parseClaimFlatWorkbook(wb);
    expect(p.os.rows[0]).toMatchObject({ qty: 7890.49, amountBeforeTax: 1000, tax: 110, amountAfterTax: 1110, uom: 'KG', crDate: '2026-02-26', sta: 'CR' });
    expect(p.real.rows[0]).toMatchObject({ qty: 7890.49, amountBeforeTax: 4000, tax: 440, amountAfterTax: 4440, uom: 'KG', sta: 'CM' });
    expect(p.os.rowTotals.amountAfterTax).toBe(3110);
  });

  it('reports a file without the needed columns as an error', () => {
    const bad = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(bad, XLSX.utils.aoa_to_sheet([['CR No Claim', 'Status', 'TYPE CLAIM'], ['1', 'CR', 'MUTU']]), 'Sheet1');
    expect(parseClaimFlatWorkbook(bad).os.errors[0]).toMatch(/Missing columns/);
  });
});
