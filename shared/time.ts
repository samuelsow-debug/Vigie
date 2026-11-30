// UTC-centric time helpers shared by parsers. All internal times are ISO strings in UTC.

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
export const monthIndex = (m: string) => MONTHS.indexOf(m.toUpperCase());

export const iso = (d: Date | number) => new Date(d).toISOString();
export const ms = (s: string | Date) => (typeof s === 'string' ? Date.parse(s) : s.getTime());

/**
 * Resolve a day-of-month + time (as used in METAR/TAF "DDHHMMZ" or TAF "DDHH") to a full UTC date,
 * choosing the month so that the result is closest to the reference time.
 * Hour 24 is accepted (= 00 next day).
 */
export function resolveDayTime(day: number, hour: number, minute: number, ref: Date): Date {
  const candidates: Date[] = [];
  for (const dm of [-1, 0, 1]) {
    const y = ref.getUTCFullYear();
    const m = ref.getUTCMonth() + dm;
    // Date.UTC handles month overflow; reject days that don't exist in the month
    const first = new Date(Date.UTC(y, m, 1));
    const daysInMonth = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    if (day < 1 || day > daysInMonth) continue;
    candidates.push(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), day, hour, minute)));
  }
  if (!candidates.length) return new Date(NaN);
  candidates.sort((a, b) => Math.abs(a.getTime() - ref.getTime()) - Math.abs(b.getTime() - ref.getTime()));
  return candidates[0];
}

/** "2612010500" (YYMMDDHHMM, UTC) -> Date */
export function parseYYMMDDHHMM(s: string): Date | null {
  const m = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const [, yy, mo, dd, hh, mi] = m.map(Number) as unknown as number[];
  const d = new Date(Date.UTC(2000 + yy, mo - 1, dd, hh, mi));
  return isNaN(d.getTime()) ? null : d;
}

/** Parse ISO-like timestamps that may lack a zone suffix (CFPS returns UTC without "Z"). */
export function parseUtcLoose(s: string | null | undefined): Date | null {
  if (!s) return null;
  const t = /[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : s + 'Z';
  const d = new Date(t);
  return isNaN(d.getTime()) ? null : d;
}

export const addHours = (d: Date, h: number) => new Date(d.getTime() + h * 3600_000);
export const minutesBetween = (a: string | Date, b: string | Date) => (ms(b) - ms(a)) / 60000;
