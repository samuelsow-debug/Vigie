// Capacity check: demand (FAA AADC) against the arrival rates of the ATFM Policy Manual, hour by hour, with the
// weather category (METAR now, TAF after), the crosswind criteria and runway availability, an airborne-holding
// model (FSM: delay = slot − ETA) and the manual's TMI triggers. The manual's tables and criteria are NAV CANADA
// proprietary: they are not in this code. They arrive at run time as AtfmData (sealed on the server, served behind
// the passcode); the tests use invented values. A planning aid — the ODM / NOC decide (CDM).
import { capacityBetween, hasOwnRateBetween, type AarSpec, type DemandAirport } from './aadc';
import { modelGdp, parseScope, type GdpTier } from './gdp';
import { activeUpdate, publishedTiers, distanceTrial, firstMatch, isTrialTier, type GdpUpdate } from './gdpPolicy';
import { CAT1_FT, CAT2_FT } from './rvr';
import type { Conditions, Metar, Taf, Wind } from './types';
import { checkRunwayWind, runwayWind, type LimitSettings, type SurfaceCond } from './wind';

const H = 3600_000;

// ---------------------------------------------------------------- data (sealed on the server)

export type CatKey = 'visual' | 'vmc' | 'imc' | 'cat2' | 'cat3';
export const CAT_KEYS: CatKey[] = ['visual', 'vmc', 'imc', 'cat2', 'cat3'];
const CAT_RANK: Record<CatKey, number> = { visual: 0, vmc: 1, imc: 2, cat2: 3, cat3: 4 };
export const worseCat = (a: CatKey | null, b: CatKey | null): CatKey | null => (a == null ? b : b == null ? a : CAT_RANK[a] >= CAT_RANK[b] ? a : b);

export interface RowUse { a: string[]; d: string[] }
export interface AtfmRow { id: string; kind: string; arr: string; dep: string; cells: Record<CatKey, string>; cat23Raw: string; use: RowUse[]; note: string }
export interface WinterRate { label: string; aar: string; kinds: string[]; rwys?: string[] }
export interface CatThresholds { visual: { ceilFt: number; visSm: number }; vmc: { ceilFt: number; visSm: number } }
export interface AtfmAirport {
  name: string; appendix: string; pages: string;
  headers: { visual: string; vmc: string; imc: string; cat23: string };
  thresholds: CatThresholds; rows: AtfmRow[]; notes: string[]; vigieNotes?: string[]; winter: WinterRate[];
}
export interface AtfmRules {
  spikeRecoveryMin: number; holdMin: number; holdMax: number; apreqMaxDelayMin: number; apreqMaxConstraintMin: number;
  apreqLongAvgMin: number; sustainedMin: number; advisoryAirports: string[]; delayReportMin: number;
}
export interface XwCriteria { dry: number; wet: number; contam?: number; trace?: number; lowVisSm?: number; lowVisRvrFt?: number; ref: string; text: string | string[] }
export interface AtfmData {
  source: string; rateNote: string;
  airports: Record<string, AtfmAirport>;
  crosswind: { mats: XwCriteria; airports: Record<string, XwCriteria> };
  rules: AtfmRules;
  refs: Record<string, string>;
  decisionFields: string[];
  decisionFieldsFr?: string[];
  factors: string[];
  matrix: Array<{ situation: string; examples: string[]; issues: string[]; points: string[] }>;
  excerpts: Record<string, string>;
}

// ---------------------------------------------------------------- one table cell (forms such as "40-44+", "30*", "30 or less (20/8)", "<20", "N/A")

export interface Cell {
  raw: string; lo: number | null; hi: number | null;
  /** N/A or "_" in the manual: the configuration is not given for this category */
  na: boolean;
  /** empty cell */
  blank: boolean;
  /** "+": higher possible */
  plus: boolean;
  /** "*": the manual's asterisk (see the row's note) */
  star: boolean;
  /** "or less" / "<": only an upper bound is given */
  upper: boolean;
  /** "(32/12)": runway loading */
  loading: string | null;
}

export function parseCell(raw: string | null | undefined): Cell {
  const s = String(raw ?? '').trim();
  const base: Cell = { raw: s, lo: null, hi: null, na: false, blank: false, plus: false, star: false, upper: false, loading: null };
  if (!s) return { ...base, blank: true };
  if (/^(N\/A|_|–|-|—)$/i.test(s)) return { ...base, na: true };
  const loading = /\(([\d/]+)\)/.exec(s)?.[1] ?? null;
  const core = s.replace(/\([^)]*\)/g, '').trim();
  const lessThan = /^<\s*(\d+)/.exec(core);
  if (lessThan) { const n = Number(lessThan[1]); return { ...base, lo: n, hi: n, upper: true, loading }; }
  const m = /^(\d+)(?:\s*-\s*(\d+))?\s*(\+)?\s*(\*)?\s*(or less)?/i.exec(core);
  if (!m) return { ...base, blank: true };
  const lo = Number(m[1]), hi = m[2] ? Number(m[2]) : lo;
  return { ...base, lo: Math.min(lo, hi), hi: Math.max(lo, hi), plus: Boolean(m[3]), star: Boolean(m[4]), upper: Boolean(m[5]), loading };
}

export const cellText = (c: Cell) => (c.na ? 'N/A' : c.blank ? '—' : c.raw);

// ---------------------------------------------------------------- configuration from the ATIS

const normRwy = (r: string) => r.trim().toUpperCase().replace(/^(\d)(?!\d)/, '0$1');
const jaccard = (x: string[], y: string[]) => {
  const a = new Set(x.map(normRwy)), b = new Set(y.map(normRwy));
  if (!a.size && !b.size) return 1;
  let i = 0;
  for (const v of a) if (b.has(v)) i++;
  return i / (a.size + b.size - i);
};
const sameSet = (x: string[], y: string[]) => jaccard(x, y) === 1;

export interface ConfigMatch {
  /** best row, or null when the ATIS runways are unknown */
  row: AtfmRow | null; variant: RowUse | null;
  exact: boolean;
  /** other rows that fit the runways equally well (the manual lists several modes for the same runways) */
  alternates: AtfmRow[];
  score: number;
}

/** Picks the table row whose runways match the ATIS arrival / departure runways (exact sets first, then overlap). */
export function matchConfig(rows: AtfmRow[], arr: string[], dep: string[]): ConfigMatch {
  if (!arr.length) return { row: null, variant: null, exact: false, alternates: [], score: 0 };
  const d = dep.length ? dep : arr;
  let best: Array<{ row: AtfmRow; variant: RowUse; score: number }> = [];
  for (const row of rows) for (const v of row.use) {
    const exact = sameSet(v.a, arr) && sameSet(v.d, d);
    const score = exact ? 10 : 2 * jaccard(v.a, arr) + jaccard(v.d, d) + (sameSet(v.a, arr) ? 1 : 0);
    if (!best.length || score > best[0].score + 1e-9) best = [{ row, variant: v, score }];
    else if (Math.abs(score - best[0].score) < 1e-9 && !best.some(b => b.row.id === row.id)) best.push({ row, variant: v, score });
  }
  if (!best.length || best[0].score <= 0) return { row: null, variant: null, exact: false, alternates: [], score: 0 };
  return { row: best[0].row, variant: best[0].variant, exact: best[0].score >= 10, alternates: best.slice(1).map(b => b.row), score: best[0].score };
}

// ---------------------------------------------------------------- weather category per hour

const visSm = (c: Pick<Conditions, 'vis' | 'cavok'>): number | null => (c.cavok ? 10 : c.vis?.sm ?? null);

/** Vigie's reading of "below CAT I" (not from the manual): RVR under 2,600 ft (CAT III under 1,200 ft), or, without RVR,
 *  visibility under 1/2 SM or a ceiling under 200 ft (CAT III: under 1/4 SM or 100 ft). */
export function categoryOf(c: Pick<Conditions, 'vis' | 'cavok' | 'ceilingFt'>, thr: CatThresholds, rvrFt?: number | null): { cat: CatKey | null; partial: boolean } {
  const vis = visSm(c), ceil = c.cavok ? null : c.ceilingFt;
  if (rvrFt != null) { if (rvrFt < CAT2_FT) return { cat: 'cat3', partial: false }; if (rvrFt < CAT1_FT) return { cat: 'cat2', partial: false }; }
  if ((vis != null && vis < 0.25) || (ceil != null && ceil < 100)) return { cat: 'cat3', partial: false };
  if ((vis != null && vis < 0.5) || (ceil != null && ceil < 200)) return { cat: 'cat2', partial: false };
  if (vis == null) return { cat: null, partial: true };
  const ok = (t: { ceilFt: number; visSm: number }) => (ceil == null || ceil >= t.ceilFt) && vis >= t.visSm;
  return { cat: ok(thr.visual) ? 'visual' : ok(thr.vmc) ? 'vmc' : 'imc', partial: false };
}

const PRECIP = /(DZ|RA|SN|SG|PL|GR|GS|UP)/;
/** Snow, ice pellets or freezing precipitation that make the manual's winter-storm rates relevant (Vigie's reading). */
export function isWinterWx(wx: string[], vis: number | null): boolean {
  return wx.some(w => !/^VC/.test(w) && (/FZ(RA|DZ)|PL/.test(w) || (/SN/.test(w) && !/^BL/.test(w) && (!/^-/.test(w) || (vis != null && vis < 1)))));
}
/** Thunderstorms, freezing rain, hail, heavy snow, squalls or funnel clouds: weather that can stop arrivals. */
export const ADVERSE = /TS|FZ(RA|DZ)|GR|\+SN|\+PL|SQ|FC/;
export const isAdverse = (wx: string[], cb = false) => cb || wx.some(w => ADVERSE.test(w));

/** Expected runway surface for a later hour: the condition reported now, made worse by forecast precipitation
 *  (rain, drizzle or light snow → wet; moderate or heavy snow, ice pellets, freezing precipitation → contaminated).
 *  Vigie's assumption. */
export function surfaceLater(now: SurfaceCond, wx: string[]): SurfaceCond {
  // falling precipitation only (not in the vicinity, not blowing or drifting snow)
  const p = wx.filter(w => !/^(VC|BL|DR)/.test(w) && PRECIP.test(w));
  // light snow or snow grains: wet; moderate or heavy snow, ice pellets, freezing precipitation, hail: contaminated
  const byWx: SurfaceCond = p.some(w => /FZ|PL|GR|GS/.test(w) || (/SN/.test(w) && !/^-/.test(w))) ? 'contam' : p.length ? 'wet' : 'dry';
  const rank = { dry: 0, wet: 1, contam: 2 };
  return rank[byWx] > rank[now] ? byWx : now;
}

export interface HourWx {
  source: 'metar' | 'taf' | 'none';
  cat: CatKey | null; partial: boolean;
  /** conditions that set the category (the worst prevailing segment in the hour, or the METAR) */
  cond: Conditions | null;
  winds: Wind[];
  wx: string[];
  cb: boolean;
  /** worst TEMPO / PROB group in the hour when it is worse than the prevailing conditions */
  risk: { label: string; cat: CatKey | null; winds: Wind[]; wx: string[]; cb: boolean; raw: string } | null;
  rvrFt: number | null;
}

/** Weather for the hour [start, start + 1 h): the METAR for the hour in progress (when fresh), otherwise the TAF. */
export function hourWeather(o: { metar: Metar | null; metarFresh: boolean; taf: Taf | null; rvrFt: number | null }, start: number, now: number, thr: CatThresholds): HourWx {
  const end = start + 3600_000;
  const current = start <= now && now < end;
  if (current && o.metar && o.metarFresh) {
    const c = categoryOf(o.metar, thr, o.rvrFt);
    return { source: 'metar', cat: c.cat, partial: c.partial, cond: o.metar, winds: o.metar.wind ? [o.metar.wind] : [], wx: o.metar.wx, cb: o.metar.clouds.some(x => x.type === 'CB'), risk: null, rvrFt: o.rvrFt };
  }
  const taf = o.taf;
  if (!taf || Date.parse(taf.validTo) <= start || Date.parse(taf.validFrom) >= end) {
    return { source: 'none', cat: null, partial: true, cond: null, winds: [], wx: [], cb: false, risk: null, rvrFt: null };
  }
  let cat: CatKey | null = null, cond: Conditions | null = null, partial = false;
  const winds: Wind[] = [], wx = new Set<string>();
  let cb = false;
  // during a BECMG the change may not have happened yet: the conditions before it count too
  const segs = taf.prevailing.flatMap((s, i) => Date.parse(s.to) <= start || Date.parse(s.from) >= end ? []
    : s.transition && i > 0 && Date.parse(taf.prevailing[i - 1].to) <= start ? [taf.prevailing[i - 1], s] : [s]);
  for (const s of segs) {
    const c = categoryOf(s.cond, thr);
    partial ||= c.partial;
    if (!cond || (c.cat && (cat == null || CAT_RANK[c.cat] > CAT_RANK[cat]))) { cat = c.cat ?? cat; cond = s.cond; }
    if (s.cond.wind) winds.push(s.cond.wind);
    s.cond.wx.forEach(w => wx.add(w));
    cb ||= s.cond.clouds.some(x => x.type === 'CB');
  }
  let risk: HourWx['risk'] = null;
  for (const g of taf.groups) {
    if ((g.kind !== 'TEMPO' && g.kind !== 'PROB') || Date.parse(g.to) <= start || Date.parse(g.from) >= end) continue;
    const c = categoryOf(g.cond, thr);
    const gw = g.stated.wind ? [g.stated.wind] : [];
    const gx = g.stated.wx ?? [];
    const gcb = (g.stated.clouds ?? []).some(x => x.type === 'CB');
    const label = g.kind === 'PROB' ? `PROB${g.prob ?? ''}${g.probTempo ? ' TEMPO' : ''}` : 'TEMPO';
    const worse = (c.cat && (!cat || CAT_RANK[c.cat] > CAT_RANK[cat])) || gw.length > 0 || isAdverse(gx, gcb);
    if (!worse) continue;
    if (!risk || (c.cat && (!risk.cat || CAT_RANK[c.cat] > CAT_RANK[risk.cat]))) risk = { label, cat: c.cat && (!cat || CAT_RANK[c.cat] > CAT_RANK[cat]) ? c.cat : null, winds: gw, wx: gx, cb: gcb, raw: g.raw };
    else { risk.winds.push(...gw); risk.wx.push(...gx); risk.cb ||= gcb; }
  }
  return { source: 'taf', cat, partial, cond, winds, wx: [...wx], cb, risk, rvrFt: null };
}

// ---------------------------------------------------------------- crosswind criteria

export interface XwLimit { dry: number; wet: number; contam: number; ref: string; contamNotInManual: boolean; lowVis: boolean }

/** The manual's crosswind criteria for an airport: its own (Appendix G) or the MATS charts. The MATS charts give
 *  no contaminated value: their wet value (the lower one) is used, or Vigie's setting when it is lower still and the
 *  airport has its own criteria without one. Gusts included. */
export function xwLimits(data: AtfmData, icao: string, visSmV: number | null, rvrFt: number | null, vigieContam: number): XwLimit {
  const own = data.crosswind.airports[icao];
  if (own) return { dry: own.dry, wet: own.wet, contam: own.contam ?? Math.min(own.wet, vigieContam), ref: own.ref, contamNotInManual: own.contam == null, lowVis: false };
  const m = data.crosswind.mats;
  const lowVis = visSmV != null && m.lowVisSm != null && visSmV < m.lowVisSm && (rvrFt == null || (m.lowVisRvrFt != null && rvrFt < m.lowVisRvrFt));
  return { dry: lowVis ? m.wet : m.dry, wet: m.wet, contam: m.wet, ref: m.ref, contamNotInManual: true, lowVis };
}

export interface RwyCheck { rwy: string; cond: SurfaceCond; cross: number | null; limit: number; tail: number | null; tailLimit: number; over: boolean; tailOver: boolean; risk: boolean; closed: boolean; /** minutes closed in the hour, also when too short to take the runway out */ closedMin: number; sector: boolean; /** a variable wind that would exceed a limit from its worst direction (no direction to decide on) */ vrbOver: boolean }

/** Minutes of [from, to) covered by the closure periods (overlapping periods counted once). */
export function closedMinutes(periods: Array<{ start: string; end: string | null }>, from: number, to: number): number {
  const list = periods.map(p => [Math.max(from, Date.parse(p.start)), Math.min(to, p.end == null ? to : Date.parse(p.end))])
    .filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let sum = 0, upTo = from;
  for (const [a, b] of list) { if (b > upTo) { sum += b - Math.max(a, upTo); upTo = b; } }
  return Math.round(sum / 60_000);
}

/** A closure this long in an hour takes the runway out for that hour; a shorter one is only shown. */
export const CLOSED_HOUR_MIN = 15;

function checkRwy(rwy: string, winds: Wind[], riskWinds: Wind[], hdg: number | null, cond: SurfaceCond, lim: XwLimit, tailLimit: number, closedMin: number): RwyCheck {
  const ls: LimitSettings = { dry: lim.dry, wet: lim.wet, contam: lim.contam, tail: tailLimit, nearXw: 0, nearTw: 0 };
  let cross: number | null = null, tail: number | null = null, over = false, tailOver = false, sector = false, risk = false, vrbOver = false;
  for (const w of winds) {
    const c = checkRunwayWind(runwayWind(w, rwy, hdg), ls, cond);
    if (c.cross.value != null) cross = Math.max(cross ?? 0, c.cross.value);
    if (c.tail.value != null) tail = Math.max(tail ?? 0, c.tail.value);
    over ||= c.cross.status === 'over';
    tailOver ||= c.tail.status === 'over';
    sector ||= c.cross.why === 'sector' || c.cross.why === 'vrb';
    vrbOver ||= (c.cross.why === 'vrb' && (c.cross.worst ?? 0) > c.cross.limit) || (c.tail.why === 'vrb' && (c.tail.worst ?? 0) > c.tail.limit);
  }
  for (const w of riskWinds) {
    const c = checkRunwayWind(runwayWind(w, rwy, hdg), ls, cond);
    risk ||= c.cross.status === 'over' || c.tail.status === 'over';
  }
  const limit = cond === 'dry' ? lim.dry : cond === 'wet' ? lim.wet : lim.contam;
  return { rwy, cond, cross, limit, tail, tailLimit, over, tailOver, risk: risk && !over, closed: closedMin >= CLOSED_HOUR_MIN, closedMin, sector, vrbOver };
}

// ---------------------------------------------------------------- rates of a table row

export interface RateUse {
  row: AtfmRow; variant: RowUse;
  cell: Cell;
  /** category column actually read (a missing VISUAL value falls back to VMC) */
  col: CatKey; fallback: boolean;
  winter: { label: string; cell: Cell } | null;
  lo: number; hi: number;
  /** "+" in the cell: higher possible, so the top of the range is no cap */
  open: boolean;
  /** "or less" / "<": only an upper bound */
  upper: boolean;
}

/** Rate of one row for a weather category, with the winter-storm cap when it applies. */
export function rateFor(ap: AtfmAirport, row: AtfmRow, variant: RowUse, cat: CatKey | null, winter: boolean): RateUse | null {
  if (cat == null) return null;
  const col = cat;
  let cell = parseCell(row.cells[col]);
  let used = col, fallback = false;
  if (col === 'visual' && (cell.na || cell.blank)) { cell = parseCell(row.cells.vmc); used = 'vmc'; fallback = true; }
  if (cell.na || cell.blank || cell.lo == null) return null;
  let lo = cell.lo, hi = cell.hi ?? cell.lo, open = cell.plus;
  let w: RateUse['winter'] = null;
  if (winter) {
    const runways = [...variant.a, ...variant.d];
    const wr = ap.winter.find(x => x.kinds.includes(row.kind) && (!x.rwys || runways.every(r => x.rwys!.includes(normRwy(r)))));
    const wc = wr ? parseCell(wr.aar) : null;
    if (wr && wc && wc.lo != null && (wc.hi ?? wc.lo) < hi) { w = { label: wr.label, cell: wc }; lo = Math.min(lo, wc.lo); hi = wc.hi ?? wc.lo; open = false; }
  }
  return { row, variant, cell, col: used, fallback, winter: w, lo, hi: Math.max(lo, hi), open, upper: cell.upper };
}

export const rowLabel = (r: AtfmRow) => (r.arr === r.dep ? r.arr : `${r.arr} → ${r.dep}`);
/** The arrival side of a row, for short mentions. */
export const rowShort = (r: AtfmRow) => r.arr;

// ---------------------------------------------------------------- airborne-holding (queue) model

export interface ModelFlight { acid: string; origin: string; center: string; eta: number; airborne: boolean; slot: number | null; delay: number | null }
export interface HoldingModel {
  flights: ModelFlight[];
  maxDelay: number; avgDelay: number; delayed: number;
  /** when the queue is empty again (null: not within the horizon) */
  clearsAt: number | null;
  /** first and last minute with a queue (delays of sigMin or more) */
  queueFrom: number | null; queueTo: number | null;
  /** flights that get no slot within the horizon (no rate) */
  unserved: number;
  byHour: Array<{ start: number; max: number; avg: number; n: number }>;
}

/** Delays shorter than this (min) are sequencing, not holding: they count in the maximum only (Vigie's choice). */
export const HOLD_SIG_MIN = 5;

/** FSM airborne-holding model: flights in ETA order take the next free arrival slot at the hour's rate; expected
 *  delay = slot − ETA. Flights already late are counted from `from`. No rate (0 / unknown) = no slot.
 *  The queue (delayed flights, its start and end, the average) counts delays of `sigMin` minutes or more. */
export function holdingModel(flights: Array<Omit<ModelFlight, 'slot' | 'delay'>>, rateAt: (ms: number) => number | null, from: number, horizon: number, sigMin = HOLD_SIG_MIN): HoldingModel {
  const list = flights.map(f => ({ ...f, slot: null as number | null, delay: null as number | null })).sort((a, b) => a.eta - b.eta || a.acid.localeCompare(b.acid));
  let free = from, unserved = 0, queueFrom: number | null = null, queueTo: number | null = null;
  const limit = horizon + 6 * H;
  for (const f of list) {
    let t = Math.max(f.eta, from, free);
    let r = rateAt(t);
    while ((r == null || r <= 0) && t < limit) { t = (Math.floor(t / H) + 1) * H; r = rateAt(t); }
    if (r == null || r <= 0) { unserved++; continue; }
    f.slot = t;
    f.delay = Math.round((t - Math.max(f.eta, from)) / 60_000);
    free = t + H / r;
    if (f.delay >= sigMin) { queueFrom ??= Math.max(f.eta, from); queueTo = t; }
  }
  const served = list.filter(f => f.delay != null);
  const delayed = served.filter(f => (f.delay ?? 0) >= sigMin);
  const byHour = new Map<number, { start: number; max: number; sum: number; n: number }>();
  for (const f of served) {
    const h = Math.floor(Math.max(f.eta, from) / H) * H;
    const e = byHour.get(h) ?? { start: h, max: 0, sum: 0, n: 0 };
    e.max = Math.max(e.max, f.delay!); e.sum += f.delay!; e.n++;
    byHour.set(h, e);
  }
  return {
    flights: list,
    maxDelay: Math.max(0, ...served.map(f => f.delay!)),
    avgDelay: delayed.length ? Math.round(delayed.reduce((a, f) => a + f.delay!, 0) / delayed.length) : 0,
    delayed: delayed.length,
    clearsAt: unserved ? null : queueTo,
    queueFrom, queueTo, unserved,
    byHour: [...byHour.values()].sort((a, b) => a.start - b.start).map(e => ({ start: e.start, max: e.max, avg: e.n ? Math.round(e.sum / e.n) : 0, n: e.n })),
  };
}

// ---------------------------------------------------------------- the check, hour by hour

export interface CheckInput {
  icao: string; data: AtfmData; now: number; hours: number;
  /** table row chosen by hand for the hour in progress (otherwise from the ATIS, otherwise from the wind) */
  rowId?: string | null;
  arr: string[]; dep: string[];
  metar: Metar | null; metarFresh: boolean; taf: Taf | null;
  /** lowest RVR (ft) on the runways in use, from the METAR */
  rvrFt: number | null;
  surfaceNow: (rwy: string) => SurfaceCond;
  hdg: (rwy: string) => number | null;
  /** the other end of the same runway (06L → 24R) */
  recip: (rwy: string) => string | null;
  /** minutes of the period during which the runway is closed */
  /** Full aerodrome closures invalidate a whole-hour estimate even for a short overlap. */
  airportClosures?: Array<{ start: string; end: string | null }>;
  closedMin: (rwy: string, from: number, to: number) => number;
  vigie: { contam: number; tail: number };
  demand: DemandAirport | null;
  /** the user's own arrival rates (Demand tab), used before the FAA's */
  aar?: AarSpec;
  winter: 'auto' | 'on' | 'off';
  /** Standing tiers and any dated change, applied at the modelled program start. */
  tiers?: GdpTier[];
  scopeUpdate?: GdpUpdate;
  individualFor?: (start: number, end: number) => ((f: { acid: string; origin: string }) => boolean) | undefined;
  scopeError?: boolean;
}

export type ConfigWhy = 'manual' | 'atis' | 'wind0' | 'kept' | 'wind' | 'closed' | 'cat' | 'none';
export type Block = 'airport' | 'cat' | 'xw' | 'tail' | 'closed';

/** Where an hour's arrival rate comes from: entered in the Demand tab, the FAA hourly AAR, or the FAA default rate. */
export type RateFrom = 'own' | 'faa' | 'default' | null;

export interface HourCheck {
  start: number;
  wx: HourWx;
  winter: boolean; adverse: boolean;
  /** expected configuration for the hour and why (from the ATIS, kept, changed by the wind, a closure or the weather) */
  config: RateUse | null; why: ConfigWhy;
  /** configuration of the hour before when it changed */
  changedFrom: AtfmRow | null;
  /** why the previous configuration could not continue (when it changed) */
  blockedBy: Block[];
  /** crosswind / tailwind / closure on each runway of the expected configuration */
  rwys: RwyCheck[];
  /** the arrival rate used: the user's own, FSM's as published in the FAA AADC, or the FAA default for the airport */
  fsm: number | null;
  fsmFrom: RateFrom;
  /** planning AAR: the FSM AAR, capped at the top of the manual's range for the expected configuration and weather */
  plan: number | null;
  planWhy: 'fsm' | 'capped' | 'manual' | 'none';
  /** the FSM AAR is under the manual's range (room to raise it, or a constraint the data does not show) */
  belowManual: boolean;
  demand: number;
  /** airborne or landed (firm) and not yet departed */
  firm: number; ground: number;
  quarters: number[];
  over: number;
}

export type Status = 'blocked' | 'unknown' | 'ok' | 'peaks' | 'spike' | 'sustained';
export interface GdpEstimate { individual?: string[]; incomplete?: boolean; start: number; end: number; rates: number[]; scope: string; scopeName: string; controlled: number; avgDelay: number | null; maxDelay: number; airborneExempt: number; spill: number; lastSlot: number | null }

export interface Assessment {
  status: Status;
  degree: 'no' | 'marginally' | 'continuously';
  overHours: number[];
  /** every run of excess hours, and the one that matters most (the largest excess) */
  periods: ExcessPeriod[];
  main: ExcessPeriod | null;
  /** the main period */
  span: { from: number; to: number } | null;
  excess: number;
  totalExcess: number;
  longestMin: number;
  /** the main period's queue clears within the hour after it */
  recovers: boolean;
  /** delay to absorb with no initiative (all flights in ETA order at the planning AAR) */
  noTmi: HoldingModel;
  /** the same with only the flights already airborne */
  airborneOnly: HoldingModel;
  holdingFits: boolean;
  apreqFits: boolean;
  constraintMin: number | null;
  /** GDP estimate on the smallest tier with enough flights on the ground (twice the excess), and on every tier */
  gdp: GdpEstimate | null;
  gdpByTier: GdpEstimate[];
  configChanges: Array<{ at: number; from: AtfmRow | null; to: AtfmRow | null; why: ConfigWhy; blockedBy: Block[] }>;
  capped: number[]; below: number[];
  advisory: boolean;
}

/** Flights still on the ground past their departure time, and past this delay: the record is old, not a late departure. */
const LATE_MAX_MS = 3 * H;
export interface CheckResult {
  ap: AtfmAirport; match: ConfigMatch;
  start: { row: AtfmRow | null; variant: RowUse | null; why: ConfigWhy };
  hours: HourCheck[];
  assessment: Assessment | null;
  /** flights not yet departed after their departure time: moved to now + flight time in the delay models, or left out */
  late: { moved: number; dropped: number };
}

const reciprocalUse = (v: RowUse, recip: (r: string) => string | null): RowUse | null => {
  const a = v.a.map(recip), d = v.d.map(recip);
  return a.every(Boolean) && d.every(Boolean) ? { a: a as string[], d: d as string[] } : null;
};

function headwind(w: Wind[], rwy: string, hdg: number | null): number {
  if (!w.length) return 0;
  const rw = runwayWind(w[0], rwy, hdg);
  return rw.sustained ? rw.sustained.head : 0;
}

export function runCheck(inp: CheckInput): CheckResult | null {
  const ap = inp.data.airports[inp.icao];
  if (!ap) return null;
  const match = matchConfig(ap.rows, inp.arr, inp.dep);
  const manualRow = inp.rowId ? ap.rows.find(r => r.id === inp.rowId) ?? null : null;
  const start0 = Math.floor(inp.now / H) * H;
  const all = ap.rows.flatMap(row => row.use.map(variant => ({ row, variant })));

  // demand per hour and the flights for the models
  const dem = new Map<number, { total: number; firm: number; ground: number; q: number[]; fsm: number | null }>();
  const flights: Array<Omit<ModelFlight, 'slot' | 'delay'>> = [];
  const late = { moved: 0, dropped: 0 };
  if (inp.demand) {
    for (const b of inp.demand.buckets) {
      const ms = Date.parse(b.start), h = Math.floor(ms / H) * H;
      const e = dem.get(h) ?? { total: 0, firm: 0, ground: 0, q: [0, 0, 0, 0], fsm: null };
      e.total += b.total; e.firm += b.status.active + b.status.arrived; e.ground += b.status.departing + b.status.pastDept + b.status.edct;
      e.q[Math.min(3, Math.floor((ms - h) / (15 * 60_000)))] += b.total;
      dem.set(h, e);
      for (const f of b.flights) {
        if (f.eta.startsWith('A') || !f.etaIso) continue;
        let eta = Date.parse(f.etaIso);
        if (eta < start0 - H) continue;
        const airborne = /^[AE]/.test(f.etd);
        if (!airborne) {
          // Not departed after its departure time: it cannot land at the published ETA. Earliest = now + flight time.
          const etd = f.etdIso ? Date.parse(f.etdIso) : NaN;
          if (Number.isFinite(etd) && etd < inp.now) {
            if (eta <= etd || inp.now - etd > LATE_MAX_MS) { late.dropped++; continue; }
            eta += inp.now - etd; late.moved++;
          } else if (!Number.isFinite(etd) && eta < inp.now) { late.dropped++; continue; }
        }
        flights.push({ acid: f.acid, origin: f.origin, center: f.center, eta, airborne });
      }
    }
  }
  /** The user's own rate for the hour, else the FAA's hourly AAR, else the FAA default (labelled as such). */
  const rateAtHour = (h: number): { v: number | null; from: RateFrom } => {
    if (inp.demand && hasOwnRateBetween(inp.aar, h, h + H)) {
      const own = capacityBetween(inp.demand, inp.aar, h, h + H);
      if (own != null) return { v: own, from: 'own' };
    }
    const hourly = inp.demand?.rates.find(r => Date.parse(r.start) === h)?.aar;
    if (hourly != null) return { v: hourly, from: 'faa' };
    return { v: inp.demand?.defaultAar ?? null, from: inp.demand?.defaultAar != null ? 'default' : null };
  };

  const hours: HourCheck[] = [];
  let cur: { row: AtfmRow; variant: RowUse } | null = null;
  let startWhy: ConfigWhy = 'none';
  for (let i = 0; i < inp.hours; i++) {
    const start = start0 + i * H, end = start + H;
    const wx = hourWeather({ metar: inp.metar, metarFresh: inp.metarFresh, taf: inp.taf, rvrFt: inp.rvrFt }, start, inp.now, ap.thresholds);
    const vis = wx.cond ? visSm(wx.cond) : null;
    const winter = inp.winter === 'on' || (inp.winter === 'auto' && isWinterWx(wx.wx, vis));
    const adverse = isAdverse(wx.wx, wx.cb) || (wx.risk ? isAdverse(wx.risk.wx, wx.risk.cb) : false);
    const lim = xwLimits(inp.data, inp.icao, vis, wx.rvrFt, inp.vigie.contam);
    const condAt = (rwy: string) => (wx.source === 'metar' ? inp.surfaceNow(rwy) : surfaceLater(inp.surfaceNow(rwy), wx.wx));
    const check = (rwy: string) => checkRwy(rwy, wx.winds, wx.risk?.winds ?? [], inp.hdg(rwy), condAt(rwy), lim, inp.vigie.tail, inp.closedMin(rwy, start, end));
    const usable = (row: AtfmRow, variant: RowUse) => {
      const cs = [...new Set([...variant.a, ...variant.d])].map(check);
      const blocked: Block[] = [];
      if (cs.some(c => c.over)) blocked.push('xw');
      if (cs.some(c => c.tailOver)) blocked.push('tail');
      if (cs.some(c => c.closed)) blocked.push('closed');
      const rate = rateFor(ap, row, variant, wx.cat, winter);
      if (!rate && wx.cat != null) blocked.push('cat');
      return { cs, blocked, rate };
    };
    // runway configuration: the one in use while the wind, the runways and the weather allow it; otherwise the same
    // layout the other way, otherwise the usable configuration most into the wind (then the same kind, then the rate)
    const intoWind = (except?: AtfmRow) => {
      const cands = all.map(c => ({ ...c, u: usable(c.row, c.variant) })).filter(c => !c.u.blocked.length && c.u.rate && c.row !== except);
      if (!cands.length) return null;
      const hw = (c: typeof cands[number]) => headwind(wx.winds, c.variant.a[0], inp.hdg(c.variant.a[0]));
      const best = Math.max(...cands.map(hw));
      const near = cands.filter(c => hw(c) >= best - 5);
      near.sort((x, y) => Number(y.row.kind === cur?.row.kind) - Number(x.row.kind === cur?.row.kind) || (y.u.rate!.lo - x.u.rate!.lo));
      return near[0];
    };
    const { v: fsm, from: fsmFrom } = rateAtHour(start);
    let why: ConfigWhy = 'none', changedFrom: AtfmRow | null = null, blockedBy: Block[] = [];
    let chosen: { row: AtfmRow; variant: RowUse; u: ReturnType<typeof usable> } | null = null;
    if (i === 0) {
      // several table rows on the same runways (e.g. dual / staggered): the one whose range fits the FSM AAR
      let atisRow = match.row, atisVariant = match.variant;
      const fsm0 = fsm;
      if (atisRow && match.alternates.length && fsm0 != null) {
        const fit = (row: AtfmRow) => {
          const r = rateFor(ap, row, bestVariant(row, inp.arr, inp.dep), wx.cat, winter);
          if (!r) return 2000;
          if (fsm0 >= r.lo && (fsm0 <= r.hi || r.open)) return 0;
          return fsm0 <= r.hi ? r.hi - fsm0 : 1000 + fsm0 - r.hi;
        };
        const best = [atisRow, ...match.alternates].reduce((b, r) => (fit(r) < fit(b) ? r : b));
        if (best !== atisRow) { atisRow = best; atisVariant = bestVariant(best, inp.arr, inp.dep); }
      }
      const first = manualRow
        ? { row: manualRow, variant: manualRow.use.find(v => match.variant && sameSet(v.a, match.variant.a) && sameSet(v.d, match.variant.d)) ?? bestVariant(manualRow, inp.arr, inp.dep), why: 'manual' as ConfigWhy }
        : atisRow && atisVariant ? { row: atisRow, variant: atisVariant, why: 'atis' as ConfigWhy } : null;
      if (first) { chosen = { ...first, u: usable(first.row, first.variant) }; why = first.why; }
      else { const w = intoWind(); if (w) { chosen = w; why = 'wind0'; } }
      startWhy = why;
    } else if (cur) {
      const c0 = cur as { row: AtfmRow; variant: RowUse };
      const u = usable(c0.row, c0.variant);
      if (!u.blocked.length) { chosen = { row: c0.row, variant: c0.variant, u }; why = 'kept'; }
      else {
        blockedBy = u.blocked;
        changedFrom = c0.row;
        why = u.blocked.includes('xw') || u.blocked.includes('tail') ? 'wind' : u.blocked.includes('closed') ? 'closed' : 'cat';
        const opp = reciprocalUse(c0.variant, inp.recip);
        const oppRow = opp ? all.find(c => sameSet(c.variant.a, opp.a) && sameSet(c.variant.d, opp.d) && c.row.kind === c0.row.kind) ?? all.find(c => sameSet(c.variant.a, opp.a) && sameSet(c.variant.d, opp.d)) : null;
        const ou = oppRow ? usable(oppRow.row, oppRow.variant) : null;
        if (oppRow && ou && !ou.blocked.length) chosen = { row: oppRow.row, variant: oppRow.variant, u: ou };
        else chosen = intoWind(c0.row);
        if (!chosen) why = 'none';
      }
    } else {
      // Recover when the first hour had neither a usable ATIS nor a candidate.
      chosen = intoWind();
      if (chosen) why = 'wind0';
    }
    // the hour in progress keeps the configuration in use even when it is blocked: the next hour moves it
    const airportClosed = inp.airportClosures?.some(iv => Date.parse(iv.start) < end &&
      (!iv.end || Date.parse(iv.end) > Math.max(start, inp.now)));
    const blockedNow: Block[] = airportClosed ? ['airport'] : i === 0 && chosen ? chosen.u.blocked : [];
    if (chosen) cur = { row: chosen.row, variant: chosen.variant };
    const rate = blockedNow.length ? null : chosen?.u.rate ?? null;
    const d = dem.get(start);
    let plan = rate ? fsm : null, planWhy: HourCheck['planWhy'] = plan != null ? 'fsm' : 'none';
    if (rate && fsm != null && !rate.open && fsm > rate.hi) { plan = rate.hi; planWhy = 'capped'; }
    else if (rate && fsm == null) { plan = rate.lo; planWhy = 'manual'; }
    hours.push({
      start, wx, winter, adverse, config: rate, why, changedFrom: !airportClosed && changedFrom && chosen && changedFrom.id !== chosen.row.id ? changedFrom : null,
      blockedBy: airportClosed || i === 0 ? blockedNow : blockedBy, rwys: chosen?.u.cs ?? [],
      fsm, fsmFrom, plan, planWhy, belowManual: Boolean(rate && fsm != null && fsm < rate.lo),
      demand: d?.total ?? 0, firm: d?.firm ?? 0, ground: d?.ground ?? 0, quarters: d?.q ?? [0, 0, 0, 0],
      over: plan != null ? Math.round(((d?.total ?? 0) - plan) * 1000) / 1000 : 0,
    });
  }
  const assessment = inp.demand ? assess(inp, hours, flights, start0) : null;
  return { ap, match, start: { row: hours[0]?.config?.row ?? null, variant: hours[0]?.config?.variant ?? null, why: startWhy }, hours, assessment, late };
}

function bestVariant(row: AtfmRow, arr: string[], dep: string[]): RowUse {
  let best = row.use[0], score = -1;
  for (const v of row.use) { const s = 2 * jaccard(v.a, arr) + jaccard(v.d, dep.length ? dep : arr); if (s > score) { score = s; best = v; } }
  return best;
}

/** One run of consecutive hours over the planning AAR, with the queue it builds (delays of HOLD_SIG_MIN or more). */
export interface ExcessPeriod {
  from: number; to: number; hours: number[]; excess: number;
  /** the hours of real excess (at least 10 % of the AAR and 3 flights) */
  significant: number;
  maxDelay: number; avgDelay: number; delayed: number;
  /** the last arrival of the queue that builds in the period (null: no queue, or not cleared within the data) */
  clearsAt: number | null;
  cleared: boolean;
}

/** Queue of one period in the no-initiative model: from the first delayed arrival in the period to the last one before
 *  arrivals are on time again. */
function periodQueue(m: HoldingModel, from: number, to: number, sig: number) {
  const fl = m.flights.filter(f => f.delay != null).sort((x, y) => x.eta - y.eta || (x.slot ?? 0) - (y.slot ?? 0));
  let lastIn = -1;
  for (let j = 0; j < fl.length; j++) if (fl[j].eta >= from && fl[j].eta < to && fl[j].delay! >= sig) lastIn = j;
  if (lastIn < 0) {
    const inP = fl.filter(f => f.eta >= from && f.eta < to);
    return { maxDelay: Math.max(0, ...inP.map(f => f.delay!)), avgDelay: 0, delayed: 0, clearsAt: null, cleared: true };
  }
  let end = lastIn, cleared = false;
  for (let j = lastIn + 1; j < fl.length; j++) { if (fl[j].delay! < sig) { cleared = true; break; } end = j; }
  const q = fl.filter((f, j) => j <= end && f.eta >= from && f.delay! >= sig);
  return {
    maxDelay: Math.max(0, ...q.map(f => f.delay!)),
    avgDelay: q.length ? Math.round(q.reduce((x, f) => x + f.delay!, 0) / q.length) : 0,
    delayed: q.length, clearsAt: fl[end].slot, cleared,
  };
}

function assess(inp: CheckInput, hours: HourCheck[], flights: Array<Omit<ModelFlight, 'slot' | 'delay'>>, start0: number): Assessment {
  const R = inp.data.rules;
  const horizon = start0 + hours.length * H;
  const rateAt = (ms: number) => {
    const h = hours.find(x => x.start <= ms && ms < x.start + H);
    return h ? h.plan : hours[hours.length - 1]?.plan ?? null;
  };
  // A gap would make the queue jump to the next known rate and invent delays.
  const blocked = hours.some(h => h.plan == null && (h.wx.cat != null || h.blockedBy.length > 0));
  const incomplete = hours.some(h => h.plan == null);
  const inWindow = incomplete ? [] : flights.filter(f => f.eta < horizon);
  const from = Math.max(inp.now, start0);
  const noTmi = holdingModel(inWindow, rateAt, from, horizon);
  const airborneOnly = holdingModel(inWindow.filter(f => f.airborne), rateAt, from, horizon);
  const overHours = hours.map((h, i) => (h.plan != null && h.over > 0 ? i : -1)).filter(i => i >= 0);
  // runs of consecutive excess hours
  const runs: number[][] = [];
  for (const i of overHours) { const last = runs[runs.length - 1]; if (last && last[last.length - 1] === i - 1) last.push(i); else runs.push([i]); }
  const isSig = (i: number) => hours[i].over >= Math.max(3, 0.1 * (hours[i].plan ?? 0));
  const periods: ExcessPeriod[] = runs.map(r => {
    const pf = hours[r[0]].start, pt = hours[r[r.length - 1]].start + H;
    let sig = 0, run = 0;
    for (const i of r) { run = isSig(i) ? run + 1 : 0; sig = Math.max(sig, run); }
    return { from: pf, to: pt, hours: r, excess: r.reduce((x, i) => x + hours[i].over, 0), significant: sig, ...periodQueue(noTmi, pf, pt, HOLD_SIG_MIN) };
  });
  // the period that matters most: the largest excess (the earliest on a tie)
  const main = periods.reduce<ExcessPeriod | null>((b, p) => (!b || p.excess > b.excess ? p : b), null);
  const longestMin = main ? main.hours.length * 60 : 0;
  const status: Status = blocked ? 'blocked' : incomplete ? 'unknown' : !main ? (noTmi.maxDelay >= R.holdMin ? 'peaks' : 'ok') : longestMin > R.sustainedMin ? 'sustained' : 'spike';
  // continuous (Vigie's reading of Appendix J): more than the sustained time in a row with a real excess each hour;
  // a run of small excesses is marginal
  const continuous = status === 'sustained' && main!.significant * 60 > R.sustainedMin;
  const degree: Assessment['degree'] = !main ? 'no' : continuous ? 'continuously' : 'marginally';
  const span = main ? { from: main.from, to: main.to } : null;
  const recovers = !incomplete && (!main || (main.cleared && (main.clearsAt == null || main.clearsAt <= main.to + H)));
  const constraintMin = main ? Math.round(((main.clearsAt != null ? Math.max(main.clearsAt, main.to) : main.to + H) - main.from) / 60_000) : null;
  const maxD = main ? main.maxDelay : noTmi.maxDelay;
  const holdingFits = !incomplete && maxD <= R.holdMax && (main ? main.cleared : true);
  const apreqFits = !incomplete && maxD <= R.apreqMaxDelayMin && (constraintMin ?? 0) <= R.apreqMaxConstraintMin && (main ? main.cleared : true);
  // GDP estimate at the planning AAR for the main period (FSM ration by ETA; airborne flights exempt)
  let gdp: GdpEstimate | null = null;
  const gdpByTier: GdpEstimate[] = [];
  if (!incomplete && main && inp.demand && !holdingFits && !(inp.scopeError && ['CYUL', 'CYYZ'].includes(inp.icao))) {
    // the program runs until the queue clears (Appendix J: not only while demand exceeds); when it does not clear
    // within the hours shown, to the end of the AADC data, at the last planning AAR
    const b = inp.demand.buckets;
    const dataEnd = b.length ? Math.ceil((Date.parse(b[b.length - 1].start) + 15 * 60_000) / H) * H : horizon;
    const end = main.cleared && main.clearsAt != null ? Math.max(main.to, Math.ceil(main.clearsAt / H) * H) : Math.max(main.to + H, dataEnd);
    const rates: number[] = [];
    for (let h = main.from; h < end; h += H) rates.push(rateAt(h) ?? 0);
    const update = activeUpdate(inp.scopeUpdate, inp.icao, main.from);
    const comparison = update && inp.icao === 'CYYZ' ? update : undefined;
    const revised = publishedTiers(inp.tiers ?? [], inp.icao, update);
    const tiers = revised.length || update ? revised : [{ name: 'ALL', scope: 'ALL' }];
    const confirmed = distanceTrial(update) && inp.icao === 'CYUL' ? inp.individualFor?.(main.from, end) : undefined;
    for (const tier of tiers) {
      const r = modelGdp(inp.demand, { start: main.from, end, rates, afterRate: ms => rateAt(ms), popups: 0, scope: parseScope(tier.scope), now: inp.now,
        individual: isTrialTier(tier.name) ? confirmed : undefined });
      gdpByTier.push({ start: main.from, end, rates, scope: tier.scope, scopeName: tier.name, controlled: r.controlled,
        individual: r.individual, incomplete: r.warnings.some(w => w.code === 'unplaced'),
        avgDelay: comparison || r.avgDelay == null ? r.avgDelay : Math.round(r.avgDelay), maxDelay: r.maxDelay, airborneExempt: r.exempt.airborne, spill: r.spill, lastSlot: r.lastSlot });
    }
    // The comparison target informs scope only. It never triggers a TMI.
    gdp = comparison ? firstMatch(gdpByTier, comparison.target)
      : gdpByTier.find(g => g.controlled >= 2 * main.excess) ?? gdpByTier.at(-1) ?? null;
  }
  const configChanges = hours.filter(h => h.changedFrom || (h.why === 'none' && h.start > start0)).map(h => ({ at: h.start, from: h.changedFrom, to: h.config?.row ?? null, why: h.why, blockedBy: h.blockedBy }));
  return {
    status, degree, overHours, periods, main, span, excess: main?.excess ?? 0, totalExcess: periods.reduce((x, p) => x + p.excess, 0), longestMin, recovers,
    noTmi, airborneOnly, holdingFits, apreqFits, constraintMin, gdp, gdpByTier, configChanges,
    capped: hours.map((h, i) => (h.planWhy === 'capped' ? i : -1)).filter(i => i >= 0),
    below: hours.map((h, i) => (h.belowManual ? i : -1)).filter(i => i >= 0),
    advisory: overHours.length > 0 && R.advisoryAirports.includes(inp.icao),
  };
}
