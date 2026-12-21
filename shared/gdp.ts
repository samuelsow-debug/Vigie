// GDP model on FAA AADC arrival demand: who would be controlled under a given scope, which arrival slot each
// flight would get at the program rate, and the resulting ground delay. It follows FSM's published logic as far as
// the public data allows (1.37):
//   - slots from the hourly program rate, on whole minutes (CTAs are HHMM);
//   - exempt flights (arrived, airborne, out of scope) take slots first, at their ETA;
//   - controlled flights are ordered by schedule — FSM uses the Initial Gate Time of Arrival (IGTA), which AADC does
//     not publish, so the earliest ETA Vigie logged for the flight stands in for it (else its current ETA) — and each
//     gets the earliest free slot at or after the time it can actually arrive (ration by schedule; a flight already
//     late keeps its place and is credited with the delay it already has);
//   - a flight past its departure time that has not left cannot arrive before now + its flying time (time-out);
//   - UDP: slots reserved for pop-ups are left unassigned where pop-ups would land (their ETA + the average delay of
//     that 15-minute period × the target delay multiplier); a pop-up with no reserved slot gets the delay limit;
//   - "as of": the program can be modelled as FSM saw it at the advisory's ADL time — flights that departed after it
//     count as not departed.
// Not modelled: FSM's historical pop-up estimates, compression, substitutions, the ADL's own time-outs.
//
// AADC flight records (verified live 2026-11-30, CYYZ/CYUL): acid, type, origin, etd, destination, eta, ete,
// departureCenter, majorAirline. Canadian origins carry their ACC (CZU, CZY, CZE, CZV, CZW, CZM, CZQ); US origins
// their ARTCC (ZOB, ZTL…). Times carry a type prefix. Checked against the FAA's own per-bucket status counts:
// eta "A" = arrived; etd "A" or "E" = airborne (Flight Active); other etd prefixes (P, L, S, T…) = not departed.
import { DEMAND_STATUSES, type DemandAirport, type DemandFlight, type DemandPeriod, type DemandStatus } from './aadc';
import { etaKey } from './etaLog';

export interface GdpTier { name: string; scope: string }
/** tiers per airport, e.g. { CYUL: [{ name: 'Tier 1', scope: 'CZY CZU …' }] } */
export type GdpTiers = Record<string, GdpTier[]>;

/** One member of a tier family, with what it adds to (or drops from) the member before it. */
export interface TierStep { name: string; /** short label of a sub-tier, e.g. "2.4" */ label: string; codes: string[]; added: string[]; removed: string[] }
/** A tier that has sub-tiers ("N" with "N.1", "N.2"…): the base, its sub-tiers in order, and where the selected tier sits. */
export interface TierFamily {
  base: TierStep; steps: TierStep[];
  /** position of the selected tier in [base, ...steps] */
  at: number;
  /** selected tier = base + extra − less */
  extra: string[]; less: string[];
}
const tierCodes = (scope: string) => [...new Set(scope.toUpperCase().split(/[\s,;/]+/).filter(Boolean))];
const tierNum = (name: string) => { const m = /^(.*?)(\d+)(?:\.(\d+))?\s*$/.exec(name.trim()); return m ? { prefix: m[1].trim().toUpperCase(), major: m[2], minor: m[3] != null ? Number(m[3]) : null } : null; };
/** The family of the selected tier, when it has one: null for a tier without sub-tiers (or none selected).
 *  Computed from the tier list as served — nothing about any tier is written in the code. Sub-tiers are ordered by
 *  number (2.9 before 2.10) and each is compared with the one before it. */
export function tierFamily(tiers: GdpTier[], selected: string | null): TierFamily | null {
  const sel = selected ? tierNum(selected) : null;
  if (!sel) return null;
  const fam = tiers.map(t => ({ t, n: tierNum(t.name) })).filter(x => x.n && x.n.prefix === sel.prefix && x.n.major === sel.major)
    .sort((a, b) => (a.n!.minor ?? -1) - (b.n!.minor ?? -1));
  if (fam.length < 2 || fam[0].n!.minor != null) return null; // needs the base tier and at least one sub-tier
  const list: TierStep[] = [];
  for (const x of fam) {
    const codes = tierCodes(x.t.scope), prev = list.length ? list[list.length - 1].codes : [];
    list.push({ name: x.t.name, label: `${x.n!.major}${x.n!.minor != null ? `.${x.n!.minor}` : ''}`, codes, added: list.length ? codes.filter(c => !prev.includes(c)) : [], removed: prev.filter(c => !codes.includes(c)) });
  }
  const at = list.findIndex(x => x.name === selected);
  if (at < 0) return null;
  const [base, ...steps] = list;
  return { base, steps, at, extra: list[at].codes.filter(c => !base.codes.includes(c)), less: base.codes.filter(c => !list[at].codes.includes(c)) };
}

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
  /** arrival rate before the program starts, per clock hour (AAR); used only to warn of flights already waiting */
  beforeRate?: (hourMs: number) => number | null;
  /** slots held back each program hour for flights not yet in the data (pop-ups) */
  popups: number;
  /** pop-ups as a share of each hour's program rate (Low / Medium / High); used instead of `popups` when set */
  popupShare?: number | null;
  scope: Scope;
  /** Exact dispatch-confirmed callsigns for this program only. They keep their arrival slots. */
  individual?: (flight: Pick<DemandFlight, 'acid' | 'origin'>) => boolean;
  now: number;
  /** IGTA stand-in: earliest ETA logged per flight (etaKey(acid, origin) → ms); missing flights use their current ETA */
  orderEta?: Record<string, number>;
  /** last ETA logged before a flight was controlled (etaKey → ms): the ETA to model with when AADC shows a CTA */
  preEta?: Record<string, number>;
  /** model the program as FSM saw it at this time (the advisory's ADL time); null = now */
  asOf?: number | null;
  /** UDP target delay multiplier: where reserved slots are left (pop-up ETA + period average delay × this); default 1 */
  targetMult?: number;
  /** UDP delay limit (min): what a pop-up gets when no reserved slot is near its target; default 180 */
  delayLimit?: number;
  /** slots after the program end are for the program's flights only (those due inside it): arrivals due after the
   *  end do not take them. Used with the "program rate continues" choice (1.47); default false */
  afterProgramOnly?: boolean;
}

export const UDP_DEFAULTS = { targetMult: 1, delayLimit: 180 } as const;

export type Exempt = 'arrived' | 'airborne' | 'scope' | 'individual' | null;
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
  /** implied EDCT = slot − flying time (controlled flights with a known ETD) */
  edct: number | null;
  /** earliest time the flight can arrive (its ETA, later when timed out) — slots are given at or after it */
  erta: number;
  /** ordering time (IGTA stand-in) and where it came from: Vigie's ETA log, or the current ETA */
  order: number; orderSrc: 'log' | 'eta';
  /** past its departure time without having left: its earliest arrival moved to now + flying time */
  timedOut: boolean;
  /** state taken back to the "as of" time (departed or landed since) */
  rebuilt: boolean;
  /** flying time (ms) when known, for the EDCT */
  ete: number | null;
  /** CTA FSM assigned (AADC C-prefixed ETA) when a program is in effect */
  cta: number | null;
}

export interface GdpHour { start: number; demand: number; rate: number | null; planned: number; controlled: number; avgDelay: number | null }
export interface GdpGroup { name: string; controlled: number; delay: number; avg: number }

export interface GdpResult {
  flights: GdpFlight[];
  controlled: number;
  individual: string[];
  exempt: { arrived: number; airborne: number; scope: number };
  inWindow: number;
  totalDelay: number; avgDelay: number | null; maxDelay: number;
  /** the flight with the largest delay */
  maxAcid: string | null;
  /** controlled flights modelled from a time that already includes an existing program's delay (a CTA, or the ETA
   *  of a flight that left after the "as of" time) with no ETA logged before control: the model understates theirs */
  ctaNoPre: number;
  /** controlled flights whose slot falls after the program end, and when the last one lands */
  spill: number; lastSlot: number | null;
  hours: GdpHour[];
  byCenter: GdpGroup[]; byAirline: GdpGroup[];
  warnings: Array<{ code: string; n?: number; x?: string }>;
  /** average over every arrival in the window (exempt flights count 0) */
  avgAll: number | null;
  /** average delay of controlled flights per 15-minute period of the program (FSM's delay table) */
  bins: Array<{ start: number; n: number; avg: number | null }>;
  /** UDP: slots left for pop-ups per program hour, and what a pop-up arriving then would get */
  popups: Array<{ hour: number; reserved: number; delay: number | null; limited: boolean }>;
  /** time the program was modelled as of, ordering sources and adjustments */
  asOf: number; byLog: number; byEta: number; timedOut: number; rebuilt: number;
  reserved: number[];
  /** program in effect: modelled slot vs the CTA FSM gave, for controlled flights that have one */
  vsFsm: { n: number; meanAbs: number; within5: number; within15: number; fsmAvg: number | null } | null;
}

const H = 3600_000;

/** Pop-up slots held back in an hour at this program rate. */
export const popupsFor = (p: Pick<GdpParams, 'popups' | 'popupShare'>, rate: number) => (p.popupShare != null && p.popupShare > 0 ? Math.round(rate * p.popupShare) : p.popups);

const MIN = 60_000;

/** Slots during the program at the hourly program rate (whole minutes, evenly spaced from the top of each clock
 *  hour), then after it at the AAR. */
function makeSlots(p: GdpParams, until: number): number[] {
  const out: number[] = [];
  const h0 = Math.floor(p.start / H) * H;
  // a fractional rate (an hour with two rates: 37.5) gives whole slots, the fraction carried to the next hour
  let carry = 0, lastH = NaN;
  const add = (h: number, rate: number, from: number, to: number) => {
    if (!(rate > 0) || from >= to) return;
    let n = rate;
    if (!Number.isInteger(rate)) {
      if (h !== lastH) { const x = rate + carry; n = Math.floor(x + 1e-9); carry = Math.max(0, x - n); lastH = h; } else n = Math.floor(rate);
    }
    for (let k = 0; k < n; k++) {
      const s = h + Math.floor((k * 60) / n) * MIN;
      if (s >= from && s < to) out.push(s);
    }
  };
  for (let h = h0, i = 0; h < until; h += H, i++) {
    const rate = p.rates[Math.min(i, p.rates.length - 1)] ?? 0;
    if (h < p.end) add(h, rate, Math.max(h, p.start), Math.min(h + H, p.end));
    if (h + H > p.end) add(h, p.afterRate(h) ?? p.rates[p.rates.length - 1] ?? 0, Math.max(h, p.end), h + H);
  }
  return out.sort((a, b) => a - b);
}

/** Arrivals still waiting at the start are worth a warning from this many on. */
export const BACKLOG_MIN = 3;
/** Flights due before the program start that the airport rate cannot land by then (demand above the rate in the 3 h
 *  before): the model gives them no slot, so its delays are too low. */
function backlogAt(ertas: number[], p: GdpParams): number {
  let left = 0;
  const h0 = Math.floor(p.start / H) * H;
  for (let h = h0 - 3 * H; h < p.start; h += H) {
    const to = Math.min(h + H, p.start), rate = p.beforeRate?.(h);
    if (rate == null) { left = 0; continue; }
    left = Math.max(0, left + ertas.filter(e => e >= h && e < to).length - (rate * (to - h)) / H);
  }
  return Math.round(left);
}

/** The pop-up share (whole %, 0–60) whose modelled average delay comes closest to a target (FSM's anticipated average
 *  from the advisory); ties go to the smaller share. Every other parameter stays as given. */
export function calibratePopups(d: DemandAirport, p: GdpParams, targetAvg: number, maxPct = 60): { pct: number; avg: number | null; max: number } | null {
  let best: { pct: number; avg: number | null; max: number; err: number } | null = null;
  for (let pct = 0; pct <= maxPct; pct++) {
    const r = modelGdp(d, { ...p, popups: 0, popupShare: pct / 100 });
    if (r.avgDelay == null) continue;
    const err = Math.abs(r.avgDelay - targetAvg);
    if (!best || err < best.err - 1e-9) best = { pct, avg: r.avgDelay, max: r.maxDelay, err };
  }
  return best && { pct: best.pct, avg: best.avg, max: best.max };
}

/** Program rate of the clock hour starting at `h`. */
const rateOf = (p: GdpParams, h: number) => p.rates[Math.min(Math.round((h - Math.floor(p.start / H) * H) / H), p.rates.length - 1)] ?? 0;

/** Model a GDP on the AADC flights (FSM logic as described at the top of this file). */
export function modelGdp(d: DemandAirport, p: GdpParams): GdpResult {
  const T = p.asOf ?? p.now;
  const mult = p.targetMult ?? UDP_DEFAULTS.targetMult;
  const limit = p.delayLimit ?? UDP_DEFAULTS.delayLimit;
  const all: GdpFlight[] = [];
  for (const b of d.buckets) for (const f of b.flights) {
    const shown = f.etaIso ? Date.parse(f.etaIso) : NaN;
    if (!Number.isFinite(shown)) continue;
    const etd = f.etdIso ? Date.parse(f.etdIso) : null;
    const etdP = f.etd.charAt(0), etaP = f.eta.charAt(0);
    const key = etaKey(f.acid, f.origin);
    // a program in effect: AADC shows the CTA; model with the ETA logged before control when Vigie has it
    const cta = etaP === 'C' ? shown : null;
    const pre = p.preEta?.[key];
    const leftAt = etdP === 'A' || etdP === 'E' ? etd : null;
    // A flight that left after the "as of" time under an existing program no longer shows a CTA (AADC drops the C
    // prefix at take-off) but its ETA includes the delay it took: model it too from the ETA logged before control.
    const leftSince = p.asOf != null && leftAt != null && leftAt > T;
    const eta = cta != null || leftSince ? pre ?? shown : shown;
    const ete = etd == null ? null : Math.max(0, shown - etd);
    // state at T: landed / departed by then (actual and estimated airborne times), else on the ground
    const landedAt = etaP === 'A' ? shown : null;
    // (without an "as of" time, the state is AADC's own as published)
    const state: FlightState = p.asOf == null ? flightState(f)
      : landedAt != null && landedAt <= T ? 'arrived'
      : leftAt != null ? (leftAt <= T ? 'airborne' : 'ground')
      : landedAt != null ? 'airborne' : 'ground';
    const rebuilt = state !== flightState(f);
    const scoped = inScope(f, p.scope);
    const individual = scoped && eta >= p.start && eta < p.end && p.individual?.(f);
    // time-out: in scope, still on the ground at T, past its departure time (by under 3 h: older is a data gap)
    let erta = eta, timedOut = false;
    if (state === 'ground' && scoped && !individual && cta == null && leftAt == null && etd != null && ete != null && etd < T && T - etd <= 3 * H) {
      if (T + ete > eta) { erta = Math.ceil((T + ete) / MIN) * MIN; timedOut = true; }
    }
    const logged = p.orderEta?.[key];
    const order = logged ?? erta;
    const inWindow = erta >= p.start && erta < p.end;
    const exempt: Exempt = state === 'arrived' ? 'arrived' : state === 'airborne' ? 'airborne' : !scoped ? 'scope' : individual ? 'individual' : null;
    all.push({
      acid: f.acid, type: f.type, origin: f.origin, center: f.center, airline: f.airline, etdRaw: f.etd, etaRaw: f.eta,
      eta, etd, state, inWindow, exempt, controlled: inWindow && exempt == null, slot: null, delay: 0, edct: null,
      erta, order, orderSrc: logged != null ? 'log' : 'eta', timedOut, rebuilt, ete, cta,
    });
  }
  all.sort((a, b) => a.erta - b.erta || a.acid.localeCompare(b.acid));

  // Flights competing for slots: everything that can arrive from the program start on.
  const competing = all.filter(f => f.erta >= p.start && (!p.afterProgramOnly || f.erta < p.end));
  const queue = competing.filter(f => f.controlled).sort((a, b) => a.order - b.order || a.erta - b.erta || a.acid.localeCompare(b.acid));
  const lastEta = competing.length ? competing[competing.length - 1].erta : p.end;
  let horizon = Math.max(p.end, lastEta) + 2 * H;
  let slots = makeSlots(p, horizon);
  while (slots.length < competing.length + 4 && horizon < p.start + 72 * H) { horizon += 6 * H; slots = makeSlots(p, horizon); }

  /** One allocation: reserved slots stay empty; exempt flights first at their ETA, then the queue in IGTA order. */
  const allocate = (reserved: Set<number>) => {
    const taken = new Uint8Array(slots.length);
    for (const k of reserved) taken[k] = 2;
    const take = (from: number) => {
      let lo = 0, hi = slots.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (slots[m] < from) lo = m + 1; else hi = m; }
      for (let i = lo; i < slots.length; i++) if (!taken[i]) { taken[i] = 1; return slots[i]; }
      return null;
    };
    for (const f of competing) if (!f.controlled) take(f.erta);
    let unplaced = 0;
    for (const f of queue) {
      const s = take(f.erta);
      if (s == null) unplaced++;
      f.slot = s ?? f.erta;
      f.delay = Math.max(0, Math.round((f.slot - f.erta) / MIN));
    }
    return { taken, unplaced };
  };
  const BIN = 15 * MIN;
  const binAvg = () => {
    const m = new Map<number, { n: number; d: number }>();
    for (const f of queue) { const k = Math.floor(f.erta / BIN) * BIN; const g = m.get(k) ?? { n: 0, d: 0 }; g.n++; g.d += f.delay; m.set(k, g); }
    return m;
  };
  /** UDP: for each program hour, its pop-ups spread over the hour; each one's reserved slot is the first slot free at
   *  or after its ETA + the period's average delay × the multiplier (still inside the program). */
  const popHours: Array<{ hour: number; etas: number[] }> = [];
  for (let h = Math.floor(p.start / H) * H; h < p.end; h += H) {
    const n = popupsFor(p, rateOf(p, h));
    const from = Math.max(h, p.start), to = Math.min(h + H, p.end);
    if (n > 0 && to > from) popHours.push({ hour: h, etas: Array.from({ length: n }, (_, j) => from + Math.floor(((j + 0.5) * (to - from)) / n / MIN) * MIN) });
  }
  const placeReserve = (avg: Map<number, { n: number; d: number }>) => {
    const res = new Set<number>();
    const at = new Map<number, number>(); // pop-up ETA → reserved slot index
    for (const { etas } of popHours) for (const e of etas) {
      const g = avg.get(Math.floor(e / BIN) * BIN);
      const target = e + Math.round(((g && g.n ? g.d / g.n : 0) * mult)) * MIN;
      let k = slots.findIndex((s, i) => s >= target && s < p.end && !res.has(i));
      if (k < 0) { for (let i = slots.length - 1; i >= 0; i--) if (slots[i] < p.end && slots[i] >= e && !res.has(i)) { k = i; break; } }
      if (k >= 0) { res.add(k); at.set(e, k); }
    }
    return { res, at };
  };
  let run = allocate(new Set());
  let reserve = { res: new Set<number>(), at: new Map<number, number>() };
  if (popHours.length) {
    // two refinements: the averages used to place the reserved slots come from the allocation before
    for (let it = 0; it < 2; it++) { reserve = placeReserve(binAvg()); run = allocate(reserve.res); }
  }
  const unplaced = run.unplaced;
  for (const f of queue) f.edct = f.ete != null && f.slot != null ? f.slot - f.ete : null;
  const ctl = all.filter(f => f.controlled);
  const totalDelay = ctl.reduce((a, f) => a + f.delay, 0);
  const spillers = ctl.filter(f => (f.slot ?? 0) >= p.end);
  const lastSlot = ctl.reduce<number | null>((m, f) => (f.slot != null && (m == null || f.slot > m) ? f.slot : m), null);

  const hours: GdpHour[] = [];
  const hEnd = Math.max(p.end, lastSlot != null ? lastSlot + 1 : p.end);
  for (let h = Math.floor(p.start / H) * H, i = 0; h < hEnd; h += H, i++) {
    const during = h < p.end;
    const inH = (t: number) => t >= h && t < h + H;
    const dem = all.filter(f => inH(f.erta));
    const ctlH = dem.filter(f => f.controlled);
    hours.push({
      start: h, demand: dem.length,
      rate: during ? p.rates[Math.min(i, p.rates.length - 1)] ?? null : p.afterRate(h),
      planned: all.filter(f => inH(f.controlled ? f.slot ?? f.erta : f.erta)).length,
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
  const waiting = backlogAt(all.map(f => f.erta), p);
  if (waiting >= BACKLOG_MIN) warnings.push({ code: 'backlog', n: waiting });
  if (spillers.length) warnings.push({ code: 'spill', n: spillers.length, x: lastSlot != null ? new Date(Math.ceil(lastSlot / H) * H).toISOString() : '' });
  if (p.scope.unknown.length) warnings.push({ code: 'unknownCodes', x: p.scope.unknown.join(' ') });
  const seen = new Set(all.map(f => f.center.toUpperCase()));
  const unseen = [...p.scope.centers].filter(c => !seen.has(c) && !p.scope.all);
  if (unseen.length && !p.scope.all) warnings.push({ code: 'noTraffic', x: unseen.join(' ') });
  if (!p.popups && !p.popupShare) warnings.push({ code: 'noPopups' });
  // times that already include an existing program's delay, with no ETA from before control: a CTA, or — when a
  // program is in effect — the ETA of a flight that left after the "as of" time (it flew with its EDCT)
  const inEffect = all.some(f => f.cta != null) || (d.control != null && !/no gdp|none/i.test(d.control));
  const ctaNoPre = ctl.filter(f => (f.cta != null || (inEffect && f.rebuilt && f.state === 'ground')) && p.preEta?.[etaKey(f.acid, f.origin)] == null).length;
  if (ctaNoPre) warnings.push({ code: 'ctaNoPre', n: ctaNoPre, x: String(ctl.length) });
  if (unplaced) warnings.push({ code: 'unplaced', n: unplaced });
  const dataStart = d.buckets.length ? Date.parse(d.buckets[0].start) : p.start;
  if (p.asOf != null && Math.min(p.asOf, p.start) < dataStart) warnings.push({ code: 'asOfBeforeData', x: new Date(dataStart).toISOString() });

  const inWin = all.filter(f => f.inWindow).length;
  const bins: GdpResult['bins'] = [];
  for (let b = Math.floor(p.start / (15 * MIN)) * 15 * MIN; b < p.end; b += 15 * MIN) {
    const fs = ctl.filter(f => f.erta >= b && f.erta < b + 15 * MIN);
    bins.push({ start: b, n: fs.length, avg: fs.length ? fs.reduce((a, f) => a + f.delay, 0) / fs.length : null });
  }
  return {
    flights: all,
    controlled: ctl.length,
    individual: all.filter(f => f.inWindow && f.exempt === 'individual').map(f => (f.acid.trim() + ' ' + f.origin.trim()).toUpperCase()),
    exempt: {
      arrived: all.filter(f => f.inWindow && f.exempt === 'arrived').length,
      airborne: all.filter(f => f.inWindow && f.exempt === 'airborne').length,
      scope: all.filter(f => f.inWindow && f.exempt === 'scope').length,
    },
    inWindow: all.filter(f => f.inWindow).length,
    totalDelay, avgDelay: ctl.length ? totalDelay / ctl.length : null,
    maxDelay: ctl.reduce((m, f) => Math.max(m, f.delay), 0),
    maxAcid: ctl.reduce<GdpFlight | null>((m, f) => (!m || f.delay > m.delay ? f : m), null)?.acid ?? null,
    ctaNoPre,
    spill: spillers.length, lastSlot,
    hours,
    byCenter: group(f => f.center), byAirline: group(f => f.airline),
    warnings,
    avgAll: inWin ? totalDelay / inWin : null,
    bins,
    popups: popHours.map(({ hour, etas }) => {
      const ds = etas.map(e => { const k = reserve.at.get(e); return k == null ? null : Math.round((slots[k] - e) / MIN); });
      const ok = ds.filter((x): x is number => x != null && x <= limit);
      return { hour, reserved: etas.length, delay: ok.length ? Math.round(ok.reduce((a, x) => a + x, 0) / ok.length) : (ds.length ? limit : null), limited: ok.length < ds.length };
    }),
    asOf: T,
    byLog: ctl.filter(f => f.orderSrc === 'log').length, byEta: ctl.filter(f => f.orderSrc === 'eta').length,
    timedOut: ctl.filter(f => f.timedOut).length,
    rebuilt: all.filter(f => f.inWindow && f.rebuilt).length,
    reserved: [...reserve.res].map(k => slots[k]).sort((a, b) => a - b),
    vsFsm: (() => {
      const both = ctl.filter(f => f.cta != null && f.slot != null);
      if (!both.length) return null;
      const diffs = both.map(f => Math.abs((f.slot! - f.cta!) / MIN));
      const withPre = both.filter(f => p.preEta?.[etaKey(f.acid, f.origin)] != null);
      return {
        n: both.length, meanAbs: diffs.reduce((a, x) => a + x, 0) / diffs.length,
        within5: diffs.filter(x => x <= 5).length, within15: diffs.filter(x => x <= 15).length,
        fsmAvg: withPre.length ? withPre.reduce((a, f) => a + Math.max(0, (f.cta! - f.eta) / MIN), 0) / withPre.length : null,
      };
    })(),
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
    const at = f.controlled ? f.slot ?? f.erta : f.erta;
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
