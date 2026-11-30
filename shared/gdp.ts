// GDP model on FAA AADC arrival demand: who would be controlled under a given scope, which arrival slot each
// flight would get at the program rate, and the resulting ground delay. A planning model in the spirit of FSM's
// GDT mode (ration by schedule), not FSM: no pop-up history, no compression, no substitutions.
//
// AADC flight records (verified live 2026-11-30, CYYZ/CYUL): acid, type, origin, etd, destination, eta, ete,
// departureCenter, majorAirline. Canadian origins carry their ACC (CZU, CZY, CZE, CZV, CZW, CZM, CZQ); US origins
// their ARTCC (ZOB, ZTL…). Times carry a type prefix. Checked against the FAA's own per-bucket status counts:
// eta "A" = arrived; etd "A" or "E" = airborne (Flight Active); other etd prefixes (P, L, S, T…) = not departed.
import { DEMAND_STATUSES, type DemandAirport, type DemandFlight, type DemandPeriod, type DemandStatus } from './aadc';

export interface GdpTier { name: string; scope: string }
/** tiers per airport, e.g. { CYUL: [{ name: 'Tier 1', scope: 'CZY CZU …' }] } */
export type GdpTiers = Record<string, GdpTier[]>;

export const CANADA_CENTERS = ['CZV', 'CZE', 'CZW', 'CZY', 'CZU', 'CZM', 'CZQ'];
export const US_CONUS_ARTCC = ['ZAB', 'ZAU', 'ZBW', 'ZDC', 'ZDV', 'ZFW', 'ZHU', 'ZID', 'ZJX', 'ZKC', 'ZLA', 'ZLC', 'ZMA', 'ZME', 'ZMP', 'ZNY', 'ZOA', 'ZOB', 'ZSE', 'ZTL'];
const FILLER = new Set(['ALL', 'CONTINENTAL', 'US', 'USA', 'AND', 'CANADA', 'CDN', '+', '&', ',']);

export interface Scope { centers: Set<string>; airports: Set<string>; all: boolean; unknown: string[]; text: string }

/** Facility list → scope. 3-letter codes are departure centres (CZx, Zxx); 4-letter codes are origin airports
 *  (Canadian ICAO, or US ICAO which also matches the FAA 3-letter id used by AADC). A flight is in scope when its
 *  departure centre or its origin airport is listed. "ALL" = every Canadian ACC and continental US ARTCC. */
export function parseScope(text: string): Scope {
  const toks = text.toUpperCase().split(/[\s,;/]+/).filter(Boolean);
  const all = toks.includes('ALL');
  const centers = new Set<string>(all ? [...CANADA_CENTERS, ...US_CONUS_ARTCC] : []);
  const airports = new Set<string>();
  const unknown: string[] = [];
  for (const t of toks) {
    if (/^(CZ[A-Z]|Z[A-Z]{2})$/.test(t)) centers.add(t);
    else if (/^[CK][A-Z0-9]{3}$/.test(t) && !FILLER.has(t)) { airports.add(t); if (t[0] === 'K') airports.add(t.slice(1)); } // AADC lists US origins by FAA 3-letter id
    else if (!FILLER.has(t)) unknown.push(t);
  }
  return { centers, airports, all, unknown, text };
}

export type FlightState = 'arrived' | 'airborne' | 'ground';
export function flightState(f: Pick<DemandFlight, 'etd' | 'eta'>): FlightState {
  if (/^A/.test(f.eta)) return 'arrived';
  if (/^[AE]/.test(f.etd)) return 'airborne';
  return 'ground';
}

export const inScope = (f: Pick<DemandFlight, 'center' | 'origin'>, s: Scope) => s.centers.has(f.center.toUpperCase()) || s.airports.has(f.origin.toUpperCase());

export interface GdpParams {
  start: number; end: number;
  /** program rate per clock hour, from the hour containing start; the last value repeats if the array is short */
  rates: number[];
  /** arrival rate after the program ends, per clock hour (AAR); used to place flights pushed past the end */
  afterRate: (hourMs: number) => number | null;
  /** slots held back each program hour for flights not yet in the data (pop-ups) */
  popups: number;
  /** pop-ups as a share of each hour's program rate (Low / Medium / High); used instead of `popups` when set */
  popupShare?: number | null;
  scope: Scope;
  now: number;
}

export type Exempt = 'arrived' | 'airborne' | 'scope' | null;
export interface GdpFlight {
  acid: string; type: string; origin: string; center: string; airline: string;
  eta: number; etd: number | null; etdRaw: string; etaRaw: string;
  state: FlightState;
  /** in the program: original ETA inside the program window */
  inWindow: boolean;
  exempt: Exempt;
  controlled: boolean;
  slot: number | null;
  /** ground delay in minutes (controlled flights) */
  delay: number;
  /** implied EDCT = ETD + delay (controlled flights with a known ETD) */
  edct: number | null;
}

export interface GdpHour { start: number; demand: number; rate: number | null; planned: number; controlled: number; avgDelay: number | null }
export interface GdpGroup { name: string; controlled: number; delay: number; avg: number }

export interface GdpResult {
  flights: GdpFlight[];
  controlled: number;
  exempt: { arrived: number; airborne: number; scope: number };
  inWindow: number;
  totalDelay: number; avgDelay: number | null; maxDelay: number;
  /** controlled flights whose slot falls after the program end, and when the last one lands */
  spill: number; lastSlot: number | null;
  hours: GdpHour[];
  byCenter: GdpGroup[]; byAirline: GdpGroup[];
  warnings: Array<{ code: string; n?: number; x?: string }>;
}

const H = 3600_000;

/** Pop-up slots held back in an hour at this program rate. */
export const popupsFor = (p: Pick<GdpParams, 'popups' | 'popupShare'>, rate: number) => (p.popupShare != null && p.popupShare > 0 ? Math.round(rate * p.popupShare) : p.popups);

/** Slots during the program at the hourly program rate, then after it at the AAR. Pop-up slots are held back
 *  evenly in each program hour. */
function makeSlots(p: GdpParams, until: number): number[] {
  const out: number[] = [];
  const h0 = Math.floor(p.start / H) * H;
  const add = (h: number, rate: number, from: number, to: number, hold: number) => {
    if (!(rate > 0) || from >= to) return;
    const held = new Set<number>();
    if (hold > 0) { const n = Math.min(hold, rate); for (let j = 0; j < n; j++) held.add(Math.floor(((j + 0.5) * rate) / n)); }
    for (let k = 0; k < rate; k++) {
      const s = h + Math.round((k * H) / rate);
      if (!held.has(k) && s >= from && s < to) out.push(s);
    }
  };
  for (let h = h0, i = 0; h < until; h += H, i++) {
    const rate = p.rates[Math.min(i, p.rates.length - 1)] ?? 0;
    if (h < p.end) add(h, rate, Math.max(h, p.start), Math.min(h + H, p.end), popupsFor(p, rate));
    if (h + H > p.end) add(h, p.afterRate(h) ?? p.rates[p.rates.length - 1] ?? 0, Math.max(h, p.end), h + H, 0);
  }
  return out.sort((a, b) => a - b);
}

/** Model a GDP on the AADC flights (ration by original ETA). */
export function modelGdp(d: DemandAirport, p: GdpParams): GdpResult {
  const all: GdpFlight[] = [];
  for (const b of d.buckets) for (const f of b.flights) {
    const eta = f.etaIso ? Date.parse(f.etaIso) : NaN;
    if (!Number.isFinite(eta)) continue;
    const state = flightState(f);
    const scoped = inScope(f, p.scope);
    const inWindow = eta >= p.start && eta < p.end;
    const exempt: Exempt = state === 'arrived' ? 'arrived' : state === 'airborne' ? 'airborne' : !scoped ? 'scope' : null;
    all.push({
      acid: f.acid, type: f.type, origin: f.origin, center: f.center, airline: f.airline, etdRaw: f.etd, etaRaw: f.eta,
      eta, etd: f.etdIso ? Date.parse(f.etdIso) : null, state, inWindow, exempt, controlled: inWindow && exempt == null, slot: null, delay: 0, edct: null,
    });
  }
  all.sort((a, b) => a.eta - b.eta || a.acid.localeCompare(b.acid));

  // Flights competing for slots: everything arriving from the program start on.
  const competing = all.filter(f => f.eta >= p.start);
  // enough slots for every competing flight (capped at 72 h after the start)
  const lastEta = competing.length ? competing[competing.length - 1].eta : p.end;
  let horizon = Math.max(p.end, lastEta) + 2 * H;
  let slots = makeSlots(p, horizon);
  while (slots.length < competing.length + 4 && horizon < p.start + 72 * H) { horizon += 6 * H; slots = makeSlots(p, horizon); }
  const taken = new Uint8Array(slots.length);
  const take = (from: number) => {
    // earliest free slot at or after `from` (binary search for the start, then scan)
    let lo = 0, hi = slots.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (slots[m] < from) lo = m + 1; else hi = m; }
    for (let i = lo; i < slots.length; i++) if (!taken[i]) { taken[i] = 1; return slots[i]; }
    return null;
  };
  // 1) uncontrolled flights (exempt, or outside the window) keep their ETA and use the capacity first
  for (const f of competing) if (!f.controlled) take(f.eta);
  // 2) controlled flights, in original ETA order, get the earliest free slot at or after their ETA
  let unplaced = 0;
  for (const f of competing) {
    if (!f.controlled) continue;
    const s = take(f.eta);
    if (s == null) unplaced++;
    f.slot = s ?? f.eta;
    f.delay = Math.max(0, Math.round((f.slot - f.eta) / 60_000));
    f.edct = f.etd != null ? f.etd + f.delay * 60_000 : null;
  }

  const ctl = all.filter(f => f.controlled);
  const totalDelay = ctl.reduce((a, f) => a + f.delay, 0);
  const spillers = ctl.filter(f => (f.slot ?? 0) >= p.end);
  const lastSlot = ctl.reduce<number | null>((m, f) => (f.slot != null && (m == null || f.slot > m) ? f.slot : m), null);

  const hours: GdpHour[] = [];
  const hEnd = Math.max(p.end, lastSlot != null ? lastSlot + 1 : p.end);
  for (let h = Math.floor(p.start / H) * H, i = 0; h < hEnd; h += H, i++) {
    const during = h < p.end;
    const inH = (t: number) => t >= h && t < h + H;
    const dem = all.filter(f => inH(f.eta));
    const ctlH = dem.filter(f => f.controlled);
    hours.push({
      start: h, demand: dem.length,
      rate: during ? p.rates[Math.min(i, p.rates.length - 1)] ?? null : p.afterRate(h),
      planned: all.filter(f => inH(f.controlled ? f.slot ?? f.eta : f.eta)).length,
      controlled: ctlH.length,
      avgDelay: ctlH.length ? ctlH.reduce((a, f) => a + f.delay, 0) / ctlH.length : null,
    });
  }

  const group = (key: (f: GdpFlight) => string): GdpGroup[] => {
    const m = new Map<string, { n: number; d: number }>();
    for (const f of ctl) { const k = key(f) || '—'; const g = m.get(k) ?? { n: 0, d: 0 }; g.n++; g.d += f.delay; m.set(k, g); }
    return [...m.entries()].map(([name, g]) => ({ name, controlled: g.n, delay: g.d, avg: g.d / g.n })).sort((a, b) => b.delay - a.delay || b.controlled - a.controlled);
  };

  const warnings: GdpResult['warnings'] = [];
  const edctNow = d.buckets.reduce((a, b) => a + b.status.edct, 0);
  if ((d.control && !/no gdp|none/i.test(d.control)) || edctNow > 0) warnings.push({ code: 'existing', x: d.control ?? '', n: edctNow });
  // check the airborne/arrived reading of the time prefixes against the FAA's own status counts
  let diff = 0;
  for (const b of d.buckets) {
    const mine = b.flights.filter(f => flightState(f) !== 'ground').length;
    diff += Math.abs(mine - (b.status.arrived + b.status.active));
  }
  if (diff > 0) warnings.push({ code: 'statusDiff', n: diff });
  const dataEnd = d.buckets.length ? Date.parse(d.buckets[d.buckets.length - 1].start) + 15 * 60_000 : p.end;
  if (p.end > dataEnd) warnings.push({ code: 'beyondData', x: new Date(dataEnd).toISOString() });
  if (p.start < p.now - 5 * 60_000) warnings.push({ code: 'startPast' });
  if (spillers.length) warnings.push({ code: 'spill', n: spillers.length, x: lastSlot != null ? new Date(Math.ceil(lastSlot / H) * H).toISOString() : '' });
  if (p.scope.unknown.length) warnings.push({ code: 'unknownCodes', x: p.scope.unknown.join(' ') });
  const seen = new Set(all.map(f => f.center.toUpperCase()));
  const unseen = [...p.scope.centers].filter(c => !seen.has(c) && !p.scope.all);
  if (unseen.length && !p.scope.all) warnings.push({ code: 'noTraffic', x: unseen.join(' ') });
  if (!p.popups && !p.popupShare) warnings.push({ code: 'noPopups' });
  if (unplaced) warnings.push({ code: 'unplaced', n: unplaced });

  return {
    flights: all,
    controlled: ctl.length,
    exempt: {
      arrived: all.filter(f => f.inWindow && f.exempt === 'arrived').length,
      airborne: all.filter(f => f.inWindow && f.exempt === 'airborne').length,
      scope: all.filter(f => f.inWindow && f.exempt === 'scope').length,
    },
    inWindow: all.filter(f => f.inWindow).length,
    totalDelay, avgDelay: ctl.length ? totalDelay / ctl.length : null,
    maxDelay: ctl.reduce((m, f) => Math.max(m, f.delay), 0),
    spill: spillers.length, lastSlot,
    hours,
    byCenter: group(f => f.center), byAirline: group(f => f.airline),
    warnings,
  };
}

/** The modelled arrivals as chart periods (FSM status colours: controlled flights shown as EDCT issued). */
export function modelPeriods(r: GdpResult, p: Pick<GdpParams, 'start' | 'end' | 'rates' | 'afterRate'>, minutes: 15 | 30 | 60, from: number, to: number, now: number, aarAt: (hourMs: number) => number | null): DemandPeriod[] {
  const span = minutes * 60_000;
  const out: DemandPeriod[] = [];
  const h0 = Math.floor(p.start / H) * H;
  for (let t = Math.floor(from / span) * span; t < to; t += span) {
    const status = Object.fromEntries(DEMAND_STATUSES.map(s => [s, 0])) as Record<DemandStatus, number>;
    const hour = Math.floor(t / H) * H;
    const during = hour >= h0 && hour < p.end;
    const rate = during ? p.rates[Math.min(Math.round((hour - h0) / H), p.rates.length - 1)] ?? null : aarAt(hour);
    const aar = aarAt(hour);
    out.push({ start: new Date(t).toISOString(), minutes, status, fix: {}, center: {}, total: 0, cap: rate == null ? null : (rate * minutes) / 60, faaCap: aar == null ? null : (aar * minutes) / 60, over: 0, raw: {} });
  }
  const t0 = out.length ? Date.parse(out[0].start) : 0;
  for (const f of r.flights) {
    const at = f.controlled ? f.slot ?? f.eta : f.eta;
    const i = Math.floor((at - t0) / span);
    if (i < 0 || i >= out.length) continue;
    const s: DemandStatus = f.state === 'arrived' ? 'arrived' : f.state === 'airborne' ? 'active' : f.controlled ? 'edct' : f.etd != null && f.etd < now ? 'pastDept' : 'departing';
    out[i].status[s]++;
    out[i].center[f.center || 'OTHER'] = (out[i].center[f.center || 'OTHER'] ?? 0) + 1;
    out[i].total++;
  }
  for (const q of out) q.over = q.cap != null ? Math.max(0, q.total - q.cap) : 0;
  return out;
}

// ---------------------------------------------------------------- impact

export interface ImpactLevel { name: string; min: number; tone: 'ok' | 'warn' | 'bad' }
/** Impact table from the GDP evaluator: classify the rounded average program delay. */
export const IMPACT_DEFAULT: ImpactLevel[] = [
  { name: 'Nil', min: 0, tone: 'ok' },
  { name: 'Low', min: 11, tone: 'ok' },
  { name: 'Moderate', min: 15, tone: 'warn' },
  { name: 'High', min: 45, tone: 'bad' },
];
export function impactOf(avg: number | null, table: ImpactLevel[] = IMPACT_DEFAULT): ImpactLevel | null {
  if (avg == null) return null;
  const r = Math.round(avg);
  return [...table].sort((a, b) => b.min - a.min).find(l => r >= l.min) ?? table[0];
}

/** Validate tiers loaded from configuration. */
export function parseTiers(raw: unknown): GdpTiers {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('tiers must be an object keyed by airport');
  const out: GdpTiers = {};
  for (const [icao, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Z]{4}$/.test(icao) || !Array.isArray(list)) throw new Error(`bad tier list for ${icao}`);
    out[icao] = list.map((t, i) => {
      if (Array.isArray(t) && t.length === 2) return { name: String(t[0]), scope: String(t[1]) };
      if (t && typeof t === 'object' && 'name' in t && 'scope' in t) return { name: String((t as GdpTier).name), scope: String((t as GdpTier).scope) };
      throw new Error(`bad tier ${i} for ${icao}`);
    });
  }
  return out;
}
