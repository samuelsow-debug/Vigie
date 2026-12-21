import { informationOnly } from './airportPriority';
import { ownRateAt, periods, rateAt, type AarPlan, type DemandAirport } from '../shared/aadc';
import type { Notam, TafGroup } from '../shared/types';
import { isBayClosure } from '../shared/notam';
import type { AirportView } from './derive';
import type { Feed, FeedKey } from './store';

export const HOUR = 3_600_000;
interface Entry { ok: boolean; stale?: boolean; covered?: boolean | null; fetchedAt?: string; data?: DemandAirport }

/** Same FAA bins and time-dependent AARs as Demand. Never turn a partial hour into a low hourly total. */
export function traffic(entry: Entry | undefined, spec: AarPlan, now: number, failed: boolean) {
  const data = entry?.ok ? entry.data : undefined;
  const hour = Math.floor(now / HOUR) * HOUR;
  const manual = ownRateAt(spec, now);
  const stale = !!data && (failed || !!entry?.stale || (!!entry?.fetchedAt && now - Date.parse(entry.fetchedAt) > 10 * 60_000));
  const slots = new Map<number, number>();
  for (const b of data?.buckets ?? []) {
    const ms = Date.parse(b.start);
    slots.set(ms, (slots.get(ms) ?? 0) + 1);
  }
  const rows = data ? periods(data, 60, spec).filter(p => {
    const start = Date.parse(p.start);
    return start >= hour && [0, 1, 2, 3].every(i => slots.get(start + i * HOUR / 4) === 1);
  }) : [];
  const current = rows.find(p => Date.parse(p.start) === hour);
  return {
    current, rows, stale, hour, manual: manual != null, fetchedAt: entry?.fetchedAt,
    available: !!data, covered: entry?.covered !== false,
    rate: data ? rateAt(data, spec, now) : manual,
  };
}

export function summarize(v: AirportView, feeds: Record<FeedKey, Feed<any>>, plan: AarPlan, now: number, includeDemand = true) {
  const id = v.icao;
  const d = includeDemand
    ? traffic(feeds.demand.data?.airports?.[id], plan, now, !!feeds.demand.error)
    : traffic(undefined, {}, now, false);
  const carried = feeds.wx.data?.stations?.[id]?.carried ?? [];
  const old = [
    v.metar && (v.metarStale || carried.includes('metar') || feeds.wx.error) && 'METAR',
    v.taf && (v.tafExpired || carried.includes('taf') || feeds.wx.error) && 'TAF',
    v.atis && (v.atisStale || (feeds.atis.error && v.atis.source !== 'manual')) && 'ATIS',
    (v.notamIssue?.since || (feeds.notam.error && feeds.notam.data)) && 'NOTAM',
    d.stale && 'AADC',
  ].filter((x): x is string => !!x);
  const missing = [
    !v.metar && 'METAR', !v.taf && 'TAF', !v.atis && 'ATIS',
    !feeds.notam.data?.perSite?.[id]?.ok && !old.includes('NOTAM') && 'NOTAM',
    includeDemand && d.covered && !d.current && 'AADC',
  ].filter((x): x is string => !!x);
  const pending = [feeds.wx, feeds.atis, feeds.notam, ...(includeDemand ? [feeds.demand] : [])].some(f => !f.data && !f.error);
  // Acknowledgements stay in the bell. Group source issues separately from operational alerts.
  const issues = v.attention.filter(a => a.level !== 'info' && !['STALE', 'NOATIS', 'NONOTAM', 'NOTAM', 'CFG'].includes(a.code))
    .sort((a, b) => Number(b.level === 'crit') - Number(a.level === 'crit'));
  const excess = !d.stale && !!d.current?.over;
  const critical = !informationOnly(id) && issues.some(a => a.level === 'crit');
  return { v, d, issues, critical, excess, old, missing, pending, includeDemand };
}
export type Summary = ReturnType<typeof summarize>;

// Keep bays in the operational outlook, outside the runway availability calculations.
export function closureNotices(v: AirportView) {
  return [...v.closures, ...(v.movement ?? []).filter(isBayClosure)];
}

export function closureSubject(n: Notam, lang: 'fr' | 'en' = 'en') {
  if (isBayClosure(n)) {
    return lang === 'fr' ? n.subjects[0].replace(/^HOLDING BAY/, 'AIRE D’ATTENTE')
      .replace(/^TURN(?:ING)? BAY/, 'AIRE DE DEMI-TOUR') : n.subjects[0];
  }
  // Cached responses can still list taxiways referenced in the availability clause.
  return n.subjects.filter(s => s.startsWith('RWY ')).join(', ');
}

export type Change = { at: string; row: Summary } & (
  { kind: 'start' | 'end' | 'estimate'; n: Notam; verify?: boolean } |
  { kind: 'taf'; group: TafGroup } |
  { kind: 'demand'; demand: number; capacity: number }
);

export function upcoming(rows: Summary[], now: number, hours: number) {
  const changes: Change[] = [];
  const within = (iso: string) => Date.parse(iso) > now && Date.parse(iso) <= now + hours * HOUR;
  for (const row of rows) {
    const { v, old, d } = row;
    for (const n of closureNotices(v)) {
      if (n.schedule && !n.scheduleParsed) continue;
      for (const iv of n.intervals) {
        if (within(iv.start)) changes.push({ at: iv.start, row, kind: 'start', n, verify: iv.estEnd });
        if (iv.end && within(iv.end)) changes.push({ at: iv.end, row, kind: iv.estEnd || (n.endEst && iv.end === n.end) ? 'estimate' : 'end', n, verify: iv.estEnd });
      }
    }
    if (v.taf && !old.includes('TAF')) {
      for (const group of v.taf.groups) {
        if (!within(group.from) || !['IFR', 'LIFR'].includes(group.cat.cat ?? '')) continue;
        changes.push({ at: group.from, row, kind: 'taf', group });
      }
    }
    // Only the beginning of each continuous period over capacity. Do not repeat every hour.
    if (!d.stale) d.rows.forEach((p, i) => {
      const prev = d.rows[i - 1];
      if (!within(p.start) || !p.over || p.cap == null) return;
      if (prev?.over && Date.parse(p.start) - Date.parse(prev.start) === HOUR) return;
      changes.push({ at: p.start, row, kind: 'demand', demand: p.total, capacity: p.cap });
    });
  }
  return changes.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
