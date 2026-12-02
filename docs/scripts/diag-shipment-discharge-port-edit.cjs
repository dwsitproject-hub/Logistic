/**
 * Who set the Discharge Port of a shipment, and is it what SAP says?
 *
 * Edit Shipment marks a field KLIP (changed in KLIP) with the SAP value under it. When they differ the KLIP value wins on screen, in the Master Port id, in the filters and in
 * the JPS check. This prints, for one STO (or operation id):
 *   1. every shipment row of it and of its operation: status, the discharge port text, the Master Port that text resolves to, and klip_edited_fields (is port_of_discharge
 *      listed? then a person typed it, SAP did not write it);
 *   2. its discharge legs (vessel_loading_ports) the same way;
 *   3. what SAP wrote: the port text of the newest sap_processed_data rows of each contract, and the Master Port that resolves to;
 *   4. the audit trail of those shipments that touched a port field: who, when, from what to what.
 *
 * READ ONLY. Needs no deploy - it uses the code already in the image.
 *
 *   cd /opt/klip && git fetch origin main --quiet && git show origin/main:docs/scripts/diag-shipment-discharge-port-edit.cjs \
 *     | docker exec -i klip-backend node - --sto=1006021152
 */
const path = require('path');
const dist = (p) => require(path.join(process.cwd(), 'dist', p));

const line = (s = '') => console.log(s);

(async () => {
  const pool = dist('database/connection').default;
  const port = dist('utils/portDisplaySql');

  const showAll = process.argv.includes('--all');
  const arg = process.argv.find((a) => a.startsWith('--sto='));
  const key = (arg ? arg.slice('--sto='.length) : '').trim();
  if (!key) {
    console.error('Give the STO number or the operation id: --sto=1006021152');
    process.exit(1);
  }

  try {
    const rows = await pool.query(
      `SELECT s.id::text AS id, s.shipment_id, s.operation_id, c.contract_id AS contract_number, c.po_number, COALESCE(s.status, '') AS status,
              s.port_of_discharge, mp.port AS master_port, s.klip_edited_fields, s.created_at, s.updated_at
         FROM shipments s
         JOIN contracts c ON c.id = s.contract_id
         LEFT JOIN master_loading_ports mp ON mp.id = s.discharge_master_port_id
        WHERE TRIM(s.shipment_id::text) = $1 OR TRIM(s.operation_id::text) = $1
           OR NULLIF(TRIM(s.operation_id::text), '') IN (
                SELECT NULLIF(TRIM(s2.operation_id::text), '') FROM shipments s2 WHERE TRIM(s2.shipment_id::text) = $1 OR TRIM(s2.operation_id::text) = $1)
        ORDER BY s.created_at`,
      [key],
    );
    line(`== 1. shipment rows of ${key} and of its operation (${rows.rows.length})`);
    if (rows.rows.length === 0) {
      line('  none');
      return;
    }
    for (const r of rows.rows) {
      const typed = Array.isArray(r.klip_edited_fields) && r.klip_edited_fields.includes('port_of_discharge');
      line(
        `  ${r.id.slice(0, 8)}  sto=${r.shipment_id || '-'} op=${r.operation_id || '-'} contract=${r.contract_number} po=${r.po_number || '-'} ${r.status}` +
          `\n      discharge text="${r.port_of_discharge ?? ''}"  -> Master Port: ${r.master_port ?? 'NONE'}  typed in KLIP: ${typed ? 'YES (port_of_discharge in klip_edited_fields)' : 'no'}` +
          `  created ${r.created_at ? new Date(r.created_at).toISOString().slice(0, 19) : '-'}Z  updated ${r.updated_at ? new Date(r.updated_at).toISOString().slice(0, 19) : '-'}Z`,
      );
    }
    const ids = rows.rows.map((r) => r.id);
    const contracts = [...new Set(rows.rows.map((r) => r.contract_number))];

    const legs = await pool.query(
      `SELECT v.shipment_id::text AS shipment_id, v.port_sequence, v.port_name, mp.port AS master_port, COALESCE(v.is_discharge_port, FALSE) AS is_discharge,
              COALESCE(v.is_cancelled, FALSE) AS is_cancelled, v.klip_edited_fields, v.updated_at
         FROM vessel_loading_ports v
         LEFT JOIN master_loading_ports mp ON mp.id = v.master_port_id
        WHERE v.shipment_id::text = ANY($1::text[]) AND COALESCE(v.is_discharge_port, FALSE) IS TRUE
        ORDER BY v.shipment_id, v.port_sequence`,
      [ids],
    );
    line();
    line(`== 2. discharge legs (${legs.rows.length})`);
    for (const l of legs.rows) {
      const typed = Array.isArray(l.klip_edited_fields) && l.klip_edited_fields.includes('port_name');
      line(
        `  ${l.shipment_id.slice(0, 8)} seq=${l.port_sequence} "${l.port_name ?? ''}" -> Master Port: ${l.master_port ?? 'NONE'} cancelled=${l.is_cancelled ? 'yes' : 'no'} ` +
          `typed in KLIP: ${typed ? 'YES' : 'no'}`,
      );
    }

    line();
    line('== 3. what SAP wrote (newest rows per contract)');
    for (const cn of contracts) {
      const sap = await pool.query(
        `SELECT spd.po_number, spd.sto_number, spd.created_at, ${port.sapSpdDischargePortTextExpr('spd')} AS dp_text,
                (SELECT p.port FROM master_loading_ports p WHERE p.id = klip_resolve_master_port_id(${port.sapSpdDischargePortTextExpr('spd')})) AS master_port
           FROM sap_processed_data spd
          WHERE spd.contract_number = $1
          ORDER BY spd.created_at DESC NULLS LAST
          LIMIT 5`,
        [cn],
      );
      line(`  contract ${cn}:`);
      for (const s of sap.rows) {
        line(`    po=${s.po_number || '-'} sto=${s.sto_number || '-'} ${s.created_at ? new Date(s.created_at).toISOString().slice(0, 10) : '-'}  SAP discharge="${s.dp_text ?? 'NULL'}" -> ${s.master_port ?? 'NONE'}`);
      }
    }

    const audit = await pool.query(
      `SELECT a.timestamp, a.action, a.entity_type, a.entity_id::text AS entity_id, COALESCE(u.username, u.email, '?') AS who,
              a.before_data->>'port_of_discharge' AS before_port, a.after_data->>'port_of_discharge' AS after_port,
              a.before_data->>'discharge_port' AS before_dp, a.after_data->>'discharge_port' AS after_dp
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.user_id
        WHERE a.entity_id::text = ANY($1::text[])
          AND ($2::boolean OR a.before_data::text ILIKE '%discharge%' OR a.after_data::text ILIKE '%discharge%')
        ORDER BY CASE WHEN $2::boolean THEN a.timestamp END ASC, a.timestamp DESC
        LIMIT 40`,
      [ids, showAll],
    );
    line();
    line(`== 4. audit trail ${showAll ? '(ALL entries, oldest first: the first one is how the shipment was created)' : 'that mentions a discharge field (newest first)'} (${audit.rows.length})`);
    for (const a of audit.rows) {
      const before = a.before_port ?? a.before_dp ?? '(not in the log)';
      const after = a.after_port ?? a.after_dp ?? '(not in the log)';
      line(`  ${new Date(a.timestamp).toISOString().slice(0, 19)}Z  ${a.who}  ${a.action} ${a.entity_type} ${a.entity_id.slice(0, 8)}:  "${before}"  ->  "${after}"`);
    }
    if (audit.rows.length === 0) line('  nothing: no audit entry records a discharge change for these rows (the value may come from an import or a script).');

    // B2B: the origin PO's ending child (the real destination). The middle trading plant is the origin's own SAP port.
    line();
    line('== 5. B2B ending child of each PO (b2b_ending_child_snapshot)');
    const pos = [...new Set(rows.rows.map((r) => r.po_number).filter(Boolean))];
    if (pos.length === 0) line('  no PO');
    for (const po of pos) {
      const b = await pool.query(
        `SELECT origin_po, plant_code, company_name, buyer, unload_location, discharge_port, refreshed_at FROM b2b_ending_child_snapshot WHERE origin_po = $1`,
        [po],
      );
      if (b.rows.length === 0) line(`  PO ${po}: not a B2B origin (no row)`);
      for (const x of b.rows) {
        line(`  PO ${po}: child plant ${x.plant_code || '-'} / ${x.company_name || '-'}  buyer=${x.buyer || '-'}  unload="${x.unload_location || '-'}"  child discharge port="${x.discharge_port || '-'}"`);
      }
    }
  } finally {
    await pool.end();
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
