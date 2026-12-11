/*
 * Load "who created the PO" for POs the daily ME2N load does not cover (e.g. the POs of 2025), into commercial_po_creators (COD Dashboard > By user).
 *
 *   cd /opt/klip && docker cp "PO User 2025.XLSX" klip-backend:/tmp/pouser.xlsx
 *   cd /opt/klip && git fetch origin main --quiet && git show origin/main:docs/scripts/import-commercial-po-creators.cjs | docker exec -i klip-backend node - /tmp/pouser.xlsx
 *   add --apply to write (without it nothing is written: it prints what it would load and what it found).
 *   add --overwrite to also change a PO whose stored creator differs from the file (default: a creator already stored is kept).
 *
 * The first sheet has the SAP report columns "Purchasing Document", "Item", "Plant", "Created by", "Deletion indicator" (one row per PO item).
 * Rules:
 *  - one row per PO: the items of a PO share the creator; a PO with two creators in the file keeps the first and is reported;
 *  - a row with a Deletion indicator is skipped (a deleted item says nothing about the PO), but a PO is loaded if any of its items is not deleted;
 *  - the creator is read as text; a number cell keeps every digit and an all-digit value shorter than 11 gets its leading zeros back;
 *  - only creators are written: nothing is written to contracts, the archive or the documents.
 */
const path = require('path');
const XLSX = require('xlsx');
const dist = (p) => require(path.join(process.cwd(), 'dist', p));

const APPLY = process.argv.includes('--apply');
const OVERWRITE = process.argv.includes('--overwrite');
const FILE = process.argv.slice(2).find((a) => !a.startsWith('--'));

const text = (v) => (v === null || v === undefined ? '' : String(v).trim());

function creatorOf(cell) {
  if (cell === null || cell === undefined || cell === '') return '';
  let s = typeof cell === 'number' ? String(Math.round(cell)) : text(cell);
  if (/^\d+$/.test(s) && s.length < 11) s = s.padStart(11, '0');
  return s;
}

const top = (arr, n = 20) => {
  const m = new Map();
  for (const a of arr) m.set(a, (m.get(a) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
};

function read(wb) {
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
  const head = rows[0].map((h) => text(h).toLowerCase());
  const col = (name) => head.indexOf(name);
  const iPo = col('purchasing document');
  const iBy = col('created by');
  const iDel = col('deletion indicator');
  if (iPo < 0 || iBy < 0) throw new Error('The first sheet needs the columns "Purchasing Document" and "Created by".');
  const creators = new Map();
  const conflicts = new Set();
  let skippedDeleted = 0;
  let badRows = 0;
  for (const r of rows.slice(1)) {
    const po = text(r[iPo]);
    const by = creatorOf(r[iBy]);
    if (!/^\d{10}$/.test(po) || !by) {
      badRows += 1;
      continue;
    }
    if (iDel >= 0 && text(r[iDel])) {
      skippedDeleted += 1;
      continue;
    }
    const known = creators.get(po);
    if (known === undefined) creators.set(po, by);
    else if (known !== by) conflicts.add(po);
  }
  return { creators, conflicts, skippedDeleted, badRows, rows: rows.length - 1 };
}

(async () => {
  if (!FILE) {
    console.error('Give the workbook path: node - /tmp/pouser.xlsx [--apply] [--overwrite]');
    process.exit(1);
  }
  const pool = dist('database/connection').default;
  try {
    const wb = XLSX.readFile(FILE);
    const { creators, conflicts, skippedDeleted, badRows, rows } = read(wb);
    const pos = [...creators.keys()];
    console.log(`Read: ${rows} item rows, ${pos.length} POs with a creator.`);
    console.log(`Skipped: ${skippedDeleted} deleted item rows, ${badRows} rows without a 10-digit PO or a creator.`);
    if (conflicts.size) console.log(`A PO with two creators in the file (the first is kept): ${conflicts.size}`);
    console.log('Creators in the file:', top([...creators.values()]));

    const have = await pool.query('SELECT po_number, created_by FROM commercial_po_creators WHERE po_number = ANY($1::text[])', [pos]);
    const stored = new Map(have.rows.map((r) => [r.po_number, r.created_by]));
    const fresh = pos.filter((p) => !stored.has(p));
    const same = pos.filter((p) => stored.has(p) && stored.get(p) === creators.get(p));
    const differ = pos.filter((p) => stored.has(p) && stored.get(p) !== creators.get(p));
    console.log(`\nAgainst commercial_po_creators: new ${fresh.length}, same ${same.length}, different ${differ.length}.`);
    if (differ.length) {
      console.log('Different (stored -> file, count):', top(differ.map((p) => `${stored.get(p)} -> ${creators.get(p)}`), 15));
      console.log(`  first: ${differ.slice(0, 5).map((p) => `${p} (${stored.get(p)} -> ${creators.get(p)})`).join(', ')}`);
      console.log(OVERWRITE ? '  --overwrite is set: these will be changed.' : '  without --overwrite these keep the stored creator.');
    }

    const where = await pool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM contracts WHERE NULLIF(TRIM(po_number), '') = ANY($1::text[])) AS in_contracts,
         (SELECT COUNT(*)::int FROM commercial_po_archive WHERE po_number = ANY($1::text[])) AS in_archive`,
      [pos],
    );
    console.log(`POs found in contracts: ${where.rows[0].in_contracts}, in the 2024 archive: ${where.rows[0].in_archive} (the rest show on COD only once they exist in KLIP).`);

    const names = await pool.query(`SELECT user_id FROM sap_users WHERE display_name <> ''`);
    const named = new Set(names.rows.map((r) => r.user_id));
    const unnamed = [...new Set(creators.values())].filter((c) => !named.has(c));
    console.log(`Creators in the file with no name in SAP Users (the dashboard shows their number): ${unnamed.length}${unnamed.length ? ' -> ' + unnamed.join(', ') : ''}`);

    // A number Excel rounded to 6 digits (621811000000) next to the real one (621810747893) in the same range.
    const dbCreators = await pool.query('SELECT created_by, COUNT(*)::int AS n FROM commercial_po_creators GROUP BY 1');
    const fileSet = new Set(creators.values());
    const suspects = dbCreators.rows.filter((r) => /^\d{12}$/.test(r.created_by) && /0{4,}$/.test(r.created_by));
    for (const s of suspects) {
      const twins = [...fileSet].filter((c) => c !== s.created_by && c.length === s.created_by.length && Math.abs(Number(c) - Number(s.created_by)) < 5e6);
      console.log(
        `Look: stored creator ${s.created_by} (${s.n} POs) ends in zeros, as a rounded number does` +
          (twins.length ? `; the file has ${twins.join(', ')} close to it.` : '.'),
      );
    }

    if (!APPLY) {
      console.log('\nDry run: nothing written. Add --apply to load.');
      return;
    }
    const toWrite = OVERWRITE ? pos : fresh;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (let i = 0; i < toWrite.length; i += 2000) {
        const part = toWrite.slice(i, i + 2000);
        await client.query(
          `INSERT INTO commercial_po_creators (po_number, created_by, source_file, loaded_by)
           SELECT t.po, t.by, $3, NULL FROM unnest($1::text[], $2::text[]) AS t(po, by)
           ON CONFLICT (po_number) DO ${
             OVERWRITE
               ? 'UPDATE SET created_by = EXCLUDED.created_by, source_file = EXCLUDED.source_file, loaded_at = CURRENT_TIMESTAMP'
               : 'NOTHING'
           }`,
          [part, part.map((p) => creators.get(p)), path.basename(FILE)],
        );
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
    const k = await pool.query('SELECT COUNT(*)::int AS n FROM commercial_po_creators');
    console.log(`\nLoaded ${toWrite.length} POs. commercial_po_creators now holds ${k.rows[0].n}.`);
  } finally {
    await pool.end();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
