import { documentTypesForCategory } from './commercialDocumentsConstants';
import { COMMERCIAL_KLIP_DO_CONTRACTS_SQL } from './commercialKlipDo';
import { sqlB2bOriginEndingChildLateralJoin } from './b2bOriginEndingSql';
import { appendRegionSiteFilter, sqlRegionSiteDisplayFromJsonAndB2b } from './regionSiteSql';
import { resolveCommercialDocumentsListSort } from './commercialDocumentsListSort';

/** Open contract status for summary card counts. */
export const COMMERCIAL_DOCS_OPEN_STATUS_SQL = `(
  UPPER(TRIM(COALESCE(latest_spd.data->'contract'->>'status', c.status, ''))) IN ('OPEN', 'ACTIVE')
  OR (
    latest_spd.data IS NULL
    AND UPPER(TRIM(COALESCE(c.status, ''))) IN ('OPEN', 'ACTIVE')
  )
)`;

/**
 * A PO SAP has cancelled is not part of COD: it is neither listed nor counted. KLIP stores contracts.status = 'Cancelled' when every line of the PO is
 * deleted in SAP (Delete PO / Delete STO Status). The list, the summary cards, the Dashboard Completeness (by plant, user, document) and the Excel export
 * all read the same scope, so they agree. A PO whose cancellation is only one deleted STO of several is not cancelled in KLIP and stays.
 * (Ryan, 2026-11-24: PO 1011003239, cancelled in SAP, was still listed; documents already uploaded for a cancelled PO are not shown either.)
 */
export const COMMERCIAL_DOCS_NOT_CANCELLED_SQL = `UPPER(TRIM(COALESCE(e.status, ''))) NOT LIKE 'CANCEL%'`;

export type CommercialDocumentsListParams = {
  dateFrom?: string | null;
  dateTo?: string | null;
  search?: string | null;
  documentType?: string | null;
  documentStatus?: 'checked' | 'unchecked' | null;
  /** One value or several (any of them matches). */
  incoterm?: string | string[] | null;
  product?: string | string[] | null;
  supplier?: string | string[] | null;
  plant?: string | string[] | null;
  /** SAP user (NIK) who created the PO, from the ME2N report (commercial_po_creators). Any of several. */
  createdBy?: string | string[] | null;
  /** complete = all nine types, empty = none, incomplete = anything short of all nine. */
  completeness?: 'complete' | 'incomplete' | 'empty' | null;
  page?: number;
  limit?: number;
  sortKey?: string | null;
  sortDir?: string | null;
};

function parseSapPaymentDateFromTrimmedExpr(trimmedExpr: string): string {
  return `(CASE
    WHEN ${trimmedExpr} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN ${trimmedExpr}::date
    WHEN ${trimmedExpr} ~ '^[0-9]{1,2}/[0-9]{1,2}/[0-9]{2}$' THEN to_date(${trimmedExpr}, 'MM/DD/YY')
    WHEN ${trimmedExpr} ~ '^[0-9]{1,2}/[0-9]{1,2}/[0-9]{4}$' THEN to_date(${trimmedExpr}, 'MM/DD/YYYY')
    ELSE NULL
  END)`;
}

function sapPaymentRawExpr(jsonPaths: string[]): string {
  return `trim(COALESCE(${jsonPaths.join(', ')}))`;
}

/**
 * A number out of the latest SAP row's JSON, whichever header spelling carried it. SAP sends text ("1,234.5", "", "-"), so anything that is not
 * a plain number after dropping thousands separators and spaces is NULL rather than an error that fails the whole list.
 */
function sapNumericExpr(jsonPaths: string[]): string {
  const raw = `NULLIF(TRIM(REPLACE(REPLACE(COALESCE(${jsonPaths.map((p) => `NULLIF(TRIM(${p}), '')`).join(', ')}), ',', ''), ' ', '')), '')`;
  return `(CASE WHEN ${raw} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN ${raw}::numeric END)`;
}

function sqlDocFlag(columnTypes: string[]): string {
  const list = columnTypes.map((t) => `'${t}'`).join(', ');
  return `BOOL_OR(document_type IN (${list}))`;
}

/**
 * commercial_po_archive (migration 278) holds the POs dated BEFORE this day; contracts holds the rest. A list whose date range starts on or after it cannot contain an
 * archive row, so the archive is added to the base query only when the range may reach it, or when there is no start date. For every other list the query is exactly
 * what it was before the archive existed.
 */
export const COMMERCIAL_ARCHIVE_BEFORE = '2025-01-01';

/** The archive as a source of rows beside contracts: same columns as contract_rows, in the same order. */
const ARCHIVE_ROWS_SQL = `
      -- The POs of earlier years kept for COD only (commercial_po_archive, migration 278): no SAP data, no transport mode (so no Shipment Docs slot), closed. A PO that
      -- contracts already holds is not repeated. The columns are those of contract_rows, in the same order.
      SELECT
        NULL::uuid AS id,
        a.po_number AS contract_id,
        COALESCE(NULLIF(TRIM(a.contract_ext_no), ''), a.po_number) AS contract_ext_no,
        a.po_number,
        NULL::varchar AS buyer,
        a.supplier,
        a.product,
        a.incoterm,
        a.contract_date,
        a.quantity_ordered,
        a.unit_price,
        a.currency,
        'ARCHIVE'::varchar AS status,
        NULL::varchar AS transport_mode,
        NULL::text AS company_name,
        a.plant_site AS plant_site,
        NULL::text AS b2b_flag,
        a.b2b_reference_po AS contract_reference_po,
        NULL::text AS import_status,
        a.payment_due_date,
        NULL::date AS dp_due_date,
        NULL::date AS payoff_date,
        NULL::numeric AS vessel_oa_budget,
        NULL::numeric AS vessel_oa_actual,
        NULL::numeric AS truck_oa_budget,
        NULL::numeric AS truck_oa_actual,
        NULL::jsonb AS latest_spd_data,
        false AS is_open
      FROM commercial_po_archive a
      WHERE NOT EXISTS (SELECT 1 FROM contracts c2 WHERE NULLIF(TRIM(c2.po_number), '') = a.po_number)`;

export function buildCommercialDocumentsBaseCte(scope: { dateFrom?: string | null } = {}): string {
  const withArchive = !scope.dateFrom || String(scope.dateFrom) < COMMERCIAL_ARCHIVE_BEFORE;
  // The archive joins AFTER the heavy part (contract_rows, enriched_live are the base query as it was). As a UNION ALL arm INSIDE contract_rows the same 18k-row list
  // got 20 times slower (0.9 s to 14 s): the planner could no longer treat contract_rows as one sorted source.
  const liveName = withArchive ? 'enriched_live' : 'enriched';
  const archiveBlock = withArchive
    ? `,
    archive_rows AS (${ARCHIVE_ROWS_SQL}
    ),
    enriched_archive AS (
      SELECT
        ar.*,
        false AS doc_shipment_docs,
        COALESCE(df.doc_draft_contract, ldf.doc_draft_contract, false) AS doc_draft_contract,
        COALESCE(df.doc_contract, ldf.doc_contract, false) AS doc_contract,
        COALESCE(df.doc_addendum_contract, ldf.doc_addendum_contract, false) AS doc_addendum_contract,
        COALESCE(df.doc_berita_acara, ldf.doc_berita_acara, false) AS doc_berita_acara,
        COALESCE(df.doc_bea_cukai, ldf.doc_bea_cukai, false) AS doc_bea_cukai,
        COALESCE(df.doc_sppb, ldf.doc_sppb, false) AS doc_sppb,
        COALESCE(df.doc_sppd, ldf.doc_sppd, false) AS doc_sppd,
        COALESCE(df.doc_delivery_order, ldf.doc_delivery_order, false) AS doc_delivery_order,
        COALESCE(df.doc_invoice_fp_dp, ldf.doc_invoice_fp_dp, false) AS doc_invoice_fp_dp,
        COALESCE(df.doc_invoice_fp_payoff, ldf.doc_invoice_fp_payoff, false) AS doc_invoice_fp_payoff,
        COALESCE(df.doc_invoice_fp_full, ldf.doc_invoice_fp_full, false) AS doc_invoice_fp_full,
        COALESCE(df.uploaded_count, ldf.uploaded_count, 0) AS uploaded_count
      FROM archive_rows ar
      LEFT JOIN doc_flags df ON df.po_number = NULLIF(TRIM(ar.po_number), '')
      LEFT JOIN legacy_doc_flags ldf
        ON ldf.contract_ext_no = ar.contract_ext_no
       AND df.po_number IS NULL
    ),
    enriched AS (
      SELECT * FROM enriched_live
      UNION ALL
      SELECT * FROM enriched_archive
    )`
    : '';
  const paymentDueRaw = sapPaymentRawExpr([
    `NULLIF(trim(latest_spd.data->'payment'->>'due_date_payment'), '')`,
    `NULLIF(trim(latest_spd.data->'raw'->>'Due Date Payment'), '')`,
    `NULLIF(trim(latest_spd.data->>'due date payment'), '')`,
    `NULLIF(trim(latest_spd.data->>'Due Date Payment'), '')`,
  ]);
  const dpDueRaw = sapPaymentRawExpr([
    `NULLIF(trim(latest_spd.data->'payment'->>'dp_date'), '')`,
    `NULLIF(trim(latest_spd.data->'raw'->>'DP Date'), '')`,
    `NULLIF(trim(latest_spd.data->>'dp date'), '')`,
    `NULLIF(trim(latest_spd.data->>'DP Date'), '')`,
  ]);
  const payoffRaw = sapPaymentRawExpr([
    `NULLIF(trim(latest_spd.data->'payment'->>'payoff_date'), '')`,
    `NULLIF(trim(latest_spd.data->'raw'->>'Payoff Date'), '')`,
    `NULLIF(trim(latest_spd.data->>'payoff date'), '')`,
    `NULLIF(trim(latest_spd.data->>'Payoff Date'), '')`,
  ]);

  // SAP Data: Vessel OA Budget / Vessel OA Actual / Trucking OA Budget / Trucking OA Actual (a "Truck OA ..." header is the same field, as the import maps it).
  const vesselOaBudget = sapNumericExpr([
    `latest_spd.data->'raw'->>'Vessel OA Budget'`,
    `latest_spd.data->'raw'->>'Vessell OA Budget'`,
    `latest_spd.data->'raw'->>'vessel oa budget'`,
    `latest_spd.data->'shipment'->>'vessel_oa_budget'`,
  ]);
  const vesselOaActual = sapNumericExpr([
    `latest_spd.data->'raw'->>'Vessel OA Actual'`,
    `latest_spd.data->'raw'->>'vessel oa actual'`,
    `latest_spd.data->'shipment'->>'vessel_oa_actual'`,
  ]);
  const truckingOaBudget = sapNumericExpr([
    `latest_spd.data->'raw'->>'Trucking OA Budget'`,
    `latest_spd.data->'raw'->>'trucking oa budget'`,
    `latest_spd.data->'raw'->>'Truck OA Budget'`,
    `latest_spd.data->'raw'->>'truck oa budget'`,
  ]);
  const truckingOaActual = sapNumericExpr([
    `latest_spd.data->'raw'->>'Trucking OA Actual'`,
    `latest_spd.data->'raw'->>'trucking oa actual'`,
    `latest_spd.data->'raw'->>'Truck OA Actual'`,
    `latest_spd.data->'raw'->>'truck oa actual'`,
  ]);

  return `
    WITH latest_spd AS (
      SELECT DISTINCT ON (spd.contract_number)
        spd.contract_number,
        spd.data,
        spd.created_at
      FROM sap_processed_data spd
      ORDER BY spd.contract_number, spd.created_at DESC NULLS LAST
    ),
    contract_rows AS (
      SELECT
        c.id,
        c.contract_id,
        COALESCE(
          NULLIF(TRIM(latest_spd.data->'raw'->>'Contract Ext No'), ''),
          NULLIF(TRIM(latest_spd.data->>'Contract Ext No'), ''),
          c.contract_id
        ) AS contract_ext_no,
        c.po_number,
        c.buyer,
        c.supplier,
        c.product,
        c.incoterm,
        c.contract_date,
        c.quantity_ordered,
        c.unit_price,
        c.currency,
        c.status,
        c.transport_mode,
        COALESCE(NULLIF(TRIM(c.company_name), ''), latest_spd.data->'raw'->>'Buyer', latest_spd.data->>'Buyer') AS company_name,
        ${sqlRegionSiteDisplayFromJsonAndB2b('latest_spd.data')} AS plant_site,
        COALESCE(latest_spd.data->'contract'->>'contract_type', latest_spd.data->>'B2B Flag') AS b2b_flag,
        COALESCE(
          latest_spd.data->'contract'->>'contract_reference_po',
          latest_spd.data->>'CONTRACT REFF PO',
          latest_spd.data->>'Contract Reff PO Ini',
          latest_spd.data->'raw'->>'Contract Reff PO Ini'
        ) AS contract_reference_po,
        latest_spd.data->'contract'->>'status' AS import_status,
        COALESCE(
          ${parseSapPaymentDateFromTrimmedExpr(paymentDueRaw)},
          mv_pay.due_date_payment,
          pay.payment_due_date
        ) AS payment_due_date,
        COALESCE(
          ${parseSapPaymentDateFromTrimmedExpr(dpDueRaw)},
          mv_pay.dp_date
        ) AS dp_due_date,
        COALESCE(
          ${parseSapPaymentDateFromTrimmedExpr(payoffRaw)},
          mv_pay.payoff_date,
          pay.payoff_date
        ) AS payoff_date,
        ${vesselOaBudget} AS vessel_oa_budget,
        ${vesselOaActual} AS vessel_oa_actual,
        ${truckingOaBudget} AS truck_oa_budget,
        ${truckingOaActual} AS truck_oa_actual,
        latest_spd.data AS latest_spd_data,
        ${COMMERCIAL_DOCS_OPEN_STATUS_SQL} AS is_open
      FROM contracts c
      LEFT JOIN latest_spd ON latest_spd.contract_number = c.contract_id
      ${sqlB2bOriginEndingChildLateralJoin({ originPoExpr: 'c.po_number' })}
      LEFT JOIN mv_contract_payment_dates mv_pay ON mv_pay.contract_id = c.contract_id
      LEFT JOIN LATERAL (
        SELECT p.payment_due_date, p.payoff_date
        FROM payments p
        WHERE p.contract_id = c.id
        ORDER BY p.created_at DESC NULLS LAST
        LIMIT 1
      ) pay ON true
      WHERE COALESCE(
        NULLIF(TRIM(latest_spd.data->'raw'->>'Contract Ext No'), ''),
        NULLIF(TRIM(latest_spd.data->>'Contract Ext No'), ''),
        c.contract_id
      ) IS NOT NULL
    ),
    doc_flags AS (
      SELECT
        NULLIF(TRIM(po_number), '') AS po_number,
        ${sqlDocFlag(documentTypesForCategory('draft_contract'))} AS doc_draft_contract,
        ${sqlDocFlag(documentTypesForCategory('contract'))} AS doc_contract,
        ${sqlDocFlag(documentTypesForCategory('addendum_contract'))} AS doc_addendum_contract,
        ${sqlDocFlag(documentTypesForCategory('berita_acara'))} AS doc_berita_acara,
        ${sqlDocFlag(documentTypesForCategory('bea_cukai'))} AS doc_bea_cukai,
        ${sqlDocFlag(documentTypesForCategory('sppb'))} AS doc_sppb,
        ${sqlDocFlag(documentTypesForCategory('sppd'))} AS doc_sppd,
        ${sqlDocFlag(documentTypesForCategory('delivery_order'))} AS doc_delivery_order,
        ${sqlDocFlag(documentTypesForCategory('invoice_fp_dp'))} AS doc_invoice_fp_dp,
        ${sqlDocFlag(documentTypesForCategory('invoice_fp_payoff'))} AS doc_invoice_fp_payoff,
        ${sqlDocFlag(documentTypesForCategory('invoice_fp_full'))} AS doc_invoice_fp_full,
        COUNT(*)::int AS uploaded_count
      FROM commercial_document_files
      WHERE NULLIF(TRIM(po_number), '') IS NOT NULL
      GROUP BY NULLIF(TRIM(po_number), '')
    ),
    legacy_doc_flags AS (
      SELECT
        contract_ext_no,
        ${sqlDocFlag(documentTypesForCategory('draft_contract'))} AS doc_draft_contract,
        ${sqlDocFlag(documentTypesForCategory('contract'))} AS doc_contract,
        ${sqlDocFlag(documentTypesForCategory('addendum_contract'))} AS doc_addendum_contract,
        ${sqlDocFlag(documentTypesForCategory('berita_acara'))} AS doc_berita_acara,
        ${sqlDocFlag(documentTypesForCategory('bea_cukai'))} AS doc_bea_cukai,
        ${sqlDocFlag(documentTypesForCategory('sppb'))} AS doc_sppb,
        ${sqlDocFlag(documentTypesForCategory('sppd'))} AS doc_sppd,
        ${sqlDocFlag(documentTypesForCategory('delivery_order'))} AS doc_delivery_order,
        ${sqlDocFlag(documentTypesForCategory('invoice_fp_dp'))} AS doc_invoice_fp_dp,
        ${sqlDocFlag(documentTypesForCategory('invoice_fp_payoff'))} AS doc_invoice_fp_payoff,
        ${sqlDocFlag(documentTypesForCategory('invoice_fp_full'))} AS doc_invoice_fp_full,
        COUNT(*)::int AS uploaded_count
      FROM commercial_document_files
      WHERE NULLIF(TRIM(po_number), '') IS NULL
      GROUP BY contract_ext_no
    ),
    shipment_doc_pos AS (
      -- POs that have at least one BL / SI uploaded in KLIP (Edit Shipment). Starts from the documents (a few dozen) and reaches the POs the same three ways the
      -- Shipment Docs card does (utils/commercialShipmentDocs.ts): the shipment's own contract, the contracts of its STO, the contracts of its operation.
      SELECT DISTINCT x.contract_id
        FROM documents d
        JOIN shipments s ON s.id = d.shipment_id
        CROSS JOIN LATERAL (
          SELECT s.contract_id AS contract_id
          UNION
          SELECT cs.contract_id
            FROM contract_stos cs
           WHERE TRIM(cs.sto_number::text) = TRIM(COALESCE(s.shipment_id::text, ''))
             AND TRIM(COALESCE(s.shipment_id::text, '')) ~ '^[0-9]+$'
          UNION
          SELECT s3.contract_id
            FROM shipments s3
           WHERE NULLIF(TRIM(s3.operation_id::text), '') = NULLIF(TRIM(s.operation_id::text), '')
             AND NULLIF(TRIM(s.operation_id::text), '') IS NOT NULL
        ) x
       WHERE d.deleted_at IS NULL
         AND d.document_type IN ('SI', 'BL')
         AND COALESCE(s.status, '') <> 'CANCELLED'
         AND x.contract_id IS NOT NULL
    ),
    klip_do_contracts AS (${COMMERCIAL_KLIP_DO_CONTRACTS_SQL}
    ),
    ${liveName} AS (
      SELECT
        cr.*,
        -- Only POs classified as a shipment (SEA / MIX), never trucking (LAND): the card's total counts the same POs, so N/total and the list after a click agree.
        (sdp.contract_id IS NOT NULL AND UPPER(TRIM(COALESCE(cr.transport_mode, ''))) IN ('SEA', 'MIX')) AS doc_shipment_docs,
        COALESCE(df.doc_draft_contract, ldf.doc_draft_contract, false) AS doc_draft_contract,
        COALESCE(df.doc_contract, ldf.doc_contract, false) AS doc_contract,
        COALESCE(df.doc_addendum_contract, ldf.doc_addendum_contract, false) AS doc_addendum_contract,
        COALESCE(df.doc_berita_acara, ldf.doc_berita_acara, false) AS doc_berita_acara,
        COALESCE(df.doc_bea_cukai, ldf.doc_bea_cukai, false) AS doc_bea_cukai,
        COALESCE(df.doc_sppb, ldf.doc_sppb, false) AS doc_sppb,
        COALESCE(df.doc_sppd, ldf.doc_sppd, false) AS doc_sppd,
        -- A DO uploaded in KLIP (Trucking > Upload DO) fills the DO slot like a COD upload (Ryan, 2026-11-27).
        (COALESCE(df.doc_delivery_order, ldf.doc_delivery_order, false) OR kdo.contract_id IS NOT NULL) AS doc_delivery_order,
        COALESCE(df.doc_invoice_fp_dp, ldf.doc_invoice_fp_dp, false) AS doc_invoice_fp_dp,
        COALESCE(df.doc_invoice_fp_payoff, ldf.doc_invoice_fp_payoff, false) AS doc_invoice_fp_payoff,
        COALESCE(df.doc_invoice_fp_full, ldf.doc_invoice_fp_full, false) AS doc_invoice_fp_full,
        COALESCE(df.uploaded_count, ldf.uploaded_count, 0) AS uploaded_count
      FROM contract_rows cr
      LEFT JOIN shipment_doc_pos sdp ON sdp.contract_id = cr.id
      LEFT JOIN klip_do_contracts kdo ON kdo.contract_id = cr.id
      LEFT JOIN doc_flags df ON df.po_number = NULLIF(TRIM(cr.po_number), '')
      LEFT JOIN legacy_doc_flags ldf
        ON ldf.contract_ext_no = cr.contract_ext_no
       AND df.po_number IS NULL
    )${archiveBlock}
  `;
}

/**
 * Two document types only apply to a PO that has the date in SAP: Invoice + FP Down Payment needs a DP date, Invoice + FP Payoff a Payoff date
 * (the DP Date and Payoff Date columns of the table). The summary card of those types counts only those POs - as the total and as the uploaded
 * ones - and clicking the card lists the same POs, so the number on the card is the number of rows after the click (Ryan, 2026-11-12).
 */
export const COMMERCIAL_DOCUMENT_SAP_DATE_BASIS: Record<string, string> = {
  invoice_fp_dp: 'e.dp_due_date IS NOT NULL',
  invoice_fp_payoff: 'e.payoff_date IS NOT NULL',
};

function docTypeCheckedColumn(documentType: string): string | null {
  const map: Record<string, string> = {
    draft_contract: 'doc_draft_contract',
    contract: 'doc_contract',
    addendum_contract: 'doc_addendum_contract',
    berita_acara: 'doc_berita_acara',
    bea_cukai: 'doc_bea_cukai',
    sppb: 'doc_sppb',
    sppd: 'doc_sppd',
    delivery_order: 'doc_delivery_order',
    invoice_fp_dp: 'doc_invoice_fp_dp',
    invoice_fp_payoff: 'doc_invoice_fp_payoff',
    invoice_fp_full: 'doc_invoice_fp_full',
    // Not one of the eleven COD types: the BL / SI uploaded in KLIP is the twelfth slot of a shipment PO.
    shipment_docs: 'doc_shipment_docs',
  };
  return map[documentType] ?? null;
}

/**
 * The WHERE conditions shared by the contract table and the summary cards, so a card's number is the
 * number of rows the table shows after that card is clicked. Document type/status are NOT here: the
 * cards count every type at once, the table narrows to one.
 */
export type CommercialDocumentsScopeParams = Pick<
  CommercialDocumentsListParams,
  'dateFrom' | 'dateTo' | 'search' | 'incoterm' | 'product' | 'supplier' | 'plant' | 'createdBy'
>;

function valueList(value: string | string[] | null | undefined): string[] {
  return (Array.isArray(value) ? value : value ? [value] : []).map((v) => String(v).trim()).filter(Boolean);
}

/**
 * A PO classified as a shipment (SEA / MIX), never trucking (LAND): the POs the Shipment Docs type applies to. One place, so the card total, the slots and the
 * completeness all mean the same POs.
 */
export const COMMERCIAL_SHIPMENT_PO_SQL = `UPPER(TRIM(COALESCE(e.transport_mode, ''))) IN ('SEA', 'MIX')`;

/**
 * How many checklist slots a PO has: the eleven COD types, plus Shipment Docs (the BL / SI uploaded in KLIP) when the PO is a shipment. A trucking PO has no
 * BL / SI, so it stays at eleven and can still be complete (Ryan, 2026-11-27).
 */
function slotsExpr(): string {
  return `(CASE WHEN ${COMMERCIAL_SHIPMENT_PO_SQL} THEN ${COMMERCIAL_DOCUMENT_SLOT_COUNT + 1} ELSE ${COMMERCIAL_DOCUMENT_SLOT_COUNT} END)`;
}

/** How many of a PO's slots have a file (0-12): the eleven checklist types and, for a shipment PO, Shipment Docs (doc_shipment_docs is false for any other PO). */
function uploadedTypesExpr(): string {
  return [...COMMERCIAL_DOCUMENT_CHECKLIST_FLAGS, 'doc_shipment_docs'].map((flag) => `(CASE WHEN e.${flag} THEN 1 ELSE 0 END)`).join(' + ');
}

function buildScopeWhere(params: CommercialDocumentsScopeParams): { where: string[]; values: unknown[]; nextIndex: number } {
  const values: unknown[] = [];
  let idx = 1;
  const where: string[] = ['1=1', COMMERCIAL_DOCS_NOT_CANCELLED_SQL];

  if (params.dateFrom) {
    where.push(`e.contract_date >= $${idx++}::date`);
    values.push(params.dateFrom);
  }
  if (params.dateTo) {
    where.push(`e.contract_date <= $${idx++}::date`);
    values.push(params.dateTo);
  }
  if (params.search?.trim()) {
    const term = `%${params.search.trim()}%`;
    where.push(`(
      e.contract_ext_no ILIKE $${idx}
      OR COALESCE(e.po_number, '') ILIKE $${idx}
      OR COALESCE(e.supplier, '') ILIKE $${idx}
    )`);
    values.push(term);
    idx++;
  }
  const incoterms = valueList(params.incoterm).map((v) => v.toUpperCase());
  if (incoterms.length) {
    where.push(`UPPER(TRIM(COALESCE(e.incoterm, ''))) = ANY($${idx++}::text[])`);
    values.push(incoterms);
  }
  const products = valueList(params.product);
  if (products.length) {
    where.push(`TRIM(COALESCE(e.product, '')) = ANY($${idx++}::text[])`);
    values.push(products);
  }
  const suppliers = valueList(params.supplier);
  if (suppliers.length) {
    where.push(`TRIM(COALESCE(e.supplier, '')) = ANY($${idx++}::text[])`);
    values.push(suppliers);
  }
  const creators = valueList(params.createdBy);
  if (creators.length) {
    where.push(`EXISTS (SELECT 1 FROM commercial_po_creators pcf WHERE pcf.po_number = NULLIF(TRIM(e.po_number), '') AND pcf.created_by = ANY($${idx++}::text[]))`);
    values.push(creators);
  }
  const plants = (Array.isArray(params.plant) ? params.plant : params.plant ? [params.plant] : [])
    .map((p) => String(p).trim())
    .filter(Boolean);
  const regionSiteFilter = appendRegionSiteFilter(plants, idx, 'e.plant_site');
  if (regionSiteFilter.sql) {
    where.push(regionSiteFilter.sql.replace(/^ AND /, ''));
    values.push(...regionSiteFilter.params);
    idx = regionSiteFilter.nextIndex;
  }
  return { where, values, nextIndex: idx };
}

export function buildCommercialDocumentsListQuery(params: CommercialDocumentsListParams): {
  sql: string;
  countSql: string;
  values: unknown[];
} {
  const page = Math.max(1, Number(params.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(params.limit) || 50));
  const offset = (page - 1) * limit;

  const scope = buildScopeWhere(params);
  const values = scope.values;
  const where = scope.where;
  let idx = scope.nextIndex;
  if (params.documentType && params.documentStatus) {
    const col = docTypeCheckedColumn(params.documentType);
    if (col) {
      where.push(params.documentStatus === 'checked' ? `e.${col} = true` : `e.${col} = false`);
      const basis = COMMERCIAL_DOCUMENT_SAP_DATE_BASIS[params.documentType];
      if (basis) where.push(basis);
    }
  }
  if (params.completeness === 'complete') where.push(`(${uploadedTypesExpr()}) = ${slotsExpr()}`);
  if (params.completeness === 'incomplete') where.push(`(${uploadedTypesExpr()}) < ${slotsExpr()}`);
  if (params.completeness === 'empty') where.push(`(${uploadedTypesExpr()}) = 0`);

  const whereSql = where.join(' AND ');
  const base = buildCommercialDocumentsBaseCte(params);

  const countSql = `
    ${base}
    SELECT COUNT(*)::int AS total FROM enriched e WHERE ${whereSql}
  `;

  const listSort = resolveCommercialDocumentsListSort(params.sortKey, params.sortDir);
  const dirSql = listSort.sortDir === 'asc' ? 'ASC' : 'DESC';
  const sql = `
    ${base}
    SELECT e.* FROM enriched e
    WHERE ${whereSql}
    ORDER BY ${listSort.orderExpr} ${dirSql} NULLS LAST, e.contract_ext_no ASC, e.contract_id ASC
    LIMIT $${idx++} OFFSET $${idx++}
  `;
  values.push(limit, offset);

  return { sql, countSql, values };
}

/** Checklist flags counted once per contract. Matches the eleven Commercial Documents types. */
export const COMMERCIAL_DOCUMENT_CHECKLIST_FLAGS = [
  'doc_draft_contract',
  'doc_contract',
  'doc_addendum_contract',
  'doc_berita_acara',
  'doc_bea_cukai',
  'doc_sppb',
  'doc_sppd',
  'doc_delivery_order',
  'doc_invoice_fp_dp',
  'doc_invoice_fp_payoff',
  'doc_invoice_fp_full',
] as const;

export const COMMERCIAL_DOCUMENT_SLOT_COUNT = COMMERCIAL_DOCUMENT_CHECKLIST_FLAGS.length;

export function commercialCompletenessPct(uploaded: number, total: number): number {
  if (!Number.isFinite(uploaded) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.round((uploaded / total) * 1000) / 10;
}

/**
 * Document completeness by Region/Plant. Uploaded is the count of checklist slots that have a file.
 * Total is contracts × the eleven document types. Blank plant is labeled Unassigned.
 */
/** POs with each document type uploaded, one column per type (uploaded_<type>): the detail of a row on the Dashboard. */
function perTypeUploadedCounts(): string {
  return COMMERCIAL_DOCUMENT_CHECKLIST_FLAGS.map(
    (flag) => `COUNT(*) FILTER (WHERE e.${flag})::int AS uploaded_${flag.replace(/^doc_/, '')}`,
  )
    .concat([
      'COUNT(*) FILTER (WHERE e.doc_shipment_docs)::int AS uploaded_shipment_docs',
      `COUNT(*) FILTER (WHERE ${COMMERCIAL_SHIPMENT_PO_SQL})::int AS shipment_po_count`,
    ])
    .join(',\n      ');
}

export function buildCommercialDocumentsCompletenessByPlantQuery(
  params: CommercialDocumentsScopeParams,
): { sql: string; values: unknown[] } {
  const scope = buildScopeWhere(params);
  const uploadedExpr = uploadedTypesExpr();
  const plantExpr = `CASE
      WHEN NULLIF(TRIM(e.plant_site), '') IS NULL
        OR UPPER(TRIM(e.plant_site)) IN ('BLANK', 'UNASSIGNED')
      THEN 'Unassigned'
      ELSE TRIM(e.plant_site)
    END`;
  const sql = `
    ${buildCommercialDocumentsBaseCte(params)}
    SELECT
      ${plantExpr} AS plant_site,
      COUNT(*)::int AS contract_count,
      COALESCE(SUM(${uploadedExpr}), 0)::int AS uploaded_slots,
      COALESCE(SUM(${slotsExpr()}), 0)::int AS total_slots,
      COUNT(*) FILTER (WHERE (${uploadedExpr}) = ${slotsExpr()})::int AS complete_count,
      COUNT(*) FILTER (WHERE (${uploadedExpr}) = 0)::int AS empty_count,
      ${perTypeUploadedCounts()}
    FROM enriched e
    WHERE ${scope.where.join(' AND ')}
    GROUP BY 1
    ORDER BY
      CASE
        WHEN COUNT(*) = 0 THEN 0
        ELSE COALESCE(SUM(${uploadedExpr}), 0)::numeric / NULLIF(SUM(${slotsExpr()}), 0)
      END ASC,
      1 ASC
  `;
  return { sql, values: scope.values };
}

/**
 * Documents uploaded vs total by the person who created the PO in SAP (commercial_po_creators, loaded from the ME2N report).
 * Same scope and same slots as the by-plant query: a PO counts for 11 slots, and an uploaded type fills one. POs the report does
 * not know come back with an empty created_by, so the totals still add up to every PO in the period.
 */
export function buildCommercialDocumentsCompletenessByCreatorQuery(
  params: CommercialDocumentsScopeParams,
): { sql: string; values: unknown[] } {
  const scope = buildScopeWhere(params);
  const uploadedExpr = uploadedTypesExpr();
  const perType = perTypeUploadedCounts();
  const sql = `
    ${buildCommercialDocumentsBaseCte(params)}
    SELECT
      COALESCE(NULLIF(TRIM(pc.created_by), ''), '') AS created_by,
      NULLIF(MAX(su.display_name), '') AS display_name,
      COUNT(*)::int AS contract_count,
      COALESCE(SUM(${uploadedExpr}), 0)::int AS uploaded_slots,
      COALESCE(SUM(${slotsExpr()}), 0)::int AS total_slots,
      COUNT(*) FILTER (WHERE (${uploadedExpr}) = ${slotsExpr()})::int AS complete_count,
      COUNT(*) FILTER (WHERE (${uploadedExpr}) = 0)::int AS empty_count,
      -- POs with an Invoice + FP of any kind (DP, Payoff or Full Receive): the "By Invoice (FP)" view of the Dashboard's By user list.
      COUNT(*) FILTER (WHERE e.doc_invoice_fp_dp OR e.doc_invoice_fp_payoff OR e.doc_invoice_fp_full)::int AS uploaded_invoice_fp_any,
      ${perType}
    FROM enriched e
    LEFT JOIN commercial_po_creators pc ON pc.po_number = NULLIF(TRIM(e.po_number), '')
    LEFT JOIN sap_users su ON su.user_id = pc.created_by
    WHERE ${scope.where.join(' AND ')}
    GROUP BY 1
  `;
  return { sql, values: scope.values };
}

export function buildCommercialDocumentsSummaryQuery(params: CommercialDocumentsScopeParams): {
  sql: string;
  values: unknown[];
} {
  const scope = buildScopeWhere(params);
  const count = (flag: string) => `COUNT(*) FILTER (WHERE e.${flag})::int`;
  const sql = `
    ${buildCommercialDocumentsBaseCte(params)}
    SELECT
      COUNT(*)::int AS total_contract_count,
      ${count('doc_draft_contract')} AS uploaded_draft_contract,
      ${count('doc_contract')} AS uploaded_contract,
      ${count('doc_addendum_contract')} AS uploaded_addendum_contract,
      ${count('doc_berita_acara')} AS uploaded_berita_acara,
      ${count('doc_bea_cukai')} AS uploaded_bea_cukai,
      ${count('doc_sppb')} AS uploaded_sppb,
      ${count('doc_sppd')} AS uploaded_sppd,
      ${count('doc_delivery_order')} AS uploaded_delivery_order,
      COUNT(*) FILTER (WHERE e.doc_invoice_fp_dp AND ${COMMERCIAL_DOCUMENT_SAP_DATE_BASIS.invoice_fp_dp})::int AS uploaded_invoice_fp_dp,
      COUNT(*) FILTER (WHERE ${COMMERCIAL_DOCUMENT_SAP_DATE_BASIS.invoice_fp_dp})::int AS total_invoice_fp_dp,
      COUNT(*) FILTER (WHERE e.doc_invoice_fp_payoff AND ${COMMERCIAL_DOCUMENT_SAP_DATE_BASIS.invoice_fp_payoff})::int AS uploaded_invoice_fp_payoff,
      COUNT(*) FILTER (WHERE ${COMMERCIAL_DOCUMENT_SAP_DATE_BASIS.invoice_fp_payoff})::int AS total_invoice_fp_payoff,
      ${count('doc_invoice_fp_full')} AS uploaded_invoice_fp_full,
      ${count('doc_shipment_docs')} AS uploaded_shipment_docs,
      COUNT(*) FILTER (WHERE ${COMMERCIAL_SHIPMENT_PO_SQL})::int AS total_shipment_docs,
      COUNT(*) FILTER (WHERE (${uploadedTypesExpr()}) = ${slotsExpr()})::int AS complete_contract_count,
      COUNT(*) FILTER (WHERE (${uploadedTypesExpr()}) = 0)::int AS empty_contract_count
    FROM enriched e
    WHERE ${scope.where.join(' AND ')}
  `;
  return { sql, values: scope.values };
}
