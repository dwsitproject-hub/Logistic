import { parseMultiQueryParam } from './masterVesselListFilters';
import { sqlNormalizeDischargeDestination } from './dischargeDestinationAlias';

export const CLAIM_SUSUT_BLANK = '(Blank)';

/** The view table's Status Claim values: OS_CLAIM rows are Not Claimed, REAL_CLAIM rows Claimed. */
export const CLAIM_SUSUT_CLAIM_STATUSES = ['Claimed', 'Not Claimed'] as const;

export type ClaimSusutFilterScope = 'options' | 'summary' | 'tree' | 'group' | 'rows';

export interface ClaimSusutQueryFilters {
  importId: string | null;
  dateFrom: string | null;
  dateTo: string | null;
  plants: string[];
  sources: string[];
  incoterms: string[];
  products: string[];
  /** Vendor Name (the page's former Company): the OS_CLAIM vendor, never SAP. */
  vendors: string[];
  groupsOfTransport: string[];
  /** B2B / DIRECT / UNMATCHED, from the Logistics Report (stored on each claim row). */
  b2bStatuses: string[];
  ddProduct: string | null;
  ddPlant: string | null;
  ddIncoterm: string | null;
  ddCompany: string | null;
}

export interface ClaimSusutTreeLeaf {
  product: string;
  region_plant: string;
  incoterm: string;
  company: string;
  qty_claim: number;
  amount_after_tax_idr: number;
}

export interface ClaimSusutTreeNode {
  key: string;
  label: string;
  qtyClaim: number;
  amountAfterTax: number;
  children: ClaimSusutTreeNode[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseOptionalUuid(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s || !UUID_RE.test(s)) return null;
  return s;
}

export function parseOptionalIsoDate(raw: unknown): string | null {
  const s = String(raw ?? '').trim().slice(0, 10);
  if (!s || !ISO_DATE_RE.test(s)) return null;
  return s;
}

function firstQueryString(raw: unknown): string | null {
  if (raw == null) return null;
  const value = Array.isArray(raw) ? raw[0] : raw;
  const s = String(value ?? '').trim();
  return s || null;
}

export const CLAIM_B2B_STATUSES = ['B2B', 'DIRECT', 'UNMATCHED'] as const;

/** Keeps only the three known B2B statuses, upper-cased; anything else is ignored. */
export function parseB2bStatuses(raw: unknown): string[] {
  return parseMultiQueryParam(raw)
    .map((s) => String(s).trim().toUpperCase())
    .filter((s) => (CLAIM_B2B_STATUSES as readonly string[]).includes(s));
}

export function parseClaimSusutQueryFilters(query: Record<string, unknown>): ClaimSusutQueryFilters {
  return {
    importId: parseOptionalUuid(query.importId),
    dateFrom: parseOptionalIsoDate(query.dateFrom),
    dateTo: parseOptionalIsoDate(query.dateTo),
    plants: parseMultiQueryParam(query.plant ?? query.plants),
    sources: parseMultiQueryParam(query.source ?? query.sources),
    incoterms: parseMultiQueryParam(query.incoterm ?? query.incoterms),
    products: parseMultiQueryParam(query.product ?? query.products),
    vendors: parseMultiQueryParam(query.vendor ?? query.vendors),
    groupsOfTransport: parseMultiQueryParam(query.groupOfTransport ?? query.groupsOfTransport),
    b2bStatuses: parseB2bStatuses(query.b2b ?? query.b2bStatuses),
    ddProduct: firstQueryString(query.ddProduct),
    ddPlant: firstQueryString(query.ddPlant),
    ddIncoterm: firstQueryString(query.ddIncoterm),
    ddCompany: firstQueryString(query.ddCompany),
  };
}

function shouldApplyDimensionFilters(scope: ClaimSusutFilterScope): boolean {
  return scope === 'summary' || scope === 'tree' || scope === 'group' || scope === 'rows';
}

function shouldApplyDrilldown(scope: ClaimSusutFilterScope): boolean {
  return scope === 'group' || scope === 'rows';
}

function shouldApplyGroupOfTransport(scope: ClaimSusutFilterScope): boolean {
  // Bar filter: Outstanding + drilldown + table. Options stay unfiltered so the
  // dropdown lists every group in the import/date universe. Group-section
  // breakdown (hidden for now) stays unfiltered so it can show all groups.
  return scope === 'summary' || scope === 'tree' || scope === 'rows';
}

function appendUpperInFilter(
  sqlCol: string,
  values: string[],
  params: unknown[],
): string {
  const cleaned = [...new Set(values.map((v) => String(v ?? '').trim()).filter(Boolean))];
  if (cleaned.length === 0) return '';
  params.push(cleaned.map((v) => v.toUpperCase()));
  return ` AND UPPER(${sqlCol}) = ANY($${params.length}::text[])`;
}

function appendExactFilter(sqlCol: string, value: string | null, params: unknown[]): string {
  const s = String(value ?? '').trim();
  if (!s) return '';
  params.push(s);
  return ` AND ${sqlCol} = $${params.length}`;
}

/**
 * Shared Claim Susut universe: selected Excel import, SAP overlay for Incoterm / Region-Plant only.
 * Qty and amount stay on claim_susut_rows. Company is always Excel vendor_name.
 * Overlay never scans sap_processed_data jsonb: Incoterm from contracts, dest from
 * contract_latest_spd_snapshot.discharge_destination (typed column).
 */
export function buildClaimSusutFilteredCte(
  filters: ClaimSusutQueryFilters,
  scope: ClaimSusutFilterScope,
): { sql: string; params: unknown[] } {
  const params: unknown[] = [filters.importId];
  const destNormalized = sqlNormalizeDischargeDestination(`NULLIF(TRIM(r.dest), '')`);

  let where = 'WHERE 1=1';
  if (filters.dateFrom) {
    params.push(filters.dateFrom);
    where += ` AND (e.cr_date IS NULL OR e.cr_date >= $${params.length}::date)`;
  }
  if (filters.dateTo) {
    params.push(filters.dateTo);
    where += ` AND (e.cr_date IS NULL OR e.cr_date <= $${params.length}::date)`;
  }

  if (shouldApplyDimensionFilters(scope)) {
    where += appendUpperInFilter('e.region_plant', filters.plants, params);
    where += appendUpperInFilter('e.source', filters.sources, params);
    where += appendUpperInFilter('e.incoterm', filters.incoterms, params);
    where += appendUpperInFilter('e.product', filters.products, params);
    where += appendUpperInFilter('e.company', filters.vendors, params);
    where += appendUpperInFilter('e.b2b_status', (filters.b2bStatuses ?? []), params);
  }

  if (shouldApplyDrilldown(scope)) {
    where += appendExactFilter('e.product', filters.ddProduct, params);
    where += appendExactFilter('e.region_plant', filters.ddPlant, params);
    where += appendExactFilter('e.incoterm', filters.ddIncoterm, params);
    where += appendExactFilter('e.company', filters.ddCompany, params);
  }

  if (shouldApplyGroupOfTransport(scope)) {
    where += appendUpperInFilter('e.group_of_transport_norm', filters.groupsOfTransport, params);
  }

  const sql = `
WITH active_import AS (
  SELECT id
  FROM claim_susut_imports
  WHERE ($1::uuid IS NULL OR id = $1::uuid)
  ORDER BY CASE WHEN $1::uuid IS NOT NULL THEN 0 ELSE 1 END,
           uploaded_at DESC NULLS LAST
  LIMIT 1
),
import_keys AS (
  SELECT DISTINCT
    NULLIF(TRIM(r.po_number), '') AS po_key,
    NULLIF(TRIM(r.contract_ext_no), '') AS ext_key
  FROM claim_susut_rows r
  INNER JOIN active_import ai ON ai.id = r.import_id
),
sap_by_po AS (
  SELECT DISTINCT ON (UPPER(TRIM(c.po_number)))
    TRIM(c.po_number) AS po_key,
    NULLIF(TRIM(c.incoterm), '') AS sap_incoterm,
    NULLIF(TRIM(c.group_name), '') AS sap_group_name,
    NULLIF(TRIM(s.discharge_destination), '') AS sap_dest
  FROM contracts c
  LEFT JOIN contract_latest_spd_snapshot s
    ON s.contract_number = c.contract_id
  WHERE NULLIF(TRIM(c.po_number), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM import_keys k
      WHERE k.po_key IS NOT NULL
        AND UPPER(TRIM(c.po_number)) = UPPER(k.po_key)
    )
  ORDER BY UPPER(TRIM(c.po_number)), c.updated_at DESC NULLS LAST, c.created_at DESC NULLS LAST
),
sap_by_ext AS (
  SELECT DISTINCT ON (UPPER(TRIM(c.contract_id)))
    TRIM(c.contract_id) AS ext_key,
    NULLIF(TRIM(c.incoterm), '') AS sap_incoterm,
    NULLIF(TRIM(s.discharge_destination), '') AS sap_dest
  FROM contracts c
  LEFT JOIN contract_latest_spd_snapshot s
    ON s.contract_number = c.contract_id
  WHERE NULLIF(TRIM(c.contract_id), '') IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM import_keys k
      WHERE (
        (k.ext_key IS NOT NULL AND UPPER(TRIM(c.contract_id)) = UPPER(k.ext_key))
        OR (k.po_key IS NOT NULL AND UPPER(TRIM(c.contract_id)) = UPPER(k.po_key))
      )
    )
  ORDER BY UPPER(TRIM(c.contract_id)), c.updated_at DESC NULLS LAST, c.created_at DESC NULLS LAST
),
enriched AS (
  SELECT
    r.id,
    r.import_id,
    r.vendor_code,
    r.vendor_name,
    r.vendor_type,
    r.created_by,
    r.sta,
    r.crno,
    r.cr_date,
    r.os_days,
    r.group_of_transport,
    r.payment_method,
    r.dest,
    r.po_number,
    r.contract_ext_no,
    r.comm,
    r.commodity,
    r.uom,
    r.currency,
    r.company_code,
    r.remarks,
    r.type,
    r.qty_claim,
    r.amount_before_tax_idr,
    r.tax,
    r.amount_after_tax_idr,
    r.created_at,
    COALESCE(NULLIF(TRIM(r.b2b_status), ''), 'UNMATCHED') AS b2b_status,
    COALESCE(NULLIF(TRIM(r.vendor_name), ''), '${CLAIM_SUSUT_BLANK}') AS company,
    COALESCE(NULLIF(TRIM(r.commodity), ''), '${CLAIM_SUSUT_BLANK}') AS product,
    COALESCE(NULLIF(TRIM(r.vendor_type), ''), '${CLAIM_SUSUT_BLANK}') AS source,
    COALESCE(
      ${destNormalized},
      NULLIF(TRIM(COALESCE(sap_po.sap_dest, sap_po_as_ext.sap_dest, sap_ext.sap_dest)), ''),
      '${CLAIM_SUSUT_BLANK}'
    ) AS region_plant,
    COALESCE(
      NULLIF(TRIM(COALESCE(
        sap_po.sap_incoterm,
        sap_po_as_ext.sap_incoterm,
        sap_ext.sap_incoterm
      )), ''),
      '${CLAIM_SUSUT_BLANK}'
    ) AS incoterm,
    -- Group of Transport follows the PO's incoterm from the SAP logistics (ZMM) data: CIF / FOB ship by Vessel, FRC / LCO by Truck. The claim file's own
    -- value is only the fallback (flat OS claim exports carry none), and a PO with neither stays Blank - no guess.
    COALESCE(
      CASE UPPER(TRIM(COALESCE(sap_po.sap_incoterm, sap_po_as_ext.sap_incoterm, sap_ext.sap_incoterm, '')))
        WHEN 'CIF' THEN 'Vessel'
        WHEN 'FOB' THEN 'Vessel'
        WHEN 'FRC' THEN 'Truck'
        WHEN 'LCO' THEN 'Truck'
      END,
      NULLIF(TRIM(r.group_of_transport), ''),
      '${CLAIM_SUSUT_BLANK}'
    ) AS group_of_transport_norm,
    -- Vendor Group only when the claim PO matches contracts.po_number. Contract-ext fallback
    -- is not used: values such as TBA match many contracts and many groups.
    NULLIF(TRIM(sap_po.sap_group_name), '') AS group_vendor
  FROM claim_susut_rows r
  INNER JOIN active_import ai ON ai.id = r.import_id
  LEFT JOIN sap_by_po sap_po
    ON NULLIF(TRIM(r.po_number), '') IS NOT NULL
   AND UPPER(TRIM(r.po_number)) = UPPER(TRIM(sap_po.po_key))
  LEFT JOIN sap_by_ext sap_po_as_ext
    ON sap_po.po_key IS NULL
   AND NULLIF(TRIM(r.po_number), '') IS NOT NULL
   AND UPPER(TRIM(r.po_number)) = UPPER(TRIM(sap_po_as_ext.ext_key))
  LEFT JOIN sap_by_ext sap_ext
    ON sap_po.po_key IS NULL
   AND sap_po_as_ext.ext_key IS NULL
   AND NULLIF(TRIM(r.contract_ext_no), '') IS NOT NULL
   AND UPPER(TRIM(r.contract_ext_no)) = UPPER(TRIM(sap_ext.ext_key))
),
filtered AS (
  SELECT * FROM enriched e
  ${where}
)
`;

  return { sql, params };
}

/**
 * The view table's claimed half: `real_view`, REAL_CLAIM rows shaped like `filtered` (OS_CLAIM),
 * to UNION after buildClaimSusutFilteredCte - append it with a leading comma. Its parameters are
 * pushed onto `params`, which must already hold the OS CTE's.
 *
 * Same rule as the realised summary: every import, a row uploaded twice counts once (latest
 * upload), cut to the page's CR date range on CLAIM DATE. Region/plant is DEST normalised as the
 * OS side does; the Source / Incoterm filters have no REAL_CLAIM counterpart and so exclude it.
 */
/**
 * Realised rows of the Claim Data import only, once one exists: the monthly workbooks it replaced
 * stay in the tables as an archive but are no longer read. (`i` is claim_susut_imports.)
 */
export const CLAIM_SUSUT_CLAIM_DATA_ONLY_SQL = `(i.source_kind = 'claim_data'
    OR NOT EXISTS (SELECT 1 FROM claim_susut_imports c WHERE c.source_kind = 'claim_data'))`;

export function buildClaimSusutRealViewCte(filters: ClaimSusutQueryFilters, params: unknown[]): string {
  const destNormalized = sqlNormalizeDischargeDestination(`NULLIF(TRIM(r.dest), '')`);
  let where = 'WHERE uploaded_at IS NOT DISTINCT FROM latest';
  if (filters.dateFrom) {
    params.push(filters.dateFrom);
    where += ` AND (cr_date IS NULL OR cr_date >= $${params.length}::date)`;
  }
  if (filters.dateTo) {
    params.push(filters.dateTo);
    where += ` AND (cr_date IS NULL OR cr_date <= $${params.length}::date)`;
  }
  where += appendUpperInFilter('region_plant', filters.plants, params);
  where += appendUpperInFilter('product', filters.products, params);
  where += appendUpperInFilter('company', filters.vendors, params);
  where += appendUpperInFilter('b2b_status', (filters.b2bStatuses ?? []), params);
  where += appendUpperInFilter('group_of_transport', filters.groupsOfTransport, params);
  if (filters.sources.length > 0 || filters.incoterms.length > 0) where += ' AND FALSE';
  return `
real_ranked AS (
  SELECT
    r.id,
    'Claimed'::text AS claim_status,
    r.vendor_code,
    r.vendor_name,
    COALESCE(NULLIF(TRIM(r.vendor_name), ''), '${CLAIM_SUSUT_BLANK}') AS company,
    NULL::text AS vendor_type,
    '${CLAIM_SUSUT_BLANK}'::text AS source,
    NULL::text AS created_by,
    r.status_claim AS sta,
    r.cr_no AS crno,
    r.claim_date AS cr_date,
    r.cm_date,
    NULL::int AS os_days,
    COALESCE(NULLIF(TRIM(r.transport_group), ''), '${CLAIM_SUSUT_BLANK}') AS group_of_transport,
    NULL::text AS payment_method,
    r.dest,
    COALESCE(${destNormalized}, '${CLAIM_SUSUT_BLANK}') AS region_plant,
    NULL::text AS incoterm,
    r.po_number,
    NULL::text AS contract_ext_no,
    r.comm,
    r.commodity,
    COALESCE(NULLIF(TRIM(r.commodity), ''), '${CLAIM_SUSUT_BLANK}') AS product,
    r.uom,
    r.currency,
    r.company_code,
    r.remarks,
    r.type_of_claim AS type,
    r.qty_approved AS qty_claim,
    r.amount_before_tax_idr,
    r.tax,
    r.amount_after_tax_idr,
    r.created_at,
    COALESCE(NULLIF(TRIM(r.b2b_status), ''), 'UNMATCHED') AS b2b_status,
    i.uploaded_at,
    MAX(i.uploaded_at) OVER (PARTITION BY r.cr_no, r.po_number, r.cm_date, r.amount_after_tax_idr) AS latest
  FROM claim_susut_real_rows r
  JOIN claim_susut_imports i ON i.id = r.import_id
  WHERE ${CLAIM_SUSUT_CLAIM_DATA_ONLY_SQL}
),
real_view AS (
  SELECT * FROM real_ranked
  ${where}
)`;
}

/** The view table's columns, in one order for both halves of the UNION. */
export const CLAIM_SUSUT_VIEW_COLUMNS = `
  id, claim_status, vendor_code, vendor_name, company, vendor_type, source, created_by,
  sta, crno, cr_date, cm_date, os_days, group_of_transport, payment_method,
  dest, region_plant, incoterm, po_number, contract_ext_no,
  comm, commodity, product, uom, currency, company_code, remarks, type,
  qty_claim, amount_before_tax_idr, tax, amount_after_tax_idr, created_at, b2b_status`;

export const CLAIM_SUSUT_AGING_SUM_SQL = `
  COALESCE(SUM(CASE WHEN os_days IS NOT NULL AND os_days >= 0 AND os_days <= 30 THEN COALESCE(amount_after_tax_idr, 0) ELSE 0 END), 0)::numeric AS a_0_30,
  COALESCE(SUM(CASE WHEN os_days IS NOT NULL AND os_days >= 31 AND os_days <= 60 THEN COALESCE(amount_after_tax_idr, 0) ELSE 0 END), 0)::numeric AS a_31_60,
  COALESCE(SUM(CASE WHEN os_days IS NOT NULL AND os_days >= 61 AND os_days <= 90 THEN COALESCE(amount_after_tax_idr, 0) ELSE 0 END), 0)::numeric AS a_61_90,
  COALESCE(SUM(CASE WHEN os_days IS NOT NULL AND os_days > 90 THEN COALESCE(amount_after_tax_idr, 0) ELSE 0 END), 0)::numeric AS a_gt_90,
  COALESCE(SUM(CASE
    WHEN os_days IS NOT NULL AND (
      (os_days >= 0 AND os_days <= 30)
      OR (os_days >= 31 AND os_days <= 60)
      OR (os_days >= 61 AND os_days <= 90)
      OR (os_days > 90)
    )
    THEN COALESCE(amount_after_tax_idr, 0)
    ELSE 0
  END), 0)::numeric AS grand_total
`;

export const CLAIM_SUSUT_ROW_AGING_SQL = `
  CASE WHEN os_days IS NOT NULL AND os_days >= 0 AND os_days <= 30 THEN COALESCE(amount_after_tax_idr, 0) ELSE 0 END AS a_0_30,
  CASE WHEN os_days IS NOT NULL AND os_days >= 31 AND os_days <= 60 THEN COALESCE(amount_after_tax_idr, 0) ELSE 0 END AS a_31_60,
  CASE WHEN os_days IS NOT NULL AND os_days >= 61 AND os_days <= 90 THEN COALESCE(amount_after_tax_idr, 0) ELSE 0 END AS a_61_90,
  CASE WHEN os_days IS NOT NULL AND os_days > 90 THEN COALESCE(amount_after_tax_idr, 0) ELSE 0 END AS a_gt_90
`;

function toFiniteNumber(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function sortTreeNodes(nodes: ClaimSusutTreeNode[]): ClaimSusutTreeNode[] {
  return [...nodes].sort(
    (a, b) =>
      b.amountAfterTax - a.amountAfterTax ||
      b.qtyClaim - a.qtyClaim ||
      a.label.localeCompare(b.label),
  );
}

/**
 * Nest grouped Excel rows into Product ? Region/Plant ? Incoterm ? Company.
 */
export function nestClaimSusutTree(rows: ClaimSusutTreeLeaf[]): ClaimSusutTreeNode[] {
  type Acc = { qty: number; amount: number; children: Map<string, Acc> };

  const root = new Map<string, Acc>();

  const touch = (map: Map<string, Acc>, key: string): Acc => {
    let acc = map.get(key);
    if (!acc) {
      acc = { qty: 0, amount: 0, children: new Map() };
      map.set(key, acc);
    }
    return acc;
  };

  for (const row of rows) {
    const product = String(row.product ?? '').trim() || CLAIM_SUSUT_BLANK;
    const plant = String(row.region_plant ?? '').trim() || CLAIM_SUSUT_BLANK;
    const incoterm = String(row.incoterm ?? '').trim() || CLAIM_SUSUT_BLANK;
    const company = String(row.company ?? '').trim() || CLAIM_SUSUT_BLANK;
    const qty = toFiniteNumber(row.qty_claim);
    const amount = toFiniteNumber(row.amount_after_tax_idr);

    const p = touch(root, product);
    p.qty += qty;
    p.amount += amount;
    const pl = touch(p.children, plant);
    pl.qty += qty;
    pl.amount += amount;
    const inc = touch(pl.children, incoterm);
    inc.qty += qty;
    inc.amount += amount;
    const co = touch(inc.children, company);
    co.qty += qty;
    co.amount += amount;
  }

  const toNodes = (map: Map<string, Acc>): ClaimSusutTreeNode[] =>
    sortTreeNodes(
      [...map.entries()].map(([key, acc]) => ({
        key,
        label: key,
        qtyClaim: acc.qty,
        amountAfterTax: acc.amount,
        children: toNodes(acc.children),
      })),
    );

  return toNodes(root);
}

export interface ClaimSusutStoredError {
  rowIndex: number;
  message: string;
}

export function parseClaimSusutStoredErrors(errors: unknown): ClaimSusutStoredError[] {
  if (!Array.isArray(errors)) return [];
  return errors.map((entry) => {
    if (entry && typeof entry === 'object') {
      const o = entry as { rowIndex?: unknown; message?: unknown };
      return {
        rowIndex: Number(o.rowIndex) || 0,
        message: String(o.message ?? '').trim() || 'Unknown error',
      };
    }
    return { rowIndex: 0, message: String(entry ?? '').trim() || 'Unknown error' };
  });
}
