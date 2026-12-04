// Time-zone aware formatting (IANA zones; each airport uses its own zone and DST rules via Intl).

export type TimeMode = 'utc' | 'local';

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string, opts: Intl.DateTimeFormatOptions, locale = 'en-CA') {
  const key = tz + JSON.stringify(opts) + locale;
  let f = fmtCache.get(key);
  if (!f) { f = new Intl.DateTimeFormat(locale, { timeZone: tz, ...opts }); fmtCache.set(key, f); }
  return f;
}

export interface ZonedParts { year: number; month: number; day: number; hour: number; minute: number; weekday: number; }

/**
 * 2026 permanent daylight time: B.C., Alberta and Manitoba did not fall back on 2026-11-01
 * (B.C. Pacific Time UTC−7, Alberta Time UTC−6, Manitoba UTC−5). Devices with a time-zone database
 * older than IANA 2026 would still apply standard time. When the runtime disagrees, these fixed
 * offsets are applied from 2026-11-01 onward so local times stay correct.
 */
export const PERMANENT_DST_2026: Record<string, { offsetMin: number; abbrev: string }> = {
  'America/Vancouver': { offsetMin: -420, abbrev: 'PT' },
  'America/Edmonton': { offsetMin: -360, abbrev: 'ABT' },
  'America/Winnipeg': { offsetMin: -300, abbrev: 'CT' },
};
const PDST_FROM = Date.UTC(2026, 10, 1, 0, 0);
let runtimeHasPdst: boolean | null = null;
function runtimeKnowsPermanentDst(): boolean {
  if (runtimeHasPdst == null) {
    try {
      const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Vancouver', hour: '2-digit', hourCycle: 'h23' }).format(new Date(Date.UTC(2026, 11, 15, 12)));
      runtimeHasPdst = Number(p) === 5; // 12Z − 7 h
    } catch { runtimeHasPdst = true; }
  }
  return runtimeHasPdst;
}
/** Test hook: simulate a device whose tz database predates the 2026 changes. */
export const __setRuntimePdstForTest = (v: boolean | null) => { runtimeHasPdst = v; };
/** True when this device's time-zone data predates the 2026 changes (overrides are in use). */
export const tzdataOutdated = () => !runtimeKnowsPermanentDst();
function override(date: Date, tz: string) {
  const o = PERMANENT_DST_2026[tz];
  if (!o || date.getTime() < PDST_FROM || runtimeKnowsPermanentDst()) return null;
  return o;
}

export function zonedParts(d: Date | string | number, tz: string): ZonedParts {
  const date = new Date(d);
  const ov = override(date, tz);
  if (ov) {
    const x = new Date(date.getTime() + ov.offsetMin * 60000);
    return { year: x.getUTCFullYear(), month: x.getUTCMonth() + 1, day: x.getUTCDate(), hour: x.getUTCHours(), minute: x.getUTCMinutes(), weekday: x.getUTCDay() };
  }
  const parts = fmt(tz, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }, 'en-US').formatToParts(date);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '';
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { year: +get('year'), month: +get('month'), day: +get('day'), hour: +get('hour') % 24, minute: +get('minute'), weekday: wd };
}

/** Offset (minutes) of tz from UTC at instant d, e.g. -300 for EST. */
export function tzOffsetMin(d: Date | string | number, tz: string): number {
  const date = new Date(d);
  const p = zonedParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return Math.round((asUtc - Math.floor(date.getTime() / 60000) * 60000) / 60000);
}

export function tzAbbrev(d: Date | string | number, tz: string, locale = 'en-CA'): string {
  const ov = override(new Date(d), tz);
  if (ov) return ov.abbrev;
  const parts = fmt(tz, { timeZoneName: 'short', hour: '2-digit' }, locale).formatToParts(new Date(d));
  return parts.find(p => p.type === 'timeZoneName')?.value ?? '';
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Short time: "0530Z" (UTC) or "00:30" (local, airport zone). */
export function shortTime(d: Date | string | number, mode: TimeMode, tz: string): string {
  if (mode === 'utc') {
    const x = new Date(d);
    return `${pad(x.getUTCHours())}${pad(x.getUTCMinutes())}Z`;
  }
  const p = zonedParts(d, tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** Calendar day key in the given mode ("2026-11-30"). */
export function dayKey(d: Date | string | number, mode: TimeMode, tz: string): string {
  if (mode === 'utc') return new Date(d).toISOString().slice(0, 10);
  const p = zonedParts(d, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Start of the day (00:00) containing d, in mode/tz, as a UTC instant. */
export function startOfDay(d: Date | string | number, mode: TimeMode, tz: string): Date {
  const x = new Date(d);
  if (mode === 'utc') return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()));
  const p = zonedParts(x, tz);
  // guess then correct for offset (handles DST days)
  let guess = Date.UTC(p.year, p.month - 1, p.day) - tzOffsetMin(x, tz) * 60000;
  const off2 = tzOffsetMin(guess, tz);
  guess = Date.UTC(p.year, p.month - 1, p.day) - off2 * 60000;
  return new Date(guess);
}

/** Add n calendar days in mode/tz (DST-safe: returns local midnight n days later). */
export function addDays(dayStart: Date, n: number, mode: TimeMode, tz: string): Date {
  const approx = new Date(dayStart.getTime() + n * 86400_000 + 12 * 3600_000);
  return startOfDay(approx, mode, tz);
}

/** "29 1730Z" style when the day differs from a reference day, otherwise short time. */
export function timeWithDayIfNeeded(d: Date | string | number, refDayKey: string | null, mode: TimeMode, tz: string): string {
  const k = dayKey(d, mode, tz);
  const t = shortTime(d, mode, tz);
  if (refDayKey && k === refDayKey) return t;
  const day = k.slice(8, 10);
  return mode === 'utc' ? `${day}/${t}` : `${day} ${t}`;
}

export function ageMinutes(iso: string | null | undefined, now: number = Date.now()): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return isNaN(t) ? null : Math.round((now - t) / 60000);
}

export function ageLabel(min: number | null): string {
  if (min == null) return '—';
  if (min < 0) return `+${-min}m`;
  if (min < 90) return `${min}m`;
  if (min < 48 * 60) return `${Math.floor(min / 60)}h${pad(min % 60)}`;
  return `${Math.floor(min / 1440)}d`;
}

/** A clock time typed by hand: "1430", "14:30", "14h30", "1430Z", "930" (09:30), "14" (14:00); with a day of the
 *  month in front: "04/1430", "04 1430", "041430". Null when unreadable. */
export function parseClock(text: string): { day: number | null; h: number; m: number } | null {
  const t = text.trim().toUpperCase().replace(/\s*(Z|UTC|L|LCL)$/, '').trim();
  let m = /^(\d{1,2})[/ ](\d{1,2})[:H]?(\d{2})$/.exec(t) ?? /^(\d{2})(\d{2})(\d{2})$/.exec(t);
  if (m) {
    const day = Number(m[1]), h = Number(m[2]), mi = Number(m[3]);
    return day >= 1 && day <= 31 && h <= 23 && mi <= 59 ? { day, h, m: mi } : null;
  }
  m = /^(\d{1,2})[:H](\d{2})$/.exec(t) ?? /^(\d{1,2})(\d{2})$/.exec(t);
  if (m) { const h = Number(m[1]), mi = Number(m[2]); return h <= 23 && mi <= 59 ? { day: null, h, m: mi } : null; }
  m = /^(\d{1,2})H?$/.exec(t);
  if (m) { const h = Number(m[1]); return h <= 23 ? { day: null, h, m: 0 } : null; }
  return null;
}
