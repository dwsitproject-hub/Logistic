import type { NextFunction, Request, Response } from 'express';
import logger from '../utils/logger';

/**
 * Logs ONE warning line for every request that took long, so the question "does any real request run longer than the load balancer's request timeout (120 s on the
 * pilot ALB; the frontend nginx allows 300 s)?" can be answered from the backend logs. The nginx access log cannot: it uses the default format without the request time.
 *
 *   slow request: GET /api/shipments status=200 ms=34120 ...
 *   slow request: GET /api/oil-loss status=499 ms=120004 aborted=true ...   (the client or the proxy hung up first: what an ALB cut looks like)
 *
 * Only the path is logged, never the query string (filters can carry names and contract numbers). SLOW_REQUEST_LOG_MS sets the threshold (default 20000; 0 turns it off).
 */
export function slowRequestThresholdMs(raw: string | undefined = process.env.SLOW_REQUEST_LOG_MS): number {
  if (raw === undefined || raw.trim() === '') return 20000;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 20000;
}

export function slowRequestLog(thresholdMs: number = slowRequestThresholdMs()) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (thresholdMs <= 0) return next();
    const startedAt = Date.now();
    let logged = false;
    const report = (aborted: boolean): void => {
      if (logged) return;
      logged = true;
      const ms = Date.now() - startedAt;
      if (ms < thresholdMs) return;
      const path = String(req.originalUrl || req.url || '').split('?')[0];
      logger.warn(
        `slow request: ${req.method} ${path} status=${aborted ? 499 : res.statusCode} ms=${ms}${aborted ? ' aborted=true' : ''}`,
      );
    };
    res.on('finish', () => report(false));
    // 'close' without 'finish': the connection went away before the answer was sent (the client left, or the proxy / load balancer cut it).
    res.on('close', () => report(!res.writableFinished));
    next();
  };
}
