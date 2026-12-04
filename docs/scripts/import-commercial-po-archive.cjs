/*
 * Load the POs of an earlier year (the KJB 2024 register + the ME2N report) into commercial_po_archive, for Commercial Documents (COD) only, and the PO creators
 * into commercial_po_creators (Dashboard > By user).
 *
 *   cd /opt/klip && docker cp "KJB 2024.xlsx" klip-backend:/tmp/kjb.xlsx
 *   cd /opt/klip && git fetch origin main --quiet && git show origin/main:docs/scripts/import-commercial-po-archive.cjs | docker exec -i klip-backend node - /tmp/kjb.xlsx
 *   add --apply to write (without it nothing is written: it prints what it would load and what it could not map).
 *
 * The workbook has a sheet "KJB 2024" (the contract register: one row per PO ITEM, "1001014672/01", "/02") and a sheet "ME2N" (the SAP report: one row per PO item, with the
 * material, the plant and the SAP user who created the PO). KJB is the base of a PO; ME2N fills what KJB does not have (the product name, the creator) and adds the POs
 * KJB does not list. Nothing is written to contracts: KLIP's own pages never see these rows (migration 278).
 *
 * Rules:
 *  - a PO with several items has one row here: the quantities are added, the price / contract / dates are the first item's;
 *  - quantity is stored in KG and the price per KG (a row in MT is converted), the way COD shows Contract Qty and Total Price;
 *  - the incoterm is the first word of the KJB text ("FRC PORT TANJUNG PURA"); the rest is the place, cleaned to the names the COD plant filter already uses (TANJUNG PURA, LUBUK
 *    GAUNG, TANJUNG MORAWA ...). A place that does not look like a port or a plant (a supplier's site on an LCO PO) is left empty: the PO shows as Unassigned;
 *  - the creator is the SAP user number of the ME2N column "Created" (read as a number: the sheet shows a long one as 6.22E+11 but the cell holds all the digits); an
 *    11-digit number that Excel cut a leading zero from is given the zero back;
 *  - a PO that is already in the archive is updated; a PO that is in contracts is never repeated by COD (the query skips it); a creator already known is kept.
 */
const path = require('path');
const XLSX = require('xlsx');
const dist = (p) => require(path.join(process.cwd(), 'dist', p));

const APPLY = process.argv.includes('--apply');
const FILE = process.argv.slice(2).find((a) => !a.startsWith('--'));
const SOURCE = 'KJB 2024';

// Material code -> the product code KLIP uses on contracts.product. Only the ones that are certain; the rest keep the ME2N name.
const PRODUCT_BY_MATERIAL = {
  '8010-10.11102': 'CPO',
  '8010-10.11103': 'CPO',
  '8031-10.11101': 'SHELL PALM',
  '8030-10.11101': 'SHELL PALM',
  '8030-10.11109': 'PK',
  '8010-10.29010': 'POME',
  '8013-10.29010': 'POME',
  '8010-10.29011': 'POME',
  '8010-10.21700': 'RBDPS',
  '8010-10.27010': 'PFAD',
};
const SITE_ALIAS = {
  'TJ MOERAWA': 'TANJUNG MORAWA',
  'TJ.MORAWA': 'TANJUNG MORAWA',
  'TJ MORAWA': 'TANJUNG MORAWA',
  'TJ. BUTON': 'TANJUNG BUTON',
  'TJ BUTON': 'TANJUNG BUTON',
  'TJ. PURA': 'TANJUNG PURA',
  'TJ PURA': 'TANJUNG PURA',
  'LKS PALEMBANG': 'PALEMBANG',
};

const text = (v) => (v === null || v === undefined ? '' : String(v).trim());
const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = text(v).replace(/,/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const isoDate = (v) => {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text(v));
  if (!m) return null;
  const d = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return Number.isNaN(Date.parse(d)) ? null : d;
};
const currency = (v) => {
  const s = text(v).toUpperCase();
  if (!s) return 'IDR';
  return s === 'US$' ? 'USD' : s;
};
/** KJB "FRC PORT TANJUNG PURA" / ME2N IncoT "FRC" + Part 2 "PORT TANJUNG PURA". */
function splitIncoterm(kjbText, me2nIncoterm, me2nPart2) {
  const t = text(kjbText);
  if (t) {
    const m = /^([A-Za-z]{3})\s+(.*)$/.exec(t);
    if (m) return { incoterm: m[1].toUpperCase(), part2: m[2].trim() };
    return { incoterm: t.slice(0, 50).toUpperCase(), part2: '' };
  }
  return { incoterm: text(me2nIncoterm).toUpperCase(), part2: text(me2nPart2) };
}
/** The place of delivery, in the names the COD plant filter uses; '' when it is not a port or a plant. */
function siteOf(part2) {
  let s = text(part2).toUpperCase();
  if (!s) return '';
  const hadPrefix = /^(PORT|PLANT)\b/.test(s);
  s = s.replace(/^PLANT\s+[A-Z]{3}\s+/, '').replace(/^PORT\s+/, '').replace(/^PLANT\s+/, '').trim();
  if (SITE_ALIAS[s]) return SITE_ALIAS[s];
  if (hadPrefix || /^(MERAUKE)$/.test(s)) return s;
  return '';
}
/** SAP user number as text: a number cell keeps every digit; an 11-digit number that lost its leading zero gets it back. */
function creatorOf(cell) {
  if (cell === null || cell === undefined || cell === '') return '';
  let s = typeof cell === 'number' ? String(Math.round(cell)) : text(cell);
  if (/^\d+$/.test(s) && s.length < 11) s = s.padStart(11, '0');
  return s;
}

function readSheet(wb, name) {
  const ws = wb.Sheets[name];
  if (!ws) throw new Error(`The workbook has no sheet "${name}".`);
  // raw: true keeps numbers as numbers (a long number is not turned into 6.22E+11); dates in these sheets are text (dd.MM.yyyy).
  return XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
}

function build(wb) {
  const kjb = readSheet(wb, 'KJB 2024').slice(1).filter((r) => /^\d{10}$/.test(text(r[1])));
  const me2n = readSheet(wb, 'ME2N').slice(1).filter((r) => /^\d{10}$/.test(text(r[1])));

  const me = new Map();
  for (const r of me2n) {
    const po = text(r[1]);
    const cur = me.get(po);
    if (!cur) me.set(po, { rows: [r] });
    else cur.rows.push(r);
  }

  const out = new Map();
  const kjbPos = new Map();
  for (const r of kjb) {
    const po = text(r[1]);
    (kjbPos.get(po) || kjbPos.set(po, []).get(po)).push(r);
  }

  const toKg = (qty, unit) => (qty === null ? null : text(unit).toUpperCase() === 'MT' ? qty * 1000 : qty);
  const toPerKg = (price, unit) => (price === null ? null : text(unit).toUpperCase() === 'MT' ? price / 1000 : price);

  for (const [po, rows] of kjbPos) {
    const first = rows[0];
    const m = me.get(po);
    const mf = m ? m.rows[0] : null;
    const qty = rows.reduce((a, r) => a + (toKg(num(r[7]), r[8]) || 0), 0);
    const { incoterm, part2 } = splitIncoterm(first[23], mf && mf[46], mf && mf[47]);
    const oldCode = text(first[6]);
    const material = mf ? text(mf[10]) : /^\d{4}-/.test(oldCode) ? oldCode : '';
    const product = PRODUCT_BY_MATERIAL[material] || (oldCode && !/^\d{4}-/.test(oldCode) && !/_/.test(oldCode) ? oldCode : mf ? text(mf[11]) : '') || null;
    out.set(po, {
      po_number: po,
      contract_ext_no: rows.map((r) => text(r[24])).find(Boolean) || null,
      contract_date: isoDate(first[25]) || isoDate(first[3]),
      supplier: text(first[11]) || (mf ? text(mf[9]).replace(/^AT\d+\s+/, '') : '') || null,
      supplier_b2b: text(first[12]) || null,
      b2b_reference_po: text(first[4]) || null,
      product,
      material_code: material || null,
      plant_code: text(first[5]) || (mf ? text(mf[13]) : '') || null,
      incoterm: incoterm || null,
      incoterm_part2: part2 || null,
      plant_site: siteOf(part2) || null,
      quantity_ordered: qty || null,
      unit: 'KG',
      unit_price: toPerKg(num(first[14]), first[15]),
      currency: currency(first[13]),
      payment_due_date: isoDate(first[26]),
      item_count: rows.length,
      source: SOURCE,
      from: 'KJB',
    });
  }

  // The POs of the ME2N report that the register does not list: the base comes from the ME2N rows themselves.
  for (const [po, m] of me) {
    if (out.has(po)) continue;
    const rows = m.rows;
    const f = rows[0];
    const { incoterm, part2 } = splitIncoterm('', f[46], f[47]);
    const material = text(f[10]);
    out.set(po, {
      po_number: po,
      contract_ext_no: text(f[48]) || null,
      contract_date: isoDate(f[8]),
      supplier: text(f[9]).replace(/^AT\d+\s+/, '') || null,
      supplier_b2b: null,
      b2b_reference_po: null,
      product: PRODUCT_BY_MATERIAL[material] || text(f[11]) || null,
      material_code: material || null,
      plant_code: text(f[13]) || null,
      incoterm: incoterm || null,
      incoterm_part2: part2 || null,
      plant_site: siteOf(part2) || null,
      quantity_ordered: rows.reduce((a, r) => a + (toKg(num(r[14]), r[15]) || 0), 0) || null,
      unit: 'KG',
      unit_price: toPerKg(num(f[16]), f[15]),
      currency: currency(f[37]),
      payment_due_date: null,
      item_count: rows.length,
      source: SOURCE,
      from: 'ME2N only',
    });
  }

  const creators = new Map();
  const creatorConflicts = [];
  for (const [po, m] of me) {
    for (const r of m.rows) {
      const c = creatorOf(r[49]);
      if (!c) continue;
      const known = creators.get(po);
      if (known === undefined) creators.set(po, c);
      else if (known !== c) creatorConflicts.push(po);
    }
  }
  return { archive: [...out.values()], creators, creatorConflicts, counts: { kjbRows: kjb.length, kjbPos: kjbPos.size, me2nRows: me2n.length, me2nPos: me.size } };
}

const top = (arr, n = 15) => {
  const m = new Map();
  arr.forEach((v) => m.set(v, (m.get(v) || 0) + 1));
  return [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
};

(async () => {
  if (!FILE) {
    console.error('Give the workbook path: node - /tmp/kjb.xlsx [--apply]');
    process.exit(1);
  }
  const pool = dist('database/connection').default;
  try {
    const wb = XLSX.readFile(FILE);
    const { archive, creators, creatorConflicts, counts } = build(wb);
    console.log(`Read: KJB ${counts.kjbRows} item rows / ${counts.kjbPos} POs, ME2N ${counts.me2nRows} item rows / ${counts.me2nPos} POs.`);
    console.log(`To load: ${archive.length} POs (${archive.filter((a) => a.from === 'KJB').length} from KJB, ${archive.filter((a) => a.from === 'ME2N only').length} only in ME2N), ${creators.size} with a creator.`);
    if (creatorConflicts.length) console.log(`A PO with two creators in ME2N (the first is kept): ${new Set(creatorConflicts).size}`);
    const miss = (f) => archive.filter((a) => !a[f]).length;
    console.log(`Empty: contract ext ${miss('contract_ext_no')}, date ${miss('contract_date')}, supplier ${miss('supplier')}, product ${miss('product')}, price ${miss('unit_price')}, quantity ${miss('quantity_ordered')}, plant ${miss('plant_site')}.`);
    console.log('Years:', top(archive.map((a) => (a.contract_date || '').slice(0, 4)), 6));
    console.log('Products:', top(archive.map((a) => a.product || '(none)'), 14));
    console.log('Plants (COD filter names):', top(archive.map((a) => a.plant_site || '(Unassigned)'), 25));
    console.log('Places left Unassigned (incoterm text, count):', top(archive.filter((a) => !a.plant_site).map((a) => a.incoterm_part2 || '(empty)'), 12));
    console.log('Creators:', top([...creators.values()], 15));

    const inContracts = await pool.query(
      `SELECT COUNT(*)::int AS n FROM contracts WHERE NULLIF(TRIM(po_number), '') = ANY($1::text[])`,
      [archive.map((a) => a.po_number)],
    );
    console.log(`Already in contracts (COD will not repeat them): ${inContracts.rows[0].n}`);

    if (!APPLY) {
      console.log('\nDry run: nothing written. Add --apply to load.');
      return;
    }
    const cols = [
      'po_number', 'contract_ext_no', 'contract_date', 'supplier', 'supplier_b2b', 'b2b_reference_po', 'product', 'material_code', 'plant_code', 'incoterm',
      'incoterm_part2', 'plant_site', 'quantity_ordered', 'unit', 'unit_price', 'currency', 'payment_due_date', 'item_count', 'source',
    ];
    const typeOf = { contract_date: 'date', payment_due_date: 'date', quantity_ordered: 'numeric', unit_price: 'numeric', item_count: 'integer' };
    const recordset = cols.map((c) => `${c} ${typeOf[c] || 'text'}`).join(', ');
    const setList = cols.filter((c) => c !== 'po_number').map((c) => `${c} = EXCLUDED.${c}`).join(', ');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (let i = 0; i < archive.length; i += 1500) {
        const part = archive.slice(i, i + 1500).map((a) => Object.fromEntries(cols.map((c) => [c, a[c]])));
        await client.query(
          `INSERT INTO commercial_po_archive (${cols.join(', ')}, source_file)
           SELECT ${cols.map((c) => `t.${c}`).join(', ')}, $2 FROM jsonb_to_recordset($1::jsonb) AS t(${recordset})
           ON CONFLICT (po_number) DO UPDATE SET ${setList}, source_file = EXCLUDED.source_file, loaded_at = CURRENT_TIMESTAMP`,
          [JSON.stringify(part), path.basename(FILE)],
        );
      }
      const pairs = [...creators.entries()];
      for (let i = 0; i < pairs.length; i += 2000) {
        const part = pairs.slice(i, i + 2000);
        await client.query(
          `INSERT INTO commercial_po_creators (po_number, created_by, source_file, loaded_by)
           SELECT t.po, t.by, $3, NULL FROM unnest($1::text[], $2::text[]) AS t(po, by)
           ON CONFLICT (po_number) DO NOTHING`,
          [part.map((p) => p[0]), part.map((p) => p[1]), `${path.basename(FILE)} (${SOURCE})`],
        );
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
    const n = await pool.query('SELECT COUNT(*)::int AS n FROM commercial_po_archive');
    const k = await pool.query('SELECT COUNT(*)::int AS n FROM commercial_po_creators');
    console.log(`\nLoaded. commercial_po_archive now holds ${n.rows[0].n} POs; commercial_po_creators ${k.rows[0].n}.`);
  } finally {
    await pool.end();
  }
})().catch((e) => {
  console.error('FAILED:', e.message);
  process.exit(1);
});
