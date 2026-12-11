import { query } from '../database/connection';
import { sqlWbActualRowIncludedPredicate } from '../utils/truckingWbActualSumSql';
import type { DailyIncomingWindow } from '../utils/truckingDailyIncoming';

/**
 * Qty received at the mill (WB Netto EUP, trucking_daily_actuals.quantity_receive_kg) per trucking operation and day, for the Trucking
 * "Daily Incoming" view. The operations are the ones the page's own list returned, so every filter of the page already applies; the WB rows are
 * scoped by the same rule the list uses for its Receive Qty (no legacy-empty + STO double count).
 *
 * Per operation: the qty of each day in the window, the month-to-date and the year-to-date up to the window's last day (kg).
 */
export type OperationIncoming = { daily: Record<string, number>; mtdKg: number; ytdKg: number };

export async function getTruckingDailyIncoming(
  operationIds: string[],
  window: DailyIncomingWindow,
): Promise<Record<string, OperationIncoming>> {
  const ids = [...new Set(operationIds.map((s) => String(s ?? '').trim()).filter(Boolean))];
  const out: Record<string, OperationIncoming> = {};
  if (ids.length === 0) return out;

  const res = await query(
    `SELECT da.trucking_operation_id::text AS operation_id,
            da.progress_date::text AS day,
            COALESCE(SUM(COALESCE(da.quantity_receive_kg, 0)), 0)::float8 AS qty_kg
       FROM trucking_daily_actuals da
      WHERE da.trucking_operation_id = ANY($1::uuid[])
        AND da.progress_date >= LEAST($2::date, $3::date)
        AND da.progress_date <= $4::date
        AND ${sqlWbActualRowIncludedPredicate('da', 'da.trucking_operation_id')}
      GROUP BY da.trucking_operation_id, da.progress_date`,
    [ids, window.ytdStart, window.from, window.to],
  );
  for (const row of res.rows as Array<{ operation_id: string; day: string; qty_kg: number }>) {
    const o = (out[row.operation_id] ??= { daily: {}, mtdKg: 0, ytdKg: 0 });
    const qty = Number(row.qty_kg) || 0;
    o.ytdKg += qty;
    if (row.day >= window.mtdStart) o.mtdKg += qty;
    if (row.day >= window.from && row.day <= window.to) o.daily[row.day] = (o.daily[row.day] ?? 0) + qty;
  }
  return out;
}
