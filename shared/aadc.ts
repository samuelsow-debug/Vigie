// FAA Airport Arrival Demand Chart (AADC) — normalisation and demand/capacity analysis.
// Source: https://www.fly.faa.gov/aadc/api/airports/{ICAO} (public JSON behind the FAA ATCSCC AADC page).
// Times in the feed are UTC: 15-minute buckets (day + HHMM), one AAR value per hour, update time as DDHHMM.

/**
 * Flight status as in the FSM Bar Graph "Status" tab (FSM User's Guide v13, Table 3-4), mapped from the AADC names:
 * Arrived → Arrived (black) · Flight Active → Flight Active (red) · EDCT Issued → Departing (EDCT Issued) (brown) ·
 * Past Dept Time → Departing (Past EDT) (dark green) · Departing → Departing (No CTD) (light green) ·
 * Irregular → irregular (no FSM status colour). Stack order bottom → top follows the flight's progress.
 */
export type DemandStatus = 'arrived' | 'active' | 'edct' | 'pastDept' | 'departing' | 'irregular';
export const DEMAND_STATUSES: DemandStatus[] = ['arrived', 'active', 'edct', 'pastDept', 'departing', 'irregular'];
const emptyStatus = (): Record<DemandStatus, number> => ({ arrived: 0, active: 0, edct: 0, pastDept: 0, departing: 0, irregular: 0 });

export interface DemandFlight {
  acid: string; type: string; origin: string; airline: string; center: string;
  etd: string; eta: string; // as published, e.g. "A30/0128" (prefix = time type)
  etdIso: string | null; etaIso: string | null;
}

export interface DemandBucket {
  start: string; // ISO UTC
  status: Record<DemandStatus, number>;
  /** raw status names and counts as published */
  raw: Record<string, number>;
  total: number;
  fix: Record<string, number>;
  center: Record<string, number>;
  flights: DemandFlight[];
}

export interface DemandAirport {
  icao: string;
  updated: string | null;
  control: string | null;
  defaultAar: number | null;
  /** hourly AAR as published by the FAA, aligned on whole UTC hours */
  rates: Array<{ start: string; aar: number | null }>;
  buckets: DemandBucket[];
  totalFlights: number | null;
  cancelled: number | null;
  fixes: string[];
}

const STATUS_MAP: Record<string, DemandStatus> = {
  'Arrived': 'arrived',
  'Flight Active': 'active',
  'EDCT Issued': 'edct',
  'Past Dept Time': 'pastDept',
  'Departing': 'departing',
  'Irregular': 'irregular',
};

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** Resolve a day-of-month (+HHMM) against a reference date, allowing month roll-over in either direction. */
function resolveDay(day: number, hhmm: string, ref: { y: number; m: number; d: number }): number | null {
  if (!Number.isFinite(day) || !/^\d{4}$/.test(hhmm)) return null;
  let y = ref.y, m = ref.m;
  if (day < ref.d - 15) { m += 1; if (m > 12) { m = 1; y += 1; } }
  else if (day > ref.d + 15) { m -= 1; if (m < 1) { m = 12; y -= 1; } }
  return Date.UTC(y, m - 1, day, Number(hhmm.slice(0, 2)), Number(hhmm.slice(2, 4)));
}

/** "A30/0128" → ISO, using the same month logic. */
function flightTime(s: string | undefined, ref: { y: number; m: number; d: number }): string | null {
  const m = /^[A-Z]?(\d{2})\/(\d{4})$/.exec(s ?? '');
  if (!m) return null;
  const ms = resolveDay(Number(m[1]), m[2], ref);
  return ms == null ? null : new Date(ms).toISOString();
}

export function parseAadc(json: any, fallbackRef: Date = new Date()): DemandAirport {
  if (!json || typeof json !== 'object' || !Array.isArray(json.timeBuckets)) throw new Error('unexpected AADC response (no timeBuckets)');
  const ref = {
    y: num(json.year) ?? fallbackRef.getUTCFullYear(),
    m: num(json.month) ?? fallbackRef.getUTCMonth() + 1,
    d: num(json.day) ?? fallbackRef.getUTCDate(),
  };
  let updated: string | null = null;
  const dt = String(json.dateTime ?? '');
  if (/^\d{6}$/.test(dt)) {
    const ms = resolveDay(Number(dt.slice(0, 2)), dt.slice(2, 6), ref);
    if (ms != null) updated = new Date(ms).toISOString();
  }
  const buckets: DemandBucket[] = [];
  for (const b of json.timeBuckets as any[]) {
    const ms = resolveDay(num(b.day) ?? ref.d, String(b.time ?? ''), ref);
    if (ms == null) continue;
    const status = emptyStatus();
    const raw: Record<string, number> = {};
    const fix: Record<string, number> = {};
    const center: Record<string, number> = {};
    for (const c of (b.counts ?? []) as any[]) {
      const n = num(c.count) ?? 0;
      if (c.type === 'STATUS') { raw[c.name] = n; status[STATUS_MAP[c.name] ?? 'irregular'] += n; }
      else if (c.type === 'FIX') fix[c.name] = n;
      else if (c.type === 'CENTER') center[c.name] = n;
    }
    const flights: DemandFlight[] = ((b.flights ?? []) as any[]).map(f => ({
      acid: String(f.acid ?? ''), type: String(f.type ?? ''), origin: String(f.origin ?? ''), airline: String(f.majorAirline ?? ''), center: String(f.departureCenter ?? ''),
      etd: String(f.etd ?? ''), eta: String(f.eta ?? ''), etdIso: flightTime(f.etd, ref), etaIso: flightTime(f.eta, ref),
    }));
    const total = Object.values(status).reduce((a, x) => a + x, 0);
    buckets.push({ start: new Date(ms).toISOString(), status, raw, total, fix, center, flights });
  }
  buckets.sort((a, b) => a.start.localeCompare(b.start));
  const rates: DemandAirport['rates'] = [];
  if (buckets.length && Array.isArray(json.rates)) {
    const h0 = Math.floor(Date.parse(buckets[0].start) / 3600_000) * 3600_000;
    (json.rates as unknown[]).forEach((r, i) => rates.push({ start: new Date(h0 + i * 3600_000).toISOString(), aar: num(r) }));
  }
  return {
    icao: String(json.name ?? ''),
    updated,
    control: json.control ? String(json.control) : null,
    defaultAar: num(json.defaultAarRate),
    rates,
    buckets,
    totalFlights: num(json.totalFlightCount),
    cancelled: num(json.cancelledFlightCount),
    fixes: Array.isArray(json.fixes) ? json.fixes.map(String) : [],
  };
}

// ---------------------------------------------------------------- analysis

export interface DemandPeriod {
  start: string; minutes: 15 | 30 | 60;
  status: Record<DemandStatus, number>;
  fix: Record<string, number>;
  center: Record<string, number>;
  total: number;
  /** capacity used for this period: the user's rate when one is set, otherwise the FAA AAR (scaled to the bin) */
  cap: number | null;
  /** the FAA AAR for this period (scaled to the bin), whatever the override */
  faaCap: number | null;
  over: number; // demand above capacity (0 when not over or capacity unknown)
  raw: Record<string, number>;
}

// ---------------------------------------------------------------- the user's own arrival rates

/** An arrival rate the user set for [from, to) — any minute (ISO times). */
export interface AarPeriod { from: string; to: string; rate: number }
/** The user's arrival rates for one airport: one rate for all hours and/or rates by period. A period wins over the
 *  single rate; where periods overlap, the one that starts later takes over from its start. Elsewhere the FAA AAR. */
export interface AarPlan { base?: number | null; periods?: AarPeriod[] }
/** A single rate (earlier versions) or a plan. */
export type AarSpec = number | null | undefined | AarPlan;

const HOUR = 3600_000;
function planOf(spec: AarSpec): { base: number | null; periods: Array<{ a: number; b: number; rate: number }> } {
  if (spec == null) return { base: null, periods: [] };
  if (typeof spec === 'number') return { base: spec > 0 ? spec : null, periods: [] };
  const periods = (spec.periods ?? []).map(p => ({ a: Date.parse(p.from), b: Date.parse(p.to), rate: p.rate }))
    .filter(p => Number.isFinite(p.a) && Number.isFinite(p.b) && p.b > p.a && p.rate > 0)
    .sort((x, y) => x.a - y.a);
  return { base: spec.base != null && spec.base > 0 ? spec.base : null, periods };
}
/** True when the user set any rate of their own. */
export function hasOwnRate(spec: AarSpec): boolean { const p = planOf(spec); return p.base != null || p.periods.length > 0; }
/** Half-open interval, including short overrides between quarter-hour marks. */
export function hasOwnRateBetween(spec: AarSpec, from: number, to: number): boolean {
  const p = planOf(spec);
  return to > from && (p.base != null || p.periods.some(x => x.a < to && x.b > from));
}
/** True when the user set rates by period. */
export function hasRatePeriods(spec: AarSpec): boolean { return planOf(spec).periods.length > 0; }
/** The user's own rate in force at `ms` (per hour), or null where they set none. */
export function ownRateAt(spec: AarSpec, ms: number): number | null {
  const p = planOf(spec);
  let r: number | null = null;
  for (const x of p.periods) if (ms >= x.a && ms < x.b) r = x.rate; // sorted by start: the later start wins
  return r ?? p.base;
}
/** FAA AAR of the clock hour containing `ms`. */
export function faaRateAt(d: DemandAirport, ms: number): number | null {
  const h = Math.floor(ms / HOUR) * HOUR;
  return d.rates.find(r => Date.parse(r.start) === h)?.aar ?? d.defaultAar ?? null;
}
/** Rate in force at `ms`: the user's, else the FAA AAR. */
export function rateAt(d: DemandAirport, spec: AarSpec, ms: number): number | null { return ownRateAt(spec, ms) ?? faaRateAt(d, ms); }
/** Arrivals the rates allow in [a, b): each rate counted for the minutes it is in force (null if a rate is unknown). */
export function capacityBetween(d: DemandAirport, spec: AarSpec, a: number, b: number): number | null {
  const p = planOf(spec);
  const cuts = new Set<number>([a, b]);
  for (let h = Math.floor(a / HOUR) * HOUR + HOUR; h < b; h += HOUR) cuts.add(h);
  for (const x of p.periods) { if (x.a > a && x.a < b) cuts.add(x.a); if (x.b > a && x.b < b) cuts.add(x.b); }
  const pts = [...cuts].sort((x, y) => x - y);
  let sum = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const r = rateAt(d, spec, pts[i]);
    if (r == null) return null;
    sum += (r * (pts[i + 1] - pts[i])) / HOUR;
  }
  return Math.round(sum * 1000) / 1000;
}
/** Periods still worth keeping: those that end within the last `keepH` hours or later. */
export function liveRatePeriods(list: AarPeriod[] | undefined, now: number, keepH = 12): AarPeriod[] {
  return (list ?? []).filter(p => Date.parse(p.to) > now - keepH * HOUR);
}

/** Group 15-minute buckets into periods of the requested size, with capacity from hourly AAR or the user's rates. */
export function periods(d: DemandAirport, minutes: 15 | 30 | 60, spec?: AarSpec): DemandPeriod[] {
  const faaAt = (ms: number) => faaRateAt(d, ms);
  const out = new Map<number, DemandPeriod>();
  for (const b of d.buckets) {
    const ms = Date.parse(b.start);
    const k = Math.floor(ms / (minutes * 60_000)) * minutes * 60_000;
    let p = out.get(k);
    if (!p) {
      const faa = faaAt(k);
      const cap = hasOwnRate(spec) ? capacityBetween(d, spec, k, k + minutes * 60_000) : faa == null ? null : (faa * minutes) / 60;
      p = { start: new Date(k).toISOString(), minutes, status: emptyStatus(), fix: {}, center: {}, total: 0, cap, faaCap: faa == null ? null : (faa * minutes) / 60, over: 0, raw: {} };
      out.set(k, p);
    }
    for (const s of DEMAND_STATUSES) p.status[s] += b.status[s];
    for (const [n, c] of Object.entries(b.raw)) p.raw[n] = (p.raw[n] ?? 0) + c;
    for (const [n, c] of Object.entries(b.fix)) p.fix[n] = (p.fix[n] ?? 0) + c;
    for (const [n, c] of Object.entries(b.center)) p.center[n] = (p.center[n] ?? 0) + c;
    p.total += b.total;
  }
  const list = [...out.values()].sort((a, b) => a.start.localeCompare(b.start));
  for (const p of list) p.over = p.cap != null ? Math.max(0, p.total - p.cap) : 0;
  return list;
}

export interface DemandAnalysis {
  from: string; to: string; hours: number;
  demand: number; capacity: number | null; utilisation: number | null;
  peak: DemandPeriod | null;
  overHours: DemandPeriod[];
  excess: number;
  /** simple deterministic queue: excess carried hour to hour at the AAR */
  queue: { max: number; at: string | null; clearMin: number | null; endsWith: number };
  firm: { airborneOrLanded: number; notDeparted: number; edct: number; pastDept: number; irregular: number; share: number | null };
  fixes: Array<{ name: string; n: number; share: number }>;
  centers: Array<{ name: string; n: number; share: number }>;
  flights: number;
}

/** Demand vs capacity over [fromMs, toMs), hourly. A period that does not start and end on whole hours (typed by
 *  hand) is counted on the FAA's 15-minute buckets it covers (start rounded down, end up, to 15 min): demand, capacity
 *  (the hourly rate prorated), status, fixes and centres; the busiest hour, hours above the rate and the queue stay
 *  on the whole hours the period touches. */
export function analyse(d: DemandAirport, fromMs: number, toMs: number, spec?: AarSpec): DemandAnalysis {
  const Q = 15 * 60_000;
  const q0 = Math.floor(fromMs / Q) * Q, q1 = Math.ceil(toMs / Q) * Q;
  const partial = q0 % 3600_000 !== 0 || q1 % 3600_000 !== 0;
  const hrs = periods(d, 60, spec).filter(p => Date.parse(p.start) >= Math.floor(fromMs / 3600_000) * 3600_000 && Date.parse(p.start) < toMs);
  const qs = partial ? periods(d, 15, spec).filter(p => Date.parse(p.start) >= q0 && Date.parse(p.start) < q1) : hrs;
  const demand = qs.reduce((a, p) => a + p.total, 0);
  const capKnown = qs.every(p => p.cap != null) && qs.length > 0;
  const capacity = capKnown ? qs.reduce((a, p) => a + (p.cap ?? 0), 0) : null;
  const peak = hrs.reduce<DemandPeriod | null>((best, p) => (!best || p.total > best.total ? p : best), null);
  const overHours = hrs.filter(p => p.over > 0);
  let q = 0, qMax = 0, qAt: string | null = null, qCap: number | null = null;
  for (const p of hrs) {
    if (p.cap == null) continue;
    q = Math.max(0, q + p.total - p.cap);
    if (q > qMax) { qMax = q; qAt = p.start; qCap = p.cap; }
  }
  const sum = (k: string) => qs.reduce((a, p) => a + (p.raw[k] ?? 0), 0);
  const airborneOrLanded = qs.reduce((a, p) => a + p.status.arrived + p.status.active, 0);
  const notDeparted = qs.reduce((a, p) => a + p.status.departing + p.status.pastDept, 0);
  const edct = qs.reduce((a, p) => a + p.status.edct, 0);
  const lo = partial ? q0 : Math.floor(fromMs / 3600_000) * 3600_000, hi = partial ? q1 : toMs;
  const tally = (pick: (b: DemandBucket) => Record<string, number>) => {
    const m = new Map<string, number>();
    for (const b of d.buckets) {
      const ms = Date.parse(b.start);
      if (ms < lo || ms >= hi) continue;
      for (const [k, v] of Object.entries(pick(b))) m.set(k, (m.get(k) ?? 0) + v);
    }
    const tot = [...m.values()].reduce((a, x) => a + x, 0) || 1;
    return [...m.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([name, n]) => ({ name, n, share: n / tot }));
  };
  return {
    from: partial ? new Date(q0).toISOString() : hrs[0]?.start ?? new Date(fromMs).toISOString(),
    to: partial ? new Date(q1).toISOString() : hrs.length ? new Date(Date.parse(hrs[hrs.length - 1].start) + 3600_000).toISOString() : new Date(toMs).toISOString(),
    hours: partial ? (q1 - q0) / 3600_000 : hrs.length,
    demand, capacity, utilisation: capacity ? demand / capacity : null,
    peak, overHours, excess: overHours.reduce((a, p) => a + p.over, 0),
    queue: { max: qMax, at: qAt, clearMin: qMax > 0 && qCap ? Math.round((qMax / qCap) * 60) : null, endsWith: q },
    firm: { airborneOrLanded, notDeparted, edct, pastDept: sum('Past Dept Time'), irregular: sum('Irregular'), share: demand ? airborneOrLanded / demand : null },
    fixes: tally(b => b.fix), centers: tally(b => b.center),
    flights: demand,
  };
}
