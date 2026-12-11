import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import logger from '../utils/logger';
import { MAX_DAILY_INCOMING_DAYS, resolveDailyIncomingWindow } from '../utils/truckingDailyIncoming';
import { getTruckingDailyIncoming } from '../services/truckingDailyIncoming.service';

const MAX_OPERATIONS = 20000;

/** POST /trucking/daily-incoming { operationIds, from, to } -> { operationId: { daily, mtdKg, ytdKg } } (range of at most 14 days). */
export const getTruckingDailyIncomingMap = async (req: AuthRequest, res: Response) => {
  try {
    const body = (req.body ?? {}) as { operationIds?: unknown; from?: unknown; to?: unknown };
    const window = resolveDailyIncomingWindow(String(body.from ?? ''), String(body.to ?? ''));
    if (!window) {
      return res.status(400).json({ success: false, error: { message: `Choose a valid date range of at most ${MAX_DAILY_INCOMING_DAYS} days.` } });
    }
    const ids = Array.isArray(body.operationIds) ? body.operationIds.map(String) : [];
    if (ids.length > MAX_OPERATIONS) {
      return res.status(400).json({ success: false, error: { message: `At most ${MAX_OPERATIONS} operations per request.` } });
    }
    const data = await getTruckingDailyIncoming(ids, window);
    return res.json({ success: true, data });
  } catch (error) {
    logger.error('Trucking daily incoming failed:', error);
    return res.status(500).json({ success: false, error: { message: 'Failed to load the daily incoming' } });
  }
};
