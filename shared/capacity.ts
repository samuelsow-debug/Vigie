// Capacity check: demand (FAA AADC) against the arrival rates of the ATFM Policy Manual, hour by hour, with the
// weather category (METAR now, TAF after), the crosswind criteria and runway availability, an airborne-holding
// model (FSM: delay = slot − ETA) and the manual's TMI triggers. The manual's tables and criteria are NAV CANADA
// proprietary: they are not in this code. They arrive at run time as AtfmData (sealed on the server, served behind
// the passcode); the tests use invented values. A planning aid — the ODM / NOC decide (CDM).
import type { DemandAirport } from './aadc';
import { inScope, parseScope, type GdpTier } from './gdp';
import { CAT1_FT, CAT2_FT } from './rvr';
import type { Conditions, Metar, Taf, Wind } from './types';
import { checkRunwayWind, runwayWind, type LimitSettings, type SurfaceCond } from './wind';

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
 *  (rain or drizzle → wet; snow, ice pellets or freezing precipitation → contaminated). Vigie's assumption. */
export function surfaceLater(now: SurfaceCond, wx: string[]): SurfaceCond {
  const p = wx.filter(w => !/^VC/.test(w) && PRECIP.test(w));
  const byWx: SurfaceCond = p.some(w => /SN|SG|PL|GR|GS|FZ/.test(w)) ? 'contam' : p.length ? 'wet' : 'dry';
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
  for (const s of taf.prevailing) {
    if (Date.parse(s.to) <= start || Date.parse(s.from) >= end) continue;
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

export interface XwLimit { dry: number; wet: number; contam: number; ref: string; contamFromVigie: boolean; lowVis: boolean }

/** The manual's crosswind criteria for an airport: its own (Appendix G) or the MATS charts; a contaminated value the
 *  manual does not give comes from Vigie's runway wind limit setting. Gusts included. */
export function xwLimits(data: AtfmData, icao: string, visSmV: number | null, rvrFt: number | null, vigieContam: number): XwLimit {
  const own = data.crosswind.airports[icao];
  if (own) return { dry: own.dry, wet: own.wet, contam: own.contam ?? vigieContam, ref: own.ref, contamFromVigie: own.contam == null, lowVis: false };
  const m = data.crosswind.mats;
  const lowVis = visSmV != null && m.lowVisSm != null && visSmV < m.lowVisSm && (rvrFt == null || (m.lowVisRvrFt != null && rvrFt < m.lowVisRvrFt));
  return { dry: lowVis ? m.wet : m.dry, wet: m.wet, contam: Math.min(m.wet, vigieContam), ref: m.ref, contamFromVigie: true, lowVis };
}

export interface RwyCheck { rwy: string; cond: SurfaceCond; cross: number | null; limit: number; tail: number | null; tailLimit: number; over: boolean; tailOver: boolean; risk: boolean; closed: boolean; sector: boolean }

function checkRwy(rwy: string, winds: Wind[], riskWinds: Wind[], hdg: number | null, cond: SurfaceCond, lim: XwLimit, tailLimit: number, closed: boolean): RwyCheck {
  const ls: LimitSettings = { dry: lim.dry, wet: lim.wet, contam: lim.contam, tail: tailLimit, nearXw: 0, nearTw: 0 };
  let cross: number | null = null, tail: number | null = null, over = false, tailOver = false, sector = false, risk = false;
  for (const w of winds) {
    const c = checkRunwayWind(runwayWind(w, rwy, hdg), ls, cond);
    if (c.cross.value != null) cross = Math.max(cross ?? 0, c.cross.value);
    if (c.tail.value != null) tail = Math.max(tail ?? 0, c.tail.value);
    over ||= c.cross.status === 'over';
    tailOver ||= c.tail.status === 'over';
    sector ||= c.cross.why === 'sector' || c.cross.why === 'vrb';
  }
  for (const w of riskWinds) {
    const c = checkRunwayWind(runwayWind(w, rwy, hdg), ls, cond);
    risk ||= c.cross.status === 'over' || c.tail.status === 'over';
  }
  const limit = cond === 'dry' ? lim.dry : cond === 'wet' ? lim.wet : lim.contam;
  return { rwy, cond, cross, limit, tail, tailLimit, over, tailOver, risk: risk && !over, closed, sector };
}

// ---------------------------------------------------------------- the check, hour by hour

export interface RateUse {
  row: AtfmRow; variant: RowUse;
  cell: Cell;
  /** category column actually read (a missing VISUAL value falls back to VMC) */
  col: CatKey; fallback: boolean;
  winter: { label: string; cell: Cell } | null;
  lo: number | null; hi: number | null; upper: boolean;
}

export interface HourCheck {
  start: number;
  wx: HourWx;
  winter: boolean; adverse: boolean;
  /** crosswind / closure per runway of the selected configuration */
  rwys: RwyCheck[];
  /** why the selected configuration cannot be used this hour */
  blocked: Array<'cat' | 'xw' | 'tail' | 'closed'>;
  sel: RateUse | null;
  /** best usable configuration this hour (highest planning rate), given when the selected one is blocked or unknown */
  best: RateUse | null;
  /** rate used for the hour: the selected configuration, or the best usable one when the selected one is blocked */
  plan: RateUse | null;
  faa: number | null;
  demand: number;
  airborne: number;
  over: number; overHi: number;
}

export interface CheckInput {
  icao: string; data: AtfmData; now: number; hours: number;
  rowId?: string | null;
  arr: string[]; dep: string[];
  metar: Metar | null; metarFresh: boolean; taf: Taf | null;
  /** lowest RVR (ft) on the runways in use, from the METAR */
  rvrFt: number | null;
  surfaceNow: (rwy: string) => SurfaceCond;
  hdg: (rwy: string) => number | null;
  closed: (rwy: string, from: number, to: number) => boolean;
  vigie: { contam: number; tail: number };
  demand: DemandAirport | null;
  winter: 'auto' | 'on' | 'off';
  tiers?: GdpTier[];
}

/** Rate of one row for a weather category, with the winter-storm cap when it applies. */
export function rateFor(ap: AtfmAirport, row: AtfmRow, variant: RowUse, cat: CatKey | null, winter: boolean): RateUse | null {
  const col: CatKey = cat ?? 'imc';
  let cell = parseCell(row.cells[col]);
  let used = col, fallback = false;
  if (col === 'visual' && (cell.na || cell.blank)) { cell = parseCell(row.cells.vmc); used = 'vmc'; fallback = true; }
  if (cell.na || cell.blank || cell.lo == null) return null;
  let lo = cell.lo, hi = cell.hi ?? cell.lo;
  let w: RateUse['winter'] = null;
  if (winter) {
    const runways = [...variant.a, ...variant.d];
    const wr = ap.winter.find(x => x.kinds.includes(row.kind) && (!x.rwys || runways.every(r => x.rwys!.includes(normRwy(r)))));
    const wc = wr ? parseCell(wr.aar) : null;
    if (wr && wc && wc.lo != null) { w = { label: wr.label, cell: wc }; lo = Math.min(lo, wc.lo); hi = Math.min(hi, wc.hi ?? wc.lo); }
  }
  return { row, variant, cell, col: used, fallback, winter: w, lo, hi: Math.max(lo, hi), upper: cell.upper };
}

const statusAirborne = (etd: string) => /^[AE]/.test(etd);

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
 *  airborne delay = slot − ETA. Flights already late are counted from `from`. No rate (0 / unknown) = no slot.
 *  The queue (delayed flights, its start and end, the average) counts delays of `sigMin` minutes or more. */
export function holdingModel(flights: Array<Omit<ModelFlight, 'slot' | 'delay'>>, rateAt: (ms: number) => number | null, from: number, horizon: number, sigMin = HOLD_SIG_MIN): HoldingModel {
  const list = flights.map(f => ({ ...f, slot: null as number | null, delay: null as number | null })).sort((a, b) => a.eta - b.eta || a.acid.localeCompare(b.acid));
  let free = from, unserved = 0, queueFrom: number | null = null, queueTo: number | null = null;
  const limit = horizon + 6 * 3600_000;
  for (const f of list) {
    let t = Math.max(f.eta, from, free);
    let r = rateAt(t);
    while ((r == null || r <= 0) && t < limit) { t = (Math.floor(t / 3600_000) + 1) * 3600_000; r = rateAt(t); }
    if (r == null || r <= 0) { unserved++; continue; }
    f.slot = t;
    f.delay = Math.round((t - Math.max(f.eta, from)) / 60_000);
    free = t + 3600_000 / r;
    if (f.delay >= sigMin) { queueFrom ??= Math.max(f.eta, from); queueTo = t; }
  }
  const served = list.filter(f => f.delay != null);
  const delayed = served.filter(f => (f.delay ?? 0) >= sigMin);
  const byHour = new Map<number, { start: number; max: number; sum: number; n: number }>();
  for (const f of served) {
    const h = Math.floor(Math.max(f.eta, from) / 3600_000) * 3600_000;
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

export type Tmi = 'none' | 'absorbed' | 'holding' | 'apreq' | 'gdpLiberal' | 'gdp' | 'gs';
export type GsReason = 'noRunway' | 'airborne' | 'adverse';

export interface Assessment {
  overHours: number[]; overHiHours: number[];
  span: { from: number; to: number } | null;
  /** longest stretch of consecutive hours over the planning rate, in minutes */
  excessMin: number;
  sustained: boolean; continuous: boolean;
  /** queue clears within the following hour after the excess ends */
  recovers: boolean;
  model: HoldingModel; modelHi: HoldingModel | null;
  airborneOnly: HoldingModel;
  constraintMin: number | null;
  apreqFits: boolean;
  gs: { indicated: boolean; possible: boolean; reasons: GsReason[] };
  tmi: Tmi;
  demandGtCap: 'no' | 'marginally' | 'continuously';
  options: string[];
  advisory: boolean;
  hotline: boolean;
  revision: 'low' | 'moderate' | 'high';
  tier: { name: string; scope: string; ground: number } | null;
  tierNeed: number;
  excess: number;
  configChange: boolean;
}

export interface CheckResult {
  ap: AtfmAirport; match: ConfigMatch; row: AtfmRow | null; variant: RowUse | null; manual: boolean;
  hours: HourCheck[];
  assessment: Assessment | null;
}

const H = 3600_000;

export function runCheck(inp: CheckInput): CheckResult | null {
  const ap = inp.data.airports[inp.icao];
  if (!ap) return null;
  const match = matchConfig(ap.rows, inp.arr, inp.dep);
  const manualRow = inp.rowId ? ap.rows.find(r => r.id === inp.rowId) ?? null : null;
  const row = manualRow ?? match.row;
  const variant = manualRow ? manualRow.use.find(v => match.variant && sameSet(v.a, match.variant.a) && sameSet(v.d, match.variant.d)) ?? bestVariant(manualRow, inp.arr, inp.dep) : match.variant;
  const start0 = Math.floor(inp.now / H) * H;
  // demand per hour from the AADC buckets; flights for the holding model
  const dem = new Map<number, { total: number; airborne: number; faa: number | null }>();
  const flights: Array<Omit<ModelFlight, 'slot' | 'delay'>> = [];
  if (inp.demand) {
    for (const b of inp.demand.buckets) {
      const ms = Date.parse(b.start), h = Math.floor(ms / H) * H;
      const e = dem.get(h) ?? { total: 0, airborne: 0, faa: null };
      e.total += b.total; e.airborne += b.status.active + b.status.arrived;
      dem.set(h, e);
      for (const f of b.flights) {
        if (f.eta.startsWith('A') || !f.etaIso) continue;
        const eta = Date.parse(f.etaIso);
        if (eta < start0 - H) continue;
        flights.push({ acid: f.acid, origin: f.origin, center: f.center, eta, airborne: statusAirborne(f.etd) });
      }
    }
    for (const r of inp.demand.rates) { const h = Date.parse(r.start); const e = dem.get(h); if (e) e.faa = r.aar; }
  }
  const hours: HourCheck[] = [];
  for (let i = 0; i < inp.hours; i++) {
    const start = start0 + i * H, end = start + H;
    const wx = hourWeather({ metar: inp.metar, metarFresh: inp.metarFresh, taf: inp.taf, rvrFt: inp.rvrFt }, start, inp.now, ap.thresholds);
    const vis = wx.cond ? visSm(wx.cond) : null;
    const winter = inp.winter === 'on' || (inp.winter === 'auto' && isWinterWx(wx.wx, vis));
    const adverse = isAdverse(wx.wx, wx.cb) || (wx.risk ? isAdverse(wx.risk.wx, wx.risk.cb) : false);
    const lim = xwLimits(inp.data, inp.icao, vis, wx.rvrFt, inp.vigie.contam);
    const condAt = (rwy: string) => (wx.source === 'metar' ? inp.surfaceNow(rwy) : surfaceLater(inp.surfaceNow(rwy), wx.wx));
    const check = (rwy: string) => checkRwy(rwy, wx.winds, wx.risk?.winds ?? [], inp.hdg(rwy), condAt(rwy), lim, inp.vigie.tail, inp.closed(rwy, start, end));
    const usable = (r: AtfmRow, v: RowUse) => {
      const cs = [...new Set([...v.a, ...v.d])].map(check);
      const blocked: HourCheck['blocked'] = [];
      if (cs.some(c => c.over)) blocked.push('xw');
      if (cs.some(c => c.tailOver)) blocked.push('tail');
      if (cs.some(c => c.closed)) blocked.push('closed');
      const rate = rateFor(ap, r, v, wx.cat, winter);
      if (!rate) blocked.push('cat');
      return { cs, blocked, rate };
    };
    let sel: RateUse | null = null, rw: RwyCheck[] = [], blocked: HourCheck['blocked'] = [];
    if (row && variant) { const u = usable(row, variant); sel = u.rate; rw = u.cs; blocked = u.blocked; }
    let best: RateUse | null = null;
    for (const r of ap.rows) for (const v of r.use) {
      const u = usable(r, v);
      if (u.blocked.length || !u.rate) continue;
      if (!best || (u.rate.lo ?? 0) > (best.lo ?? 0)) best = u.rate;
    }
    const plan = row && sel && !blocked.length ? sel : best;
    const d = dem.get(start);
    const demand = d?.total ?? 0;
    hours.push({
      start, wx, winter, adverse, rwys: rw, blocked, sel, best: best && (!sel || blocked.length) ? best : null, plan,
      faa: d?.faa ?? inp.demand?.defaultAar ?? null, demand, airborne: d?.airborne ?? 0,
      over: plan?.lo != null ? demand - plan.lo : 0, overHi: plan?.hi != null ? demand - plan.hi : 0,
    });
  }
  const assessment = inp.demand ? assess(inp, hours, flights, start0) : null;
  return { ap, match, row, variant: variant ?? null, manual: Boolean(manualRow), hours, assessment };
}

function bestVariant(row: AtfmRow, arr: string[], dep: string[]): RowUse {
  let best = row.use[0], score = -1;
  for (const v of row.use) { const s = 2 * jaccard(v.a, arr) + jaccard(v.d, dep.length ? dep : arr); if (s > score) { score = s; best = v; } }
  return best;
}

function assess(inp: CheckInput, hours: HourCheck[], flights: Array<Omit<ModelFlight, 'slot' | 'delay'>>, start0: number): Assessment {
  const R = inp.data.rules;
  const horizon = start0 + hours.length * H;
  const rateOf = (pick: 'lo' | 'hi') => (ms: number) => {
    const h = hours.find(x => x.start <= ms && ms < x.start + H) ?? hours[hours.length - 1];
    return h?.plan ? h.plan[pick] : 0;
  };
  const inWindow = flights.filter(f => f.eta < horizon);
  const from = Math.max(inp.now, start0);
  const model = holdingModel(inWindow, rateOf('lo'), from, horizon);
  const hasRange = hours.some(h => h.plan && h.plan.hi !== h.plan.lo);
  const modelHi = hasRange ? holdingModel(inWindow, rateOf('hi'), from, horizon) : null;
  const airborneOnly = holdingModel(inWindow.filter(f => f.airborne), rateOf('lo'), from, horizon);
  const overHours = hours.map((h, i) => (h.plan && h.over > 0) || (!h.plan && h.demand > 0) ? i : -1).filter(i => i >= 0);
  const overHiHours = hours.map((h, i) => (h.plan && h.overHi > 0) || (!h.plan && h.demand > 0) ? i : -1).filter(i => i >= 0);
  const longest = (idx: number[]) => { let best = 0, run = 0, prev = -2; for (const i of idx) { run = i === prev + 1 ? run + 1 : 1; prev = i; best = Math.max(best, run); } return best; };
  const excessMin = longest(overHours) * 60;
  const sustained = excessMin > R.sustainedMin;
  const continuous = longest(overHiHours) * 60 > R.sustainedMin;
  const span = overHours.length ? { from: hours[overHours[0]].start, to: hours[overHours[overHours.length - 1]].start + H } : null;
  const recovers = span ? model.clearsAt != null && model.clearsAt <= span.to + H : true;
  const constraintMin = span ? Math.round(((model.clearsAt != null ? Math.max(model.clearsAt, span.to) : span.to + H) - span.from) / 60_000) : null;
  const apreqFits = model.maxDelay <= R.apreqMaxDelayMin && (constraintMin ?? 0) <= R.apreqMaxConstraintMin && model.unserved === 0;
  const noRunway = hours.some(h => !h.plan && h.demand > 0);
  const airborneSat = airborneOnly.maxDelay > R.holdMax || airborneOnly.unserved > 0;
  const adverseInSpan = hours.some((h, i) => h.adverse && (overHours.includes(i) || i === 0));
  const reasons: GsReason[] = [];
  if (noRunway) reasons.push('noRunway');
  if (airborneSat) reasons.push('airborne');
  if (adverseInSpan) reasons.push('adverse');
  const gsIndicated = noRunway || airborneSat;
  let tmi: Tmi;
  if (!overHours.length && model.maxDelay < R.holdMin && !gsIndicated) tmi = 'none';
  else if (gsIndicated) tmi = 'gs';
  else if (sustained && continuous) tmi = 'gdp';
  else if (sustained) tmi = apreqFits ? 'apreq' : model.maxDelay <= R.holdMax ? 'holding' : 'gdpLiberal';
  else if (model.maxDelay < R.holdMin) tmi = 'absorbed';
  else if (model.maxDelay <= R.holdMax && recovers) tmi = 'holding';
  else if (apreqFits) tmi = 'apreq';
  else tmi = 'gdpLiberal';
  const demandGtCap: Assessment['demandGtCap'] = !overHours.length ? 'no' : continuous ? 'continuously' : 'marginally';
  const options: string[] = [];
  if (tmi === 'gs') options.push('gs', 'gsToGdp', 'holding');
  if (demandGtCap === 'continuously') options.push('gdp', 'compression');
  if (demandGtCap === 'marginally') options.push('noProgram', 'liberal', 'airborneVsGdp', 'gsToGdpOrHold', 'apreq');
  if (tmi === 'holding' || tmi === 'absorbed') options.push('holding', 'apreq', 'advisory');
  const excess = hours.reduce((a, h) => a + Math.max(0, h.plan ? h.over : h.demand), 0);
  // ground-held flights available in each tier for the program window
  let tier: Assessment['tier'] = null;
  if (span && inp.tiers?.length) {
    const ground = flights.filter(f => !f.airborne && f.eta >= span.from && f.eta < span.to);
    for (const t of inp.tiers) {
      const sc = parseScope(t.scope);
      const n = sc.all ? ground.length : ground.filter(f => inScope(f, sc)).length;
      if (n >= excess) { tier = { name: t.name, scope: t.scope, ground: n }; break; }
      tier = { name: t.name, scope: t.scope, ground: n };
    }
  }
  const spanH = span ? hours.filter(h => h.start >= span.from && h.start < span.to) : hours.slice(0, 3);
  const cats = new Set(spanH.map(h => h.wx.cat));
  const revision: Assessment['revision'] = spanH.some(h => h.wx.risk && (h.wx.risk.cat || isAdverse(h.wx.risk.wx, h.wx.risk.cb))) || (inp.taf?.amended && spanH.some(h => h.adverse)) ? 'high'
    : cats.size > 1 || inp.taf?.amended ? 'moderate' : 'low';
  const configChange = hours.some(h => h.blocked.length > 0 && h.demand > 0);
  const closure = hours.some(h => h.blocked.includes('closed'));
  return {
    overHours, overHiHours, span, excessMin, sustained, continuous, recovers, model, modelHi, airborneOnly, constraintMin, apreqFits,
    gs: { indicated: gsIndicated, possible: !gsIndicated && adverseInSpan && overHours.length > 0, reasons }, tmi, demandGtCap, options: [...new Set(options)],
    advisory: overHours.length > 0 && R.advisoryAirports.includes(inp.icao),
    hotline: gsIndicated || (adverseInSpan && overHours.length > 0) || closure,
    revision, tier, tierNeed: excess, excess, configChange,
  };
}

// ---------------------------------------------------------------- TMI decision-making text (manual Part 5 fields)

export interface DecisionLabels {
  fields: string[]; // the 16 field names, in order
  yes: string; no: string; marginally: string; continuously: string;
  tmi: (t: Tmi) => string; option: (o: string) => string; revision: (r: Assessment['revision']) => string;
  cat: (c: CatKey | null) => string; time: (ms: number) => string; date: (ms: number) => string;
  none: string; hold: (max: number, from: string, to: string) => string; rateList: (s: string) => string;
}

export function decisionText(icao: string, r: CheckResult, L: DecisionLabels): string {
  const a = r.assessment;
  const h0 = r.hours[0];
  if (!a || !h0) return '';
  const span = a.span ?? { from: h0.start, to: r.hours[r.hours.length - 1].start + H };
  const inSpan = r.hours.filter(h => h.start >= span.from && h.start < span.to);
  const constraints = new Set<string>();
  for (const h of inSpan) {
    if (h.wx.cat && h.wx.cat !== 'visual') constraints.add(L.cat(h.wx.cat));
    if (h.wx.risk?.cat) constraints.add(`${h.wx.risk.label} ${L.cat(h.wx.risk.cat)}`);
    if (h.winter) constraints.add('SN/FZ');
    if (h.adverse) constraints.add([...h.wx.wx, ...(h.wx.risk?.wx ?? [])].filter(w => ADVERSE.test(w)).join(' ') || 'CB');
    for (const c of h.rwys) {
      if (c.over) constraints.add(`XW ${c.rwy} ${c.cross}/${c.limit} kt`);
      if (c.closed) constraints.add(`RWY ${c.rwy} CLSD`);
    }
  }
  const rateRange = (u: RateUse | null) => (u ? (u.lo === u.hi ? `${u.lo}` : `${u.lo}-${u.hi}`) : '—');
  const rates = inSpan.map(h => `${L.time(h.start)} ${rateRange(h.plan)}`).join(', ');
  const cfg = r.row ? `${r.row.arr} / ${r.row.dep}` : '—';
  const hold = a.model.queueFrom != null && a.model.queueTo != null ? L.hold(a.model.maxDelay, L.time(a.model.queueFrom), L.time(a.model.queueTo)) : L.no;
  const values = [
    L.date(h0.start),
    icao,
    `${L.time(span.from)}–${L.time(span.to)}`,
    [...constraints].join('; ') || L.none,
    cfg,
    L.rateList(rates),
    a.options.map(L.option).join('; ') || L.none,
    a.demandGtCap === 'no' ? L.no : `${L.yes} (${a.demandGtCap === 'continuously' ? L.continuously : L.marginally})`,
    L.tmi(a.tmi),
    a.tier ? a.tier.name : '—',
    a.tmi === 'gdp' || a.tmi === 'gdpLiberal' ? rates : '—',
    hold,
    a.span ? `${L.time(a.span.from)}–${L.time(a.model.clearsAt != null ? Math.max(a.model.clearsAt, a.span.to) : a.span.to)}` : '—',
    '—',
    L.revision(a.revision),
    a.hotline ? L.yes : L.no,
  ];
  return L.fields.map((f, i) => `• ${f}: ${values[i] ?? '—'}`).join('\n');
}
