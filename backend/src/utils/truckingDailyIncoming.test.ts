import { describe, expect, it } from 'vitest';
import { addIsoDays, resolveDailyIncomingWindow } from './truckingDailyIncoming';

describe('resolveDailyIncomingWindow', () => {
  it('accepts a range of up to 14 days and derives the month and year starts from the last day', () => {
    expect(resolveDailyIncomingWindow('2026-11-26', '2026-12-09')).toEqual({
      from: '2026-11-26', to: '2026-12-09', days: 14, mtdStart: '2026-12-01', ytdStart: '2026-01-01',
    });
  });
  it('refuses a range wider than 14 days, an inverted one, and bad dates', () => {
    expect(resolveDailyIncomingWindow('2026-11-25', '2026-12-09')).toBeNull();
    expect(resolveDailyIncomingWindow('2026-12-09', '2026-12-01')).toBeNull();
    expect(resolveDailyIncomingWindow('nope', '2026-12-01')).toBeNull();
  });
  it('shifts ISO dates across month ends', () => {
    expect(addIsoDays('2026-12-01', -13)).toBe('2026-11-18');
  });
});
