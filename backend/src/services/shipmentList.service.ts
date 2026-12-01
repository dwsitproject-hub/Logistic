import { query } from '../database/connection';
import { invalidateRegisteredListCaches } from '../utils/listCacheRegistry';
import { broadcastCacheInvalidation } from './cacheSync.service';
import { AuthRequest } from '../middleware/auth';
import { deriveShipmentStatus } from '../utils/shipmentStatus';
import {
  isPipelineDailySummaryEligible,
  loadShipmentSummaryFromDaily,
  markPipelineDailySummaryStale,
  toPipelineDailySummaryScope,
  type PipelineDailySummaryFilterInput,
} from './pipelineDailySummary.service';
import { parseColumnFiltersQuery, shipmentPageEffectiveStatusExpr } from '../utils/shipmentListFilters';
import { sqlMergedPoNumbers } from '../utils/stoLinkedContractSql';
import { sqlSapQtySharedAcrossShipments } from '../utils/shipmentSapQtyShared';
import {
  parseDischargePortParam,
  resolveDischargePortSelectionKey,
} from '../utils/shipmentDischargePortSql';
import { resolveDischargePortPicks } from './dischargePortMap.service';
import { resolveContractLogisticsStoNumber } from '../utils/contractLogisticsStoDisplay';
import { computePerfTradeCycleDaysForRow } from './latePerformance.service';
import { shipmentListSpdAggCtes } from '../utils/shipmentListSapAggSql';
import {
  SHIPMENT_LIST_JPS_JOIN_SQL,
  SHIPMENT_LIST_JPS_SELECT_SQL,
  SHIPMENT_LIST_STO_JOIN_SQL,
} from '../utils/shipmentListStoJoinSql';
import {
  SHIPMENT_LIST_MASTER_VESSEL_LATERAL_JOIN,
  SHIPMENT_LIST_MASTER_VESSEL_LATERAL_JOIN_SHELL,
} from '../utils/masterVesselDisplaySql';
import {
  shipmentListQtyMoveCteFromPage,
} from '../utils/shipmentOutstandingQtySql';
import { shipmentListPageQtySelectSql } from '../utils/shipmentListQtySql';
import {
  buildShipmentListEnrichedPageOrderBy,
  buildShipmentListEnrichedCteBody,
  buildShipmentListPageOrderBy,
  shipmentListSortStackUsesEnrichedPath,
} from '../utils/shipmentListSortSql';
import { listSortThenByKey, type ListSortEntry } from '../utils/listSortStack';
import {
  mergeShipmentVesselFromSapRow,
  queueShipmentVesselSapBackfill,
} from './shipmentVesselFromSap.service';
import { ListCacheKeepWarm } from '../utils/listCacheKeepWarm';
import { runQueriesInBatches } from '../utils/runQueriesInBatches';
import {
  buildShipmentOutstandingQtyBacklogAggregateQuery,
  buildShipmentOutstandingQtyExecutionAggregateQuery,
  mergeShipmentOutstandingQtySummaries,
  parseShipmentOutstandingQtySummaryRow,
  reconcileShipmentOutstandingQtySummary,
  type ShipmentOutstandingQtySummary,
} from '../utils/shipmentOutstandingQtySummarySql';
import {
  appendUnplannedContractBacklogColumnFilters,
  appendUnplannedContractBacklogGlobalSearch,
  buildUnplannedContractToolbarScope,
} from '../utils/shipmentUnplannedHybridSql';
import {
  buildShipmentStatusCardQtyExecutionAggregateQuery,
  mergeShipmentStatusCardQtyParts,
  parseShipmentStatusContractQtyFromExecutionRow,
  parseShipmentStatusOutstandingQtyFromExecutionRow,
  type ShipmentStatusCardQtyBundle,
  type ShipmentStatusContractQtyKg,
  type ShipmentStatusOutstandingQtyKg,
} from '../utils/shipmentStatusCardQtySql';
import {
  overlayHybridBacklogCountsOnSummaryRow,
  overlayShipmentDailySummaryLiveStageCounts,
  parseShipmentStatusCardQtyExecutionFromCombinedSummaryRow,
} from '../utils/shipmentSection1CombinedSummarySql';
import {
  buildShipmentCarryOverInsightsQuery,
  buildShipmentOverdueBacklogAggregateQuery,
  buildShipmentOverdueBacklogTopSuppliersQuery,
  buildShipmentOverdueExecutionAggregateQuery,
  buildShipmentOverdueExecutionTopSuppliersQuery,
  buildShipmentOverdueTopVesselsQuery,
  parseShipmentAttentionInsights,
  type ShipmentAttentionInsightsRow,
} from '../utils/shipmentAttentionInsightsSql';
import {
  buildShipmentEtcNoAtcDueWithin7dQuery,
  parseShipmentEtcNoAtcDueWithin7dRow,
  type ShipmentEtcNoAtcDueWithin7d,
} from '../utils/shipmentEtcNoAtcDueSql';
import logger from '../utils/logger';

/**
 * Shipments compact list API:
 * - Summary: SQL aggregate only (handled in shipment.controller — not this module)
 * - Table page: DB pagination (limit/offset) + optional SAP join scoped to the current page
 * - skipSapJoin=true  → fast shell rows (no sap_processed_data)
 * - skipSapJoin=false → same page with SAP qty / contract ext no hydrated
 */

export type ShipmentListRow = Record<string, unknown>;

export interface ShipmentListQueryContext {
  /** Base CTE chain: full scan or STO-key paged (`shipmentBaseCteSqlList`). */
  shipmentBaseCteSql: string;
  /** Toolbar + card filters (status, ETA buckets, etc.) */
  outerSql: string;
  innerParams: unknown[];
  outerParams: unknown[];
  skipSapJoin: boolean;
  /** Page + SAP mode cache key */
  cacheKey: string;
  /** Filter-only cache key (shared count across shell/hydrate) */
  filterCacheKey: string;
  /** When true, `paged_sto` limits keys in base CTE; total from `ranked_sto`. */
  usesStoKeyPaging?: boolean;
  /** Active pipeline stage filter for table ordering (UNPLANNED / PLANNED STO priority). */
  tableStatusFilter?: string;
  /** Full-scan base CTE for live filtered count when snapshot STO paging is active. */
  countShipmentBaseCteSql?: string;
  /** When true, pagination total comes from live filtered_shipments count (not snapshot). */
  useLiveStatusFilteredCount?: boolean;
  sortKey?: string;
  sortDir?: 'ASC' | 'DESC';
  /** Extra keys of a sort stack (absent or empty for a single sort). */
  thenBy?: ListSortEntry[];
}

export interface ShipmentListResponseData {
  shipments: ShipmentListRow[];
  pagination: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

const PAGE_CACHE = new Map<string, { rows: ShipmentListRow[]; total: number; expiresAt: number }>();
const COUNT_CACHE = new Map<string, { total: number; expiresAt: number }>();
const SUMMARY_CACHE = new Map<
  string,
  { summaryRow: Record<string, unknown>; totalCount: number; expiresAt: number }
>();
/** Safety-net TTL. Freshness is write invalidation (SAP / shipment / Preplanned), not the clock. */
export const CACHE_TTL_MS = 60 * 60 * 1000;
const CACHE_VERSION = 'shipment-list-v36';
const MAX_CACHE_ENTRIES = 80;
const OUTSTANDING_QTY_CACHE = new Map<
  string,
  { summary: ShipmentOutstandingQtySummary; expiresAt: number }
>();

// Re-runs recent page loads in the background (refresh-ahead + re-warm after edits)
// so users are served from the cache instead of paying the full query cost. Does not
// change responses — it only re-runs the identical loader off the request path.
// maxIdleMs matches shipment row-set KEEP_WARM_MAX_IDLE_MS so post-edit rewarm still
// covers a YTD key after a longer pause. Loads >15s still skip timer refresh-ahead.
const PAGE_KEEP_WARM = new ListCacheKeepWarm({
  cacheTtlMs: CACHE_TTL_MS,
  maxIdleMs: 3 * 60 * 60 * 1000,
});
const SUMMARY_KEEP_WARM = new ListCacheKeepWarm({
  cacheTtlMs: CACHE_TTL_MS,
  maxEntries: 4,
  maxIdleMs: 3 * 60 * 60 * 1000,
});

/**
 * At most one heavy Shipments query (hydrate, live summary, OS strip) at a time, plus
 * single-flight per cache key. Prevents pool stampede after a cold restart that used to
 * abort Section 1 at the 60s browser timeout.
 */
const HEAVY_INFLIGHT = new Map<string, Promise<unknown>>();
let heavyChain: Promise<unknown> = Promise.resolve();

export function runSerializedShipmentHeavyQuery<T>(key: string, work: () => Promise<T>): Promise<T> {
  const existing = HEAVY_INFLIGHT.get(key);
  if (existing) return existing as Promise<T>;
  const run = heavyChain
    .catch(() => {})
    .then(work)
    .finally(() => {
      HEAVY_INFLIGHT.delete(key);
    }) as Promise<T>;
  HEAVY_INFLIGHT.set(key, run);
  heavyChain = run.catch(() => {});
  return run;
}

function stableColumnFiltersKey(colFilters: Record<string, unknown>): string {
  const keys = Object.keys(colFilters).sort();
  const norm: Record<string, unknown> = {};
  for (const k of keys) norm[k] = colFilters[k];
  return JSON.stringify(norm);
}

export function buildShipmentListFilterCacheKey(input: {
  vessel?: unknown;
  port?: unknown;
  dateFrom?: unknown;
  dateTo?: unknown;
  delayed?: unknown;
  sto?: unknown;
  contract?: unknown;
  plants: string[];
  /** Absent or empty for no Discharge Port filter, which keeps every existing cache key unchanged. */
  dischargePorts?: string[];
  globalSearch: string;
  colFilters: Record<string, unknown>;
  lateIndicator?: string;
  charterType?: string;
  sourceType?: string;
  viewOption?: string;
  viewQuery?: string;
  status?: string;
  etaLoading?: string;
  etaDischarge?: string;
  etcNoAtcDueWithin7d?: string;
  sortKey?: string;
  sortDir?: string;
  thenBy?: ListSortEntry[];
}): string {
  return buildShipmentListCacheKey({
    ...input,
    skipSapJoin: false,
    page: 1,
    limit: 1,
  });
}

export function buildShipmentListCacheKey(input: {
  vessel?: unknown;
  port?: unknown;
  dateFrom?: unknown;
  dateTo?: unknown;
  delayed?: unknown;
  sto?: unknown;
  contract?: unknown;
  plants: string[];
  /** Absent or empty for no Discharge Port filter, which keeps every existing cache key unchanged. */
  dischargePorts?: string[];
  globalSearch: string;
  colFilters: Record<string, unknown>;
  lateIndicator?: string;
  charterType?: string;
  sourceType?: string;
  viewOption?: string;
  viewQuery?: string;
  skipSapJoin: boolean;
  page?: number;
  limit?: number;
  status?: string;
  etaLoading?: string;
  etaDischarge?: string;
  etcNoAtcDueWithin7d?: string;
  sortKey?: string;
  sortDir?: string;
  /** Absent for a single sort, which keeps every existing cache key unchanged. */
  thenBy?: ListSortEntry[];
}): string {
  const norm = {
    vessel: input.vessel != null ? String(input.vessel) : '',
    port: input.port != null ? String(input.port) : '',
    dateFrom: input.dateFrom != null ? String(input.dateFrom) : '',
    dateTo: input.dateTo != null ? String(input.dateTo) : '',
    delayed: input.delayed != null ? String(input.delayed) : '',
    sto: input.sto != null ? String(input.sto) : '',
    contract: input.contract != null ? String(input.contract) : '',
    plants: [...input.plants].sort(),
    ...(input.dischargePorts && input.dischargePorts.length > 0
      ? { dischargePorts: resolveDischargePortSelectionKey(input.dischargePorts) }
      : {}),
    globalSearch: input.globalSearch,
    columnFilters: stableColumnFiltersKey(input.colFilters),
    lateIndicator: input.lateIndicator != null ? String(input.lateIndicator) : '',
    charterType: input.charterType != null ? String(input.charterType) : '',
    sourceType: input.sourceType != null ? String(input.sourceType) : '',
    viewOption: input.viewOption != null ? String(input.viewOption) : '',
    viewQuery: input.viewQuery != null ? String(input.viewQuery) : '',
    skipSapJoin: input.skipSapJoin,
    page: input.page ?? 1,
    limit: input.limit ?? 20,
    status: input.status != null ? String(input.status) : 'ALL',
    etaLoading: input.etaLoading != null ? String(input.etaLoading) : 'ALL',
    etaDischarge: input.etaDischarge != null ? String(input.etaDischarge) : 'ALL',
    etcNoAtcDueWithin7d: input.etcNoAtcDueWithin7d != null ? String(input.etcNoAtcDueWithin7d) : '',
    sortKey: input.sortKey != null ? String(input.sortKey) : 'created_at',
    sortDir: input.sortDir != null ? String(input.sortDir) : 'DESC',
    ...(input.thenBy && input.thenBy.length > 0 ? { thenBy: listSortThenByKey(input.thenBy) } : {}),
  };
  return `${CACHE_VERSION}:${JSON.stringify(norm)}`;
}

/**
 * Full SAP/qty enrich-before-sort matches displayed Contract Qty / OS / ports.
 * Always use it for those columns, including compact skipSapJoin shells — otherwise
 * ORDER BY falls back to created_at (or a KLIP proxy) and the table looks unsorted.
 */
function shouldUseEnrichedSortPath(ctx: ShipmentListQueryContext): boolean {
  return shipmentListSortStackUsesEnrichedPath(ctx.sortKey ?? 'created_at', ctx.thenBy);
}

function resolvePageOrderBy(ctx: ShipmentListQueryContext): string {
  const sortKey = ctx.sortKey ?? 'created_at';
  const sortDir = ctx.sortDir ?? 'DESC';
  if (shouldUseEnrichedSortPath(ctx)) {
    return buildShipmentListEnrichedPageOrderBy(sortKey, sortDir, ctx.tableStatusFilter, ctx.thenBy);
  }
  return buildShipmentListPageOrderBy(sortKey, sortDir, ctx.tableStatusFilter, 'fs', ctx.thenBy);
}

async function buildShipmentListPageCore(
  ctx: ShipmentListQueryContext,
  limit: number,
  offset: number,
  options: { inlineCount: boolean },
): Promise<{ text: string; params: unknown[] }> {
  const baseParams = [...ctx.innerParams, ...ctx.outerParams];
  const limitIdx = baseParams.length + 1;
  const offsetIdx = baseParams.length + 2;
  const pageOrderBy = resolvePageOrderBy(ctx);
  const useEnrichedSort = shouldUseEnrichedSortPath(ctx);

  if (useEnrichedSort) {
    const enrichScope = 'list_enrich_scope';
    const spdAggCtes = shipmentListSpdAggCtes(false, enrichScope);
    const enrichedCte = buildShipmentListEnrichedCteBody(
      shipmentListPageQtySelectSql('fs'),
    );
    const countSuffix = options.inlineCount
      ? `,\n          (SELECT COUNT(*)::bigint FROM filtered_shipments) AS __filter_total`
      : '';
    const shipmentPageCte = ctx.usesStoKeyPaging
      ? `shipment_page AS (
        SELECT le.*${countSuffix}
        FROM list_enriched le
        ORDER BY ${pageOrderBy}
      )`
      : `shipment_page AS (
        SELECT
          le.*${countSuffix}
        FROM list_enriched le
        ORDER BY ${pageOrderBy}
        LIMIT $${limitIdx} OFFSET $${offsetIdx}
      )`;
    const text = `${ctx.shipmentBaseCteSql},
      filtered_shipments AS (
        SELECT sb.*
        FROM shipment_base sb
        WHERE 1=1 ${ctx.outerSql}
          AND COALESCE(sb.sap_presence, 'PRESENT') = 'PRESENT'
      ),
      ${enrichScope} AS (
        SELECT * FROM filtered_shipments
      ),
      ${await shipmentListQtyMoveCteFromPage(enrichScope)},
      ${spdAggCtes},
      ${enrichedCte},
      ${shipmentPageCte}
      ${LIST_PAGE_SELECT_ENRICHED}`;
    return {
      text,
      params: ctx.usesStoKeyPaging ? baseParams : [...baseParams, limit, offset],
    };
  }

  const shipmentPageCte = ctx.usesStoKeyPaging
    ? `shipment_page AS (
        SELECT
          fs.*,
          (SELECT COUNT(*)::bigint FROM ranked_sto) AS __filter_total
        FROM filtered_shipments fs
        ORDER BY ${pageOrderBy}
      )`
    : options.inlineCount
      ? `shipment_page AS (
        SELECT
          fs.*,
          (SELECT COUNT(*)::bigint FROM filtered_shipments) AS __filter_total
        FROM filtered_shipments fs
        ORDER BY ${pageOrderBy}
        LIMIT $${limitIdx} OFFSET $${offsetIdx}
      )`
      : `shipment_page AS (
        SELECT fs.*
        FROM filtered_shipments fs
        ORDER BY ${pageOrderBy}
        LIMIT $${limitIdx} OFFSET $${offsetIdx}
      )`;

  const filteredAndPage = `${ctx.shipmentBaseCteSql},
      filtered_shipments AS (
        SELECT sb.*
        FROM shipment_base sb
        WHERE 1=1 ${ctx.outerSql}
          AND COALESCE(sb.sap_presence, 'PRESENT') = 'PRESENT'
      ),
      ${shipmentPageCte}`;

  // True compact shell: KLIP columns + status + master vessel. Qty/SAP hydrate on skipSapJoin=false.
  if (ctx.skipSapJoin) {
    const text = `${filteredAndPage}
      ${LIST_PAGE_SELECT_SHELL}`;
    return {
      text,
      params: ctx.usesStoKeyPaging ? baseParams : [...baseParams, limit, offset],
    };
  }

  const spdAggCtes = shipmentListSpdAggCtes(false);
  const text = `${filteredAndPage},
      ${await shipmentListQtyMoveCteFromPage()},
      ${spdAggCtes}
      ${LIST_PAGE_SELECT}`;

  return {
    text,
    params: ctx.usesStoKeyPaging ? baseParams : [...baseParams, limit, offset],
  };
}

export function buildShipmentListCountCacheKey(filterCacheKey: string): string {
  return `${filterCacheKey}:count`;
}

export function buildShipmentSummaryCacheKey(filterCacheKey: string, scopeStatus?: string): string {
  return `${filterCacheKey}:summary:${scopeStatus ?? ''}:attention-v1`;
}

export function buildShipmentOutstandingQtyCacheKey(filterCacheKey: string): string {
  return `${filterCacheKey}:outstanding-qty:active:v4`;
}

export type { ShipmentOutstandingQtySummary };
export type {
  ShipmentStatusCardQtyBundle,
  ShipmentStatusContractQtyKg,
  ShipmentStatusOutstandingQtyKg,
};

export function buildShipmentStatusCardQtyCacheKey(filterCacheKey: string): string {
  return `${filterCacheKey}:status-card-qty:v2`;
}

const STATUS_CARD_QTY_CACHE = new Map<
  string,
  { bundle: ShipmentStatusCardQtyBundle; expiresAt: number }
>();
const STATUS_CARD_QTY_IN_FLIGHT = new Map<string, Promise<ShipmentStatusCardQtyBundle>>();
const OUTSTANDING_QTY_IN_FLIGHT = new Map<string, Promise<ShipmentOutstandingQtySummary>>();
let shipmentListCachesEpoch = 0;

/** Backlog qty parts already computed by the Unplanned/Preplanned/Completed/Cancelled breakdown queries. */
export interface ShipmentStatusCardQtyBacklogParts {
  unplannedBacklogContractQtyKg: number;
  preplannedContractQtyKg: number;
  completedBacklogContractQtyKg?: number;
  cancelledBacklogContractQtyKg?: number;
  unplannedBacklogOutstandingQtyKg: number;
  preplannedOutstandingQtyKg: number;
}

/**
 * Merge backlog/preplanned into execution qty fields from a combined summary row.
 * `backlogParts` must come from the same-request Unplanned/Preplanned breakdown (Section 1
 * already computes those) — do NOT re-query here, that was firing the identical
 * Preplanned-count SQL twice per request.
 */
export async function mergeShipmentStatusCardQtyFromCombinedSummaryRow(
  summaryRow: Record<string, unknown>,
  backlogParts: ShipmentStatusCardQtyBacklogParts,
): Promise<ShipmentStatusCardQtyBundle> {
  const executionPartial = parseShipmentStatusCardQtyExecutionFromCombinedSummaryRow(summaryRow);
  const outstandingExec = parseShipmentStatusOutstandingQtyFromExecutionRow(summaryRow);
  return mergeShipmentStatusCardQtyParts({
    execution: {
      unplannedExecution: executionPartial.statusContractQty.unplanned,
      planned: executionPartial.statusContractQty.planned,
      completed: executionPartial.statusContractQty.completed,
      cancelled: executionPartial.statusContractQty.cancelled,
    },
    unplannedBacklogContractQtyKg: backlogParts.unplannedBacklogContractQtyKg,
    preplannedContractQtyKg: backlogParts.preplannedContractQtyKg,
    completedBacklogContractQtyKg: backlogParts.completedBacklogContractQtyKg,
    cancelledBacklogContractQtyKg: backlogParts.cancelledBacklogContractQtyKg,
    unplannedBacklogOutstandingQtyKg: backlogParts.unplannedBacklogOutstandingQtyKg,
    preplannedOutstandingQtyKg: backlogParts.preplannedOutstandingQtyKg,
    outstanding: outstandingExec,
  });
}

function summaryRowHasCombinedStatusCardQty(summaryRow: Record<string, unknown>): boolean {
  return (
    summaryRow.planned_contract_qty != null ||
    summaryRow.unplanned_execution_contract_qty != null ||
    summaryRow.at_loading_port_outstanding_qty != null
  );
}

/**
 * Per-card Contract Qty / Outstanding Qty for Section 1 status rectangles.
 * Scoped by Global Filters (toolbar) — same scope as status counts.
 */
export async function loadShipmentStatusCardQtyForRequest(
  opts: {
    shipmentBaseCteSql: string;
    toolbarOuterSql: string;
    innerParams: unknown[];
    toolbarOuterParams: unknown[];
    filterCacheKey: string;
    /** The toolbar's contract-level predicates, so a contract of another product / supplier on the same STO is not counted. */
    contractScopeSql?: string;
  },
  backlogParts: ShipmentStatusCardQtyBacklogParts,
): Promise<ShipmentStatusCardQtyBundle> {
  const cacheKey = buildShipmentStatusCardQtyCacheKey(opts.filterCacheKey);
  const cached = STATUS_CARD_QTY_CACHE.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.bundle;
  }
  if (cached) STATUS_CARD_QTY_CACHE.delete(cacheKey);

  const inFlight = STATUS_CARD_QTY_IN_FLIGHT.get(cacheKey);
  if (inFlight) return inFlight;

  const epoch = shipmentListCachesEpoch;
  const run = (async () => {
    const baseParams = [...opts.innerParams, ...opts.toolbarOuterParams];
    const execText = await buildShipmentStatusCardQtyExecutionAggregateQuery(
      opts.shipmentBaseCteSql,
      opts.toolbarOuterSql,
      opts.contractScopeSql,
    );
    const execRes = await query(execText, baseParams);
    const execution = parseShipmentStatusContractQtyFromExecutionRow(
      (execRes.rows[0] || {}) as Record<string, unknown>,
    );
    const outstanding = parseShipmentStatusOutstandingQtyFromExecutionRow(
      (execRes.rows[0] || {}) as Record<string, unknown>,
    );
    const bundle = mergeShipmentStatusCardQtyParts({
      execution,
      unplannedBacklogContractQtyKg: backlogParts.unplannedBacklogContractQtyKg,
      preplannedContractQtyKg: backlogParts.preplannedContractQtyKg,
      completedBacklogContractQtyKg: backlogParts.completedBacklogContractQtyKg,
      cancelledBacklogContractQtyKg: backlogParts.cancelledBacklogContractQtyKg,
      unplannedBacklogOutstandingQtyKg: backlogParts.unplannedBacklogOutstandingQtyKg,
      preplannedOutstandingQtyKg: backlogParts.preplannedOutstandingQtyKg,
      outstanding,
    });
    if (epoch === shipmentListCachesEpoch) {
      STATUS_CARD_QTY_CACHE.set(cacheKey, {
        bundle,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });
      evictMapIfNeeded(STATUS_CARD_QTY_CACHE, MAX_CACHE_ENTRIES);
    }
    return bundle;
  })().finally(() => STATUS_CARD_QTY_IN_FLIGHT.delete(cacheKey));

  STATUS_CARD_QTY_IN_FLIGHT.set(cacheKey, run);
  return run;
}

export { summaryRowHasCombinedStatusCardQty };

/**
 * Outstanding Qty strip for Section 1 (FOB/CIF/CFR × Interco / 3rd Party).
 * Scoped by Global Filters only — static across status cards (active stages only).
 */
export async function loadShipmentOutstandingQtyForRequest(
  req: AuthRequest,
  opts: {
    shipmentBaseCteSql: string;
    toolbarOuterSql: string;
    innerParams: unknown[];
    toolbarOuterParams: unknown[];
    filterCacheKey: string;
    /** The toolbar's contract-level predicates, so a contract of another product / supplier on the same STO is not counted. */
    contractScopeSql?: string;
  },
): Promise<ShipmentOutstandingQtySummary> {
  const cacheKey = buildShipmentOutstandingQtyCacheKey(opts.filterCacheKey);
  const cached = OUTSTANDING_QTY_CACHE.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.summary;
  }
  if (cached) OUTSTANDING_QTY_CACHE.delete(cacheKey);

  const inFlight = OUTSTANDING_QTY_IN_FLIGHT.get(cacheKey);
  if (inFlight) return inFlight;

  const epoch = shipmentListCachesEpoch;
  const run = runSerializedShipmentHeavyQuery(`os:${cacheKey}`, async () => {
    const baseParams = [...opts.innerParams, ...opts.toolbarOuterParams];
    const execPromise = buildShipmentOutstandingQtyExecutionAggregateQuery(
      opts.shipmentBaseCteSql,
      opts.toolbarOuterSql,
      baseParams,
      null,
      opts.contractScopeSql,
    )
      .then((execQ) => query(execQ.text, execQ.params))
      .then((res) =>
        parseShipmentOutstandingQtySummaryRow((res.rows[0] || {}) as Record<string, unknown>),
      );

    const { dateFrom, dateTo, contract, plant } = req.query;
    const globalSearch =
      typeof (req.query as { search?: string }).search === 'string'
        ? (req.query as { search?: string }).search!.trim()
        : '';
    const colFilters = parseColumnFiltersQuery((req.query as { columnFilters?: string }).columnFilters);
    const plantListRaw = Array.isArray(plant) ? plant : plant ? [plant] : [];
    const plants = plantListRaw.map((v) => String(v).trim()).filter(Boolean);
    const dischargePorts = await resolveDischargePortPicks((req.query as { dischargePort?: unknown }).dischargePort);
    const sourceType = (req.query as { sourceType?: string }).sourceType;
    const scope = buildUnplannedContractToolbarScope({ dateFrom, dateTo, contract, plants, dischargePorts, sourceType });
    let idx = scope.params.length + 1;
    const g = appendUnplannedContractBacklogGlobalSearch(globalSearch, idx);
    idx = g.nextIndex;
    const c = appendUnplannedContractBacklogColumnFilters(colFilters, idx);
    const backlogText = await buildShipmentOutstandingQtyBacklogAggregateQuery(
      scope.sql,
      `${g.sql}${c.sql}`,
    );
    const backlogParams = [...scope.params, ...g.params, ...c.params];

    const [execution, backlog] = await Promise.all([
      execPromise,
      query(backlogText, backlogParams).then((res) =>
        parseShipmentOutstandingQtySummaryRow((res.rows[0] || {}) as Record<string, unknown>),
      ),
    ]);
    const merged = mergeShipmentOutstandingQtySummaries(execution, backlog);
    const summary = reconcileShipmentOutstandingQtySummary(
      { ...merged, bucketsComplete: true },
      merged.totalKg,
    );
    if (epoch === shipmentListCachesEpoch) {
      OUTSTANDING_QTY_CACHE.set(cacheKey, {
        summary,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });
      evictMapIfNeeded(OUTSTANDING_QTY_CACHE, MAX_CACHE_ENTRIES);
    }
    return summary;
  }).finally(() => OUTSTANDING_QTY_IN_FLIGHT.delete(cacheKey));

  OUTSTANDING_QTY_IN_FLIGHT.set(cacheKey, run);
  return run;
}

export type { ShipmentAttentionInsightsRow };
export type { ShipmentEtcNoAtcDueWithin7d };

const ETC_NO_ATC_DUE_CACHE = new Map<
  string,
  { value: ShipmentEtcNoAtcDueWithin7d; expiresAt: number }
>();
const ETC_NO_ATC_DUE_IN_FLIGHT = new Map<string, Promise<ShipmentEtcNoAtcDueWithin7d>>();

export function buildShipmentEtcNoAtcDueCacheKey(filterCacheKey: string): string {
  return `etcNoAtcDue:${filterCacheKey}`;
}

/**
 * Pending ATC (Overdue / Due ≤7d) KPI — toolbar-scoped live SQL (count + OS kg).
 */
export async function loadShipmentEtcNoAtcDueWithin7dForRequest(opts: {
  shipmentBaseCteSql: string;
  toolbarOuterSql: string;
  innerParams: unknown[];
  toolbarOuterParams: unknown[];
  filterCacheKey: string;
}): Promise<ShipmentEtcNoAtcDueWithin7d> {
  const cacheKey = buildShipmentEtcNoAtcDueCacheKey(opts.filterCacheKey);
  const cached = ETC_NO_ATC_DUE_CACHE.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.value;
  }
  if (cached) ETC_NO_ATC_DUE_CACHE.delete(cacheKey);

  const inFlight = ETC_NO_ATC_DUE_IN_FLIGHT.get(cacheKey);
  if (inFlight) return inFlight;

  const epoch = shipmentListCachesEpoch;
  const run = (async () => {
    const text = await buildShipmentEtcNoAtcDueWithin7dQuery(
      opts.shipmentBaseCteSql,
      opts.toolbarOuterSql,
    );
    const params = [...opts.innerParams, ...opts.toolbarOuterParams];
    const res = await query(text, params);
    const value = parseShipmentEtcNoAtcDueWithin7dRow(
      (res.rows[0] || {}) as Record<string, unknown>,
    );
    if (epoch === shipmentListCachesEpoch) {
      ETC_NO_ATC_DUE_CACHE.set(cacheKey, {
        value,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });
      evictMapIfNeeded(ETC_NO_ATC_DUE_CACHE, MAX_CACHE_ENTRIES);
    }
    return value;
  })().finally(() => ETC_NO_ATC_DUE_IN_FLIGHT.delete(cacheKey));

  ETC_NO_ATC_DUE_IN_FLIGHT.set(cacheKey, run);
  return run;
}

/**
 * Attention Needed + Aging Overdue for Section 1 (toolbar-scoped, live SQL).
 */
export async function loadShipmentAttentionInsightsForRequest(
  req: AuthRequest,
  opts: {
    shipmentBaseCteSql: string;
    toolbarOuterSql: string;
    innerParams: unknown[];
    toolbarOuterParams: unknown[];
    filterCacheKey: string;
  },
  totalOutstandingKg?: number | null | Promise<number | null | undefined>,
): Promise<ShipmentAttentionInsightsRow> {
  const baseParams = [...opts.innerParams, ...opts.toolbarOuterParams];

  const { dateFrom, dateTo, contract, plant } = req.query;
  const globalSearch =
    typeof (req.query as { search?: string }).search === 'string'
      ? (req.query as { search?: string }).search!.trim()
      : '';
  const colFilters = parseColumnFiltersQuery((req.query as { columnFilters?: string }).columnFilters);
  const plantListRaw = Array.isArray(plant) ? plant : plant ? [plant] : [];
  const plants = plantListRaw.map((v) => String(v).trim()).filter(Boolean);
  const dischargePorts = await resolveDischargePortPicks((req.query as { dischargePort?: unknown }).dischargePort);
  const sourceType = (req.query as { sourceType?: string }).sourceType;
  const scope = buildUnplannedContractToolbarScope({ dateFrom, dateTo, contract, plants, dischargePorts, sourceType });
  let idx = scope.params.length + 1;
  const g = appendUnplannedContractBacklogGlobalSearch(globalSearch, idx);
  idx = g.nextIndex;
  const c = appendUnplannedContractBacklogColumnFilters(colFilters, idx);
  const backlogParams = [...scope.params, ...g.params, ...c.params];
  const backlogToolbarSql = `${g.sql}${c.sql}`;

  const totalOsKgPromise =
    totalOutstandingKg != null && typeof (totalOutstandingKg as Promise<unknown>).then === 'function'
      ? (totalOutstandingKg as Promise<number | null | undefined>)
      : totalOutstandingKg != null
        ? Promise.resolve(totalOutstandingKg)
        : loadShipmentOutstandingQtyForRequest(req, opts).then((s) => s.totalKg);

  const [
    backlogAggRes,
    execAggRes,
    backlogTopRes,
    execTopRes,
    topVesselsRes,
    carryRes,
  ] = await runQueriesInBatches([
    async () => query(
      await buildShipmentOverdueBacklogAggregateQuery(scope.sql, backlogToolbarSql),
      backlogParams,
    ),
    async () => query(
      await buildShipmentOverdueExecutionAggregateQuery(opts.shipmentBaseCteSql, opts.toolbarOuterSql),
      baseParams,
    ),
    async () => query(
      await buildShipmentOverdueBacklogTopSuppliersQuery(scope.sql, backlogToolbarSql, 3),
      backlogParams,
    ),
    async () => query(
      await buildShipmentOverdueExecutionTopSuppliersQuery(opts.shipmentBaseCteSql, opts.toolbarOuterSql, 3),
      baseParams,
    ),
    async () => query(
      await buildShipmentOverdueTopVesselsQuery(opts.shipmentBaseCteSql, opts.toolbarOuterSql, 3),
      baseParams,
    ),
    async () => query(
      await buildShipmentCarryOverInsightsQuery(scope.sql, backlogToolbarSql),
      backlogParams,
    ),
  ]);

  const totalOsKg = await totalOsKgPromise;

  return parseShipmentAttentionInsights({
    backlogAggregateRow: (backlogAggRes.rows[0] || {}) as Record<string, unknown>,
    executionAggregateRow: (execAggRes.rows[0] || {}) as Record<string, unknown>,
    backlogTopSupplierRows: backlogTopRes.rows as Record<string, unknown>[],
    executionTopSupplierRows: execTopRes.rows as Record<string, unknown>[],
    topVesselRows: topVesselsRes.rows as Record<string, unknown>[],
    carryRow: (carryRes.rows[0] || {}) as Record<string, unknown>,
    lossRows: [],
    totalOutstandingKg: totalOsKg,
  });
}

export type ShipmentSummaryUnplannedBreakdown = {
  contractRows: number;
  shipmentRows: number;
  totalTableRows: number;
  contractQtyKg: number;
  outstandingQtyKg: number;
};

export type ShipmentSummaryPreplannedBreakdown = {
  contractRows: number;
  groupCount: number;
  totalTableRows: number;
  contractQtyKg: number;
  outstandingQtyKg: number;
};

export type ShipmentSummaryCompletedBreakdown = {
  contractRows: number;
  totalTableRows: number;
  contractQtyKg: number;
  outstandingQtyKg: number;
};

export type ShipmentSummaryCancelledBreakdown = ShipmentSummaryCompletedBreakdown;

export type ShipmentSummaryLoadSource = 'cache' | 'daily' | 'live';

export function buildShipmentPipelineDailyFilterInput(req: AuthRequest): PipelineDailySummaryFilterInput {
  const {
    status,
    vessel,
    port,
    dateFrom,
    dateTo,
    delayed,
    sto,
    contract,
    plant,
  } = req.query;
  const globalSearch =
    typeof (req.query as { search?: string }).search === 'string'
      ? (req.query as { search?: string }).search!.trim()
      : '';
  const colFilters = parseColumnFiltersQuery((req.query as { columnFilters?: string }).columnFilters);
  const lateIndicatorParam = (req.query as { lateIndicator?: string }).lateIndicator;
  const charterTypeParam = (req.query as { charterType?: string }).charterType;
  const sourceTypeParam = (req.query as { sourceType?: string }).sourceType;
  const viewOptionParam = (req.query as { viewOption?: string }).viewOption;
  const viewQueryParam = (req.query as { viewQuery?: string }).viewQuery;
  const scopeStatusParam = (req.query as { scopeStatus?: string }).scopeStatus;
  const etaLoadingParam = (req.query as { etaLoading?: string }).etaLoading;
  const etaDischargeParam = (req.query as { etaDischarge?: string }).etaDischarge;
  const plantListRaw = Array.isArray(plant) ? plant : plant ? [plant] : [];
  const plants = plantListRaw.map((v) => String(v).trim()).filter(Boolean);
  const dischargePorts = parseDischargePortParam((req.query as { dischargePort?: unknown }).dischargePort);
  return {
    dateFrom: dateFrom != null ? String(dateFrom) : undefined,
    dateTo: dateTo != null ? String(dateTo) : undefined,
    plants,
    dischargePorts,
    globalSearch,
    colFilters,
    lateIndicator: lateIndicatorParam != null ? String(lateIndicatorParam) : undefined,
    charterType: charterTypeParam != null ? String(charterTypeParam) : undefined,
    sourceType: sourceTypeParam != null ? String(sourceTypeParam) : undefined,
    viewOption: viewOptionParam != null ? String(viewOptionParam) : undefined,
    viewQuery: viewQueryParam != null ? String(viewQueryParam) : undefined,
    scopeStatus: scopeStatusParam != null ? String(scopeStatusParam) : undefined,
    status: status != null ? String(status) : undefined,
    etaLoading: etaLoadingParam != null ? String(etaLoadingParam) : undefined,
    etaDischarge: etaDischargeParam != null ? String(etaDischargeParam) : undefined,
    vessel: vessel != null ? String(vessel) : undefined,
    port: port != null ? String(port) : undefined,
    sto: sto != null ? String(sto) : undefined,
    contract: contract != null ? String(contract) : undefined,
    delayed: delayed != null ? String(delayed) : undefined,
  };
}

export async function loadShipmentListSummary(
  summaryCountQuery: string,
  params: unknown[],
  cacheKey: string,
): Promise<{ summaryRow: Record<string, unknown>; totalCount: number }> {
  const cached = SUMMARY_CACHE.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return { summaryRow: cached.summaryRow, totalCount: cached.totalCount };
  }
  if (cached) SUMMARY_CACHE.delete(cacheKey);

  const epoch = shipmentListCachesEpoch;
  const result = await runSerializedShipmentHeavyQuery(`summary:${cacheKey}`, () =>
    query(summaryCountQuery, params),
  );
  const summaryRow = (result.rows[0] || {}) as Record<string, unknown>;
  const totalCount = parseInt(String(summaryRow.total_count ?? '0'), 10) || 0;
  if (epoch === shipmentListCachesEpoch) {
    SUMMARY_CACHE.set(cacheKey, {
      summaryRow,
      totalCount,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    evictMapIfNeeded(SUMMARY_CACHE, MAX_CACHE_ENTRIES);
  }
  return { summaryRow, totalCount };
}

/**
 * Section 1 summary: daily snapshot when toolbar-only (even if marked stale, with live
 * stage overlay); else live SQL + hybrid unplanned breakdown.
 */
export async function loadShipmentSummaryBundle(
  req: AuthRequest,
  opts: {
    summaryCountQuery: string;
    params: unknown[];
    cacheKey: string;
    loadUnplannedBreakdown: () => Promise<ShipmentSummaryUnplannedBreakdown>;
    loadPreplannedBreakdown?: () => Promise<ShipmentSummaryPreplannedBreakdown>;
    loadCompletedBreakdown?: () => Promise<ShipmentSummaryCompletedBreakdown>;
    loadCancelledBreakdown?: () => Promise<ShipmentSummaryCancelledBreakdown>;
    /**
     * Lightweight live stage-count + vessel-name SQL (master join, no SPD qty). When daily
     * is used, overlays planned/atLP/sailed/… counts and vessel lists so cards match the table.
     */
    liveStageCountsQuery?: string;
    liveStageCountsParams?: unknown[];
  },
): Promise<{
  summaryRow: Record<string, unknown>;
  totalCount: number;
  unplannedBreakdown: ShipmentSummaryUnplannedBreakdown;
  preplannedBreakdown: ShipmentSummaryPreplannedBreakdown;
  completedBreakdown: ShipmentSummaryCompletedBreakdown;
  cancelledBreakdown: ShipmentSummaryCancelledBreakdown;
  source: ShipmentSummaryLoadSource;
}> {
  const liveLoadStartedAt = Date.now();
  const epoch = shipmentListCachesEpoch;
  const registerSummaryKeepWarm = () => {
    SUMMARY_KEEP_WARM.register(
      opts.cacheKey,
      async () => {
        SUMMARY_CACHE.delete(opts.cacheKey);
        await loadShipmentSummaryBundle(req, opts);
      },
      Date.now() - liveLoadStartedAt,
    );
  };

  const emptyPreplanned: ShipmentSummaryPreplannedBreakdown = {
    contractRows: 0,
    groupCount: 0,
    totalTableRows: 0,
    contractQtyKg: 0,
    outstandingQtyKg: 0,
  };
  const emptyCompleted: ShipmentSummaryCompletedBreakdown = {
    contractRows: 0,
    totalTableRows: 0,
    contractQtyKg: 0,
    outstandingQtyKg: 0,
  };
  const emptyCancelled: ShipmentSummaryCancelledBreakdown = {
    contractRows: 0,
    totalTableRows: 0,
    contractQtyKg: 0,
    outstandingQtyKg: 0,
  };
  const loadPreplanned = opts.loadPreplannedBreakdown ?? (async () => emptyPreplanned);
  const loadCompleted = opts.loadCompletedBreakdown ?? (async () => emptyCompleted);
  const loadCancelled = opts.loadCancelledBreakdown ?? (async () => emptyCancelled);

  /** Unplanned is PO-only — no execution vessels. Normalize without a second DB round-trip. */
  const normalizeSummaryRow = (summaryRow: Record<string, unknown>): Record<string, unknown> => ({
    ...summaryRow,
    unplanned_vessel_names: Array.isArray(summaryRow.unplanned_vessel_names)
      ? summaryRow.unplanned_vessel_names
      : [],
  });

  /**
   * Cache first, then the daily rollup.
   *
   * This read used to sit *after* the daily branch, so whenever the daily rollup was eligible
   * the branch returned before the cache was ever consulted: SUMMARY_CACHE was written on every
   * request and read on none. Each call re-ran the two daily queries plus the live stage-count
   * overlay, which is why the Shipments summary stayed ~3.3s even with the warmer populating the
   * exact key the page asks for.
   *
   * CACHE_TTL_MS is only a safety net for changes that miss a write path. Every shipment /
   * SAP / Preplanned write still clears these caches through registerListCacheInvalidator.
   * The live stage-count overlay is at most CACHE_TTL_MS old on the daily path, instead of
   * being recomputed per request.
   */
  const cached = SUMMARY_CACHE.get(opts.cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    SUMMARY_KEEP_WARM.touch(opts.cacheKey);
    const [unplannedBreakdown, preplannedBreakdown, completedBreakdown, cancelledBreakdown] =
      await Promise.all([
        opts.loadUnplannedBreakdown(),
        loadPreplanned(),
        loadCompleted(),
        loadCancelled(),
      ]);
    return {
      summaryRow: overlayHybridBacklogCountsOnSummaryRow(
        normalizeSummaryRow(cached.summaryRow),
        unplannedBreakdown,
        preplannedBreakdown,
      ),
      totalCount: cached.totalCount,
      unplannedBreakdown,
      preplannedBreakdown,
      completedBreakdown,
      cancelledBreakdown,
      source: 'cache',
    };
  }
  if (cached) SUMMARY_CACHE.delete(opts.cacheKey);

  const filters = buildShipmentPipelineDailyFilterInput(req);
  if (isPipelineDailySummaryEligible(filters)) {
    const fromDaily = await loadShipmentSummaryFromDaily(toPipelineDailySummaryScope(filters));
    if (fromDaily) {
      let summaryRow = normalizeSummaryRow(fromDaily.summaryRow);
      let totalCount = fromDaily.totalCount;
      // Overlay live execution stage counts + vessel names so cards match the
      // live status-filtered table when the daily rollup is stale.
      if (opts.liveStageCountsQuery) {
        try {
          const liveRes = await query(
            opts.liveStageCountsQuery,
            opts.liveStageCountsParams ?? opts.params,
          );
          const liveRow = (liveRes.rows[0] || {}) as Record<string, unknown>;
          summaryRow = overlayShipmentDailySummaryLiveStageCounts(summaryRow, liveRow);
          totalCount = Number(summaryRow.total_count ?? totalCount) || totalCount;
        } catch (err) {
          logger.warn(
            'Shipment live stage-count overlay failed; using daily snapshot counts',
            err,
          );
        }
      }
      // Live hybrid counts for Unplanned + Preplanned cards — daily SUM can be stale or
      // diverge from the hybrid table (e.g. preplanned moves, execution rows).
      const [unplannedBreakdown, preplannedBreakdown, completedBreakdown, cancelledBreakdown] =
        await Promise.all([
          opts.loadUnplannedBreakdown(),
          loadPreplanned(),
          loadCompleted(),
          loadCancelled(),
        ]);
      summaryRow = overlayHybridBacklogCountsOnSummaryRow(
        summaryRow,
        unplannedBreakdown,
        preplannedBreakdown,
      );
      if (epoch === shipmentListCachesEpoch) {
        SUMMARY_CACHE.set(opts.cacheKey, {
          summaryRow,
          totalCount,
          expiresAt: Date.now() + CACHE_TTL_MS,
        });
        evictMapIfNeeded(SUMMARY_CACHE, MAX_CACHE_ENTRIES);
      }
      registerSummaryKeepWarm();
      return {
        summaryRow,
        totalCount,
        unplannedBreakdown,
        preplannedBreakdown,
        completedBreakdown,
        cancelledBreakdown,
        source: 'daily',
      };
    }
  }


  const [loaded, unplannedBreakdown, preplannedBreakdown, completedBreakdown, cancelledBreakdown] =
    await Promise.all([
      loadShipmentListSummary(opts.summaryCountQuery, opts.params, opts.cacheKey),
      opts.loadUnplannedBreakdown(),
      loadPreplanned(),
      loadCompleted(),
      loadCancelled(),
    ]);
  // Combined summary SQL already includes stage counts + vessel name arrays.
  const summaryRow = overlayHybridBacklogCountsOnSummaryRow(
    normalizeSummaryRow(loaded.summaryRow),
    unplannedBreakdown,
    preplannedBreakdown,
  );
  if (epoch === shipmentListCachesEpoch) {
    SUMMARY_CACHE.set(opts.cacheKey, {
      summaryRow,
      totalCount: loaded.totalCount,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    evictMapIfNeeded(SUMMARY_CACHE, MAX_CACHE_ENTRIES);
  }
  registerSummaryKeepWarm();
  return {
    summaryRow,
    totalCount: loaded.totalCount,
    unplannedBreakdown,
    preplannedBreakdown,
    completedBreakdown,
    cancelledBreakdown,
    source: 'live',
  };
}

function evictMapIfNeeded(map: Map<string, { expiresAt: number }>, max: number): void {
  const now = Date.now();
  for (const [key, entry] of map.entries()) {
    if (entry.expiresAt <= now) map.delete(key);
  }
  if (map.size <= max) return;
  const sorted = [...map.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt);
  const removeCount = map.size - max;
  for (let i = 0; i < removeCount; i += 1) {
    map.delete(sorted[i][0]);
  }
}

/** The in-memory part of the invalidation only: what THIS process holds. No database write, no signal to other nodes. */
function clearShipmentsListMemoryCaches(): void {
  shipmentListCachesEpoch += 1;
  PAGE_CACHE.clear();
  // Hybrid list keeps its own cache (see listCacheRegistry) - clear it too, or an edit
  // leaves the default ALL view serving pre-edit rows.
  invalidateRegisteredListCaches();
  COUNT_CACHE.clear();
  SUMMARY_CACHE.clear();
  OUTSTANDING_QTY_CACHE.clear();
  STATUS_CARD_QTY_CACHE.clear();
  ETC_NO_ATC_DUE_CACHE.clear();
  STATUS_CARD_QTY_IN_FLIGHT.clear();
  OUTSTANDING_QTY_IN_FLIGHT.clear();
  ETC_NO_ATC_DUE_IN_FLIGHT.clear();
}

/**
 * Another backend node took an edit and told us (cacheSync.service): clear and re-warm what THIS node holds. The snapshots and the pipeline summary are in the database, which
 * the node that took the edit has already marked; this node must not repeat that, nor broadcast again.
 */
export function invalidateShipmentsListCachesFromPeer(): void {
  clearShipmentsListMemoryCaches();
  PAGE_KEEP_WARM.rewarmRecentlyUsed();
  SUMMARY_KEEP_WARM.rewarmRecentlyUsed();
}

export function invalidateShipmentsListCache(options?: { refreshOilLoss?: boolean }): void {
  clearShipmentsListMemoryCaches();
  // HA: the other backend nodes hold their own copies of these caches.
  broadcastCacheInvalidation('shipments');
  markPipelineDailySummaryStale(['shipment']).catch(() => {});
  // Oil Loss reads shipment quantities (sfal/sfbd/delivered/receive). Mark the snapshot
  // stale and rebuild it in the background; the page keeps serving the last snapshot.
  // SAP import passes refreshOilLoss: false and rebuilds only after qty_move commits,
  // because the Oil Loss query reads that snapshot.
  if (options?.refreshOilLoss !== false) {
    import('./oilLoss.service')
      .then(({ invalidateOilLossCache }) => invalidateOilLossCache())
      .catch(() => {});
  }
  // Rebuild the recently used pages in the background so the next viewer after an
  // edit is served from memory instead of paying the full query cost.
  PAGE_KEEP_WARM.rewarmRecentlyUsed();
  SUMMARY_KEEP_WARM.rewarmRecentlyUsed();
}

function attachShipmentExecutionTradeCycleDays(
  row: ShipmentListRow,
  todayMid: Date,
): void {
  row.trade_cycle_days = computePerfTradeCycleDaysForRow(
    {
      import_status: row.is_contract_sap_closed
        ? 'Close'
        : (row.contract_import_status ?? 'Open'),
      transport_mode: 'SEA',
      delivery_end_date: row.delivery_end_date,
      last_ata_vessel_complete_discharge: row.ata_vessel_complete_discharge,
      /*
       * ETC, not the loading-port ETA. The completion chain stopped accepting the latter on
       * 2026-09-17 - it records the vessel arriving to START loading - so feeding it here would
       * leave the column blank on every row without an ATC.
       */
      last_eta_vessel_complete_discharge:
        row.eta_vessel_complete_discharge ?? row.eta_discharge_complete,
    },
    todayMid,
  );
}

/**
 * Rows whose status the LIST SQL already decided (effective_status), kept by identity.
 *
 * normalizeShipmentListRows deletes effective_status once it has copied it into status, and the hybrid list normalizes the same row objects TWICE: once inside
 * fetchShipmentExecutionPage and again over the merged execution + backlog rows. The second pass found no effective_status and fell back to deriveShipmentStatus, which
 * reads the milestone dates alone. A grouped row the SQL had made COMPLETED (GR Close of every contract of the STO group, or its own-STO ATC; the "nothing outstanding"
 * arm that once did it was removed on 2026-11-11) therefore came out PLANNED whenever it carried an ETA - while the status cards, which filter on the SQL expression,
 * still listed it under Completed. Production, PO 1011003250 was the case: three FOB POs of one voyage read Planned in the table and were missing under the Planned card.
 */
const STATUS_DECIDED_BY_SQL = new WeakSet<object>();

export function normalizeShipmentListRows(rows: ShipmentListRow[]): ShipmentListRow[] {
  const todayMid = new Date();
  todayMid.setHours(0, 0, 0, 0);

  for (const row of rows) {
    if (String(row.row_kind ?? '').trim() === 'contract_backlog') {
      const statusUpper = String(row.status ?? '').trim().toUpperCase();
      if (
        statusUpper !== 'PREPLANNED'
        && statusUpper !== 'COMPLETED'
        && statusUpper !== 'CANCELLED'
      ) {
        row.status = 'UNPLANNED';
      }
      // Same Trade Cycle as Contract Performance (Open: ETA/ATC or today vs due end).
      row.trade_cycle_days = computePerfTradeCycleDaysForRow(row, todayMid);
      continue;
    }
    delete (row as { __filter_total?: unknown }).__filter_total;
    delete (row as { contract_numbers_from_join?: unknown }).contract_numbers_from_join;
    delete (row as { po_numbers_from_join?: unknown }).po_numbers_from_join;
    delete (row as { member_shipment_ids?: unknown }).member_shipment_ids;
    delete (row as { contract_count_from_join?: unknown }).contract_count_from_join;
    delete (row as { contract_ext_no_from_join?: unknown }).contract_ext_no_from_join;
    if (Object.prototype.hasOwnProperty.call(row, 'contract_ext_no_merged')) {
      row.contract_ext_no = row.contract_ext_no_merged as string | null;
      delete (row as { contract_ext_no_merged?: unknown }).contract_ext_no_merged;
    }
    if (Object.prototype.hasOwnProperty.call(row, 'po_numbers_merged')) {
      row.po_numbers = row.po_numbers_merged as string | null;
      delete (row as { po_numbers_merged?: unknown }).po_numbers_merged;
    }
    if (Object.prototype.hasOwnProperty.call(row, 'suppliers_linked')) {
      const linked = String(row.suppliers_linked ?? '').trim();
      if (linked) row.suppliers = linked;
      delete (row as { suppliers_linked?: unknown }).suppliers_linked;
    }

    if (mergeShipmentVesselFromSapRow(row)) {
      queueShipmentVesselSapBackfill(row);
    }

    const displayedSto = resolveContractLogisticsStoNumber(row.sto_number);
    row.sto_number = displayedSto === '-' ? null : displayedSto;

    /**
     * List SQL selects shipmentPageEffectiveStatusExpr (same ATA ladder as Section 1 cards).
     * Prefer that over a second JS derive.
     */
    const sqlEffective = String(row.effective_status ?? '').trim();
    if (sqlEffective) {
      row.status = sqlEffective.toUpperCase();
      STATUS_DECIDED_BY_SQL.add(row);
      delete (row as { effective_status?: unknown }).effective_status;
      delete (row as { group_status_floor?: unknown }).group_status_floor;
      delete (row as { group_active_status_count?: unknown }).group_active_status_count;
    } else if (STATUS_DECIDED_BY_SQL.has(row)) {
      // An earlier pass already took the status from the SQL and deleted effective_status. Deriving it again from the dates would drop what the SQL knew.
    } else if (String(row.status ?? '').trim().toUpperCase() === 'CANCELLED') {
      row.status = 'CANCELLED';
    } else {
      row.status = deriveShipmentStatus({
        eta_arrival_at_loading_port: row.eta_vessel_arrival_at_loading_port ?? row.eta_arrival,
        eta_berthed_at_loading_port: row.eta_vessel_berthed_at_loading_port ?? row.eta_berthed,
        eta_start_loading: row.eta_vessel_start_loading ?? row.eta_loading_start,
        eta_completed_loading: row.eta_vessel_completed_loading ?? row.eta_loading_complete,
        eta_sailed_from_loading_port: row.eta_vessel_sailed_from_loading_port ?? row.eta_sailed,
        eta_arrive_at_discharge_port: row.eta_vessel_arrive_at_discharge_port ?? row.eta_discharge_arrival,
        eta_berthed_at_discharge_port: row.eta_vessel_berthed_at_discharge_port ?? row.eta_discharge_berthed,
        eta_start_discharging: row.eta_vessel_start_discharging ?? row.eta_discharge_start,
        eta_complete_discharge: row.eta_vessel_complete_discharge ?? row.eta_discharge_complete,
        ata_arrival_at_loading_port: row.ata_vessel_arrival_at_loading_port,
        ata_berthed_at_loading_port: row.ata_vessel_berthed_at_loading_port,
        ata_start_loading: row.ata_vessel_start_loading,
        ata_completed_loading: row.ata_vessel_completed_loading,
        ata_sailed_from_loading_port: row.ata_vessel_sailed_from_loading_port,
        ata_arrive_at_discharge_port: row.ata_vessel_arrive_at_discharge_port,
        ata_berthed_at_discharge_port: row.ata_vessel_berthed_at_discharge_port,
        ata_start_discharging: row.ata_vessel_start_discharging,
        ata_complete_discharge: row.ata_vessel_complete_discharge,
        contract_import_status: row.is_contract_sap_closed
          ? 'Close'
          : row.contract_import_status,
        quantity_delivered: row.quantity_delivered,
        quantity_delivered_klip: row.quantity_delivered_klip,
        quantity_delivered_sap: row.quantity_delivered_sap,
      });

      delete (row as { group_status_floor?: unknown }).group_status_floor;
      delete (row as { group_active_status_count?: unknown }).group_active_status_count;
    }

    attachShipmentExecutionTradeCycleDays(row, todayMid);
  }
  return rows;
}

/*
 * The Jetty columns are part of the shell on purpose. The hydrate pass (skipSapJoin=false) carries them
 * too, but the client merges only a fixed list of qty / port / vessel fields from it, so a column that is
 * missing here stays empty and the badge reads "Not Sent" for an STO JPS already holds (MULIA VII,
 * SUBMITTED / Pending, 2026-10-02). The lookup is one indexed read of jps_shipping_instructions per page
 * row, not a sap_processed_data join, so it does not cost the shell its first-paint speed.
 */
const LIST_PAGE_SELECT_SHELL = `
      SELECT
        sp.*,
        mv.vessel_name_master,
        ${shipmentPageEffectiveStatusExpr('sp')} AS effective_status,
${SHIPMENT_LIST_JPS_SELECT_SQL}
      FROM shipment_page sp
      ${SHIPMENT_LIST_JPS_JOIN_SQL}
      ${SHIPMENT_LIST_MASTER_VESSEL_LATERAL_JOIN_SHELL}`;

const LIST_PAGE_SELECT = `
      SELECT
        sp.*,
        ${shipmentListPageQtySelectSql('sp')},
        COALESCE(
          CASE
            WHEN COALESCE(sp.is_contract_sap_closed, FALSE) IS TRUE THEN
              NULLIF(TRIM(slpa.sap_loading_ports), '')
            ELSE
              NULLIF(TRIM(sp.loading_ports_klip), '')
          END,
          CASE
            WHEN COALESCE(sp.is_contract_sap_closed, FALSE) IS TRUE THEN
              NULLIF(TRIM(sp.loading_ports_klip), '')
            ELSE
              NULLIF(TRIM(slpa.sap_loading_ports), '')
          END,
          NULLIF(TRIM(sp.port_of_loading), '')
        ) AS loading_ports,
        COALESCE(
          NULLIF(TRIM(sp.discharge_port_b2b_child), ''),
          CASE
            WHEN COALESCE(sp.is_contract_sap_closed, FALSE) IS TRUE THEN
              NULLIF(TRIM(sdpa.sap_discharge_ports), '')
            ELSE
              NULLIF(TRIM(sp.discharge_ports_klip), '')
          END,
          CASE
            WHEN COALESCE(sp.is_contract_sap_closed, FALSE) IS TRUE THEN
              NULLIF(TRIM(sp.discharge_ports_klip), '')
            ELSE
              NULLIF(TRIM(sdpa.sap_discharge_ports), '')
          END,
          NULLIF(TRIM(sp.port_of_discharge), '')
        ) AS discharge_ports,
        slpa.sap_loading_ports,
        sdpa.sap_discharge_ports,
        NULLIF(TRIM(slpa.sap_loading_ports), '') AS sap_vessel_loading_port_1,
        NULLIF(TRIM(sdpa.sap_discharge_ports), '') AS sap_vessel_discharge_port,
        COALESCE(sl.incoterm, sp.incoterm) AS incoterm,
        sl.b2b_flag AS b2b_flag,
        sl.source_type AS source_type,
        COALESCE(cex.contract_ext_no, sp.contract_ext_no) AS contract_ext_no_merged,
        ${sqlMergedPoNumbers('pna', 'sp')} AS po_numbers_merged,
        ${sqlSapQtySharedAcrossShipments('sp.sto_key', 'sp.contract_numbers')} AS sap_qty_shared,
        sl.vessel_name_sap,
        sl.vessel_code_sap,
        sl.vessel_owner_sap,
        mv.vessel_name_master,
        ${shipmentPageEffectiveStatusExpr('sp')} AS effective_status,
${SHIPMENT_LIST_JPS_SELECT_SQL}
      ${SHIPMENT_LIST_STO_JOIN_SQL}
      ${SHIPMENT_LIST_JPS_JOIN_SQL}
      ${SHIPMENT_LIST_MASTER_VESSEL_LATERAL_JOIN}`;

/** Final SELECT when rows are pre-enriched in shipment_page (qty sort path). */
const LIST_PAGE_SELECT_ENRICHED = `
      SELECT
        sp.*,
        COALESCE(
          CASE
            WHEN COALESCE(sp.is_contract_sap_closed, FALSE) IS TRUE THEN
              NULLIF(TRIM(slpa.sap_loading_ports), '')
            ELSE
              NULLIF(TRIM(sp.loading_ports_klip), '')
          END,
          CASE
            WHEN COALESCE(sp.is_contract_sap_closed, FALSE) IS TRUE THEN
              NULLIF(TRIM(sp.loading_ports_klip), '')
            ELSE
              NULLIF(TRIM(slpa.sap_loading_ports), '')
          END,
          NULLIF(TRIM(sp.port_of_loading), '')
        ) AS loading_ports,
        COALESCE(
          NULLIF(TRIM(sp.discharge_port_b2b_child), ''),
          CASE
            WHEN COALESCE(sp.is_contract_sap_closed, FALSE) IS TRUE THEN
              NULLIF(TRIM(sdpa.sap_discharge_ports), '')
            ELSE
              NULLIF(TRIM(sp.discharge_ports_klip), '')
          END,
          CASE
            WHEN COALESCE(sp.is_contract_sap_closed, FALSE) IS TRUE THEN
              NULLIF(TRIM(sp.discharge_ports_klip), '')
            ELSE
              NULLIF(TRIM(sdpa.sap_discharge_ports), '')
          END,
          NULLIF(TRIM(sp.port_of_discharge), '')
        ) AS discharge_ports,
        slpa.sap_loading_ports,
        sdpa.sap_discharge_ports,
        NULLIF(TRIM(slpa.sap_loading_ports), '') AS sap_vessel_loading_port_1,
        NULLIF(TRIM(sdpa.sap_discharge_ports), '') AS sap_vessel_discharge_port,
        COALESCE(sl.incoterm, sp.incoterm) AS incoterm,
        COALESCE(sp.b2b_flag_resolved, sl.b2b_flag) AS b2b_flag,
        sl.source_type AS source_type,
        COALESCE(sp.contract_ext_no_resolved, sp.contract_ext_no) AS contract_ext_no_merged,
        ${sqlMergedPoNumbers('pna', 'sp')} AS po_numbers_merged,
        ${sqlSapQtySharedAcrossShipments('sp.sto_key', 'sp.contract_numbers')} AS sap_qty_shared,
        sl.vessel_name_sap,
        sl.vessel_code_sap,
        sl.vessel_owner_sap,
        mv.vessel_name_master,
        ${shipmentPageEffectiveStatusExpr('sp')} AS effective_status,
${SHIPMENT_LIST_JPS_SELECT_SQL}
      FROM shipment_page sp
      LEFT JOIN sap_latest sl ON sl.sto_key::text = sp.sto_key::text
      LEFT JOIN sap_loading_ports_agg slpa ON slpa.sto_key::text = sp.sto_key::text
      LEFT JOIN sap_discharge_ports_agg sdpa ON sdpa.sto_key::text = sp.sto_key::text
      LEFT JOIN po_numbers_agg pna ON pna.sto_key::text = sp.sto_key::text
      ${SHIPMENT_LIST_JPS_JOIN_SQL}
      ${SHIPMENT_LIST_MASTER_VESSEL_LATERAL_JOIN}`;

/** Single round-trip list query: page rows + __filter_total (C). */
export async function buildShipmentListPageQuery(
  ctx: ShipmentListQueryContext,
  limit: number,
  offset: number,
): Promise<{ text: string; params: unknown[] }> {
  return buildShipmentListPageCore(ctx, limit, offset, { inlineCount: true });
}

/** Enriched page rows (SAP qty, contract ext no, outstanding) without __filter_total. */
export async function buildShipmentListEnrichedPageQuery(
  ctx: ShipmentListQueryContext,
  limit: number,
  offset: number,
): Promise<{ text: string; params: unknown[] }> {
  return buildShipmentListPageCore(ctx, limit, offset, { inlineCount: false });
}

/** Live COUNT on filtered_shipments with toolbar + status card filters (ignores STO snapshot paging). */
export function buildShipmentListStatusFilteredCountQuery(
  ctx: ShipmentListQueryContext,
): { text: string; params: unknown[] } {
  const base = ctx.countShipmentBaseCteSql ?? ctx.shipmentBaseCteSql;
  return {
    text: `${base},
      filtered_shipments AS (
        SELECT sb.*
        FROM shipment_base sb
        WHERE 1=1 ${ctx.outerSql}
          AND COALESCE(sb.sap_presence, 'PRESENT') = 'PRESENT'
      )
      SELECT COUNT(*)::bigint AS c FROM filtered_shipments`,
    params: [...ctx.innerParams, ...ctx.outerParams],
  };
}

/** When the page query returns zero rows, total still needed for pagination UI. */
export function buildShipmentListEmptyCountQuery(
  ctx: ShipmentListQueryContext,
): { text: string; params: unknown[] } {
  if (ctx.usesStoKeyPaging) {
    const beforePaged = ctx.shipmentBaseCteSql.split(/,\s*paged_sto AS\s*\(/)[0];
    return {
      text: `${beforePaged}
      SELECT COUNT(*)::bigint AS c FROM ranked_sto`,
      params: [...ctx.innerParams],
    };
  }
  return {
    text: `${ctx.shipmentBaseCteSql},
      filtered_shipments AS (
        SELECT sb.*
        FROM shipment_base sb
        WHERE 1=1 ${ctx.outerSql}
          AND COALESCE(sb.sap_presence, 'PRESENT') = 'PRESENT'
      )
      SELECT COUNT(*)::bigint AS c FROM filtered_shipments`,
    params: [...ctx.innerParams, ...ctx.outerParams],
  };
}

function cacheFilteredTotal(filterCacheKey: string, total: number): void {
  COUNT_CACHE.set(buildShipmentListCountCacheKey(filterCacheKey), {
    total,
    expiresAt: Date.now() + CACHE_TTL_MS,
  });
  evictMapIfNeeded(COUNT_CACHE, MAX_CACHE_ENTRIES);
}

/** Seed the filtered total from a pre-resolved source (e.g. the stage snapshot). */
export function seedShipmentListFilteredTotal(filterCacheKey: string, total: number): void {
  cacheFilteredTotal(filterCacheKey, total);
}

/** Reuse filtered total from a recent shell/hydrate request (same toolbar scope). */
export function getCachedFilteredTotal(filterCacheKey: string): number | null {
  const key = buildShipmentListCountCacheKey(filterCacheKey);
  const cached = COUNT_CACHE.get(key);
  if (cached && Date.now() < cached.expiresAt) return cached.total;
  if (cached) COUNT_CACHE.delete(key);
  return null;
}

/** Page rows only — caller supplies total from COUNT_CACHE or a follow-up count query. */
export async function buildShipmentListPageQueryWithoutInlineCount(
  ctx: ShipmentListQueryContext,
  limit: number,
  offset: number,
): Promise<{ text: string; params: unknown[] }> {
  return buildShipmentListPageCore(ctx, limit, offset, { inlineCount: false });
}

// SAP hydrate, live summary, OS strip, and ALL-hybrid hydrate share
// runSerializedShipmentHeavyQuery so they never stampede the pool. Compact skipSapJoin
// shells stay off this queue so the table can paint while those jobs wait. Same-key
// hydrate requests still single-flight.
const HYDRATE_INFLIGHT = new Map<string, Promise<{ rows: ShipmentListRow[]; total: number }>>();

function loadShipmentListPageSerialized(
  ctx: ShipmentListQueryContext,
  page: number,
  limit: number,
): Promise<{ rows: ShipmentListRow[]; total: number }> {
  const existing = HYDRATE_INFLIGHT.get(ctx.cacheKey);
  if (existing) return existing;
  const run = runSerializedShipmentHeavyQuery(`hydrate:${ctx.cacheKey}`, () =>
    runShipmentListPageQuery(ctx, page, limit),
  ).finally(() => {
    HYDRATE_INFLIGHT.delete(ctx.cacheKey);
  });
  HYDRATE_INFLIGHT.set(ctx.cacheKey, run);
  return run;
}

async function loadShipmentListPage(
  ctx: ShipmentListQueryContext,
  page: number,
  limit: number,
): Promise<{ rows: ShipmentListRow[]; total: number }> {
  const cached = PAGE_CACHE.get(ctx.cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return { rows: cached.rows, total: cached.total };
  }
  if (cached) PAGE_CACHE.delete(ctx.cacheKey);

  if (!ctx.skipSapJoin) {
    return loadShipmentListPageSerialized(ctx, page, limit);
  }
  return runShipmentListPageQuery(ctx, page, limit);
}

async function runShipmentListPageQuery(
  ctx: ShipmentListQueryContext,
  page: number,
  limit: number,
): Promise<{ rows: ShipmentListRow[]; total: number }> {
  // A queued hydration may have been satisfied by an identical run that finished
  // while it waited; serve the cache instead of re-running the query.
  const cached = PAGE_CACHE.get(ctx.cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return { rows: cached.rows, total: cached.total };
  }

  const offset = (page - 1) * limit;
  const cachedTotal = getCachedFilteredTotal(ctx.filterCacheKey);
  // Prefer a seeded/cached status-filtered total (e.g. stage-snapshot gate COUNT) so we do not
  // re-scan filtered_shipments on every card page load.
  const needsLiveCount =
    Boolean(ctx.useLiveStatusFilteredCount && ctx.tableStatusFilter) && cachedTotal == null;
  const { text, params } = await (cachedTotal != null && !needsLiveCount
    ? buildShipmentListPageQueryWithoutInlineCount(ctx, limit, offset)
    : buildShipmentListPageQuery(ctx, limit, offset));
  const result = await query(text, params);

  let total = needsLiveCount ? 0 : (cachedTotal ?? 0);
  if (needsLiveCount) {
    const { text: countText, params: countParams } = buildShipmentListStatusFilteredCountQuery(ctx);
    const countRes = await query(countText, countParams);
    total = parseInt(String(countRes.rows[0]?.c ?? '0'), 10) || 0;
    cacheFilteredTotal(ctx.filterCacheKey, total);
  } else if (cachedTotal == null) {
    if (result.rows.length > 0) {
      const raw = (result.rows[0] as { __filter_total?: unknown }).__filter_total;
      total = parseInt(String(raw ?? '0'), 10) || 0;
    } else {
      const { text: countText, params: countParams } = buildShipmentListEmptyCountQuery(ctx);
      const countRes = await query(countText, countParams);
      total = parseInt(String(countRes.rows[0]?.c ?? '0'), 10) || 0;
    }
    cacheFilteredTotal(ctx.filterCacheKey, total);
  }
  const rows = normalizeShipmentListRows(result.rows as ShipmentListRow[]);

  PAGE_CACHE.set(ctx.cacheKey, { rows, total, expiresAt: Date.now() + CACHE_TTL_MS });
  evictMapIfNeeded(PAGE_CACHE, MAX_CACHE_ENTRIES);
  // Remember how to re-run this exact load so the background warmer can refresh it
  // ahead of expiry / after invalidation. `ctx` is a plain built query context.
  PAGE_KEEP_WARM.register(ctx.cacheKey, async () => {
    PAGE_CACHE.delete(ctx.cacheKey);
    COUNT_CACHE.delete(ctx.filterCacheKey);
    await loadShipmentListPage(ctx, page, limit);
  });
  return { rows, total };
}

export async function resolveShipmentsListForRequest(
  req: AuthRequest,
  ctx: ShipmentListQueryContext,
): Promise<ShipmentListResponseData> {
  const { page = 1, limit = 20 } = req.query;
  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.max(1, Math.min(500, Number(limit) || 20));

  // Request-path access only (the background refresher must not keep itself alive).
  PAGE_KEEP_WARM.touch(ctx.cacheKey);
  const { rows, total } = await loadShipmentListPage(ctx, pageNum, limitNum);

  return {
    shipments: rows,
    pagination: {
      total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.ceil(total / limitNum) || 0,
    },
  };
}
