/**
 * Payment Status on the Shipments and Trucking view tables. The rule is the Contracts page's (backend utils/contractPaymentStatus): PAID with a SAP Payoff
 * Date, PENDING with only a Due Date Payment, '-' with neither. A row can stand for several contracts (an operation holds several POs), so its status is
 * the contracts' together: all PAID -> PAID, some PAID -> PARTIAL, none PAID but one PENDING -> PENDING, else '-'.
 */

export type ContractPaymentStatus = 'PAID' | 'PENDING' | '-'
export type RowPaymentStatus = ContractPaymentStatus | 'PARTIAL'

export function combinePaymentStatuses(statuses: ReadonlyArray<ContractPaymentStatus | null | undefined>): RowPaymentStatus {
  const known = statuses.filter((s): s is ContractPaymentStatus => s != null)
  if (known.length === 0) return '-'
  const paid = known.filter((s) => s === 'PAID').length
  if (paid === known.length) return 'PAID'
  if (paid > 0) return 'PARTIAL'
  return known.includes('PENDING') ? 'PENDING' : '-'
}

/** The distinct contract numbers a list row stands for: its comma-joined `contract_numbers`, else its single `contract_number`. */
export function rowContractNumbers(row: { contract_numbers?: unknown; contract_number?: unknown }): string[] {
  const joined = String(row.contract_numbers ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const list = joined.length > 0 ? joined : [String(row.contract_number ?? '').trim()].filter(Boolean)
  return [...new Set(list)]
}

export function rowPaymentStatus(
  row: { contract_numbers?: unknown; contract_number?: unknown },
  byContract: Readonly<Record<string, ContractPaymentStatus>>,
): RowPaymentStatus | null {
  const numbers = rowContractNumbers(row)
  if (numbers.length === 0) return '-'
  // Not loaded yet for any of its contracts: show nothing rather than a wrong '-'.
  if (!numbers.some((n) => byContract[n] !== undefined)) return null
  return combinePaymentStatuses(numbers.map((n) => byContract[n]))
}

export const PAYMENT_STATUS_LABEL: Record<RowPaymentStatus, string> = {
  PAID: 'Paid',
  PARTIAL: 'Partial',
  PENDING: 'Pending',
  '-': '-',
}

export function paymentStatusBadgeClass(status: RowPaymentStatus): string {
  switch (status) {
    case 'PAID':
      return 'bg-green-100 text-green-800 hover:bg-green-100'
    case 'PARTIAL':
      return 'bg-blue-100 text-blue-800 hover:bg-blue-100'
    case 'PENDING':
      return 'bg-amber-100 text-amber-800 hover:bg-amber-100'
    default:
      return 'bg-gray-100 text-gray-600 hover:bg-gray-100'
  }
}
