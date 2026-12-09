/**
 * Which STOs owe JPS a Shipping Instruction, and the data to build one.
 *
 * The rule, agreed with Ryan on 2026-09-23:
 *
 *   discharge port = a Master Port switched on for JPS (Integrations > JPS > Ports); no Region/Site: JPS knows only the port
 *     AND ATC Loading filled          (SAP import or a KLIP edit - one expression, both paths)
 *     AND no discharge ATA at all     (arrival, berthed, start, complete)
 *     AND status not COMPLETED/CANCELLED
 *     AND ETA discharge arrival filled  (JPS requires `eta`)
 *     AND no row in jps_shipping_instructions
 *
 * ATA Sailed appears nowhere. SAP fills it alongside ATC Loading on 1,799 of 1,818 shipments, so
 * requiring it changes nothing - and requiring its absence would mean the trigger never fires.
 *
 * Both guards earn their place. On a copy of production the ATA condition alone matched 58 STOs of
 * which 57 were already COMPLETED, while the status guard alone let through 3 STOs that had
 * already arrived but whose status was never updated. Together: 1.
 */
import { query } from '../database/connection';
import { sqlResolveMasterVesselIdFromShipment } from '../utils/masterVesselCanonicalSql';
import { shipmentListStoKeyExpr } from '../utils/shipmentStoTypeSql';
import { jpsDocumentViewUrl } from './config';
import type { JpsCargoSource, JpsShipmentSource } from './mapper';

/**
 * ATC Loading and the discharge ATAs, with a KLIP user's edit taking precedence over SAP's value -
 * the same COALESCE shape as sqlEffectiveAtaCompletedLoading() in shipmentAtaOverrideSql.ts.
 *
 * ATC Loading ends on the first loading port's ATC, exactly as that helper (and so the Shipments page) does: a manual shipment
 * keeps its ATC on vessel_loading_ports only (shipments.ata_loading_complete and the override stay empty), and without this the form
 * showed ATC Loading while "Submit to Jetty" read it as empty (STO 1004032721, 2026-12-09). The port is read by a subquery here
 * because these queries do not join vlp1; the conditions are the same as the vlp1 join's.
 */
export const EFFECTIVE_ATA_SQL = `
  COALESCE(
    sao.ata_loading_complete,
    s.ata_loading_complete,
    (SELECT v1.ata_loading_completed::date
       FROM vessel_loading_ports v1
      WHERE v1.shipment_id = s.id
        AND v1.port_sequence = 1
        AND COALESCE(v1.is_discharge_port, FALSE) IS FALSE
        AND COALESCE(v1.is_cancelled, FALSE) IS NOT TRUE
      LIMIT 1)
  )                                                               AS atc_loading,
  COALESCE(sao.ata_discharge_arrival,  s.ata_discharge_arrival)  AS ata_disch_arrival,
  COALESCE(sao.ata_discharge_berthed,  s.ata_discharge_berthed)  AS ata_disch_berthed,
  COALESCE(sao.ata_discharge_start,    s.ata_discharge_start)    AS ata_disch_start,
  COALESCE(sao.ata_discharge_complete, s.ata_discharge_complete) AS ata_disch_complete`;

/**
 * The STO key - THE SAME ONE THE SHIPMENTS PAGE GROUPS BY.
 *
 * This used to be `COALESCE(shipment_id, operation_id)`, which is a reasonable key and the wrong
 * one: the Shipments list derives its own key differently, and for a manual shipment the two never
 * agree. `shipment_id` is `MNL-…`, which is not numeric, so the list falls through to the
 * contract's `sto_number`, then `effective_sto`, then `operation_id`. KLIP submitted under `MNL-…`
 * and the list looked for something else, so every instruction JPS had accepted still read
 * "Not Sent" on the page.
 *
 * Using the list's own expression removes the second key rather than teaching the two to agree.
 * It also improves the cargo and trade-term lookups, which match `contract_stos.sto_number`: the
 * key is now a real STO number wherever one exists.
 */
export const STO_KEY_SQL = shipmentListStoKeyExpr('c', 'l', 's');

export interface EligibleSto extends JpsShipmentSource {
  shipment_ids: string[];
}

/**
 * One row per eligible STO, with its cargo lines already aggregated.
 *
 * Grouping by STO rather than by shipment row is not cosmetic: 470 of 1,042 STOs have more than
 * one `shipments` row, one per PO. Submitting per row would ask JPS to berth the same vessel
 * several times, and `external_reference` being unique per key means every repeat after the first
 * comes back 409.
 */
export interface FindEligibleOptions {
  /** Offer STOs whose last submission JPS rejected, once they have gone cold. See jpsRetryFailed(). */
  retryFailed?: boolean;
  /** How long a rejection is left alone before it is offered again. */
  retryFailedAfterMs?: number;
  /**
   * Load these STOs by name instead of asking which ones are owed an instruction.
   *
   * For amending: an instruction JPS already holds is by definition excluded from the normal
   * answer, and rebuilding its payload needs the same source data the submission was built from.
   * The eligibility conditions still apply - an STO whose vessel has since arrived drops out, and
   * amending it would be pointless anyway.
   */
  stoKeys?: string[];
}

/**
 * Resolve the SAP Company Code an STO's contracts carry (`x.company_codes[1]`) to ONE Master Company (Internal): the organisation DHM says answers to that SAP code
 * (dhm_payload.company_code_sap) first, then the one whose KLIP company_code equals it. Their code_dhm is the company_hub_code JPS wants; a deleted row gives no code and
 * says deleted. Exported so the rule can be run against real rows in a test, not read off a string.
 */
export const COMPANY_PICK_LATERAL_SQL = `LEFT JOIN LATERAL (
        SELECT CASE WHEN COALESCE(mc.dhm_is_deleted, FALSE) THEN NULL ELSE NULLIF(TRIM(mc.code_dhm), '') END AS code,
               COALESCE(mc.dhm_is_deleted, FALSE) AS deleted
          FROM master_companies mc
         WHERE UPPER(TRIM(COALESCE(mc.dhm_payload->>'company_code_sap', ''))) = x.company_codes[1]
            OR UPPER(TRIM(mc.company_code)) = x.company_codes[1]
         ORDER BY (UPPER(TRIM(COALESCE(mc.dhm_payload->>'company_code_sap', ''))) = x.company_codes[1]) DESC, mc.company_code
         LIMIT 1
      ) pick ON TRUE`;

export async function findEligibleStos(
  /**
   * The Master Ports a shipment must discharge at: the ports switched on for JPS (Integrations > JPS > Ports). A shipment's port is the Master Port its discharge port text
   * resolves to (shipments.discharge_master_port_id, else its discharge leg's master_port_id; migration 237), so a plant name such as EUP EDIBLE OIL BONTANG that is a VESSEL
   * PORT (SAP) name of PORT BONTANG counts, and a text with no Master Port does not. An empty list matches nothing: with no port switched on, nothing is eligible.
   */
  ports: string[],
  limit: number,
  options: FindEligibleOptions = {},
): Promise<EligibleSto[]> {
  /*
   * Which STOs the query answers for. By name when amending; otherwise "those not already spoken
   * for", where:
   *
   *   SKIPPED_NO_CARGO is deliberately absent. An STO held back because a product had no JPS
   *   cargo_hub_code, or because its STO quantity looked wrong, must be picked up once the data is
   *   corrected.
   *
   *   SUBMITTED and SKIPPED_PRE_EXISTING are settled for good: both name an instruction JPS
   *   already holds, so re-sending is a duplicate rather than a retry.
   *
   *   FAILED normally blocks too, because a 400 is permanent. $3 lifts that while the fix is on
   *   JPS's side; $4 keeps a rejection cold for a while first, so the sweep firing on every
   *   shipment edit cannot resend the same rejected payload once per save.
   */
  const byKeys = Array.isArray(options.stoKeys);
  const tailWhere = byKeys
    ? `WHERE e.sto_key = ANY($3::text[])`
    : `WHERE NOT EXISTS (
      SELECT 1 FROM jps_shipping_instructions j
      WHERE j.sto_key = e.sto_key
        AND (
          j.state IN ('SUBMITTED', 'SKIPPED_PRE_EXISTING')
          OR (
            j.state = 'FAILED'
            AND (
              $3::boolean IS NOT TRUE
              OR j.updated_at > NOW() - ($4::bigint || ' milliseconds')::interval
            )
          )
        )
    )`;
  const params: unknown[] = byKeys
    ? [ports, limit, options.stoKeys]
    : [ports, limit, options.retryFailed === true, Math.trunc(options.retryFailedAfterMs ?? 0)];

  const result = await query(
    `
    WITH eligible AS (
      SELECT ${STO_KEY_SQL} AS sto_key,
             MAX(s.eta_discharge_arrival) AS eta_discharge_arrival,
             MAX(s.eta_discharge_complete) AS eta_discharge_complete,
             ARRAY_AGG(DISTINCT s.id::text) AS shipment_ids,
             ARRAY_AGG(DISTINCT s.contract_id::text) FILTER (WHERE s.contract_id IS NOT NULL) AS contract_ids
      FROM shipments s
      LEFT JOIN shipment_ata_overrides sao ON sao.shipment_id = s.id
      INNER JOIN contracts c ON c.id = s.contract_id
      INNER JOIN contract_latest_spd_snapshot l ON l.contract_number = c.contract_id
      CROSS JOIN LATERAL (SELECT ${EFFECTIVE_ATA_SQL}) eff
      WHERE ${STO_KEY_SQL} IS NOT NULL
        AND eff.atc_loading IS NOT NULL
        AND eff.ata_disch_arrival IS NULL
        AND eff.ata_disch_berthed IS NULL
        AND eff.ata_disch_start IS NULL
        AND eff.ata_disch_complete IS NULL
        AND COALESCE(s.status, '') NOT IN ('COMPLETED', 'CANCELLED')
        AND s.eta_discharge_arrival IS NOT NULL
        -- only a Master Port switched on for JPS ($1): the one the shipment's discharge port text resolves to (its own id, else its active discharge leg's)
        AND COALESCE(
              s.discharge_master_port_id,
              (SELECT v.master_port_id FROM vessel_loading_ports v
                WHERE v.shipment_id = s.id
                  AND COALESCE(v.is_discharge_port, FALSE) IS TRUE
                  AND COALESCE(v.is_cancelled, FALSE) IS NOT TRUE
                  AND v.master_port_id IS NOT NULL
                ORDER BY v.port_sequence DESC
                LIMIT 1)
            ) IN (SELECT klip_resolve_master_port_id(p) FROM unnest($1::text[]) AS p)
      GROUP BY 1
    ),
    port AS (
      -- The Master Port the shipment discharges at: the Master Port its discharge port text resolves to (migration 237, kept by trigger on
      -- shipments.discharge_master_port_id and vessel_loading_ports.master_port_id; the shipment's own id wins, else its active discharge leg's - the Edit Shipment modal
      -- keeps the discharge port of a shipment planned by hand as a leg and leaves the column NULL). A plant name such as EUP EDIBLE OIL BONTANG reaches PORT BONTANG
      -- through that port's VESSEL PORT (SAP) names; discharge_port_aliases is no longer read. Its code_dhm is what JPS calls port_hub_code.
      -- Local rows have no code_dhm yet - that column is filled on SIT - so a local submit is held.
      -- A Master Port deleted in DHM (dhm_is_deleted) gives no code, like a port with none: JPS no longer knows it, so sending its old hub code would only be refused.
      -- port_deleted tells the two apart for the hold reason.
      SELECT e.sto_key,
             (ARRAY_AGG(
                CASE WHEN COALESCE(mp.dhm_is_deleted, FALSE) THEN NULL ELSE mp.code_dhm END
                ORDER BY
                  CASE WHEN mp.id IS NULL THEN 1 ELSE 0 END,
                  s.updated_at DESC NULLS LAST))[1] AS port_hub_code,
             (ARRAY_AGG(
                COALESCE(mp.dhm_is_deleted, FALSE)
                ORDER BY
                  CASE WHEN mp.id IS NULL THEN 1 ELSE 0 END,
                  s.updated_at DESC NULLS LAST))[1] AS port_deleted
      FROM eligible e
      INNER JOIN shipments s ON TRUE
      INNER JOIN contracts c ON c.id = s.contract_id
      LEFT JOIN contract_latest_spd_snapshot l ON l.contract_number = c.contract_id
      LEFT JOIN LATERAL (
        SELECT COALESCE(
          s.discharge_master_port_id,
          (SELECT v.master_port_id
             FROM vessel_loading_ports v
            WHERE v.shipment_id = s.id
              AND COALESCE(v.is_discharge_port, FALSE) IS TRUE
              AND COALESCE(v.is_cancelled, FALSE) IS NOT TRUE
              AND v.master_port_id IS NOT NULL
            ORDER BY v.port_sequence DESC
            LIMIT 1)
        ) AS id
      ) dp ON TRUE
      LEFT JOIN master_loading_ports mp ON mp.id = dp.id
      WHERE ${STO_KEY_SQL} = e.sto_key
      GROUP BY e.sto_key
    ),
    vessel AS (
      -- The vessel of record for the STO. master_vessels.dhm_code is the vessel_hub_code JPS
      -- prefers; it is empty everywhere until the DHM sync runs, so vessel_name carries the pilot.
      SELECT e.sto_key,
             -- A vessel deleted in DHM gives no code (JPS would refuse it); vessel_deleted names the reason.
             (ARRAY_AGG(mv.dhm_code ORDER BY mv.updated_at DESC)
                FILTER (WHERE mv.dhm_code IS NOT NULL AND COALESCE(mv.dhm_is_deleted, FALSE) IS NOT TRUE))[1] AS vessel_hub_code,
             COALESCE(BOOL_OR(mv.dhm_is_deleted), FALSE) AS vessel_deleted,
             (ARRAY_AGG(COALESCE(mv.vessel_name, s.vessel_name) ORDER BY s.updated_at DESC)
                FILTER (WHERE COALESCE(mv.vessel_name, s.vessel_name) IS NOT NULL))[1] AS vessel_name
      FROM eligible e
      INNER JOIN shipments s ON TRUE
      INNER JOIN contracts c ON c.id = s.contract_id
      LEFT JOIN contract_latest_spd_snapshot l ON l.contract_number = c.contract_id
      -- The same Master Vessel the Shipments page shows: the shipment's own link, a code alias, the vessel code, then the
      -- normalized name (sqlResolveMasterVesselIdFromShipment). This used to stop at the alias, so a vessel whose KLIP
      -- code is not registered as an alias (BG. AS WARRIOR 2, code MWARR2) looked like it had no Master Vessel, and
      -- therefore no DataHub code, although the page listed it under VSL-0036.
      LEFT JOIN master_vessels mv ON mv.id = ${sqlResolveMasterVesselIdFromShipment('s')}
      WHERE ${STO_KEY_SQL} = e.sto_key
      GROUP BY e.sto_key
    ),
    company AS (
      -- The operating company (JPS v5.6 company_hub_code): the SAP Company Code the STO's contracts carry, resolved through
      -- Master Company (Internal), whose code_dhm is the DataHub organisation code JPS calls company_hub_code. One
      -- instruction names one company, so when the contracts carry different codes none is chosen (company_codes lists them).
      --
      -- DHM records which SAP Company Code an organisation answers to (dhm_payload.company_code_sap), and that wins: a SAP code is matched to the organisation DHM
      -- says owns it, and only then to master_companies.company_code, KLIP's own short code. They can collide: SAP code "PM" is PT Prima Makmur Cakrawala
      -- (ORG-0006, company_code_sap PM, mapped to Dumai at JPS), while KLIP's company_code "PM" is PMC GENERAL HO JAKARTA (ORG-0016, a head office JPS does not
      -- know), which is what the STO resolved to until 2026-10-28. ONE row is picked (the SAP-code match first), and its own deleted flag decides, so a deleted
      -- head-office row cannot mark the real company deleted.
      SELECT x.sto_key,
             x.company_codes,
             pick.code AS company_hub_code,
             COALESCE(pick.deleted, FALSE) AS company_deleted
      FROM (
        SELECT e.sto_key,
               ARRAY_AGG(DISTINCT cc.company_code ORDER BY cc.company_code)
                 FILTER (WHERE cc.company_code IS NOT NULL) AS company_codes
        FROM eligible e
        INNER JOIN shipments s ON TRUE
        INNER JOIN contracts c ON c.id = s.contract_id
        LEFT JOIN contract_latest_spd_snapshot l ON l.contract_number = c.contract_id
        CROSS JOIN LATERAL (
          SELECT UPPER(NULLIF(TRIM(COALESCE(
            l.data->'contract'->>'company_code',
            l.data->'raw'->>'Company Code',
            l.data->'raw'->>'company code',
            l.data->>'Company Code',
            l.data->>'company code'
          )), '')) AS company_code
        ) cc
        WHERE ${STO_KEY_SQL} = e.sto_key
        GROUP BY e.sto_key
      ) x
      ${COMPANY_PICK_LATERAL_SQL}
    ),
    terms AS (
      -- One instruction carries one trade term, so the STO's contracts have to agree. When they do
      -- not, none is sent - the field is optional and a wrong term is worse than a missing one.
      SELECT e.sto_key,
             CASE WHEN COUNT(DISTINCT UPPER(TRIM(COALESCE(c.incoterm, '')))) = 1
                  THEN MAX(UPPER(TRIM(c.incoterm))) END AS incoterm
      FROM eligible e
      INNER JOIN contract_stos cs ON UPPER(TRIM(cs.sto_number)) = UPPER(e.sto_key)
      INNER JOIN contracts c ON c.id = cs.contract_id
      GROUP BY e.sto_key
    ),
    cargo AS (
      -- One line per (STO, contract). contract_stos is UNIQUE on that pair, but a contract can
      -- still appear on several STO items, so the quantity is summed and contract_no stays unique
      -- within the instruction - PATCH identifies a line by contract_no or line_order.
      SELECT e.sto_key,
             JSONB_AGG(JSONB_BUILD_OBJECT(
               'contract_no', x.contract_no,
               'po_no', x.po_no,
               'product', x.product,
               'material_code', x.material_code,
               -- The commodity of the contract's MATERIAL first (the Master Product row whose material_code is the contract's: one row per SAP material, the DHM commodity it syncs with), then the
               -- Master Product named like the contract's product. A material with no row or no DHM code yet falls back to the product's, as before.
               'product_hub_code', CASE WHEN pm.code_dhm IS NOT NULL
                                        THEN (CASE WHEN COALESCE(pm.dhm_is_deleted, FALSE) THEN NULL ELSE pm.code_dhm END)
                                        ELSE (CASE WHEN COALESCE(pc.dhm_is_deleted, FALSE) THEN NULL ELSE pc.code_dhm END) END,
               'product_deleted', CASE WHEN pm.code_dhm IS NOT NULL THEN COALESCE(pm.dhm_is_deleted, FALSE) ELSE COALESCE(pc.dhm_is_deleted, FALSE) END,
               'sto_quantity_kg', x.sto_quantity_kg,
               'contract_quantity_kg', x.contract_quantity_kg,
               'sto_no', x.sto_no
             ) ORDER BY x.contract_no) AS lines
      FROM eligible e
      INNER JOIN LATERAL (
        SELECT c.contract_id AS contract_no,
               c.po_number AS po_no,
               c.product AS product,
               NULLIF(TRIM(c.material_code), '') AS material_code,
               SUM(cs.sto_quantity) AS sto_quantity_kg,
               MAX(c.quantity_ordered) AS contract_quantity_kg,
               -- JPS 5.6 cargo-line sto_no: the STO number of this line. Only a real SAP STO is named here; the arm below has none and sends nothing.
               MAX(NULLIF(TRIM(cs.sto_number), '')) AS sto_no
        FROM contract_stos cs
        INNER JOIN contracts c ON c.id = cs.contract_id
        WHERE UPPER(TRIM(cs.sto_number)) = UPPER(e.sto_key)
        GROUP BY c.contract_id, c.po_number, c.product, NULLIF(TRIM(c.material_code), '')

        UNION ALL

        /*
         * Manual shipments (MNL- / OP- keys) exist precisely because SAP has not issued an STO
         * yet, so contract_stos holds nothing for them and SAP's own STO Quantity reads 0 - not a
         * field KLIP failed to ingest, simply a quantity that does not exist yet. 35 of 684
         * BONTANG shipments are in this state.
         *
         * Ryan chose the contract quantity as the stand-in. The guard is the NOT EXISTS below:
         * the fallback applies only when the contract has NO contract_stos row anywhere. If it has
         * one on another STO, that STO already carries the quantity, and sending the whole
         * contract here would book berth space twice. 30 of the 35 qualify; the other 5 wait for
         * SAP, and resolve on their own once the STO is issued.
         */
        SELECT c.contract_id AS contract_no,
               c.po_number AS po_no,
               c.product AS product,
               NULLIF(TRIM(c.material_code), '') AS material_code,
               c.quantity_ordered AS sto_quantity_kg,
               c.quantity_ordered AS contract_quantity_kg,
               -- No STO yet (manual shipment, or a transaction that has none, like CIF): no sto_no, and no other identifier is sent in its place.
               NULL::text AS sto_no
        FROM contracts c
        WHERE c.id::text = ANY(COALESCE(e.contract_ids, ARRAY[]::text[]))
          AND NOT EXISTS (
            SELECT 1 FROM contract_stos cs2 WHERE UPPER(TRIM(cs2.sto_number)) = UPPER(e.sto_key)
          )
          AND NOT EXISTS (
            SELECT 1 FROM contract_stos cs3 WHERE cs3.contract_id = c.id
          )
      ) x ON TRUE
      -- cargo_hub_code is the DataHub code of the commodity: the contract's MATERIAL's own (products.material_code), else the product's, matched by name; NULL (no such material or product, or one not yet synced) holds the STO with a reason instead of sending a guess.
      LEFT JOIN LATERAL (
        SELECT m.code_dhm, m.dhm_is_deleted
        FROM products m
        WHERE x.material_code IS NOT NULL
          AND UPPER(TRIM(m.material_code)) = UPPER(TRIM(x.material_code))
          AND NULLIF(TRIM(m.code_dhm), '') IS NOT NULL
        ORDER BY COALESCE(m.dhm_is_deleted, FALSE), m.code_dhm
        LIMIT 1
      ) pm ON TRUE
      LEFT JOIN LATERAL (
        SELECT p.code_dhm, p.dhm_is_deleted
        FROM products p
        WHERE UPPER(TRIM(p.product_name)) = UPPER(TRIM(x.product))
          AND NULLIF(TRIM(p.code_dhm), '') IS NOT NULL
        ORDER BY COALESCE(p.dhm_is_deleted, FALSE), p.code_dhm
        LIMIT 1
      ) pc ON TRUE
      GROUP BY e.sto_key
    ),
    docs AS (
      -- One URL per document kind on the instruction. The newest upload of that kind across the
      -- STO's shipments wins. A missing file is omitted later; it does not hold the submit.
      SELECT e.sto_key,
             (ARRAY_AGG(d.id::text ORDER BY d.upload_date DESC NULLS LAST)
                FILTER (WHERE UPPER(d.document_type) = 'CONTRACT'))[1] AS contract_document_id,
             MAX(d.upload_date) FILTER (WHERE UPPER(d.document_type) = 'CONTRACT') AS contract_at,
             (ARRAY_AGG(d.id::text ORDER BY d.upload_date DESC NULLS LAST)
                FILTER (WHERE UPPER(d.document_type) = 'SI'))[1] AS si_document_id,
             (ARRAY_AGG(d.id::text ORDER BY d.upload_date DESC NULLS LAST)
                FILTER (WHERE UPPER(d.document_type) = 'BL'))[1] AS bl_document_id
      FROM eligible e
      INNER JOIN shipments s ON TRUE
      INNER JOIN contracts c ON c.id = s.contract_id
      LEFT JOIN contract_latest_spd_snapshot l ON l.contract_number = c.contract_id
      INNER JOIN documents d ON d.shipment_id = s.id AND d.deleted_at IS NULL
      WHERE ${STO_KEY_SQL} = e.sto_key
        AND UPPER(d.document_type) IN ('CONTRACT', 'SI', 'BL')
      GROUP BY e.sto_key
    ),
    cod_contract AS (
      -- The newest Contract uploaded in Commercial Documents (COD) for any PO of the STO. JPS gets ONE Contract link: the newest of KLIP's and COD's together (the final SELECT
      -- picks). A COD file has no row in documents; its id is served by the same open /documents/:id/view route (document.controller.ts), for type contract only.
      SELECT e.sto_key,
             (ARRAY_AGG(f.id::text ORDER BY f.created_at DESC))[1] AS cod_contract_id,
             MAX(f.created_at) AS cod_contract_at
      FROM eligible e
      INNER JOIN contracts cc ON cc.id::text = ANY(e.contract_ids)
      INNER JOIN commercial_document_files f
              ON f.document_type = 'contract'
             AND f.po_number = COALESCE(NULLIF(TRIM(cc.po_number), ''), TRIM(cc.contract_id))
      GROUP BY e.sto_key
    )
    SELECT e.sto_key,
           e.eta_discharge_arrival,
           e.eta_discharge_complete,
           e.shipment_ids,
           v.vessel_hub_code,
           v.vessel_deleted,
           v.vessel_name,
           p.port_hub_code,
           p.port_deleted,
           t.incoterm,
           co.company_codes,
           co.company_hub_code,
           co.company_deleted,
           CASE
             WHEN cod.cod_contract_id IS NOT NULL AND (d.contract_document_id IS NULL OR cod.cod_contract_at > d.contract_at) THEN cod.cod_contract_id
             ELSE d.contract_document_id
           END AS contract_document_id,
           d.si_document_id,
           d.bl_document_id,
           COALESCE(g.lines, '[]'::jsonb) AS cargo
    FROM eligible e
    LEFT JOIN vessel v ON v.sto_key = e.sto_key
    LEFT JOIN port p ON p.sto_key = e.sto_key
    LEFT JOIN terms t ON t.sto_key = e.sto_key
    LEFT JOIN company co ON co.sto_key = e.sto_key
    LEFT JOIN docs d ON d.sto_key = e.sto_key
    LEFT JOIN cod_contract cod ON cod.sto_key = e.sto_key
    LEFT JOIN cargo g ON g.sto_key = e.sto_key
    -- Filtered here rather than in the CTE's HAVING: the STO key is a grouped EXPRESSION, and a
    -- subquery referencing it inside HAVING cannot see it (42803, "ungrouped column").
    --
    ${tailWhere}
    ORDER BY e.eta_discharge_arrival, e.sto_key
    LIMIT $2
    `,
    params,
  );

  return result.rows.map((row: Record<string, unknown>) => {
    const companyCodes = Array.isArray(row.company_codes) ? (row.company_codes as unknown[]).map(String) : [];
    // Contracts of one STO that carry different Company Codes have no single company: the code of "the first" would be a guess.
    const companyConflict = companyCodes.length > 1;
    return {
    sto_key: String(row.sto_key),
    revision: 1,
    vessel_name: (row.vessel_name as string | null) ?? null,
    vessel_hub_code: (row.vessel_hub_code as string | null) ?? null,
    vessel_deleted: row.vessel_deleted === true,
    port_hub_code: (row.port_hub_code as string | null) ?? null,
    port_deleted: row.port_deleted === true,
    eta_discharge_arrival: row.eta_discharge_arrival,
    eta_discharge_complete: row.eta_discharge_complete,
    incoterm: (row.incoterm as string | null) ?? null,
    company_code: companyConflict ? null : companyCodes[0] ?? null,
    company_hub_code: companyConflict ? null : (row.company_hub_code as string | null) ?? null,
    company_deleted: !companyConflict && row.company_deleted === true,
    company_conflict: companyConflict ? companyCodes : null,
    contract_document_url: jpsDocumentViewUrl(row.contract_document_id as string | null),
    shipping_instruction_document_url: jpsDocumentViewUrl(row.si_document_id as string | null),
    bl_document_url: jpsDocumentViewUrl(row.bl_document_id as string | null),
    shipment_ids: (row.shipment_ids as string[]) ?? [],
    cargo: ((row.cargo as JpsCargoSource[]) ?? []).map((line) => ({
      contract_no: line.contract_no ?? null,
      po_no: line.po_no ?? null,
      product: line.product ?? null,
      material_code: String(line.material_code ?? '').trim() || null,
      product_hub_code: line.product_hub_code ?? null,
      product_deleted: line.product_deleted === true,
      sto_no: String(line.sto_no ?? '').trim() || null,
      sto_quantity_kg: line.sto_quantity_kg == null ? null : Number(line.sto_quantity_kg),
      contract_quantity_kg:
        line.contract_quantity_kg == null ? null : Number(line.contract_quantity_kg),
    })),
    };
  });
}
