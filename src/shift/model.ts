import { periods, type DemandAirport } from '../../shared/aadc';
import type { TmiContext } from '../../shared/canadianTmi';
import { HOUR, closureNotices, closureSubject, type Summary } from '../overview';

export type L = (en: string, fr: string) => string;
export const z = (ms: number | string) => new Date(ms).toISOString().slice(11, 16).replace(':', '') + 'Z';
export const when = (ms: number | string) => new Date(ms).toISOString().slice(5, 10) + ' ' + z(ms);
export const isoInput = (ms: number) => new Date(ms).toISOString().slice(0, 16);
export const calls = ['1145', '1445', '1745', '1900', '2000', '2245'];
export function callWindow(now: number) {
  const day = Math.floor(now / (24 * HOUR)) * 24 * HOUR;
  const times = calls.map((s) => day + Number(s.slice(0, 2)) * HOUR + Number(s.slice(2)) * 60000);
  return {
    last: times.filter((t) => t <= now).at(-1) ?? times.at(-1)! - 24 * HOUR,
    next: times.find((t) => t > now) ?? times[0] + 24 * HOUR,
  };
}
export type Site = Summary & { tmi: TmiContext };
export const kinds = ['decision', 'action', 'staff', 'sector', 'weather', 'route', 'border'] as const;
export type Note = {
  id: string;
  created: number;
  updated: number;
  done: boolean;
  kind: (typeof kinds)[number];
  site: string;
  fir: string;
  text: string;
  reason: string;
  owner: string;
  partners: string;
  next: string;
  due: number;
};
export const blank = (): Note => ({
  id: '',
  created: 0,
  updated: 0,
  done: false,
  kind: 'decision',
  site: '',
  fir: '',
  text: '',
  reason: '',
  owner: '',
  partners: '',
  next: '',
  due: 0,
});
export function isNote(n: Note) {
  return (
    n &&
    typeof n.id === 'string' &&
    n.id.length > 0 &&
    kinds.includes(n.kind) &&
    [n.created, n.updated, n.due].every((t) => Number.isFinite(t) && t >= 0 && t < 8640000000000000) &&
    typeof n.done === 'boolean' &&
    [n.site, n.fir, n.text, n.reason, n.owner, n.partners, n.next].every(
      (s) => typeof s === 'string' && s.length <= 2000,
    )
  );
}
export function mergeNotes(a: Note[], b: Note[]) {
  const map = new Map(a.map((n) => [n.id, n]));
  for (const n of b) {
    const prev = map.get(n.id);
    if (
      isNote(n) &&
      (!prev || prev.updated < n.updated || (prev.updated === n.updated && JSON.stringify(n) > JSON.stringify(prev)))
    )
      map.set(n.id, n);
  }
  return [...map.values()].sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id));
}
export const codes = ['review', 'rate', 'program', 'closure', 'visibility', 'over'] as const;
export type Code = (typeof codes)[number];
export interface Rules {
  off: Code[];
  drop: number;
  vis: number;
  minutes: number;
  desktop: boolean;
}
export interface Signal {
  id: string;
  at: number;
  site: string;
  code: Code;
  detail: string;
  ack?: boolean;
}
interface Baseline {
  rate?: number;
  vis?: number;
  obs?: number;
  ends?: Record<string, number>;
  at: number;
}
export type Bin = {
  site: string;
  hour: number;
  at: number;
  total: number;
  cap: number | null;
  arrived?: number;
  manual: boolean;
};
export interface Book {
  notes: Note[];
  rules: Rules;
  signals: Signal[];
  last: Record<string, Baseline>;
  bins: Bin[];
  reviews: Record<string, { planned: string; actual: string; recovery: string; lesson: string; measure: string }>;
}
export const book = (): Book => ({
  notes: [],
  rules: { off: [], drop: 20, vis: 3, minutes: 90, desktop: false },
  signals: [],
  last: {},
  bins: [],
  reviews: {},
});
export const fresh = (r: Summary, key: string) => !r.missing.includes(key) && !r.old.includes(key);
export const enabled = (b: Book, s: Signal) => !b.rules.off.includes(s.code);
export const outstanding = (b: Book) => b.signals.filter((s) => enabled(b, s) && !s.ack);
export const currentPrograms = (r: Site) => r.tmi.notices.filter((n) => ['active', 'scheduled'].includes(n.phase));
export function sample(b: Book, sites: Site[], now: number, data: Record<string, { data?: DemandAirport }>): Book {
  const last = { ...b.last },
    { rules } = b,
    hour = Math.floor(now / HOUR) * HOUR;
  const signals = b.signals.filter(
    (s) =>
      s.at >= now - 24 * HOUR && (s.code !== 'review' || b.notes.some((n) => !n.done && s.id === n.id + ':' + n.due)),
  );
  const add = (site: string, code: Code, id: string, detail: string) => {
    if (!rules.off.includes(code) && !signals.some((s) => s.id === id))
      signals.unshift({ site, code, id, detail, at: now });
  };
  for (const n of b.notes)
    if (!n.done && n.due && n.due <= now) add(n.site || n.fir || 'NOC', 'review', n.id + ':' + n.due, n.text);
  const bins = b.bins.filter((x) => x.hour >= hour - 168 * HOUR);
  for (const r of sites) {
    const { v, d, tmi } = r,
      key = v.icao;
    const prev = last[key],
      base: Baseline = prev && now - prev.at < 6 * HOUR ? prev : { at: now };
    const next = { ...base, at: now };
    if (d.rate != null && (d.manual || !d.stale)) {
      if (base.rate && (base.rate - d.rate) * 100 >= rules.drop * base.rate && d.rate < base.rate)
        add(
          key,
          'rate',
          key + 'rate' + now,
          base.rate + ' → ' + d.rate + ' (' + Math.round((d.rate / base.rate - 1) * 100) + '%)',
        );
      next.rate = d.rate;
    }
    const vis = v.metar?.vis?.sm,
      obs = Date.parse(v.metar?.time ?? '');
    if (fresh(r, 'METAR') && vis != null && obs > (base.obs ?? 0)) {
      if (base.vis != null && vis < base.vis && vis <= rules.vis)
        add(key, 'visibility', key + 'vis' + obs, base.vis + ' → ' + vis + ' SM');
      next.vis = vis;
      next.obs = obs;
    }
    if (fresh(r, 'NOTAM')) {
      const ends: Record<string, number> = {};
      for (const n of closureNotices(v))
        if (n.end) {
          const old = base.ends?.[n.id] ?? (n.ref ? base.ends?.[n.ref] : undefined);
          const end = Date.parse(n.end);
          if (old && end > old)
            add(
              key,
              'closure',
              key + n.id + end,
              [closureSubject(n), n.id, when(old) + ' → ' + when(end) + (n.endEst ? ' EST' : '')].filter(Boolean).join(' · '),
            );
          ends[n.id] = end;
        }
      next.ends = ends;
    }
    if (tmi.health === 'ok')
      for (const n of currentPrograms(r))
        add(
          key,
          'program',
          key + n.kind + n.sent + n.number + n.phase,
          n.kind + ' #' + n.number + ' · ' + when(n.start) + ' – ' + when(n.until),
        );
    if (!d.stale) {
      for (const p of d.rows) {
        const ms = Date.parse(p.start);
        if (ms >= hour && ms <= now + rules.minutes * 60000 && p.over > 0)
          add(key, 'over', key + 'over' + p.start, when(ms) + ' · ' + p.total + ' / ' + p.cap);
        // First complete projection in the preceding hour. Never backfill it from the observed hour.
        if (ms > now && ms <= now + HOUR && !bins.some((x) => x.hour === ms && x.site === key))
          bins.push({ site: key, hour: ms, at: now, total: p.total, cap: p.cap, manual: d.manual });
      }
      const source = data[key]?.data;
      if (d.available && source && bins.some((x) => x.site === key && x.hour < hour && x.hour >= hour - 24 * HOUR)) {
        const actuals = periods(source, 60, {});
        for (let i = 0; i < bins.length; i++) {
          const x = bins[i];
          if (x.site !== key || x.hour >= hour || x.hour < hour - 24 * HOUR) continue;
          const arrived = actuals.find((p) => Date.parse(p.start) === x.hour)?.status.arrived;
          const times = source.buckets.map((p) => Date.parse(p.start)).filter((t) => t >= x.hour && t < x.hour + HOUR);
          if (
            arrived != null &&
            times.length === 4 &&
            [0, 1, 2, 3].every((k) => times.includes(x.hour + (k * HOUR) / 4))
          )
            bins[i] = { ...x, arrived };
        }
      }
    }
    last[key] = next;
  }
  return { ...b, last, bins, signals: signals.slice(0, 300) };
}

// Two serial fluid queues. A release limit delays part of the flow upstream.
// Integrate triangular areas when a queue clears part-way through an hour.
export interface Slot {
  hour: number;
  demand: number;
  cap: number;
}
export function simulate(slots: Slot[], limit: number | null, duration: number) {
  let upstream = 0,
    downstream = 0,
    peak = 0,
    ground = 0,
    air = 0,
    cleared: number | null = null;
  const series = slots.map(({ hour, demand, cap }, index) => {
    // A temporary release limit ends at a whole-hour boundary.
    if (index === duration) {
      downstream += upstream;
      upstream = 0;
    }
    let t = 0;
    const release = index < duration ? limit : null;
    for (let step = 0; step < 4 && t < 1 - 1e-9; step++) {
      const flow = release == null ? demand : upstream > 1e-8 ? release : Math.min(release, demand);
      const u = demand - flow,
        v = flow - cap;
      let dt = 1 - t;
      if (upstream > 1e-8 && u < 0) dt = Math.min(dt, -upstream / u);
      if (downstream > 1e-8 && v < 0) dt = Math.min(dt, -downstream / v);
      const a = Math.max(0, upstream + u * dt),
        c = Math.max(0, downstream + v * dt);
      ground += (upstream + a) * dt * 30;
      air += (downstream + c) * dt * 30;
      upstream = a < 1e-8 ? 0 : a;
      downstream = c < 1e-8 ? 0 : c;
      t += dt;
      peak = Math.max(peak, upstream + downstream);
      if (peak > 0 && !upstream && !downstream && cleared == null) cleared = hour + Math.round(t * HOUR);
      if (upstream + downstream > 0) cleared = null;
    }
    return { hour, upstream, downstream };
  });
  return { series, peak, ground, air, total: ground + air, cleared, remaining: upstream + downstream };
}
