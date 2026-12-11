import { query } from '../database/connection';
import { parseSapCalendarDate } from './latePerformance.service';
import { contractPaymentStatus, type ContractPaymentStatus } from '../utils/contractPaymentStatus';

/**
 * Payment Status for a handful of contracts (the ones on the page of Shipments / Trucking the user is looking at), by the rule the Contracts page uses
 * (utils/contractPaymentStatus). Reads only the two payment keys of the latest SAP row of each contract and the latest payments-table due date, so the cost
 * follows the page size, not the table.
 */
export const MAX_PAYMENT_STATUS_CONTRACTS = 500;

export type ContractPaymentInfo = { status: ContractPaymentStatus; dueDate: string | null };

function isoDate(d: Date | null): string | null {
  if (!d) return null;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Status plus the Due Date Payment (SAP, else the payments table) per contract. */
export async function getContractPaymentInfo(contractNumbers: string[]): Promise<Record<string, ContractPaymentInfo>> {
  const numbers = [...new Set(contractNumbers.map((n) => String(n ?? '').trim()).filter(Boolean))].slice(0, MAX_PAYMENT_STATUS_CONTRACTS);
  const out: Record<string, ContractPaymentInfo> = {};
  if (numbers.length === 0) return out;

  const res = await query(
    `SELECT DISTINCT ON (c.contract_id)
            c.contract_id AS contract_number,
            COALESCE(NULLIF(trim(l.data->'payment'->>'payoff_date'), ''), NULLIF(trim(l.data->'raw'->>'Payoff Date'), ''), NULLIF(trim(l.data->>'payoff date'), '')) AS payoff_raw,
            COALESCE(NULLIF(trim(l.data->'payment'->>'due_date_payment'), ''), NULLIF(trim(l.data->'raw'->>'Due Date Payment'), ''), NULLIF(trim(l.data->>'due date payment'), '')) AS due_raw,
            (SELECT p.payment_due_date FROM payments p WHERE p.contract_id = c.id ORDER BY p.created_at DESC NULLS LAST LIMIT 1) AS due_fb
       FROM contracts c
       LEFT JOIN contract_latest_spd_snapshot l ON l.contract_number = c.contract_id
      WHERE c.contract_id = ANY($1::text[])
      ORDER BY c.contract_id`,
    [numbers],
  );
  for (const row of res.rows as Array<{ contract_number: string; payoff_raw: unknown; due_raw: unknown; due_fb: unknown }>) {
    const due = parseSapCalendarDate(row.due_raw) ?? parseSapCalendarDate(row.due_fb);
    out[String(row.contract_number)] = {
      status: contractPaymentStatus({ hasPayoffDate: parseSapCalendarDate(row.payoff_raw) != null, hasDueDate: due != null }),
      dueDate: isoDate(due),
    };
  }
  return out;
}

export async function getContractPaymentStatuses(contractNumbers: string[]): Promise<Record<string, ContractPaymentStatus>> {
  const info = await getContractPaymentInfo(contractNumbers);
  const out: Record<string, ContractPaymentStatus> = {};
  for (const [k, v] of Object.entries(info)) out[k] = v.status;
  return out;
}
