import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../utils/logger', () => ({ default: { warn, info: vi.fn(), error: vi.fn() } }));

import { slowRequestLog, slowRequestThresholdMs } from './slowRequestLog';

function fakeRes(statusCode = 200) {
  const res: any = new EventEmitter();
  res.statusCode = statusCode;
  res.writableFinished = false;
  return res;
}

beforeEach(() => {
  vi.useFakeTimers();
  warn.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('slowRequestThresholdMs', () => {
  it('defaults to 20 s; 0 turns it off; junk falls back to the default', () => {
    expect(slowRequestThresholdMs(undefined)).toBe(20000);
    expect(slowRequestThresholdMs('')).toBe(20000);
    expect(slowRequestThresholdMs('0')).toBe(0);
    expect(slowRequestThresholdMs('5000')).toBe(5000);
    expect(slowRequestThresholdMs('abc')).toBe(20000);
    expect(slowRequestThresholdMs('-5')).toBe(20000);
  });
});

describe('slowRequestLog', () => {
  const req: any = { method: 'GET', originalUrl: '/api/shipments?contract=1001032563&page=2' };

  it('a fast request logs nothing', () => {
    const res = fakeRes();
    slowRequestLog(20000)(req, res, () => undefined);
    vi.advanceTimersByTime(500);
    res.writableFinished = true;
    res.emit('finish');
    res.emit('close');
    expect(warn).not.toHaveBeenCalled();
  });

  it('a slow request logs once, with the path only (no query string)', () => {
    const res = fakeRes(200);
    slowRequestLog(20000)(req, res, () => undefined);
    vi.advanceTimersByTime(34120);
    res.writableFinished = true;
    res.emit('finish');
    res.emit('close');
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toBe('slow request: GET /api/shipments status=200 ms=34120');
    expect(line).not.toContain('contract');
  });

  it('a connection cut before the answer (an ALB timeout) is logged as aborted, status 499', () => {
    const res = fakeRes(200);
    slowRequestLog(20000)(req, res, () => undefined);
    vi.advanceTimersByTime(120004);
    res.emit('close'); // no finish
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toBe('slow request: GET /api/shipments status=499 ms=120004 aborted=true');
  });

  it('threshold 0 disables it', () => {
    const res = fakeRes();
    const next = vi.fn();
    slowRequestLog(0)(req, res, next);
    expect(next).toHaveBeenCalled();
    vi.advanceTimersByTime(60000);
    res.emit('finish');
    expect(warn).not.toHaveBeenCalled();
  });
});
