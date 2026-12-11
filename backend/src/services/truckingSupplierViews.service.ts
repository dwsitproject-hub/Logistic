import { query } from '../database/connection';
import { AuthRequest } from '../middleware/auth';
import { parseColumnFiltersQuery, type ColumnFilterPayload } from '../utils/contractListFilters';
import { TRUCKING_LIST_CONTRACT_EXT_NO_FULL } from '../utils/truckingListSelectSql';
import { sqlWbActualRowIncludedPredicate } from '../utils/truckingWbActualSumSql';
import { registerListCacheInvalidator } from '../utils/listCacheRegistry';
import type { DailyIncomingWindow } from '../utils/truckingDailyIncoming';
import {
  resolveTruckingSnapshotWhere,
  toPipelineDailySummaryScope,
  type PipelineDailySummaryFilterInput,
} from './pipelineDailySummary.service';

/**
 * Trucking "By Supplier" and "Daily Incoming", answered from `trucking_list_stage_snapshot` (the table the status cards and the By PO paging already
 * read) instead of paging the whole live list: the snapshot holds each PO's stage, Contract Qty and OS, so the OS here is the table's own.
 *
 * Only the toolbar scope is expressible there (dates, Region/Plant, Product, Incoterm, Supplier). A request with anything else - search, Late Indicator,
 * Source, STO / contract, another column filter - answers `snapshot: false` and the page falls back to the live path; a wrong figure from a filter the
 * snapshot ignores is worse than a slow one.
 */

export const SUPPLIER_VIEW_OPEN_EXCLUDED_STAGES = ['COMPLETED', 'CANCELLED'] as const;
const SUPPORTED_COLUMN_FILTERS = new Set(['product', 'incoterm', 'supplier']);
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 60;

type Cached<T> = { expiresAt: number; value: T };
const cache = new Map<string, Cached<unknown>>();
const inFlight = new Map<string, Promise<unknown>>();
registerListCacheInvalidator(() => cache.clear());

async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key) as Cached<T> | undefined;
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const running = inFlight.get(key) as Promise<T> | undefined;
  if (running) return running;
  const p = load()
    .then((value) => {
      cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, value });
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
      return value;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

function readMulti(cf: ColumnFilterPayload, key: string): { values: string[]; includeBlank: boolean } {
  const f = cf[key];
  if (!f || f.type !== 'multi') return { values: [], includeBlank: false };
  return { values: (f.values ?? []).map(String).filter(Boolean), includeBlank: Boolean(f.includeBlank) };
}

/** True when the request carries a filter the snapshot cannot express. */
export function requestNeedsLivePath(q: Record<string, unknown>): boolean {
  const str = (k: string) => String(q[k] ?? '').trim();
  if (str('search').length >= 2) return true;
  if (str('lateIndicator') && str('lateIndicator').toUpperCase() !== 'ALL') return true;
  if (str('sourceType') && str('sourceType').toUpperCase() !== 'ALL') return true;
  if (str('sto') || str('contract') || str('location') || str('loadingLocation') || str('unloadingLocation')) return true;
  const cf = parseColumnFiltersQuery(q.columnFilters);
  return Object.keys(cf).some((k) => !SUPPORTED_COLUMN_FILTERS.has(k) && cf[k] != null && typeof cf[k] === 'object');
}

function scopeFromRequest(req: AuthRequest) {
  const q = (req.query ?? {}) as Record<string, unknown>;
  const plantRaw = q.plant;
  const plants = (Array.isArray(plantRaw) ? plantRaw : plantRaw ? [plantRaw] : []).map((v) => String(v).trim()).filter(Boolean);
  const colFilters = parseColumnFiltersQuery(q.columnFilters);
  const filters: PipelineDailySummaryFilterInput = {
    dateFrom: q.dateFrom != null ? String(q.dateFrom) : undefined,
    dateTo: q.dateTo != null ? String(q.dateTo) : undefined,
    plants,
    colFilters,
  };
  return { scope: toPipelineDailySummaryScope(filters), supplier: readMulti(colFilters, 'supplier'), key: JSON.stringify([q.dateFrom, q.dateTo, plants, colFilters]) };
}

export type SupplierViewRow = {
  id: string;
  supplier: string | null;
  group_name: string | null;
  incoterm: string | null;
  status: string;
  contract_number: string | null;
  contract_ext_no: string | null;
  po_number: string | null;
  trucking_owner: string | null;
  contract_date: string | null;
  delivery_end_date: string | null;
  cargo_readiness_date: string | null;
  ata_end_date: string | null;
  contract_qty: number | null;
  outstanding_quantity: number | null;
};

/** Open Franco / Loco POs of the scope, one row per PO, with the display fields of the By Supplier tree. */
export async function loadSupplierViewRows(req: AuthRequest): Promise<{ snapshot: false } | { snapshot: true; rows: SupplierViewRow[] }> {
  if (requestNeedsLivePath((req.query ?? {}) as Record<string, unknown>)) return { snapshot: false };
  const { scope, supplier, key } = scopeFromRequest(req);
  return cached(`supplier:${key}`, async () => {
    const where = await resolveTruckingSnapshotWhere(scope, supplier);
    if (!where) return { snapshot: false as const };
    const extra = `stage NOT IN ('COMPLETED','CANCELLED') AND incoterm IN ('FRC','LCO')`;
    const whereSql = where.whereSql ? `${where.whereSql} AND ${extra}` : `WHERE ${extra}`;
    const res = await query(
      `WITH sn AS (
         SELECT operation_id, stage, incoterm, supplier, contract_date, contract_qty, outstanding_quantity, late_due_date, late_ata_date
           FROM trucking_list_stage_snapshot
           ${whereSql}
       )
       SELECT sn.operation_id::text AS id,
              sn.supplier,
              c.group_name,
              sn.incoterm,
              sn.stage AS status,
              c.contract_id AS contract_number,
              ${TRUCKING_LIST_CONTRACT_EXT_NO_FULL} AS contract_ext_no,
              c.po_number,
              t.trucking_owner,
              NULLIF(sn.contract_date, DATE '1970-01-01')::text AS contract_date,
              sn.late_due_date::text AS delivery_end_date,
              t.cargo_readiness_date::text AS cargo_readiness_date,
              sn.late_ata_date::text AS ata_end_date,
              sn.contract_qty::float8 AS contract_qty,
              sn.outstanding_quantity::float8 AS outstanding_quantity
         FROM sn
         JOIN trucking_operations t ON t.id = sn.operation_id
         JOIN contracts c ON c.id = t.contract_id`,
      where.params,
    );
    return { snapshot: true as const, rows: res.rows as SupplierViewRow[] };
  });
}

export type DailyIncomingSupplierRow = {
  supplier: string | null;
  group: string | null;
  osKg: number;
  mtdKg: number;
  ytdKg: number;
  dailyKg: Record<string, number>;
};

/**
 * Per Supplier + Group: OS of the open POs, and the WB qty received (MTD, YTD up to the window's last day, and each day of the window). The WB rows are scoped
 * by the same rule as the list's Receive Qty (no legacy-empty + STO double count).
 */
export async function loadDailyIncomingSummary(
  req: AuthRequest,
  window: DailyIncomingWindow,
): Promise<{ snapshot: false } | { snapshot: true; rows: DailyIncomingSupplierRow[] }> {
  if (requestNeedsLivePath((req.query ?? {}) as Record<string, unknown>)) return { snapshot: false };
  const { scope, supplier, key } = scopeFromRequest(req);
  return cached(`daily:${key}:${window.from}:${window.to}`, async () => {
    const where = await resolveTruckingSnapshotWhere(scope, supplier);
    if (!where) return { snapshot: false as const };
    const scopeCte = `scope AS (
         SELECT sn.operation_id, sn.supplier, c.group_name, sn.stage, sn.outstanding_quantity
           FROM (SELECT operation_id, supplier, stage, outstanding_quantity FROM trucking_list_stage_snapshot ${where.whereSql}) sn
           JOIN trucking_operations t ON t.id = sn.operation_id
           JOIN contracts c ON c.id = t.contract_id
       )`;
    const n = where.params.length;
    const [osRes, inRes] = await Promise.all([
      query(
        `WITH ${scopeCte}
         SELECT supplier, group_name AS grp,
                COALESCE(SUM(GREATEST(0, outstanding_quantity)) FILTER (WHERE stage NOT IN ('COMPLETED','CANCELLED')), 0)::float8 AS os_kg
           FROM scope GROUP BY supplier, group_name`,
        where.params,
      ),
      query(
        `WITH ${scopeCte}
         SELECT sc.supplier, sc.group_name AS grp, da.progress_date::text AS day,
                COALESCE(SUM(COALESCE(da.quantity_receive_kg, 0)), 0)::float8 AS qty_kg
           FROM scope sc
           JOIN trucking_daily_actuals da ON da.trucking_operation_id = sc.operation_id
          WHERE da.progress_date >= LEAST($${n + 1}::date, $${n + 2}::date)
            AND da.progress_date <= $${n + 3}::date
            AND ${sqlWbActualRowIncludedPredicate('da', 'da.trucking_operation_id')}
          GROUP BY sc.supplier, sc.group_name, da.progress_date`,
        [...where.params, window.ytdStart, window.from, window.to],
      ),
    ]);

    const rows = new Map<string, DailyIncomingSupplierRow>();
    const row = (s: string | null, g: string | null) => {
      const k = `${s ?? ''}\u0001${g ?? ''}`;
      let r = rows.get(k);
      if (!r) {
        r = { supplier: s, group: g, osKg: 0, mtdKg: 0, ytdKg: 0, dailyKg: {} };
        rows.set(k, r);
      }
      return r;
    };
    for (const o of osRes.rows as Array<{ supplier: string | null; grp: string | null; os_kg: number }>) row(o.supplier, o.grp).osKg += Number(o.os_kg) || 0;
    for (const i of inRes.rows as Array<{ supplier: string | null; grp: string | null; day: string; qty_kg: number }>) {
      const r = row(i.supplier, i.grp);
      const qty = Number(i.qty_kg) || 0;
      r.ytdKg += qty;
      if (i.day >= window.mtdStart) r.mtdKg += qty;
      if (i.day >= window.from && i.day <= window.to) r.dailyKg[i.day] = (r.dailyKg[i.day] ?? 0) + qty;
    }
    return { snapshot: true as const, rows: [...rows.values()] };
  });
}
