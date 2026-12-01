// Pure maths for the NOTAM restriction timeline: time ranges, the pannable canvas, which notices fall in
// the visible range, and the "(+2 days)" style labels. No DOM, no React — unit-tested in tests/notamTimeline.test.ts.
import type { Notam, NotamInterval } from './types';
import { addDays, dayKey, startOfDay, tzOffsetMin, zonedParts, type TimeMode } from './tz';

export type TimelineRange = 'tt' | '6h' | '12h' | '24h' | '48h' | '72h' | '7d' | 'custom';
export const RANGES: TimelineRange[] = ['tt', '6h', '12h', '24h', '48h', '72h', '7d', 'custom'];
export const SPAN_H: Record<Exclude<TimelineRange, 'custom'>, number> = { tt: 48, '6h': 6, '12h': 12, '24h': 24, '48h': 48, '72h': 72, '7d': 168 };
export const MIN_SPAN_H = 2;
export const MAX_SPAN_H = 14 * 24;
/** How far the canvas reaches: one day back, fifteen days ahead (axis-zone midnights). */
export const CANVAS_BACK_D = 1;
export const CANVAS_AHEAD_D = 15;
const H = 3600_000;

export const clampSpan = (h: number) => Math.min(MAX_SPAN_H, Math.max(MIN_SPAN_H, Number.isFinite(h) ? h : 48));
export const spanHours = (r: TimelineRange, customH: number) => (r === 'custom' ? clampSpan(customH) : SPAN_H[r]);

/** Where a preset range starts: midnight today for the day-based ranges, otherwise the start of the current hour. */
export function presetStart(r: TimelineRange, now: number, mode: TimeMode, tz: string): number {
  if (r === 'tt' || r === '7d') return startOfDay(now, mode, tz).getTime();
  return Math.floor(now / H) * H;
}

export function canvasBounds(now: number, mode: TimeMode, tz: string): [number, number] {
  const d = startOfDay(now, mode, tz);
  return [addDays(d, -CANVAS_BACK_D, mode, tz).getTime(), addDays(d, CANVAS_AHEAD_D, mode, tz).getTime()];
}

/** Keep a view start inside the canvas so the whole span fits. */
export function clampStart(start: number, spanH: number, c0: number, c1: number): number {
  return Math.max(c0, Math.min(start, c1 - spanH * H));
}

/** Periods still to come or in progress: anything that has already ended is hidden. */
export const liveIntervals = (n: Notam, now: number): NotamInterval[] =>
  n.intervals.filter(iv => iv.end == null || Date.parse(iv.end) > now);

export const inRange = (n: Notam, a: number, b: number, now: number) =>
  liveIntervals(n, now).some(iv => Date.parse(iv.start) < b && (iv.end == null || Date.parse(iv.end) > a));

/** Whole calendar days between the day of `ms` and the day of `now`, in mode/tz (DST-safe). */
export function relDays(ms: number, now: number, mode: TimeMode, tz: string): number {
  return Math.round((Date.parse(dayKey(ms, mode, tz)) - Date.parse(dayKey(now, mode, tz))) / 86400_000);
}

const pad = (n: number) => String(n).padStart(2, '0');
/** "05:00Z" (UTC) or "05:00" (local). */
export function clock(ms: number, mode: TimeMode, tz: string): string {
  if (mode === 'utc') { const d = new Date(ms); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}Z`; }
  const p = zonedParts(ms, tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** "(+2 days)" / "(+1 jour)" / "(−1 day)"; empty for today. */
export function relSuffix(d: number, lang: 'en' | 'fr'): string {
  if (!d) return '';
  const a = Math.abs(d), s = d > 0 ? '+' : '−';
  return lang === 'fr' ? `(${s}${a} jour${a > 1 ? 's' : ''})` : `(${s}${a} day${a > 1 ? 's' : ''})`;
}

/** "05:00Z (+3 days)" — a time with its day relative to today. */
export const relClock = (ms: number, now: number, mode: TimeMode, tz: string, lang: 'en' | 'fr') =>
  [clock(ms, mode, tz), relSuffix(relDays(ms, now, mode, tz), lang)].filter(Boolean).join(' ');

/** Hour step for axis ticks so labels stay at least `minPx` apart. */
export function tickStep(pxPerHour: number, minPx = 64): number {
  for (const k of [1, 2, 3, 6, 12, 24]) if (k * pxPerHour >= minPx) return k;
  return 24;
}

/** Wall-clock date/time in mode/tz → UTC instant (DST-safe; used by the custom range form). */
export function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, mode: TimeMode, tz: string): number {
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  if (mode === 'utc') return asUtc;
  let guess = asUtc - tzOffsetMin(asUtc, tz) * 60000;
  guess = asUtc - tzOffsetMin(guess, tz) * 60000;
  return guess;
}

/** Value for an <input type="datetime-local"> showing `ms` in mode/tz. */
export function toLocalInput(ms: number, mode: TimeMode, tz: string): string {
  if (mode === 'utc') return new Date(ms).toISOString().slice(0, 16);
  const p = zonedParts(ms, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

export function fromLocalInput(v: string, mode: TimeMode, tz: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v);
  if (!m) return null;
  return zonedToUtc(+m[1], +m[2], +m[3], +m[4], +m[5], mode, tz);
}
