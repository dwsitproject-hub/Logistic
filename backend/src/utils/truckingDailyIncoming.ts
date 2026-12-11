/**
 * Trucking "Daily Incoming" window rules. Pure, shared by the service and its tests.
 * The window is at most MAX_DAILY_INCOMING_DAYS calendar days, ending on `to` (default today) - the page asks for the last 14 days.
 */
export const MAX_DAILY_INCOMING_DAYS = 14;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function parseIso(s: string): Date | null {
  if (!ISO.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toIso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addIsoDays(iso: string, days: number): string {
  const d = parseIso(iso);
  if (!d) throw new Error(`Invalid date: ${iso}`);
  d.setUTCDate(d.getUTCDate() + days);
  return toIso(d);
}

export type DailyIncomingWindow = { from: string; to: string; days: number; mtdStart: string; ytdStart: string };

/** Validates the requested range; returns null when it is invalid or wider than 14 days. */
export function resolveDailyIncomingWindow(from: string, to: string): DailyIncomingWindow | null {
  const f = parseIso(from);
  const t = parseIso(to);
  if (!f || !t || f > t) return null;
  const days = Math.round((t.getTime() - f.getTime()) / 86400000) + 1;
  if (days > MAX_DAILY_INCOMING_DAYS) return null;
  return { from, to, days, mtdStart: `${to.slice(0, 7)}-01`, ytdStart: `${to.slice(0, 4)}-01-01` };
}
