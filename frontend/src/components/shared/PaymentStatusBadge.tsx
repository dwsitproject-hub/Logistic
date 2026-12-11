import { Badge } from '@/components/ui/badge'
import { PAYMENT_STATUS_LABEL, paymentStatusBadgeClass, type RowPaymentStatus } from '@/lib/contractPaymentStatus'

/** The Payment Status cell of the Shipments and Trucking tables; empty while the status is still loading. */
export function PaymentStatusBadge({ status }: { status: RowPaymentStatus | null }) {
  if (status == null) return <span className="text-sm text-gray-300">…</span>
  if (status === '-') return <span className="text-sm text-gray-400">-</span>
  return <Badge className={paymentStatusBadgeClass(status)}>{PAYMENT_STATUS_LABEL[status]}</Badge>
}
