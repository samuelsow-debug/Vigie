import type { Alert } from './store';
import type { Summary } from './overview';

export const DAY = 86_400_000;
const MAX_CHANGES = 800;
export interface Reading {
  wx?: string;
  observed?: number;
  rate?: number;
  /** UTC hourly bin -> arrivals in excess of capacity (zero when within). */
  excess?: Record<string, number>;
}
type ReadingChange = {
  kind: 'wx' | 'rate' | 'over' | 'within';
  icao: string; at: string; from: string; to: string; hour?: string;
};
export type ChangeRecord = Alert | ReadingChange;
export interface Journal {
  start: number;
  last: Record<string, Reading>;
  entries: ChangeRecord[];
}
export const emptyJournal = (): Journal => ({ start: 0, last: {}, entries: [] });

export function append(j: Journal, records: ChangeRecord[], now: number): Journal {
  const all = [...j.entries, ...records].filter(e => Date.parse(e.at) >= now - DAY);
  const truncated = all.length > MAX_CHANGES;
  const entries = all.slice(-MAX_CHANGES);
  return { ...j, start: truncated ? Date.parse(entries[0].at) : j.start || now, entries };
}

/** Compare only successful observations and corresponding forecast hours.
 * Clock rollovers, new forecast bins and loss of coverage are not traffic events. */
export function reading({ v, d, old }: Summary): Reading {
  const wx = v.metar && !v.metar.cat.partial && !old.includes('METAR') ? v.metar : null;
  const excess: Record<string, number> = {};
  if (!d.stale) for (const p of d.rows) {
    if (p.cap != null && Date.parse(p.start) < d.hour + 6 * 3_600_000) excess[p.start] = p.over;
  }
  return {
    ...(wx?.cat.cat && Number.isFinite(Date.parse(wx.time)) ? { wx: wx.cat.cat, observed: Date.parse(wx.time) } : {}),
    ...(d.rate != null && (d.manual || !d.stale) ? { rate: d.rate } : {}),
    ...(Object.keys(excess).length ? { excess } : {}),
  };
}

export function observe(j: Journal, samples: Record<string, Reading>, now: number): Journal {
  const changes: ReadingChange[] = [];
  const last: Journal['last'] = {};
  const at = new Date(now).toISOString();
  for (const [icao, sample] of Object.entries(samples)) {
    const prev = j.last[icao] ?? {};
    const next = { ...sample };
    if (prev.observed && (!next.observed || next.observed < prev.observed)) {
      next.observed = prev.observed;
      next.wx = prev.wx;
    }
    if (next.rate == null && prev.rate != null) next.rate = prev.rate;
    for (const kind of ['wx', 'rate'] as const) {
      if (prev[kind] != null && next[kind] != null && prev[kind] !== next[kind]) {
        changes.push({ icao, at, kind, from: String(prev[kind]), to: String(next[kind]) });
      }
    }
    for (const [hour, value] of Object.entries(next.excess ?? {})) {
      const before = prev.excess?.[hour];
      if (before == null || (before > 0) === (value > 0)) continue;
      const fmt = (n: number) => !n ? '0' : n < .1 ? '<0.1' : '+' + +n.toFixed(1);
      changes.push({ icao, at, hour, kind: value ? 'over' : 'within', from: fmt(before), to: fmt(value) });
    }
    if (!next.excess && prev.excess) next.excess = prev.excess;
    last[icao] = next;
  }
  if (!changes.length && j.start && JSON.stringify(last) === JSON.stringify(j.last) &&
      (!j.entries.length || Date.parse(j.entries[0].at) >= now - DAY)) return j;
  return append({ ...j, last }, changes, now);
}

/** Most recent occurrence of a UTC time, including the previous UTC day. */
export function sinceUtc(now: number, hhmm: string) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return null;
  const ms = new Date(now).setUTCHours(+hhmm.slice(0, 2), +hhmm.slice(3), 0, 0);
  return ms > now ? ms - DAY : ms;
}
