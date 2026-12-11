import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import logger from '../utils/logger';
import { getContractPaymentInfo, getContractPaymentStatuses, MAX_PAYMENT_STATUS_CONTRACTS } from '../services/contractPaymentStatus.service';

/** GET /contracts/payment-status?numbers=A,B,C -> { A: 'PAID', B: 'PENDING', C: '-' } (the Shipments and Trucking Payment Status column). */
export const getContractPaymentStatusMap = async (req: AuthRequest, res: Response) => {
  try {
    const raw = (req.query as { numbers?: unknown }).numbers;
    const list = (Array.isArray(raw) ? raw.join(',') : String(raw ?? '')).split(',').map((s) => s.trim()).filter(Boolean);
    if (list.length > MAX_PAYMENT_STATUS_CONTRACTS) {
      return res.status(400).json({ success: false, error: { message: `At most ${MAX_PAYMENT_STATUS_CONTRACTS} contract numbers per request.` } });
    }
    // withDue=1 adds the Due Date Payment of each contract (the Trucking By Supplier view).
    if (String((req.query as { withDue?: unknown }).withDue ?? '') === '1') {
      const info = await getContractPaymentInfo(list);
      const data: Record<string, string> = {};
      const dueDates: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(info)) {
        data[k] = v.status;
        dueDates[k] = v.dueDate;
      }
      return res.json({ success: true, data, dueDates });
    }
    const data = await getContractPaymentStatuses(list);
    return res.json({ success: true, data });
  } catch (error) {
    logger.error('Contract payment status failed:', error);
    return res.status(500).json({ success: false, error: { message: 'Failed to load the payment status' } });
  }
};
