import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import logger from '../utils/logger';
import { MAX_DAILY_INCOMING_DAYS, resolveDailyIncomingWindow } from '../utils/truckingDailyIncoming';
import { loadDailyIncomingSummary, loadSupplierViewRows } from '../services/truckingSupplierViews.service';

/** GET /trucking/supplier-view?<list filters> -> { snapshot, rows } (snapshot:false = the filters need the live list). */
export const getTruckingSupplierView = async (req: AuthRequest, res: Response) => {
  try {
    return res.json({ success: true, data: await loadSupplierViewRows(req) });
  } catch (error) {
    logger.error('Trucking supplier view failed:', error);
    return res.status(500).json({ success: false, error: { message: 'Failed to load the supplier view' } });
  }
};

/** GET /trucking/daily-incoming-summary?<list filters>&from&to -> { snapshot, rows } per supplier and group (range of at most 14 days). */
export const getTruckingDailyIncomingSummary = async (req: AuthRequest, res: Response) => {
  try {
    const q = (req.query ?? {}) as { from?: unknown; to?: unknown };
    const window = resolveDailyIncomingWindow(String(q.from ?? ''), String(q.to ?? ''));
    if (!window) {
      return res.status(400).json({ success: false, error: { message: `Choose a valid date range of at most ${MAX_DAILY_INCOMING_DAYS} days.` } });
    }
    return res.json({ success: true, data: await loadDailyIncomingSummary(req, window) });
  } catch (error) {
    logger.error('Trucking daily incoming summary failed:', error);
    return res.status(500).json({ success: false, error: { message: 'Failed to load the daily incoming' } });
  }
};
