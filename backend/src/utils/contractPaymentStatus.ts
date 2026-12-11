/**
 * Payment Status of a contract, as the Contracts page defines it (contract.controller, "Payment Status (summary)"):
 *   PAID    - SAP has a Payoff Date
 *   PENDING - no Payoff Date but a Due Date Payment (SAP, else the payments table)
 *   -       - neither
 * A Shipments / Trucking row can stand for several contracts (an operation holds several POs), so the row's status is the contracts' together:
 *   all PAID -> PAID, some PAID -> PARTIAL, none PAID but one PENDING -> PENDING, otherwise '-'.
 * Pure - the lookup of the dates is services/contractPaymentStatus.service.
 */

export type ContractPaymentStatus = 'PAID' | 'PENDING' | '-';
export type RowPaymentStatus = ContractPaymentStatus | 'PARTIAL';

export function contractPaymentStatus(input: { hasPayoffDate: boolean; hasDueDate: boolean }): ContractPaymentStatus {
  if (input.hasPayoffDate) return 'PAID';
  return input.hasDueDate ? 'PENDING' : '-';
}

export function combinePaymentStatuses(statuses: ReadonlyArray<ContractPaymentStatus | null | undefined>): RowPaymentStatus {
  const known = statuses.filter((s): s is ContractPaymentStatus => s != null);
  if (known.length === 0) return '-';
  const paid = known.filter((s) => s === 'PAID').length;
  if (paid === known.length) return 'PAID';
  if (paid > 0) return 'PARTIAL';
  return known.includes('PENDING') ? 'PENDING' : '-';
}
