import { sqlJpsAtaWhileOpen } from '../utils/shipmentAtaOverrideSql';
import {
  diffCalendarDays,
  hasCalendarDate,
  isLegacyTradeCycleOnTime,
  isOpenConditionBOnTime,
  toCalendarDateKey,
} from '../utils/calendarDays';
import { query } from '../database/connection';
import logger from '../utils/logger';
import { AuthRequest } from '../middleware/auth';
import { parseOptionalStrictDateRange } from '../utils/strictDateInput';
import { resolveContractsQtyMoveCte } from '../services/contractQtyMoveSnapshot.service';
import {
  CONTRACT_PERFORMANCE_SNAPSHOT_TABLE,
  isContractPerformanceSnapshotFresh,
} from '../services/contractPerformanceSnapshot.service';
import { resolveContractsStoAggCte } from '../services/contractStoAggSnapshot.service';
import {
  isContractLatestSpdSnapshotFresh,
  resolveContractsLatestSpdCte,
} from '../services/contractLatestSpdSnapshot.service';
import { appendContractPerfSourceTypeFilter, appendContractPerfSourceTypesFilter, B2B_CHILD_EXCLUSION_SQL, PO_PLACEHOLDER_EXCLUSION_SQL } from '../controllers/contractSqlFragments';
import { appendContractPerfProductSubstringSql, appendContractPerfProductsMultiSql } from '../utils/contractPerfProductFilterSql';
import {
  buildVesselStosFinishedCte,
  sqlContractEveryStoDischargedExpr,
  sqlContractLiveShipmentWithoutAtcExpr,
  sqlLiveShipmentWithoutAtcFlagColumn,
} from '../utils/contractsListCycleSql';
import {
  sqlContractImportStatusIsClosedExpr,
  sqlContractEffectivelyDoneExpr,
  resolveContractEffectiveStatusText,
  sqlContractImportStatusIsOpenExpr,
  sqlContractListImportStatusAggExpr,
} from '../utils/contractDeliveryStatus';
import {
  resolveContractActualQtySubtractedTs,
  sqlContractOutstandingSignedExpr,
  sqlIncotermQuantityDeliveryCase,
  sqlQtyMoveJoinIncotermDelivery,
  sqlTransportModeFromContractAndJson,
} from '../utils/sapIncotermMetrics';
import {
  sqlSapTruckingLastReceiveDateByContractNumber,
} from '../utils/truckingSapDates';
import {
  TRUCKING_OUTSTANDING_QTY_TOLERANCE_KG,
} from '../utils/truckingQuantitySql';
import { sqlExcludeWithdrawnContracts } from '../utils/sapPresenceSql';
import {
  buildLogisticsGrStatusPrecomputeCte,
  sqlContractInActiveLogisticsOpenOsExpr,
} from '../utils/contractLogisticsOpenOsSql';
import { sqlActiveSeaStoSiblingContractIdsCte } from '../utils/seaStoSiblingSql';
import { contractEffectiveIncotermExpr } from '../utils/truckingIncotermScope';
import {
  normalizePlanningStatusValues,
  sqlContractPlanningStatusFilter,
  sqlContractFinishedExpr,
} from '../utils/contractPlanningStatusSql';
import {
  B2B_ENDING_CHILD_SNAPSHOT_TABLE,
  sqlB2bEndingChildSnapshotFreshGuard,
  sqlB2bEndingCompanyAgg,
  sqlB2bEndingPlantCodeAgg,
  sqlB2bOriginEndingChildLateralJoin,
} from '../utils/b2bOriginEndingSql';
import { appendRegionSiteFilter, sqlRegionSiteRawFromJsonAndB2b } from '../utils/regionSiteSql';
import { buildContractGrainDischargePortFilter, parseDischargePortParam } from '../utils/shipmentDischargePortSql';
import { registerListCacheInvalidator } from '../utils/listCacheRegistry';

export type LatePerformancePart = 'summary' | 'tree' | 'all';

export interface LatePerformanceFilters {
  scope: string;
  effectiveDateFrom: string | undefined;
  effectiveDateTo: string | undefined;
  debug: boolean;
  cacheKey: string;
  status: string | undefined;
  supplier: string | undefined;
  buyer: string | undefined;
  dateFrom: string | undefined;
  dateTo: string | undefined;
  companyCode: string | undefined;
  transportMode: string | undefined;
  plant: string | string[] | undefined;
  globalSearch: string;
  selectedIncoterms: string | undefined;
  b2bFlag: string | undefined;
  productFilter: string | undefined;
  productFilters: string[];
  sourceTypeFilter: string | undefined;
  sourceTypeFilters: string[];
  /** Multi-select Supplier / Group Supplier, read from the stored snapshot columns. */
  supplierFilters: string[];
  supplierGroupFilters: string[];
  /** PLANNED / UNPLANNED. Both selected, or neither, means no filter. */
  planningStatusFilters: string[];
  /**
   * Discharge Port picks (Master Port labels; repeated `dischargePort` param). Applied to the row set per contract (buildContractGrainDischargePortFilter), on both
   * the snapshot and the live path, whatever the scope: like the supplier filters and unlike `plants`, which only counts under scope=filtered. Empty = no filter.
   */
  dischargePorts: string[];
  /** Open/Close tab filter for tree aggregation (in-memory when part=all). */
  statusNorm: string;
  /** Status filter pushed into SQL — empty for part=all/summary so one row load serves both cards + tree. */
  sqlStatusNorm: string;
  plants: string[];
}

export function parseCommaSeparatedQuery(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .flatMap((entry) => String(entry).split(','))
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    return value.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

const ROW_CACHE = new Map<string, { rows: any[]; expiresAt: number }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Drop cached rows. Needed whenever the contract scope changes underneath us - notably when a
 * SAP import withdraws or restores contracts, which changes who belongs in the denominator.
 */
export function invalidateLatePerformanceCache(): void {
  ROW_CACHE.clear();
}

/**
 * Contract Performance reads shipments and trucking, so an edit on either page changes what this
 * cache holds. Before this registration the only caller was sapPresence.service, which meant a
 * new/edit shipment or a trucking edit left Contract Performance serving pre-edit rows until the
 * TTL (5 min) lapsed - the page had no way to know the data moved.
 *
 * Registering here (rather than importing this module from shipmentList/truckingList) is how the
 * other cross-module caches do it; a direct import would create a cycle. It now clears on every
 * shipment write, every trucking write, and on SAP import, which both call through the registry.
 */
registerListCacheInvalidator(invalidateLatePerformanceCache);

function buildCacheKey(f: Omit<LatePerformanceFilters, 'cacheKey'>): string {
  const norm = {
    scope: f.scope,
    effectiveDateFrom: f.effectiveDateFrom ?? '',
    effectiveDateTo: f.effectiveDateTo ?? '',
    sqlStatusNorm: f.sqlStatusNorm,
    supplier: f.supplier ?? '',
    buyer: f.buyer ?? '',
    companyCode: f.companyCode ?? '',
    transportMode: f.transportMode ?? '',
    plants: [...f.plants].sort(),
    globalSearch: f.globalSearch,
    selectedIncoterms: f.selectedIncoterms ?? '',
    b2bFlag: f.b2bFlag ?? '',
    productFilter: f.productFilter ?? '',
    productFilters: [...f.productFilters].sort(),
    sourceTypeFilter: f.sourceTypeFilter ?? '',
    sourceTypeFilters: [...f.sourceTypeFilters].sort(),
    supplierFilters: [...f.supplierFilters].sort(),
    supplierGroupFilters: [...f.supplierGroupFilters].sort(),
    planningStatusFilters: [...f.planningStatusFilters].sort(),
    // ROW_CACHE is keyed by this explicit list: a filter left out of it would be served another filter's rows for five minutes
    dischargePorts: [...f.dischargePorts].map((p) => p.trim().toUpperCase()).sort(),
  };
  return JSON.stringify(norm);
}

export function parseLatePerformanceFilters(
  req: AuthRequest,
  part?: LatePerformancePart,
): LatePerformanceFilters {
  const {
    status,
    supplier,
    buyer,
    companyCode,
  } = req.query as any;
  const { dateFrom, dateTo } = parseOptionalStrictDateRange({
    dateFrom: (req.query as { dateFrom?: unknown }).dateFrom,
    dateTo: (req.query as { dateTo?: unknown }).dateTo,
  });

  const scope = String((req.query as any).scope ?? 'ytd').toLowerCase();
  const debug =
    String((req.query as any).debug ?? '').toLowerCase() === '1' ||
    String((req.query as any).debug ?? '').toLowerCase() === 'true';
  const transportMode = (req.query as any).transportMode as string | undefined;
  const plant = (req.query as any).plant as string | string[] | undefined;
  const globalSearch = typeof (req.query as any).search === 'string' ? (req.query as any).search.trim() : '';
  const selectedIncoterms = (req.query as any).incoterms as string | undefined;
  const b2bFlag = (req.query as any).b2bFlag as string | undefined;
  const productFilter = (req.query as any).product as string | undefined;
  const productsQuery = parseCommaSeparatedQuery((req.query as any).products);
  const productFilters =
    productsQuery.length > 0
      ? productsQuery
      : productFilter?.trim()
        ? [productFilter.trim()]
        : [];
  const sourceTypeFilter = (req.query as any).sourceType as string | undefined;
  const sourceTypesQuery = parseCommaSeparatedQuery((req.query as any).sourceTypes);
  const sourceTypeFilters =
    sourceTypesQuery.length > 0
      ? sourceTypesQuery
      : sourceTypeFilter?.trim()
        ? [sourceTypeFilter.trim()]
        : [];
  const supplierFilters = parseCommaSeparatedQuery((req.query as any).suppliers);
  const supplierGroupFilters = parseCommaSeparatedQuery((req.query as any).supplierGroups);
  const planningStatusFilters = normalizePlanningStatusValues(
    parseCommaSeparatedQuery((req.query as any).planningStatuses),
  );

  const dischargePorts = parseDischargePortParam((req.query as any).dischargePort);

  const now = new Date();
  const y = now.getFullYear();
  const ytdFrom = `${y}-01-01`;
  const ytdTo = `${y}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const effectiveDateFrom = scope === 'filtered' ? dateFrom : (dateFrom || ytdFrom);
  const effectiveDateTo = scope === 'filtered' ? dateTo : (dateTo || ytdTo);

  let statusNorm = scope === 'filtered' && typeof status === 'string' ? status.trim() : '';
  let sqlStatusNorm = statusNorm;
  if (part === 'summary') {
    statusNorm = '';
    sqlStatusNorm = '';
  } else if (part === 'all') {
    // Combined endpoint: load Open+Close rows once; apply statusNorm when building trees only.
    sqlStatusNorm = '';
  }
  const plantArr = scope === 'filtered' ? (Array.isArray(plant) ? plant : plant ? [plant] : []) : [];
  const plants = plantArr.map((p) => String(p)).filter((p) => p.trim() !== '');

  const base: Omit<LatePerformanceFilters, 'cacheKey'> = {
    scope,
    effectiveDateFrom,
    effectiveDateTo,
    debug,
    status,
    supplier,
    buyer,
    dateFrom,
    dateTo,
    companyCode,
    transportMode,
    plant,
    globalSearch,
    selectedIncoterms,
    b2bFlag,
    productFilter,
    productFilters,
    sourceTypeFilter,
    sourceTypeFilters,
    supplierFilters,
    supplierGroupFilters,
    planningStatusFilters,
    dischargePorts,
    statusNorm,
    sqlStatusNorm,
    plants,
  };

  return {
    ...base,
    cacheKey: buildCacheKey(base),
  };
}

/** Mirrors SQL Open/Close status filter — used for in-memory tree scoping when part=all. */
export function rowMatchesContractPerfStatusFilter(
  row: { import_status?: unknown; status?: unknown },
  statusNorm: string,
): boolean {
  if (!statusNorm || statusNorm === 'All Status' || statusNorm.toLowerCase() === 'all') {
    return true;
  }
  const statusText = resolveContractEffectiveStatusText(row);
  const isClosed = statusText === 'CLOSE' || statusText === 'CLOSED' || statusText === 'COMPLETED';
  const isOpen = statusText === 'OPEN' || statusText === 'ACTIVE';
  if (statusNorm === 'Open' || statusNorm === 'ACTIVE') return isOpen;
  if (statusNorm === 'Close' || statusNorm === 'CLOSE') return isClosed;
  return statusText === statusNorm.toUpperCase();
}

/**
 * The Contract Performance row set: every CTE plus the `base` aggregate and the
 * in_logistics_open_os projection, with no user filters and no exclusions applied.
 *
 * Single source of truth so the live query and the snapshot refresh cannot drift apart -
 * the 30-column `base` aggregate is where every qty / status / date value on this page is
 * decided, and maintaining two copies of it would be a correctness trap.
 *
 * `contractScopeWhere` narrows `contract_scope` (date range, presence, pushed-down filters).
 * `extraBaseColumns` is injected at the top of the base SELECT list - the snapshot build uses
 * it to also materialise contract_date, which the live query never needed because it filters
 * on dates before this point rather than after.
 */
export function buildLatePerformanceRowSetSql(opts: {
  contractScopeWhere: string;
  contractsLatestSpdCte: string;
  contractsQtyMoveCte: string;
  contractsStoAggCte: string;
  extraBaseColumns?: string;
}): string {
  const extraBaseColumns = opts.extraBaseColumns ?? '';
  return `
      WITH contract_scope AS (
        SELECT DISTINCT c.contract_id
        FROM contracts c
        WHERE 1=1
        ${opts.contractScopeWhere}
      ),
      -- One physical contracts row per contract_id (the newest one) - same row the old
      -- (array_agg(c.id ORDER BY c.created_at DESC))[1] scalar picked, computed once here instead
      -- of re-derived inside every aggregate expression below.
      canonical_contract AS MATERIALIZED (
        SELECT DISTINCT ON (c.contract_id) c.contract_id, c.id
        FROM contracts c
        INNER JOIN contract_scope cs ON cs.contract_id = c.contract_id
        ORDER BY c.contract_id, c.created_at DESC
      ),
      ${opts.contractsLatestSpdCte},
      ${opts.contractsQtyMoveCte},
      ${opts.contractsStoAggCte},
      ${sqlActiveSeaStoSiblingContractIdsCte('active_sea_sto_sibling_ids', 'contract_scope')},
      ${buildVesselStosFinishedCte('vessel_sto_done', 'SELECT contract_id FROM contract_scope').trim()},
      base AS MATERIALIZED (
        SELECT
          c.contract_id,
${extraBaseColumns}          (array_agg(c.id ORDER BY c.created_at DESC))[1] AS id,
          MAX(c.product) AS product,
          MAX(c.group_name) AS group_name,
          MAX(c.supplier) AS supplier,
          MAX(${contractEffectiveIncotermExpr('c')}) AS incoterm,
          MAX(c.quantity_ordered) AS quantity_ordered,
          MAX(c.transport_mode) AS transport_mode,
          MAX(c.source_type) AS source_type,
          MAX(c.status) AS status,
          -- B2B pass-through contracts roll up under the *ending* leg's plant/company so the
          -- drilldown card groups the same way the View table does (sqlB2bEndingPlantCodeAgg),
          -- keeping the Contract Performance card's OS total in sync with the table's OS sum.
          ${sqlB2bEndingPlantCodeAgg()} AS plant_code,
          COALESCE(MAX(${sqlRegionSiteRawFromJsonAndB2b('l.data')}), 'Blank') AS plant_site,
          ${sqlB2bEndingCompanyAgg()} AS company_name,
          ${sqlContractListImportStatusAggExpr('c')} AS import_status,
          MAX(c.delivery_end_date) AS delivery_end_date,
          MAX(c.cargo_readiness_date) AS cargo_readiness_date,
          (array_agg(l.data ORDER BY l.created_at DESC NULLS LAST))[1] AS latest_spd_data,
          (array_agg(s.total_sto_quantity ORDER BY s.total_sto_quantity DESC NULLS LAST))[1] AS total_sto_quantity,
          (array_agg(s.sto_count ORDER BY s.sto_count DESC NULLS LAST))[1] AS sto_count,
          /*
           * The direct form of the question sto_count has been approximating: are ALL of this
           * contract's STOs discharged? Computed once here, beside the count it overrides, so the
           * Open and Close predicates both read one column instead of restating the rule.
           */
          ${sqlContractEveryStoDischargedExpr(
            'c.contract_id',
            '(array_agg(s.sto_count ORDER BY s.sto_count DESC NULLS LAST))[1]',
          )} AS all_stos_discharged,
          -- every vessel STO has a finished shipment: finishes the PO on its own (Ryan 2026-10-16; same as Shipping Performance)
          BOOL_OR(vsd.vessel_stos_finished) AS vessel_stos_finished,
          MAX(${sqlIncotermQuantityDeliveryCase(
            contractEffectiveIncotermExpr('c'),
            'qm.quantity_delivery_trucking',
            'qm.quantity_delivery_vessel',
            sqlTransportModeFromContractAndJson('c.transport_mode', 'l.data'),
          )}) AS quantity_delivery,
          (array_agg(qm.quantity_receive ORDER BY qm.quantity_receive DESC NULLS LAST))[1] AS quantity_receive,
          (array_agg(qm.quantity_delivery ORDER BY qm.quantity_delivery DESC NULLS LAST))[1] AS quantity_delivery_sap,
          MAX(${sqlContractOutstandingSignedExpr({
            contractQtyExpr: 'c.quantity_ordered',
            incotermExpr: contractEffectiveIncotermExpr('c'),
            receiveExpr: 'qm.quantity_receive',
            deliveryExpr: sqlQtyMoveJoinIncotermDelivery(
              contractEffectiveIncotermExpr('c'),
              'qm',
              sqlTransportModeFromContractAndJson('c.transport_mode', 'l.data'),
            ),
          })}) AS outstanding_quantity,
          -- ETA Trucking Completion = last Daily Planning date
          MAX(trucking_agg.last_trucking_daily_deliverable_date) AS last_trucking_daily_deliverable_date,
          MAX(trucking_agg.last_trucking_completion_date) AS last_trucking_completion_date,
          MAX(trucking_agg.last_trucking_wb_actuals_date) AS last_trucking_wb_actuals_date,
          MAX(shipment_agg.last_ata_vessel_complete_discharge) AS last_ata_vessel_complete_discharge,
          MAX(shipment_agg.last_eta_vessel_complete_discharge) AS last_eta_vessel_complete_discharge,
          MAX(trucking_agg.open_standard_eta_trucking) AS open_standard_eta_trucking,
          MAX(shipment_agg.open_standard_eta_vessel_loading) AS open_standard_eta_vessel_loading
        FROM contract_scope cs
        INNER JOIN contracts c ON c.contract_id = cs.contract_id
        LEFT JOIN latest_spd l ON l.contract_number = c.contract_id
        LEFT JOIN sto_agg s ON s.contract_number = c.contract_id
        LEFT JOIN vessel_sto_done vsd ON vsd.contract_id = c.contract_id
        LEFT JOIN qty_move qm ON qm.contract_number = c.contract_id
        ${sqlB2bOriginEndingChildLateralJoin({ originPoExpr: 'c.po_number' })}
        INNER JOIN canonical_contract cc ON cc.contract_id = c.contract_id
        -- Trucking-side aggregates: one scan of trucking_operations per contract (was 4 separate
        -- correlated subqueries, one of which re-ran a sap_processed_data JSONB/regex date lookup
        -- once per trucking-op row instead of once per contract - see sqlTruckingSapDatesLateral's
        -- doc comment in truckingSapDates.ts for the same anti-pattern measured elsewhere in this
        -- codebase: "cost was repetition, not the plan").
        LEFT JOIN LATERAL (
          SELECT ${sqlSapTruckingLastReceiveDateByContractNumber('cc.contract_id')} AS val
        ) sap_last_receive ON TRUE
        LEFT JOIN LATERAL (
          SELECT
            MAX(t.last_daily_deliverable_date) AS last_trucking_daily_deliverable_date,
            MAX(COALESCE(tr.realization_end_date, sap_last_receive.val)) AS last_trucking_completion_date,
            MAX(da_agg.max_progress_date) AS last_trucking_wb_actuals_date,
            MAX(COALESCE(t.eta_trucking_completion_date::date, t.eta_delivery_end_date::date)) AS open_standard_eta_trucking
          FROM trucking_operations t
          LEFT JOIN trucking_realizations tr ON tr.trucking_operation_id = t.id
          LEFT JOIN LATERAL (
            SELECT MAX(da.progress_date) AS max_progress_date
            FROM trucking_daily_actuals da
            WHERE da.trucking_operation_id = t.id
          ) da_agg ON TRUE
          WHERE t.contract_id = cc.id
        ) trucking_agg ON TRUE
        -- Shipment-side aggregates: one scan of shipments per contract (was 3 separate correlated
        -- subqueries, two of which ran a further per-shipment correlated subquery against
        -- vessel_loading_ports) - now one LATERAL join, per-shipment vessel_loading_ports lookups
        -- expressed as their own LATERAL joins (same cardinality, no per-row subplan re-execution).
        LEFT JOIN LATERAL (
          SELECT
            /*
             * The same ATC the Shipments page shows: KLIP override, then the shipment's own
             * column, then the discharge leg. Contract Performance read only the middle one, so a
             * contract whose ATC lived on the leg or in an override read "-" here while Shipments
             * showed it finished - 8 contracts on the dev copy, one with a different date.
             * Additive except for one thing: a CANCELLED shipment is set aside while the contract has a shipment that is not (1004032300: a cancelled
             * shipment's override ATC closed a contract whose six live shipments had none). All cancelled: it stays the only record.
             * Same rule as sqlLastAtaVesselCompleteDischargeForContract.
             */
            CASE
              WHEN COUNT(*) FILTER (WHERE UPPER(COALESCE(s2.status, '')) NOT IN ('CANCELLED', 'CANCELED')) > 0 THEN MAX(COALESCE(
                ${sqlJpsAtaWhileOpen('jps_ata_discharge_complete', 'sao_atc', 's2')}::date,
                sao_atc.ata_discharge_complete::date,
                s2.ata_discharge_complete::date,
                vlp_discharge.ata_loading_completed::date
              )) FILTER (WHERE UPPER(COALESCE(s2.status, '')) NOT IN ('CANCELLED', 'CANCELED'))
              ELSE MAX(COALESCE(
                ${sqlJpsAtaWhileOpen('jps_ata_discharge_complete', 'sao_atc', 's2')}::date,
                sao_atc.ata_discharge_complete::date,
                s2.ata_discharge_complete::date,
                vlp_discharge.ata_loading_completed::date
              ))
            END AS last_ata_vessel_complete_discharge,
            MAX(COALESCE(s2.eta_discharge_complete::date, vlp_discharge.eta_vessel_complete_discharge::date)) AS last_eta_vessel_complete_discharge,
            MAX(vlp_load.eta_vessel_arrival::date) AS open_standard_eta_vessel_loading
          FROM shipments s2
          LEFT JOIN LATERAL (
            SELECT vlpd.eta_vessel_complete_discharge, vlpd.ata_loading_completed
            FROM vessel_loading_ports vlpd
            WHERE vlpd.shipment_id = s2.id
              AND vlpd.is_discharge_port = true
            ORDER BY vlpd.updated_at DESC NULLS LAST, vlpd.created_at DESC NULLS LAST
            LIMIT 1
          ) vlp_discharge ON TRUE
          LEFT JOIN LATERAL (
            SELECT vlp.eta_vessel_arrival
            FROM vessel_loading_ports vlp
            WHERE vlp.shipment_id = s2.id
              AND COALESCE(vlp.is_discharge_port, false) = false
            ORDER BY vlp.port_sequence ASC NULLS LAST, vlp.updated_at DESC NULLS LAST, vlp.created_at DESC NULLS LAST
            LIMIT 1
          ) vlp_load ON TRUE
          LEFT JOIN shipment_ata_overrides sao_atc ON sao_atc.shipment_id = s2.id
          WHERE s2.contract_id = cc.id
        ) shipment_agg ON TRUE
        WHERE 1=1
        GROUP BY c.contract_id
      ),
      ${buildLogisticsGrStatusPrecomputeCte({ sourceCte: 'base', idColumn: 'id' })}
      SELECT
        base.*,
        (${sqlContractInActiveLogisticsOpenOsExpr({
          contractUuidExpr: 'base.id',
          contractNumberExpr: 'base.contract_id',
          incotermExpr: 'base.incoterm',
          sharesActiveSeaStoExpr:
            'EXISTS (SELECT 1 FROM active_sea_sto_sibling_ids sib WHERE sib.contract_id = base.id)',
          grClosedPrecomputed: 'COALESCE(lgs.is_closed, false)',
          cancelledPrecomputed: 'COALESCE(lgs.is_cancelled, false)',
          closedForShipmentBacklogPrecomputed: 'COALESCE(lgs.is_closed_for_shipment_backlog, false)',
        })}) AS in_logistics_open_os,
        ${sqlLiveShipmentWithoutAtcFlagColumn('base')} AS live_shipment_without_atc
      FROM base
      LEFT JOIN logistics_gr_status lgs ON lgs.id = base.id
`;
}

export async function buildLatePerformanceQuery(filters: LatePerformanceFilters): Promise<{
  queryText: string;
  queryParams: any[];
}> {
  const {
    scope,
    effectiveDateFrom,
    effectiveDateTo,
    sqlStatusNorm,
    supplier,
    buyer,
    companyCode,
    transportMode,
    plants,
    globalSearch,
    selectedIncoterms,
    b2bFlag,
    productFilter,
    productFilters,
    sourceTypeFilter,
    sourceTypeFilters,
    supplierFilters,
    supplierGroupFilters,
    planningStatusFilters,
    dischargePorts,
  } = filters;

  const queryParams: any[] = [];
  let paramIndex = 1;
  let contractScopeWhere = '';
  /** Same date predicates against the snapshot table, which stores contract_date unprefixed. */
  let snapshotDateWhere = '';

  /*
   * When the precomputed snapshot is fresh, `base` is read from it instead of being recomputed.
   * Everything after that point - the B2B-child / PO-placeholder exclusions and every user
   * filter - is left completely untouched and still runs against `base`, so the two paths differ
   * only in where the row set comes from.
   *
   * Checked up front because it decides whether the scope pushdowns are worth building at all:
   * they exist to shrink the expensive CTEs, and the snapshot path has no CTEs to shrink.
   */
  const performanceSnapshotFresh = await isContractPerformanceSnapshotFresh();

  if (effectiveDateFrom) {
    contractScopeWhere += ` AND c.contract_date >= $${paramIndex}`;
    snapshotDateWhere += ` AND contract_date >= $${paramIndex}`;
    queryParams.push(effectiveDateFrom);
    paramIndex++;
  }
  if (effectiveDateTo) {
    contractScopeWhere += ` AND c.contract_date <= $${paramIndex}`;
    snapshotDateWhere += ` AND contract_date <= $${paramIndex}`;
    queryParams.push(effectiveDateTo);
    paramIndex++;
  }

  /*
   * Withdrawn contracts are out of scope for late/on-time performance: keeping them would leave
   * permanently-unfulfillable contracts in the denominator. Plain column predicate - no join.
   *
   * Applied on BOTH paths now. The snapshot used to be built with this exclusion baked in, so the
   * read path could assume they were already absent - but that also made the snapshot unable to
   * serve Section 3's view table, which lists withdrawn contracts on purpose. The snapshot now
   * carries every contract plus a `sap_presence` column, so the filter belongs here.
   *
   * `<> 'WITHDRAWN'` rather than `= 'PRESENT'`, over COALESCE: a snapshot written by the previous
   * version has NULL in that column until it is rebuilt, and `= 'PRESENT'` would drop every one
   * of its rows - an empty page instead of a stale one.
   */
  contractScopeWhere += sqlExcludeWithdrawnContracts('c');
  const snapshotPresenceWhere = ` AND COALESCE(sap_presence, 'PRESENT') <> 'WITHDRAWN'`;

  /*
   * Product pushdown. The authoritative product filter still runs on `base.product` further down
   * (unchanged); this narrows `contract_scope` to the same contracts up front so the expensive
   * CTEs hanging off that scope - qty_move, latest_spd, sto_agg, the sibling set, and
   * logistics_gr_status via `base` - do proportionally less work instead of computing every
   * contract in the date range and discarding most of it at the very end.
   *
   * Safe by construction: this is a *narrowing pre-filter*, never the deciding one. `base.product`
   * is MAX(c.product) grouped by contract_id, and scope-to-contracts is 1:1 here (measured
   * 2026-09-04: 18,489 rows for 18,489 distinct contract_ids), so the two predicates select the
   * same contracts; should duplicate contract rows ever appear, "any row matches" is a superset of
   * "MAX matches", and the untouched post-base filter still decides. Built from the same helpers
   * as that filter so the matching semantics cannot drift.
   *
   * Worth it because the filter is selective for everything but the dominant product (measured in
   * the YTD scope of 7,636: CPO 4,887 -> ~1.6x less work, SHELL PALM 1,001 -> 7.6x, PK 727 ->
   * 10.5x, WASTE OIL (POME) 546 -> 14x, RBDPS 165 -> 46x), and product is one of the filters
   * users change most often - each change is otherwise a full cold recompute.
   */
  const scopeMultiProduct = performanceSnapshotFresh
    ? null
    : appendContractPerfProductsMultiSql(
        productFilters.length > 1 ? productFilters : undefined,
        'c.product',
        paramIndex,
      );
  if (scopeMultiProduct) {
    contractScopeWhere += scopeMultiProduct.clause;
    queryParams.push(...scopeMultiProduct.params);
    paramIndex = scopeMultiProduct.nextParamIndex;
  } else if (!performanceSnapshotFresh) {
    const scopeSingleProduct =
      productFilter?.trim() || (productFilters.length === 1 ? productFilters[0] : undefined);
    const scopeProductClause = appendContractPerfProductSubstringSql(
      scopeSingleProduct,
      'c.product',
      paramIndex,
    );
    if (scopeProductClause) {
      contractScopeWhere += scopeProductClause.clause;
      queryParams.push(scopeProductClause.param);
      paramIndex = scopeProductClause.nextParamIndex;
    }
  }

  /*
   * NO Planning Status pushdown into contract_scope, deliberately.
   *
   * It was there, and it cut the scope roughly tenfold. It cannot stay: finished contracts must
   * survive this filter untouched so the Close card holds still, and `contracts` has no
   * import_status column - Open/Close is computed per query from SAP rows - so a pushdown on the
   * raw table would drop every Close contract before the authoritative filter could pass it back.
   *
   * A pre-filter may only ever be a superset of the filter that decides. This one no longer can be,
   * so it is gone rather than quietly wrong.
   */

  const [contractsQtyMoveCte, contractsStoAggCte, contractsLatestSpdCte, latestSpdSnapshotFresh] =
    await Promise.all([
      resolveContractsQtyMoveCte('contract_scope'),
      resolveContractsStoAggCte('contract_scope'),
      resolveContractsLatestSpdCte('contract_scope'),
      isContractLatestSpdSnapshotFresh(),
    ]);

  /*
   * Region/Site pushdown - same idea as the product pushdown above, but this value is derived
   * rather than a column: `base.plant_site` is MAX(sqlRegionSiteRawFromJsonAndB2b('l.data')),
   * i.e. the B2B ending leg's discharge_destination when set, else the discharge destination
   * pulled out of the latest SPD JSON. So the pre-filter has to reach the same two sources, and
   * it reads them from the snapshot tables directly (it cannot join the `latest_spd` CTE, which
   * is itself scoped BY contract_scope - that would be circular).
   *
   * Gated on snapshot freshness: `resolveContractsLatestSpdCte` swaps in a fully live fallback
   * when the snapshot is stale, and a pre-filter reading a stale snapshot could exclude a
   * contract the authoritative post-base filter would have kept - i.e. silently drop rows. When
   * stale we simply skip the pushdown and keep today's behaviour (slower, still correct).
   *
   * Superset-safe even when fresh: a contract with no snapshot row at all stays in scope rather
   * than being judged on missing data. Its authoritative value is then COALESCE(b2b, NULL) which
   * the region filter drops anyway, so keeping it costs nothing and guarantees this pre-filter
   * can never remove a row the post-base filter would keep. Built from the same
   * `appendRegionSiteFilter` / `sqlRegionSiteRawFromJsonAndB2b` helpers as that filter so the
   * matching semantics (trim, upper, 'Blank' handling) cannot drift apart.
   *
   * Selectivity in the YTD scope of 7,636 contracts (measured 2026-09-04): KIJING 2,424 -> 3.2x
   * less downstream work, BONTANG 1,558 -> 4.9x, LUBUK GAUNG 1,355 -> 5.6x, TANJUNG MORAWA 761
   * -> 10x, KARAWANG 432 -> 17.7x, and 28x or better below that.
   */
  if (plants.length > 0 && latestSpdSnapshotFresh && !performanceSnapshotFresh) {
    const scopeRegionSite = appendRegionSiteFilter(
      plants,
      paramIndex,
      sqlRegionSiteRawFromJsonAndB2b('l_rs.data', 'b_rs'),
    );
    if (scopeRegionSite.sql) {
      contractScopeWhere += ` AND (
          EXISTS (
            SELECT 1
            FROM contract_latest_spd_snapshot l_rs
            LEFT JOIN ${B2B_ENDING_CHILD_SNAPSHOT_TABLE} b_rs
              ON b_rs.origin_po = NULLIF(TRIM(c.po_number), '')
             AND ${sqlB2bEndingChildSnapshotFreshGuard()}
            WHERE l_rs.contract_number = c.contract_id
              ${scopeRegionSite.sql}
          )
          OR NOT EXISTS (
            SELECT 1
            FROM contract_latest_spd_snapshot l_rs_chk
            WHERE l_rs_chk.contract_number = c.contract_id
          )
        )`;
      queryParams.push(...scopeRegionSite.params);
      paramIndex = scopeRegionSite.nextIndex;
    }
  }

  /*
   * Deliberately aliased `base` on both paths so everything below - the exclusions and every user
   * filter, all of which reference base.<column> - is shared verbatim rather than duplicated per
   * path. The snapshot already stores in_logistics_open_os as a column, so `base.*` yields the
   * same shape the live path builds with its projection.
   */
  const snapshotBaseSql = `
      WITH ${buildVesselStosFinishedCte('vessel_sto_done', `SELECT contract_id FROM ${CONTRACT_PERFORMANCE_SNAPSHOT_TABLE}`).trim()},
      base AS (
        /*
         * sto_count comes from the STO aggregate rather than the snapshot, which does not store it.
         * It decides whether an ATC may finish the PO: on a multi-STO PO the ATC is a MAX across
         * STOs, so one discharged STO must not close a PO whose other STO is still Open.
         * contract_sto_agg_snapshot is one small row per contract, so this is a cheap join and
         * needs no snapshot rebuild.
         */
        /*
         * all_stos_discharged is not stored either, yet the Open / Close predicates and the Planning Status finished-test read it
         * (base.all_stos_discharged), so any request carrying a status or a Planning Status on this path failed with 42703. It only matters
         * where an ATC alone cannot finish the PO, i.e. more than one STO, so it is evaluated for those rows only; a row with one STO
         * (or none) keeps NULL, which the rule reads exactly as before.
         */
        SELECT cps.*, sa.sto_count, vsd.vessel_stos_finished,
               CASE WHEN COALESCE(sa.sto_count, 1) > 1 THEN ${sqlContractEveryStoDischargedExpr('cps.contract_id', 'sa.sto_count')} END AS all_stos_discharged
        FROM ${CONTRACT_PERFORMANCE_SNAPSHOT_TABLE} cps
        LEFT JOIN contract_sto_agg_snapshot sa ON sa.contract_number = cps.contract_id
        LEFT JOIN vessel_sto_done vsd ON vsd.contract_id = cps.contract_id
        WHERE 1=1
        ${snapshotDateWhere}${snapshotPresenceWhere}
      )
      SELECT base.*, ${sqlLiveShipmentWithoutAtcFlagColumn('base')} AS live_shipment_without_atc
      FROM base
`;

  let queryText = `${performanceSnapshotFresh ? snapshotBaseSql : buildLatePerformanceRowSetSql({
    contractScopeWhere,
    contractsLatestSpdCte,
    contractsQtyMoveCte,
    contractsStoAggCte,
  })}      WHERE 1=1
      ${B2B_CHILD_EXCLUSION_SQL}
      ${PO_PLACEHOLDER_EXCLUSION_SQL}
    `;

  if (sqlStatusNorm && sqlStatusNorm !== 'All Status' && sqlStatusNorm.toLowerCase() !== 'all') {
    if (sqlStatusNorm === 'Open' || sqlStatusNorm === 'ACTIVE') {
      queryText += ` AND ${sqlContractImportStatusIsOpenExpr(
        'base.import_status',
        // Matches the JS-side fallback used to bucket rows into Open/Close below
        // (row.import_status || row.status) — keeps this SQL-level filter (used by the
        // non-combined 'open'/'close' parts) consistent with the View table's Open filter.
        'base.import_status IS NULL AND UPPER(base.status) IN (\'OPEN\', \'ACTIVE\')',
        sqlContractEffectivelyDoneExpr({
          outstandingKgExpr: 'base.outstanding_quantity',
          atcExpr: 'base.last_ata_vessel_complete_discharge',
          stoCountExpr: 'base.sto_count',
          everyStoDischargedExpr: 'base.all_stos_discharged',
          vesselStosFinishedExpr: 'base.vessel_stos_finished',
          // a contract delivered in two voyages is finished only once both have their ATC (PO 1001032275)
          liveShipmentWithoutAtcExpr: sqlContractLiveShipmentWithoutAtcExpr({ contractIdExpr: 'base.id' }),
        }),
      )}`;
    } else if (sqlStatusNorm === 'Close' || sqlStatusNorm === 'CLOSE') {
      queryText += ` AND ${sqlContractImportStatusIsClosedExpr(
        'base.import_status',
        'base.import_status IS NULL AND UPPER(base.status) IN (\'CLOSE\', \'COMPLETED\', \'CLOSED\')',
        sqlContractEffectivelyDoneExpr({
          outstandingKgExpr: 'base.outstanding_quantity',
          atcExpr: 'base.last_ata_vessel_complete_discharge',
          stoCountExpr: 'base.sto_count',
          everyStoDischargedExpr: 'base.all_stos_discharged',
          vesselStosFinishedExpr: 'base.vessel_stos_finished',
          // a contract delivered in two voyages is finished only once both have their ATC (PO 1001032275)
          liveShipmentWithoutAtcExpr: sqlContractLiveShipmentWithoutAtcExpr({ contractIdExpr: 'base.id' }),
        }),
      )}`;
    } else {
      queryText += ` AND (base.status = $${paramIndex} OR base.import_status = $${paramIndex})`;
      queryParams.push(sqlStatusNorm);
      paramIndex++;
    }
  }

  if (scope === 'filtered' && supplier) {
    queryText += ` AND (base.latest_spd_data->'raw'->>'Supplier' ILIKE $${paramIndex} OR base.latest_spd_data->>'Supplier' ILIKE $${paramIndex} OR $${paramIndex}::text IS NULL)`;
    queryParams.push(`%${supplier}%`);
    paramIndex++;
  }
  /*
   * Supplier and Group Supplier read the STORED snapshot columns, not latest_spd_data. The single
   * free-text `supplier` filter above still goes through the jsonb, which detoasts the whole blob
   * per row; `base.supplier` and `base.group_name` carry the same values - group_name was verified
   * row for row against the SAP `Vendor Group` field - at a fraction of the cost. 566 suppliers and
   * 354 groups, so an exact ANY() match is right rather than ILIKE.
   */
  if (supplierFilters.length > 0) {
    queryText += ` AND UPPER(TRIM(COALESCE(base.supplier, ''))) = ANY($${paramIndex}::text[])`;
    queryParams.push(supplierFilters.map((v) => v.trim().toUpperCase()));
    paramIndex++;
  }
  if (supplierGroupFilters.length > 0) {
    queryText += ` AND UPPER(TRIM(COALESCE(base.group_name, ''))) = ANY($${paramIndex}::text[])`;
    queryParams.push(supplierGroupFilters.map((v) => v.trim().toUpperCase()));
    paramIndex++;
  }
  /*
   * Planning Status reads shipments AND trucking, chosen by incoterm. Scoping it to shipments
   * alone would call 16,121 LAND contracts Unplanned while their trucks were running.
   */
  {
    const planningSql = sqlContractPlanningStatusFilter(
      planningStatusFilters as Parameters<typeof sqlContractPlanningStatusFilter>[0],
      {
        contractAlias: 'base',
        incotermExpr: 'base.incoterm',
        includeTrucking: true,
        // Finished contracts pass through untouched, so the Close card keeps its full value while
        // the Open card narrows. Same Close/Cancelled definition the cards themselves use.
        finishedExprSql: sqlContractFinishedExpr({ effectivelyDone: true, everyStoDischarged: true }),
      },
    );
    if (planningSql) queryText += ` AND ${planningSql}`;
  }

  if (scope === 'filtered' && buyer) {
    queryText += ` AND (base.latest_spd_data->'raw'->>'Buyer' ILIKE $${paramIndex} OR base.latest_spd_data->>'Buyer' ILIKE $${paramIndex} OR $${paramIndex}::text IS NULL)`;
    queryParams.push(`%${buyer}%`);
    paramIndex++;
  }
  if (scope === 'filtered' && companyCode) {
    queryText += ` AND (
        COALESCE(base.latest_spd_data->'contract'->>'company_code', base.latest_spd_data->'raw'->>'Company Code', base.latest_spd_data->'raw'->>'company code', base.latest_spd_data->>'Company Code', base.latest_spd_data->>'company code', '') = $${paramIndex}
      )`;
    queryParams.push(companyCode);
    paramIndex++;
  }

  if (transportMode && String(transportMode).toUpperCase() !== 'ALL') {
    queryText += ` AND UPPER(COALESCE(NULLIF(TRIM(base.transport_mode), ''), '')) LIKE $${paramIndex}`;
    queryParams.push(`${String(transportMode).toUpperCase()}%`);
    paramIndex++;
  }

  if (b2bFlag && b2bFlag.toUpperCase() !== 'ALL') {
    if (b2bFlag.toUpperCase() === 'B2B') {
      queryText += ` AND UPPER(COALESCE(base.latest_spd_data->'contract'->>'contract_type', base.latest_spd_data->>'B2B Flag', '')) = 'B2B'`;
    } else {
      queryText += ` AND UPPER(COALESCE(base.latest_spd_data->'contract'->>'contract_type', base.latest_spd_data->>'B2B Flag', '')) != 'B2B'`;
    }
  }

  const multiProductClause = appendContractPerfProductsMultiSql(
    productFilters.length > 1 ? productFilters : undefined,
    'base.product',
    paramIndex,
  );
  if (multiProductClause) {
    queryText += multiProductClause.clause;
    queryParams.push(...multiProductClause.params);
    paramIndex = multiProductClause.nextParamIndex;
  } else {
    const singleProduct =
      productFilter?.trim() || (productFilters.length === 1 ? productFilters[0] : undefined);
    const productClause = appendContractPerfProductSubstringSql(singleProduct, 'base.product', paramIndex);
    if (productClause) {
      queryText += productClause.clause;
      queryParams.push(productClause.param);
      paramIndex = productClause.nextParamIndex;
    }
  }

  if (sourceTypeFilters.length > 1) {
    queryText += appendContractPerfSourceTypesFilter(sourceTypeFilters, 'base.source_type');
  } else {
    const singleSource =
      sourceTypeFilter?.trim() || (sourceTypeFilters.length === 1 ? sourceTypeFilters[0] : undefined);
    queryText += appendContractPerfSourceTypeFilter(singleSource, 'base.source_type');
  }

  if (plants.length > 0) {
    const regionSiteFilter = appendRegionSiteFilter(plants, paramIndex, 'base.plant_site');
    queryText += regionSiteFilter.sql;
    queryParams.push(...regionSiteFilter.params);
    paramIndex = regionSiteFilter.nextIndex;
  }

  // Discharge Port: a predicate per contract over the row set, so the fast (snapshot) and live paths filter alike. Only runs when a port is picked.
  if (dischargePorts.length > 0) {
    const portFilter = buildContractGrainDischargePortFilter(dischargePorts, paramIndex, 'base.contract_id');
    if (portFilter.sql) {
      queryText += ` AND (${portFilter.sql})`;
      queryParams.push(...portFilter.params);
      paramIndex = portFilter.nextIndex;
    }
  }

  if (scope === 'filtered' && selectedIncoterms) {
    const incs = selectedIncoterms.split(',').map((s) => s.trim()).filter(Boolean);
    if (incs.length > 0) {
      const blankIncluded = incs.some((v) => v === 'Blank');
      const nonBlank = incs.filter((v) => v !== 'Blank');
      const parts: string[] = [];
      if (blankIncluded) parts.push(`(base.incoterm IS NULL OR TRIM(base.incoterm) = '')`);
      if (nonBlank.length > 0) {
        const ph = nonBlank.map(() => `$${paramIndex++}`).join(', ');
        parts.push(`base.incoterm IN (${ph})`);
        queryParams.push(...nonBlank);
      }
      queryText += ` AND (${parts.join(' OR ')})`;
    }
  }

  if (scope === 'filtered' && globalSearch.length >= 2) {
    queryText += ` AND (
        base.contract_id ILIKE $${paramIndex}
        OR COALESCE(base.product, '') ILIKE $${paramIndex}
        OR COALESCE(base.group_name, '') ILIKE $${paramIndex}
        OR COALESCE(base.plant_site, base.plant_code, '') ILIKE $${paramIndex}
      )`;
    queryParams.push(`%${globalSearch}%`);
    paramIndex++;
  }

  return { queryText, queryParams };
}

/** Concurrent identical requests (e.g. summary + tree fired together by the page)
 *  share a single query execution instead of each running the full SQL. */
const LOAD_IN_FLIGHT = new Map<string, Promise<any[]>>();

/**
 * Contract Performance excludes contracts with no Region/Site.
 *
 * `plant_site` is `COALESCE(MAX(sqlRegionSiteRawFromJsonAndB2b(...)), 'Blank')`, so a contract SAP
 * gives no discharge destination for arrives here as the literal string "Blank" and rendered as an
 * unlabelled drilldown card. On dev that bucket holds 59 contracts / 41,060 MT, and only 5 of the
 * 59 actually have a Discharge Destination in SAP - the rest genuinely have no destination
 * recorded, so this is filtered display rather than hidden data loss.
 *
 * Applied to the ROWS, not to the tree, and that is the point: aggregateLatePerformanceRows builds
 * the Section 1 summary and the Section 2 drilldown from this one list. Dropping the card alone
 * would have left Section 1 counting 41,060 MT the tree no longer showed, and the page displays
 * that discrepancy to the user. Excluded on both sides, the reconciliation stays intact - which is
 * what the user asked for when told the trade-off.
 */
function hasResolvedRegionSite(row: { plant_site?: unknown }): boolean {
  const site = String(row?.plant_site ?? '').trim();
  return site !== '' && site.toUpperCase() !== 'BLANK';
}

export async function loadLatePerformanceRows(filters: LatePerformanceFilters): Promise<any[]> {
  const cached = ROW_CACHE.get(filters.cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.rows;
  }
  if (cached) {
    ROW_CACHE.delete(filters.cacheKey);
  }

  const inFlight = LOAD_IN_FLIGHT.get(filters.cacheKey);
  if (inFlight) return inFlight;

  const promise = (async () => {
    try {
      const { queryText, queryParams } = await buildLatePerformanceQuery(filters);
      const result = await query(queryText, queryParams);
      const rows = (result.rows as any[]).filter(hasResolvedRegionSite);
      ROW_CACHE.set(filters.cacheKey, { rows, expiresAt: Date.now() + CACHE_TTL_MS });
      return rows;
    } finally {
      LOAD_IN_FLIGHT.delete(filters.cacheKey);
    }
  })();
  LOAD_IN_FLIGHT.set(filters.cacheKey, promise);
  return promise;
}

/** SAP / payments dates as a calendar Date (exported for the payment status; same parser the contract cycles use). */
const due = (v: unknown): Date | null => {
  if (v == null) return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v;
  if (typeof v === 'number' && Number.isFinite(v)) {
    const dt = new Date(v);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const s0 = String(v).trim();
  if (!s0) return null;
  const s = s0.replace(/\u200e|\u200f/g, '').trim();

  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const dt = new Date(`${s}T00:00:00`);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }

  const dmy = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/.exec(s);
  if (dmy) {
    const dd = Number(dmy[1]);
    const mm = Number(dmy[2]);
    const yyyy = Number(dmy[3]);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      const cal = new Date(yyyy, mm - 1, dd);
      if (cal.getFullYear() === yyyy && cal.getMonth() === mm - 1 && cal.getDate() === dd) return cal;
    }
    return null;
  }

  const mdy2 = /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/.exec(s);
  if (mdy2) {
    const mm = Number(mdy2[1]);
    const dd = Number(mdy2[2]);
    const yy = Number(mdy2[3]);
    const yyyy = yy >= 70 ? 1900 + yy : 2000 + yy;
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      const cal = new Date(yyyy, mm - 1, dd);
      if (cal.getFullYear() === yyyy && cal.getMonth() === mm - 1 && cal.getDate() === dd) return cal;
    }
    return null;
  }

  const dt = new Date(s);
  return Number.isNaN(dt.getTime()) ? null : dt;
};

/** Due date delivery end from contracts table, else latest SAP processed contract/raw fields. */
export function resolveEffectiveDeliveryEnd(row: {
  delivery_end_date?: unknown;
  latest_spd_data?: unknown;
}): Date | null {
  const fromDb = due(row.delivery_end_date);
  if (fromDb) return fromDb;

  const spd = row.latest_spd_data as
    | { contract?: { due_date_delivery_end?: unknown }; raw?: Record<string, unknown> }
    | null
    | undefined;
  if (!spd) return null;

  const fromContractJson = due(spd.contract?.due_date_delivery_end);
  if (fromContractJson) return fromContractJson;

  const raw = spd.raw;
  if (!raw) return null;
  return (
    due(raw['Due Date Delivery\r\n(End)']) ??
    due(raw['Due Date Delivery (End)']) ??
    due(raw['Due Date Delivery End']) ??
    null
  );
}

type AggNode = {
  key: string;
  count: number;
  totalDays: number;
  maxDays: number;
  totalQtyDelivery: number;
  children: Map<string, AggNode>;
};

const add = (m: Map<string, AggNode>, key: string) => {
  const k = key && key.trim() ? key.trim() : 'Blank';
  const ex = m.get(k);
  if (ex) return ex;
  const node: AggNode = { key: k, count: 0, totalDays: 0, maxDays: 0, totalQtyDelivery: 0, children: new Map() };
  m.set(k, node);
  return node;
};

/** Incoterm → Plant → Product → Group → Supplier (matches frontend flatten). */
function addContractRowToPerfTree(
  treeRoot: Map<string, AggNode>,
  row: any,
  tradeCycleDays: number,
  outstandingQty: number,
) {
  const inc = String(row.incoterm || '').trim() || 'Blank';
  const pl = String(row.plant_site || '').trim() || 'Blank';
  const prod = String(row.product || '').trim() || 'Blank';
  const gn = String(row.group_name || '').trim() || 'Blank';
  const sup = String(row.supplier || '').trim() || 'Blank';

  const n1 = add(treeRoot, inc);
  const n2 = add(n1.children, pl);
  const n3 = add(n2.children, prod);
  const n4 = add(n3.children, gn);
  const n5 = add(n4.children, sup);
  /*
   * Magnitude: the tree shows "how far from the anchor", not which side of it. Written as an
   * explicit abs because the previous branch-on-sign form read like it depended on the convention
   * when it did not - and that convention has since flipped.
   */
  const daysForAgg = Math.abs(tradeCycleDays);
  for (const n of [n1, n2, n3, n4, n5]) {
    n.count += 1;
    n.totalDays += daysForAgg;
    n.maxDays = Math.max(n.maxDays, daysForAgg);
    n.totalQtyDelivery += outstandingQty;
  }
}

const toSorted = (m: Map<string, AggNode>): any[] =>
  [...m.values()]
    .sort((a, b) => b.totalQtyDelivery - a.totalQtyDelivery || b.count - a.count || a.key.localeCompare(b.key))
    .map((n) => ({
      key: n.key,
      count: n.count,
      totalDays: n.totalDays,
      maxDays: n.maxDays,
      totalQtyDelivery: n.totalQtyDelivery,
      children: toSorted(n.children),
    }));

function resolveOpenStandardEta(row: any, transport: string): unknown {
  if (transport.startsWith('LAND')) return row.open_standard_eta_trucking;
  if (transport.startsWith('SEA')) return row.open_standard_eta_vessel_loading;
  return null;
}

function sapPayoffRawString(row: any): string | null {
  const fromList = row.payoff_date_raw;
  if (fromList != null && String(fromList).trim() !== '') return String(fromList).trim();

  const spd = row.latest_spd_data as
    | { payment?: { payoff_date?: unknown }; raw?: Record<string, unknown> }
    | null
    | undefined;
  if (!spd) return null;
  const fromPayment = spd.payment?.payoff_date != null ? String(spd.payment.payoff_date).trim() : '';
  if (fromPayment) return fromPayment;
  const fromRaw = spd.raw?.['Payoff Date'] != null ? String(spd.raw['Payoff Date']).trim() : '';
  return fromRaw || null;
}

function sapDpRawString(row: any): string | null {
  const fromList = row.dp_date_raw;
  if (fromList != null && String(fromList).trim() !== '') return String(fromList).trim();

  const spd = row.latest_spd_data as
    | { payment?: { dp_date?: unknown }; raw?: Record<string, unknown> }
    | null
    | undefined;
  if (!spd) return null;
  const fromPayment = spd.payment?.dp_date != null ? String(spd.payment.dp_date).trim() : '';
  if (fromPayment) return fromPayment;
  const fromRaw = spd.raw?.['DP Date'] != null ? String(spd.raw['DP Date']).trim() : '';
  return fromRaw || null;
}

/** Payoff Date from SAP/SPD only — never payments-table fallback. */
export function resolveSapPayoffCalendarDate(row: any): Date | null {
  const raw = sapPayoffRawString(row);
  if (!raw) return null;
  return due(raw);
}

/** DP Date from SAP/SPD only — never payments-table fallback. */
export function resolveSapDpCalendarDate(row: any): Date | null {
  const raw = sapDpRawString(row);
  if (!raw) return null;
  return due(raw);
}

/**
 * Signed outstanding kg for LAND completion gating (qty_move / list field preferred).
 * Falls back to contract qty − incoterm fulfilled (receive/delivery from qty_move).
 */
export function resolveLandOutstandingKgForCycleCompletion(row: any): number | null {
  if (row?.outstanding_quantity != null && row.outstanding_quantity !== '') {
    const n = Number(row.outstanding_quantity);
    if (Number.isFinite(n)) return n;
  }
  const ordered = Number(row?.quantity_ordered);
  if (!Number.isFinite(ordered)) return null;
  const subtracted = resolveContractActualQtySubtractedTs(
    row?.incoterm,
    row?.quantity_receive,
    row?.quantity_delivery ?? row?.quantity_delivery_sap,
  );
  if (!Number.isFinite(subtracted)) return null;
  return ordered - subtracted;
}

/**
 * Open Contract Performance qty (Section 1 Open card + Section 2 drilldown).
 * Same signed qty_move OS as Contract Performance / Contracts View table
 * (over-delivery is negative and reduces Open totals, matching the table column).
 */
export function resolveOpenPerfOutstandingQtyKg(row: any): number {
  const signed = resolveLandOutstandingKgForCycleCompletion(row);
  if (signed == null || !Number.isFinite(signed)) return 0;
  return signed;
}

/** SAP Open contract that still sits on Shipments or Trucking active OS strips. */
export function isContractInLogisticsOpenOs(row: any): boolean {
  const v = row?.in_logistics_open_os;
  return v === true || v === 't' || v === 'true' || v === 1 || v === '1';
}

/**
 * Shared completion date for Log / Trade / Cash / DP (Open and Close).
 * LAND:
 *   - OS ≤ 499 kg (≈ 0 MT / over-delivery): Last Receive → WB Actuals → Last Planning → ETA
 *   - OS still open: skip Last Receive & WB → Last Planning Delivery Date → ETA trucking
 * SEA: ATC at Discharge Port → ETA at LP → null (Open Trade Cycle uses today fallback separately).
 */
/**
 * The completion date every cycle measures against: actual first, else the estimate, else nothing.
 *
 * One chain for Trade, Log, DP and Cash. Until 2026-09-17 only Trade had the estimate step, so the
 * other three read "-" on any contract whose vessel had not finished discharging - 578 of 767 SEA
 * contracts on the dev copy - while Trade showed a number for the same row.
 *
 *   SEA    actual = ATC (vessel completed discharge)   estimate = ETC
 *   LAND   actual = last WB date                       estimate = last daily-planning date
 *
 * When only the estimate exists and it has already passed, the cycle measures against TODAY rather
 * than a date the shipment demonstrably missed - otherwise a contract that is running late would
 * stop getting later, freezing at a stale estimate.
 *
 * ETA at the loading port used to be the final fallback and is deliberately gone: it records the
 * vessel ARRIVING to start loading, the beginning of the voyage, not its completion, so it made 50
 * contracts look finished weeks before anything had been delivered. No estimate now means "-".
 */
export function resolveCycleCompletionDate(
  row: any,
  transport: string,
  todayMid?: Date,
): Date | null {
  const t = String(transport || '').trim().toUpperCase();
  const clampToToday = (value: unknown): Date | null => {
    const key = toCalendarDateKey(value);
    if (!key) return null;
    const now = todayMid ?? new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    return due(key < todayKey ? todayKey : key);
  };

  if (t.startsWith('LAND')) {
    /*
     * The actual, with no outstanding-quantity gate.
     *
     * Until 2026-09-17 the WB and completion dates only counted once outstanding was within the
     * zero band, so a contract that had received part of its quantity read "-" in all four cycles
     * while the STO table beside it displayed that very date as its ATC - 1,549 of 6,386 LAND
     * contracts on the dev copy. SEA has never gated its ATC on outstanding quantity, and the same
     * question should not be answered differently by transport mode.
     *
     * Order matches what the STO list shows: SAP Trucking Last Receive once the operation is
     * Completed, otherwise the last Weighbridge date.
     */
    if (hasCalendarDate(row.last_trucking_completion_date)) {
      return due(row.last_trucking_completion_date);
    }
    if (hasCalendarDate(row.last_trucking_wb_actuals_date)) {
      return due(row.last_trucking_wb_actuals_date);
    }
    /*
     * LAND's estimate is the last daily-planning date, and it is clamped to today the same way
     * SEA's ETC is - a plan that has already passed is not evidence the work finished.
     *
     * ETA trucking used to follow it and is gone for the same reason ETA at the loading port is:
     * it is not an estimate of completion.
     */
    return clampToToday(row.last_trucking_daily_deliverable_date);
  }

  if (t.startsWith('SEA')) {
    if (hasCalendarDate(row.last_ata_vessel_complete_discharge)) {
      return due(row.last_ata_vessel_complete_discharge);
    }
    return clampToToday(row.last_eta_vessel_complete_discharge);
  }

  return null;
}

/** Tolerance used by LAND completion gating (exported for SQL helpers / tests). */
export { TRUCKING_OUTSTANDING_QTY_TOLERANCE_KG };

/** @deprecated Use resolveCycleCompletionDate — alias kept for callers/tests. */
export function resolveOpenEffectiveCompletionEnd(
  row: any,
  transport: string,
  _todayMid: Date = new Date(),
): Date | null {
  return resolveCycleCompletionDate(row, transport);
}

/** @deprecated Use resolveCycleCompletionDate — kept for tests/imports. */
export function resolveOpenCycleCompletionEnd(
  row: any,
  transport: string,
  _todayMid: Date = new Date(),
): Date | string | null {
  return resolveCycleCompletionDate(row, transport);
}

/*
 * There is deliberately no no-milestone fallback here.
 *
 * LAND's Trade Cycle used to fall back to `due end - today` when a contract had no WB and no daily
 * planning, and on 2026-09-17 that fallback was briefly extended to Log, DP and Cash so the four
 * columns would stop contradicting each other. Both were wrong: the specified rule is ATC, else
 * ETC, else "-", and measuring against today on a contract where nothing has been planned reports
 * "28 days ahead" for work that has not started - it reads as on track precisely when it is not.
 *
 * The columns agree again by all showing "-" together, which is the honest answer.
 */

/** Open Log Cycle: Cargo Readiness − Completion (Last Receive → WB → ETA / ATC → ETA at LP). */
export function computeOpenLogCycleDays(
  row: any,
  transport: string,
  _todayMid: Date,
  cargoReady: unknown,
): number | null {
  const ready = due(cargoReady);
  if (!ready) return null;
  const end = resolveCycleCompletionDate(row, transport, _todayMid);
  if (!end) return null;
  return diffCalendarDays(end, ready);
}

/** Open Cash Cycle: requires SAP Payoff Date; completion via resolveCycleCompletionDate. */
export function computeOpenCashCycleDays(
  row: any,
  transport: string,
  _todayMid: Date,
  payoffDate?: unknown,
): number | null {
  const payoff = hasCalendarDate(payoffDate) ? due(payoffDate) : resolveSapPayoffCalendarDate(row);
  if (!payoff) return null;
  const end = resolveCycleCompletionDate(row, transport, _todayMid);
  if (!end) return null;
  return diffCalendarDays(end, payoff);
}

/** Open DP Cycle: requires SAP DP Date; completion via resolveCycleCompletionDate. */
export function computeOpenDpCycleDays(
  row: any,
  transport: string,
  _todayMid: Date,
  dpDate?: unknown,
): number | null {
  const dp = hasCalendarDate(dpDate) ? due(dpDate) : resolveSapDpCalendarDate(row);
  if (!dp) return null;
  const end = resolveCycleCompletionDate(row, transport, _todayMid);
  if (!end) return null;
  return diffCalendarDays(end, dp);
}

/** Closed Log / Cash / DP / Trade — same completion chain as Open. */
export function computeClosedLogCycleDays(
  row: any,
  transport: string,
  cargoReady: unknown,
): number | null {
  const ready = due(cargoReady);
  if (!ready) return null;
  const end = resolveCycleCompletionDate(row, transport);
  if (!end) return null;
  return diffCalendarDays(end, ready);
}

export function computeClosedCashCycleDays(
  row: any,
  transport: string,
  payoffDate: unknown,
): number | null {
  if (!hasCalendarDate(payoffDate)) return null;
  const end = resolveCycleCompletionDate(row, transport);
  if (!end) return null;
  return diffCalendarDays(end, payoffDate);
}

export function computeClosedDpCycleDays(
  row: any,
  transport: string,
  dpDate: unknown,
): number | null {
  if (!hasCalendarDate(dpDate)) return null;
  const end = resolveCycleCompletionDate(row, transport);
  if (!end) return null;
  return diffCalendarDays(end, dpDate);
}

export function computeClosedTradeCycleDays(
  row: any,
  transport: string,
  deliveryEnd: unknown,
  todayMid: Date = new Date(),
): number | null {
  if (!hasCalendarDate(deliveryEnd)) return null;
  const end = resolveCycleCompletionDate(row, transport, todayMid);
  if (!end) return null;
  return diffCalendarDays(end, deliveryEnd);
}

/** Mirrors aggregateLatePerformanceRows contractPerfOnTime (Section 2 tree vs Section 3 filter). */
export function isContractPerfOnTimeTradeCycle(row: any, tradeCycle: number): boolean {
  const statusText = resolveContractEffectiveStatusText(row);
  const transport = String(row.transport_mode || '').trim().toUpperCase();
  const isOpen = statusText === 'OPEN' || statusText === 'ACTIVE';
  if (!isOpen) return isLegacyTradeCycleOnTime(tradeCycle);
  // SEA Open without ETA has null Trade Cycle (no Condition B). LAND may still use Condition B.
  if (transport.startsWith('SEA') && !hasCalendarDate(resolveOpenStandardEta(row, transport))) {
    return isLegacyTradeCycleOnTime(tradeCycle);
  }
  const openUsesConditionB = !hasCalendarDate(resolveOpenStandardEta(row, transport));
  return openUsesConditionB ? isOpenConditionBOnTime(tradeCycle) : isLegacyTradeCycleOnTime(tradeCycle);
}

/**
 * SEA Trade Cycle completion date: ATC → ETC → ETA at LP.
 * When no actual exists: if the estimate is before today → today; no estimate → null (UI "-").
 * Uses local calendar for "today" so callers' local midnight Date matches ISO date strings.
 *
 * ETC sits between them because it estimates the SAME event ATC records - the vessel finishing
 * discharge. ETA at Loading Port is the vessel ARRIVING to start loading, i.e. the beginning of
 * the voyage, so using it as the stand-in for a completion date both left contracts blank that
 * had an ETC (81 on dev) and gave the 23 that had an ETA at LP a date weeks too early.
 *
 * Reported against PO 1001031296 and 1001031455: ETC present, ATC still null, Trade Cycle "-".
 *
 * Neither estimate comes from SAP - checked across every row, the export carries no ETA column of
 * any kind, so both are entered in KLIP. The reason to prefer ETC is therefore not availability
 * but meaning; that it is also filled ~4x more often is a bonus, not the argument.
 */
export function resolveSeaTradeCycleCompletionDate(row: any, todayMid: Date): Date | null {
  if (hasCalendarDate(row.last_ata_vessel_complete_discharge)) {
    return due(row.last_ata_vessel_complete_discharge);
  }
  const etaKey =
    toCalendarDateKey(row.last_eta_vessel_complete_discharge) ??
    toCalendarDateKey(row.open_standard_eta_vessel_loading);
  if (!etaKey) return null;
  const todayKey = `${todayMid.getFullYear()}-${String(todayMid.getMonth() + 1).padStart(2, '0')}-${String(todayMid.getDate()).padStart(2, '0')}`;
  if (etaKey < todayKey) {
    return due(todayKey);
  }
  return due(etaKey);
}

/**
 * Open Trade Cycle: Due Date Delivery End vs completion date.
 * SEA: ATA → else ETA (or today when ETA &lt; today). LAND: Last Receive → WB → planning.
 * Neither → today (Condition B).
 *
 * TODAY IS THE LAST FALLBACK, and only here. A contract that is still running and has no estimate
 * at all is not unmeasurable - it is measurable against now, and every day it stays open it is one
 * day further from its due date. Returning "-" instead dropped it out of Late AND On Time, so the
 * two filters together did not cover the page: 730 running contracts on a copy of production, of
 * which 85 are the MIX transport that resolveCycleCompletionDate does not recognise at all.
 *
 * Deliberately NOT applied to CLOSE/CLOSED/COMPLETED, which never reach this function. Giving a
 * finished contract today's date would claim it completed today, and the figure would grow one day
 * more negative every day - 2,352 contracts, and last month's report would not reproduce.
 *
 * The sign matches tradeCycleSqlExpr's own fallback branch (`deliveryEnd - CURRENT_DATE`), which
 * drives the Late / On Time filter. The two must agree or a row is filtered by one rule and
 * displayed by another.
 */
function computeOpenTradeCycleDays(
  row: any,
  transport: string,
  todayMid: Date,
  deliveryEnd: Date,
): number | null {
  const end = resolveCycleCompletionDate(row, transport, todayMid);
  if (!end) return diffCalendarDays(todayMid, deliveryEnd);
  return diffCalendarDays(end, deliveryEnd);
}

/** SQL fragment — mirrors resolveEffectiveDeliveryEnd (DB or latest SAP fields). */
export function sqlEffectiveDeliveryEndPresent(): string {
  return `(
    delivery_end_date IS NOT NULL
    OR NULLIF(TRIM(COALESCE(latest_spd_data->'contract'->>'due_date_delivery_end', '')), '') <> ''
    OR NULLIF(TRIM(COALESCE(latest_spd_data->'raw'->>'Due Date Delivery (End)', '')), '') <> ''
    OR NULLIF(TRIM(COALESCE(latest_spd_data->'raw'->>'Due Date Delivery\r\n(End)', '')), '') <> ''
    OR NULLIF(TRIM(COALESCE(latest_spd_data->'raw'->>'Due Date Delivery End', '')), '') <> ''
  )`;
}

/** ISO SAP/DB due-end date for SQL trade-cycle (mirrors resolveEffectiveDeliveryEnd for YYYY-MM-DD paths). */
export function sqlEffectiveDeliveryEndDateExpr(): string {
  return `COALESCE(
    delivery_end_date::date,
    CASE
      WHEN NULLIF(TRIM(COALESCE(latest_spd_data->'contract'->>'due_date_delivery_end', '')), '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
        THEN NULLIF(TRIM(latest_spd_data->'contract'->>'due_date_delivery_end'), '')::date
      ELSE NULL
    END
  )`;
}

/** Trade cycle for performance tree / Section 3 schedulable checks (mirrors aggregateLatePerformanceRows). */
export function computePerfTradeCycleDaysForRow(row: any, todayMid: Date = new Date()): number | null {
  const statusText = resolveContractEffectiveStatusText(row);
  const transport = String(row.transport_mode || '').trim().toUpperCase();
  const deliveryEnd = resolveEffectiveDeliveryEnd(row);
  if (!deliveryEnd) return null;

  if (statusText === 'CLOSE' || statusText === 'CLOSED' || statusText === 'COMPLETED') {
    return computeClosedTradeCycleDays(row, transport, deliveryEnd, todayMid);
  }
  if (statusText === 'OPEN' || statusText === 'ACTIVE') {
    return computeOpenTradeCycleDays(row, transport, todayMid, deliveryEnd);
  }
  return null;
}

/**
 * True when a contract is counted in the late/on-time performance drilldown tree
 * (not the unscheduled bucket). Used by GET /contracts?excludeUnscheduled=true.
 */
export function isContractIncludedInPerfDrilldownTree(
  row: any,
  options: { lateOnTimeFilter?: string } = {},
): boolean {
  if (!resolveEffectiveDeliveryEnd(row)) return false;

  const statusText = resolveContractEffectiveStatusText(row);
  if (!statusText) return false;

  const isClosed =
    statusText === 'CLOSE' || statusText === 'CLOSED' || statusText === 'COMPLETED';
  const isOpen = statusText === 'OPEN' || statusText === 'ACTIVE';
  if (!isClosed && !isOpen) return false;

  const todayMid = new Date();
  todayMid.setHours(0, 0, 0, 0);

  const tradeCycle = computePerfTradeCycleDaysForRow(row, todayMid);
  // No completion milestone and not Open schedulable → unscheduled (Close without completion).
  if (tradeCycle == null || Number.isNaN(tradeCycle)) return false;

  const filter = String(options.lateOnTimeFilter || 'ALL').toUpperCase();
  if (filter === 'LATE' || filter === 'ON_TIME') {
    const onTime = isContractPerfOnTimeTradeCycle(row, tradeCycle);
    return filter === 'ON_TIME' ? onTime : !onTime;
  }
  return true;
}

/**
 * Section 3 list filter after GET /contracts has computed trade_cycle_days / contract_perf_on_time.
 * Uses those fields so perf helper columns can be stripped from the response payload.
 */
export function isContractIncludedInPerfDrilldownTreeWithComputed(
  row: any,
  options: { lateOnTimeFilter?: string } = {},
): boolean {
  if (!resolveEffectiveDeliveryEnd(row)) return false;

  const statusText = resolveContractEffectiveStatusText(row);
  if (!statusText) return false;

  const isClosed =
    statusText === 'CLOSE' || statusText === 'CLOSED' || statusText === 'COMPLETED';
  const isOpen = statusText === 'OPEN' || statusText === 'ACTIVE';
  if (!isClosed && !isOpen) return false;

  const filter = String(options.lateOnTimeFilter || 'ALL').toUpperCase();
  const tradeCycleRaw = row.trade_cycle_days;
  let tradeCycle: number | null =
    tradeCycleRaw != null && !Number.isNaN(Number(tradeCycleRaw)) ? Number(tradeCycleRaw) : null;

  // No completion → unscheduled (matches aggregateLatePerformanceRows). Do not coerce Open to -1.
  if (tradeCycle == null) return false;

  if (filter === 'LATE' || filter === 'ON_TIME') {
    if (typeof row.contract_perf_on_time === 'boolean') {
      return filter === 'ON_TIME' ? row.contract_perf_on_time : !row.contract_perf_on_time;
    }
    if (Number.isNaN(tradeCycle)) return false;
    const onTime = isContractPerfOnTimeTradeCycle(row, tradeCycle);
    return filter === 'ON_TIME' ? onTime : !onTime;
  }

  return true;
}

export function aggregateLatePerformanceRows(
  rows: any[],
  filters: LatePerformanceFilters,
  part: LatePerformancePart
) {
  const includeSummary = part === 'summary' || part === 'all';
  const includeTree = part === 'tree' || part === 'all';
  const includeRowInTree = (row: any) => {
    if (!includeTree || !rowMatchesContractPerfStatusFilter(row, filters.statusNorm)) return false;
    return true;
  };
  const todayMid = new Date();
  todayMid.setHours(0, 0, 0, 0);

  const root = new Map<string, AggNode>();
  const onTrackRoot = new Map<string, AggNode>();
  const unscheduledRoot = new Map<string, AggNode>();
  const debugNoScheduleRows: Array<{
    contract_id: string;
    product: string;
    outstanding_qty: number;
    transport_mode: string;
  }> = [];

  let lateCount = 0;
  let lateTotalDays = 0;
  let lateMaxDays = 0;
  let lateTotalQtyDelivery = 0;
  let lateTotalLogCycle = 0;
  let lateLogCycleCount = 0;
  let lateTotalCashCycle = 0;
  let lateCashCycleCount = 0;
  let lateOpenOutstandingQty = 0;
  let lateCloseOutstandingQty = 0;

  let onTrackCount = 0;
  let onTrackTotalDaysAhead = 0;
  let onTrackMaxDaysAhead = 0;
  let onTrackTotalQtyDelivery = 0;
  let onTrackTotalLogCycle = 0;
  let onTrackLogCycleCount = 0;
  let onTrackTotalCashCycle = 0;
  let onTrackCashCycleCount = 0;
  let onTrackOpenOutstandingQty = 0;
  let onTrackCloseOutstandingQty = 0;

  let openStatusOutstandingQty = 0;
  let closeStatusContractQty = 0;
  let openStatusTradeCount = 0;
  let openStatusOnTimeCount = 0;
  let openStatusLateCount = 0;
  let openStatusTradeMagnitudeSum = 0;
  let openStatusTradeSignedSum = 0;
  let openStatusLogCycleTotal = 0;
  let openStatusLogCycleCount = 0;
  let openStatusCashCycleTotal = 0;
  let openStatusCashCycleCount = 0;
  let openStatusDpCycleTotal = 0;
  let openStatusDpCycleCount = 0;
  let closeStatusTradeCount = 0;
  let closeStatusOnTimeCount = 0;
  let closeStatusLateCount = 0;
  let closeStatusTradeMagnitudeSum = 0;
  let closeStatusTradeSignedSum = 0;
  let closeStatusLogCycleTotal = 0;
  let closeStatusLogCycleCount = 0;
  let closeStatusCashCycleTotal = 0;
  let closeStatusCashCycleCount = 0;
  let closeStatusDpCycleTotal = 0;
  let closeStatusDpCycleCount = 0;

  type DistBucket = { count: number; qty: number };
  const dist: Record<string, DistBucket> = {
    noData: { count: 0, qty: 0 },
    onTime: { count: 0, qty: 0 },
    d1_7: { count: 0, qty: 0 },
    d8_14: { count: 0, qty: 0 },
    d15_30: { count: 0, qty: 0 },
    d31_60: { count: 0, qty: 0 },
    d61plus: { count: 0, qty: 0 },
  };

  const debugCounts = {
    totalRows: 0,
    missingDeliveryEnd: 0,
    missingStatus: 0,
    unknownStatus: 0,
    missingCompletionDate: 0,
    tradeCycleNull: 0,
    tradeCycleNonPositive: 0,
    includedLate: 0,
    branchClosedLand: 0,
    branchClosedSea: 0,
    branchOpenLand: 0,
    branchOpenSea: 0,
    haveLastTruckCompletion: 0,
    haveLastTruckDeliverable: 0,
    haveLastAtaDischarge: 0,
    haveLastEtaDischarge: 0,
    blankPlantSite: 0,
    nonBlankPlantSite: 0,
  };
  const debugSamples: Record<string, string[]> = {
    missingDeliveryEnd: [],
    missingStatus: [],
    unknownStatus: [],
    missingCompletionDate: [],
    tradeCycleNull: [],
    tradeCycleNonPositive: [],
    includedLate: [],
  };
  const pushSample = (k: keyof typeof debugSamples, contractId: string) => {
    const arr = debugSamples[k];
    if (arr.length < 8) arr.push(contractId);
  };

  for (const row of rows) {
    if (includeSummary) {
      debugCounts.totalRows += 1;
      const plantSiteText = String(row.plant_site || '').trim();
      if (plantSiteText) debugCounts.nonBlankPlantSite += 1;
      else debugCounts.blankPlantSite += 1;
    }

    const statusText = resolveContractEffectiveStatusText(row);
    const transport = String(row.transport_mode || '').trim().toUpperCase();
    const deliveryEnd = resolveEffectiveDeliveryEnd(row);

    // No due date delivery end — qty counts in Section 1 + unscheduled tree; not On Time/Late.
    if (!deliveryEnd) {
      if (includeSummary) {
        debugCounts.missingDeliveryEnd += 1;
        pushSample('missingDeliveryEnd', String(row.contract_id || ''));
      }
      if (!statusText) {
        if (includeSummary) {
          debugCounts.missingStatus += 1;
          pushSample('missingStatus', String(row.contract_id || ''));
        }
        continue;
      }
      const isClosedNoDue =
        statusText === 'CLOSE' || statusText === 'CLOSED' || statusText === 'COMPLETED';
      const isOpenNoDue = statusText === 'OPEN' || statusText === 'ACTIVE';
      if (!isClosedNoDue && !isOpenNoDue) {
        if (includeSummary) {
          debugCounts.unknownStatus += 1;
          pushSample('unknownStatus', `${String(row.contract_id || '')}:${statusText}`);
        }
        continue;
      }
      const _qtyOrderedNoDue = Number(row.quantity_ordered || 0);
      const _outstandingQtyNoDue =
        isOpenNoDue ? resolveOpenPerfOutstandingQtyKg(row) : 0;
      const _qtyForPerfNoDue = isClosedNoDue ? _qtyOrderedNoDue : _outstandingQtyNoDue;
      if (includeSummary) {
        if (isOpenNoDue) openStatusOutstandingQty += _outstandingQtyNoDue;
        else if (isClosedNoDue) closeStatusContractQty += _qtyOrderedNoDue;
      }
      if (includeRowInTree(row)) {
        addContractRowToPerfTree(unscheduledRoot, row, 0, _qtyForPerfNoDue);
      }
      if (filters.debug && debugNoScheduleRows.length < 500) {
        debugNoScheduleRows.push({
          contract_id: String(row.contract_id || ''),
          product: String(row.product || '').trim() || 'Blank',
          outstanding_qty: _qtyForPerfNoDue,
          transport_mode: transport,
        });
      }
      continue;
    }

    if (!statusText) {
      if (includeSummary) {
        debugCounts.missingStatus += 1;
        pushSample('missingStatus', String(row.contract_id || ''));
      }
      continue;
    }

    const isClosed = statusText === 'CLOSE' || statusText === 'CLOSED' || statusText === 'COMPLETED';
    const isOpen = statusText === 'OPEN' || statusText === 'ACTIVE';
    if (!isClosed && !isOpen) {
      if (includeSummary) {
        debugCounts.unknownStatus += 1;
        pushSample('unknownStatus', `${String(row.contract_id || '')}:${statusText}`);
      }
      continue;
    }

    let tradeCycle: number | null = null;
    if (isClosed) {
      if (includeSummary) {
        if (transport.startsWith('LAND')) {
          debugCounts.branchClosedLand += 1;
        } else {
          debugCounts.branchClosedSea += 1;
        }
        const completion = resolveCycleCompletionDate(row, transport);
        if (completion) {
          if (transport.startsWith('LAND')) debugCounts.haveLastTruckCompletion += 1;
          else debugCounts.haveLastAtaDischarge += 1;
        } else {
          debugCounts.missingCompletionDate += 1;
          pushSample('missingCompletionDate', String(row.contract_id || ''));
        }
      }
      tradeCycle = computeClosedTradeCycleDays(row, transport, deliveryEnd);
    } else if (isOpen) {
      if (includeSummary) {
        if (transport.startsWith('LAND')) {
          debugCounts.branchOpenLand += 1;
          if (resolveCycleCompletionDate(row, transport)) {
            debugCounts.haveLastTruckDeliverable += 1;
          } else {
            debugCounts.missingCompletionDate += 1;
            pushSample('missingCompletionDate', String(row.contract_id || ''));
          }
        } else {
          debugCounts.branchOpenSea += 1;
          if (resolveCycleCompletionDate(row, transport)) {
            debugCounts.haveLastEtaDischarge += 1;
          } else {
            debugCounts.missingCompletionDate += 1;
            pushSample('missingCompletionDate', String(row.contract_id || ''));
          }
        }
      }
      tradeCycle = computeOpenTradeCycleDays(row, transport, todayMid, deliveryEnd);
    }

    const openUsesConditionB =
      isOpen && !hasCalendarDate(resolveOpenStandardEta(row, transport));

    const _qtyOrdered = Number(row.quantity_ordered || 0);
    const _outstandingQty =
      isOpen ? resolveOpenPerfOutstandingQtyKg(row) : 0;
    /** Open Section 1/2: logistics-strip OS (qty_move, floor 0). Close: total contract qty. */
    const _qtyForPerf = isClosed ? _qtyOrdered : _outstandingQty;

    // Section 1 status cards — includes schedulable + unscheduled (no due end / no completion).
    if (includeSummary) {
      if (isOpen) openStatusOutstandingQty += _outstandingQty;
      else if (isClosed) closeStatusContractQty += _qtyOrdered;
    }

    const cargoReady = row.cargo_readiness_date;
    let logCycle: number | null = null;
    if (cargoReady) {
      if (isClosed) {
        logCycle = computeClosedLogCycleDays(row, transport, cargoReady);
      } else if (isOpen) {
        logCycle = computeOpenLogCycleDays(row, transport, todayMid, cargoReady);
      }
    }

    const payoffDate = resolveSapPayoffCalendarDate(row);
    let cashCycle: number | null = null;
    if (payoffDate) {
      if (isClosed) {
        cashCycle = computeClosedCashCycleDays(row, transport, payoffDate);
      } else if (isOpen) {
        cashCycle = computeOpenCashCycleDays(row, transport, todayMid, payoffDate);
      }
    }

    const dpDate = resolveSapDpCalendarDate(row);
    let dpCycle: number | null = null;
    if (dpDate) {
      if (isClosed) {
        dpCycle = computeClosedDpCycleDays(row, transport, dpDate);
      } else if (isOpen) {
        dpCycle = computeOpenDpCycleDays(row, transport, todayMid, dpDate);
      }
    }

    if (tradeCycle == null) {
      if (includeSummary) {
        debugCounts.tradeCycleNull += 1;
        pushSample('tradeCycleNull', String(row.contract_id || ''));
        dist.noData.count += 1;
        dist.noData.qty += _qtyForPerf;
      }
      if (includeRowInTree(row)) {
        addContractRowToPerfTree(unscheduledRoot, row, 0, _qtyForPerf);
      }
      if (filters.debug && debugNoScheduleRows.length < 500) {
        debugNoScheduleRows.push({
          contract_id: String(row.contract_id || ''),
          product: String(row.product || '').trim() || 'Blank',
          outstanding_qty: _qtyForPerf,
          transport_mode: transport,
        });
      }
      continue;
    }

    const contractPerfOnTime = openUsesConditionB
      ? isOpenConditionBOnTime(tradeCycle)
      : isLegacyTradeCycleOnTime(tradeCycle);

    if (includeSummary) {
      // Magnitude, written plainly - the branch-on-sign form read as convention-dependent.
      const tradeMagnitude = Math.abs(tradeCycle);
      if (isOpen) {
        openStatusTradeCount += 1;
        if (contractPerfOnTime) openStatusOnTimeCount += 1;
        else openStatusLateCount += 1;
        openStatusTradeMagnitudeSum += tradeMagnitude;
        openStatusTradeSignedSum += tradeCycle;
        if (logCycle != null) {
          openStatusLogCycleTotal += logCycle;
          openStatusLogCycleCount += 1;
        }
        if (cashCycle != null) {
          openStatusCashCycleTotal += cashCycle;
          openStatusCashCycleCount += 1;
        }
        if (dpCycle != null) {
          openStatusDpCycleTotal += dpCycle;
          openStatusDpCycleCount += 1;
        }
      } else if (isClosed) {
        closeStatusTradeCount += 1;
        if (isLegacyTradeCycleOnTime(tradeCycle)) closeStatusOnTimeCount += 1;
        else closeStatusLateCount += 1;
        closeStatusTradeMagnitudeSum += tradeMagnitude;
        closeStatusTradeSignedSum += tradeCycle;
        if (logCycle != null) {
          closeStatusLogCycleTotal += logCycle;
          closeStatusLogCycleCount += 1;
        }
        if (cashCycle != null) {
          closeStatusCashCycleTotal += cashCycle;
          closeStatusCashCycleCount += 1;
        }
        if (dpCycle != null) {
          closeStatusDpCycleTotal += dpCycle;
          closeStatusDpCycleCount += 1;
        }
      }
    }

    if (contractPerfOnTime) {
      if (includeSummary) {
        debugCounts.tradeCycleNonPositive += 1;
        pushSample('tradeCycleNonPositive', `${String(row.contract_id || '')}:${tradeCycle}`);
        dist.onTime.count += 1;
        dist.onTime.qty += _qtyForPerf;

        /*
         * Magnitude, not the signed cycle. Since 789c816 every cycle is `anchor - completion`, so
         * an On Time contract is POSITIVE and a Late one negative; reading `-tradeCycle` here made
         * "Avg Ahead" negative and "Max" zero.
         */
        const daysAhead = openUsesConditionB ? Math.max(0, tradeCycle) : tradeCycle;
        onTrackCount += 1;
        onTrackTotalDaysAhead += daysAhead;
        onTrackMaxDaysAhead = Math.max(onTrackMaxDaysAhead, daysAhead);
        onTrackTotalQtyDelivery += _qtyForPerf;
        if (logCycle != null) {
          onTrackTotalLogCycle += logCycle;
          onTrackLogCycleCount++;
        }
        if (cashCycle != null) {
          onTrackTotalCashCycle += cashCycle;
          onTrackCashCycleCount++;
        }
        if (isOpen) onTrackOpenOutstandingQty += _outstandingQty;
        else onTrackCloseOutstandingQty += _qtyOrdered;
      }

      if (includeRowInTree(row)) {
        addContractRowToPerfTree(onTrackRoot, row, tradeCycle, _qtyForPerf);
      }
      continue;
    }

    /*
     * How late, as a positive number of days. A Late contract's cycle is negative under the
     * `anchor - completion` convention, so every bucket test and every total below has to read the
     * magnitude: comparing the signed value put ALL late contracts in the 1-7 day bucket and left
     * Avg Late negative with Max stuck at 0.
     */
    const lateDays = -tradeCycle;

    if (includeSummary) {
      if (lateDays <= 7) {
        dist.d1_7.count += 1;
        dist.d1_7.qty += _qtyForPerf;
      } else if (lateDays <= 14) {
        dist.d8_14.count += 1;
        dist.d8_14.qty += _qtyForPerf;
      } else if (lateDays <= 30) {
        dist.d15_30.count += 1;
        dist.d15_30.qty += _qtyForPerf;
      } else if (lateDays <= 60) {
        dist.d31_60.count += 1;
        dist.d31_60.qty += _qtyForPerf;
      } else {
        dist.d61plus.count += 1;
        dist.d61plus.qty += _qtyForPerf;
      }

      lateCount += 1;
      lateTotalDays += lateDays;
      lateMaxDays = Math.max(lateMaxDays, lateDays);
      lateTotalQtyDelivery += _qtyForPerf;
      if (logCycle != null) {
        lateTotalLogCycle += logCycle;
        lateLogCycleCount++;
      }
      if (cashCycle != null) {
        lateTotalCashCycle += cashCycle;
        lateCashCycleCount++;
      }
      if (isOpen) lateOpenOutstandingQty += _outstandingQty;
      else lateCloseOutstandingQty += _qtyOrdered;
      debugCounts.includedLate += 1;
      pushSample('includedLate', `${String(row.contract_id || '')}:${tradeCycle}`);
    }

    if (includeRowInTree(row)) {
      addContractRowToPerfTree(root, row, tradeCycle, _qtyForPerf);
    }
  }

  if (process.env.NODE_ENV === 'development') {
    logger.info('Late Performance debug', {
      scope: filters.scope === 'filtered' ? 'filtered' : 'ytd',
      ytd_range: { dateFrom: filters.effectiveDateFrom, dateTo: filters.effectiveDateTo },
      counts: debugCounts,
      samples: debugSamples,
    });
  }

  const out: {
    summary?: Record<string, unknown>;
    onTrackSummary?: Record<string, unknown>;
    statusCardSummary?: {
      openOutstandingQty: number;
      closeContractQty: number;
      openOnTimeCount: number;
      openLateCount: number;
      closeOnTimeCount: number;
      closeLateCount: number;
      openAvgDays: number;
      openAvgLogCycle: number | null;
      openAvgDpCycle: number | null;
      openAvgCashCycle: number | null;
      openIsLateContext: boolean;
      closeAvgDays: number;
      closeAvgLogCycle: number | null;
      closeAvgDpCycle: number | null;
      closeAvgCashCycle: number | null;
      closeIsLateContext: boolean;
    };
    distribution?: Record<string, DistBucket>;
    tree?: any[];
    onTrackTree?: any[];
    unscheduledTree?: any[];
    debug?: {
      counts: typeof debugCounts;
      samples: typeof debugSamples;
      noScheduleRows?: typeof debugNoScheduleRows;
    };
  } = {};

  if (includeSummary) {
    out.summary = {
      count: lateCount,
      totalDays: lateTotalDays,
      avgDays: lateCount > 0 ? lateTotalDays / lateCount : 0,
      maxDays: lateMaxDays,
      totalQtyDelivery: lateTotalQtyDelivery,
      avgLogCycle: lateLogCycleCount > 0 ? Math.round(lateTotalLogCycle / lateLogCycleCount) : null,
      avgCashCycle: lateCashCycleCount > 0 ? Math.round(lateTotalCashCycle / lateCashCycleCount) : null,
      openOutstandingQty: lateOpenOutstandingQty,
      closeOutstandingQty: lateCloseOutstandingQty,
    };
    out.onTrackSummary = {
      count: onTrackCount,
      totalDays: onTrackTotalDaysAhead,
      avgDays: onTrackCount > 0 ? onTrackTotalDaysAhead / onTrackCount : 0,
      maxDays: onTrackMaxDaysAhead,
      totalQtyDelivery: onTrackTotalQtyDelivery,
      avgLogCycle: onTrackLogCycleCount > 0 ? Math.round(onTrackTotalLogCycle / onTrackLogCycleCount) : null,
      avgCashCycle: onTrackCashCycleCount > 0 ? Math.round(onTrackTotalCashCycle / onTrackCashCycleCount) : null,
      openOutstandingQty: onTrackOpenOutstandingQty,
      closeOutstandingQty: onTrackCloseOutstandingQty,
    };
    out.statusCardSummary = {
      openOutstandingQty: openStatusOutstandingQty,
      closeContractQty: closeStatusContractQty,
      openOnTimeCount: openStatusOnTimeCount,
      openLateCount: openStatusLateCount,
      closeOnTimeCount: closeStatusOnTimeCount,
      closeLateCount: closeStatusLateCount,
      openAvgDays: openStatusTradeCount > 0 ? openStatusTradeMagnitudeSum / openStatusTradeCount : 0,
      openAvgLogCycle:
        openStatusLogCycleCount > 0 ? Math.round(openStatusLogCycleTotal / openStatusLogCycleCount) : null,
      openAvgDpCycle:
        openStatusDpCycleCount > 0 ? Math.round(openStatusDpCycleTotal / openStatusDpCycleCount) : null,
      openAvgCashCycle:
        openStatusCashCycleCount > 0 ? Math.round(openStatusCashCycleTotal / openStatusCashCycleCount) : null,
      /*
       * Negative average = Late, since 789c816 made every cycle `anchor - completion`. This drives
       * the card's colour and whether its label reads "Avg Late" or "Avg Ahead"; left at `> 0` it
       * called every late scope on-time and vice versa.
       */
      openIsLateContext: openStatusTradeCount > 0 ? openStatusTradeSignedSum / openStatusTradeCount < 0 : false,
      closeAvgDays: closeStatusTradeCount > 0 ? closeStatusTradeMagnitudeSum / closeStatusTradeCount : 0,
      closeAvgLogCycle:
        closeStatusLogCycleCount > 0 ? Math.round(closeStatusLogCycleTotal / closeStatusLogCycleCount) : null,
      closeAvgDpCycle:
        closeStatusDpCycleCount > 0 ? Math.round(closeStatusDpCycleTotal / closeStatusDpCycleCount) : null,
      closeAvgCashCycle:
        closeStatusCashCycleCount > 0 ? Math.round(closeStatusCashCycleTotal / closeStatusCashCycleCount) : null,
      closeIsLateContext: closeStatusTradeCount > 0 ? closeStatusTradeSignedSum / closeStatusTradeCount < 0 : false,
    };
    out.distribution = dist;
    if (filters.debug) {
      out.debug = {
        counts: debugCounts,
        samples: debugSamples,
        noScheduleRows: debugNoScheduleRows,
      };
    }
  }

  if (includeTree) {
    out.tree = toSorted(root);
    out.onTrackTree = toSorted(onTrackRoot);
    out.unscheduledTree = toSorted(unscheduledRoot);
  }

  return out;
}

export async function runLatePerformance(req: AuthRequest, part: LatePerformancePart) {
  const filters = parseLatePerformanceFilters(req, part);
  const rows = await loadLatePerformanceRows(filters);
  const aggregated = aggregateLatePerformanceRows(rows, filters, part);

  return {
    scope: filters.scope === 'filtered' ? 'filtered' : 'ytd',
    ytd_range: { dateFrom: filters.effectiveDateFrom, dateTo: filters.effectiveDateTo },
    ...aggregated,
  };
}

export { due as parseSapCalendarDate };
