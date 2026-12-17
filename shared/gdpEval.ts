// GDP evaluation (the former GDP evaluator, inside Vigie). For a chosen period it answers four questions, the way the
// NOC does it by hand (1.48):
//   1. how many flights arrived in the period;
//   2. which of them the program captured — those within its scope (highlighted; a row can be ticked by hand);
//   3. the total program delay of the captured flights, in minutes;
//   4. the average = that total ÷ the number of captured flights, and the impact level it gives.
// Arrivals come from Vigie's own log of the FAA AADC list, or from an FSM list. The FAA does not publish program
// delays, so each captured flight's delay is, in this order: typed by the user · read from the FSM list (matched by
// call sign) · measured by Vigie (CTA − ETA before control) · 0 when Vigie watched the flight up to its departure and
// never saw it controlled · otherwise unknown ("no figure": counted as 0 and reported, so the result is a minimum).
import { acidNorm } from './etaLog';
import { inScope, impactOf, parseScope, type GdpTier, type ImpactLevel, type Scope } from './gdp';

export type ColKey = 'acid' | 'origin' | 'center' | 'ctd' | 'etd' | 'cta' | 'eta' | 'delay' | 'type' | 'ctl' | 'exempt' | 'cnx' | 'ignore';
export const COL_KEYS: ColKey[] = ['acid', 'origin', 'center', 'ctd', 'etd', 'cta', 'eta', 'delay', 'type', 'ctl', 'exempt', 'cnx', 'ignore'];

// ---------------------------------------------------------------- table text

export interface Table { headers: string[]; rows: string[][]; delimiter: string }

/** Split pasted or transcribed text into cells: tab, pipe, semicolon, comma, or runs of 2+ spaces (then single spaces). */
export function parseTable(text: string, hasHeader = true): Table {
  const lines = text.replace(/\r/g, '').split('\n').map(l => l.replace(/\s+$/, '')).filter(l => l.trim() && !/^[\s|:+-]+$/.test(l));
  if (!lines.length) return { headers: [], rows: [], delimiter: '\t' };
  const share = (re: RegExp) => lines.filter(l => re.test(l)).length / lines.length;
  const delimiter = share(/\t/) >= 0.5 ? '\t' : share(/\|/) >= 0.5 ? '|' : share(/;/) >= 0.5 ? ';' : share(/,/) >= 0.5 ? ',' : share(/ {2,}/) >= 0.5 ? '  ' : ' ';
  const split = (l: string) => {
    let cells = delimiter === '  ' ? l.trim().split(/ {2,}/) : delimiter === ' ' ? l.trim().split(/\s+/) : l.split(delimiter);
    if (delimiter === '|') cells = cells.map(c => c.trim()).filter((c, i, a) => !(c === '' && (i === 0 || i === a.length - 1)));
    return cells.map(c => c.trim());
  };
  const all = lines.map(split);
  const width = Math.max(...all.map(r => r.length));
  const pad = (r: string[]) => [...r, ...Array(Math.max(0, width - r.length)).fill('')];
  if (!hasHeader) return { headers: Array.from({ length: width }, (_, i) => `Col ${i + 1}`), rows: all.map(pad), delimiter };
  return { headers: pad(all[0]), rows: all.slice(1).map(pad), delimiter };
}

const SYN: Array<[ColKey, RegExp]> = [
  ['center', /^(DCENTR|DCNTR|DCENTER|DCTR|DEPCENTER|DEPCTR|DEPTCTR|DEPTCENTER|DEPARTURECENTER|ORIGCTR|ORIGCENTER|ARTCC|DCENTRE|DEPCENTRE)$/],
  ['delay', /^(PROGRAMDELAY|PGMDELAY|PGMDLY|PROGDLY|PROGDELAY|PROGRAMDLY|ASSIGNEDDELAY|ASGNDLY|DELAY|DLY|PDLY|PDELAY)$/],
  ['ctd', /^(CTD|EDCT|CTOT|CDT|CTDEDCT)$/],
  ['cta', /^(CTA|CTOA|CGTA)$/],
  ['etd', /^(ETD|PTD|OETD|IGTD|SGTD|LGTD|PGTD|EOBT|ETOT|STD)$/],
  ['eta', /^(ETA|OETA|IGTA|SGTA|LGTA|ERTA|ETOA|STA)$/],
  ['acid', /^(ACID|CALLSIGN|FLIGHT|FLT|FLTID|ACFTID|AIRCRAFTID|ACIDENT|IDENT)$/],
  ['origin', /^(ORIG|ORIGIN|DEP|DEPT|DEPAPT|ORIGAPT|ADEP|FROM|DEPARTURE)$/],
  ['type', /^(TYPE|ACTYPE|ACFTTYPE|ACFT|EQUIP|EQUIPMENT|AIRCRAFTTYPE)$/],
  ['ctl', /^(CTLTYPE|CONTROLTYPE|CTLTYP)$/],
  ['exempt', /^(CTLEXEMPT|EXEMPT|EXMPT|EXEMPTION)$/],
  ['cnx', /^(CNX|CNXSTATUS|CANCEL|CANCELLED|CANCELED|CNXSTS)$/],
];
export const normHeader = (h: string) => h.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Guess what each column is from its header; each meaning is used once (first match wins). */
export function detectColumns(headers: string[]): ColKey[] {
  const used = new Set<ColKey>();
  return headers.map(h => {
    const n = normHeader(h);
    for (const [k, re] of SYN) if (!used.has(k) && re.test(n)) { used.add(k); return k; }
    return 'ignore';
  });
}

/** "1530", "1530Z", "15:30", "30/1530", "301530", "30 1530", ISO → ms, choosing the day nearest the reference. */
export function parseCellTime(s: string, ref: number): number | null {
  // FSM lists prefix times with their type: A06/2009 (actual), E…, C…, P…, L…, S…, T… — the letter is dropped
  const t = s.trim().toUpperCase().replace(/Z$/, '').replace(/^[A-Z](?=\d{1,2}[\/ ]?\d)/, '');
  if (!t || t === '?' || t === '-') return null;
  if (/^\d{4}-\d{2}-\d{2}T/.test(t)) { const ms = Date.parse(t.endsWith('Z') ? t : `${t}Z`); return Number.isFinite(ms) ? ms : null; }
  let m = /^(\d{1,2})[\/ ](\d{2}):?(\d{2})$/.exec(t) ?? /^(\d{2})(\d{2})(\d{2})$/.exec(t);
  if (m) {
    const day = Number(m[1]), hh = Number(m[2]), mm = Number(m[3]);
    if (hh > 23 || mm > 59 || day < 1 || day > 31) return null;
    const r = new Date(ref);
    const cands = [-1, 0, 1].map(dm => Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + dm, day, hh, mm));
    return cands.reduce((a, b) => (Math.abs(b - ref) < Math.abs(a - ref) ? b : a));
  }
  m = /^(\d{1,2}):?(\d{2})$/.exec(t);
  if (m) {
    const hh = Number(m[1]), mm = Number(m[2]);
    if (hh > 23 || mm > 59) return null;
    const day0 = Math.floor(ref / 86400_000) * 86400_000;
    const cands = [-1, 0, 1].map(k => day0 + k * 86400_000 + hh * 3600_000 + mm * 60_000);
    return cands.reduce((a, b) => (Math.abs(b - ref) < Math.abs(a - ref) ? b : a));
  }
  return null;
}

/** "45", "045", "0:45", "1:05", "1h05", "-" → minutes (null when empty or unreadable). */
export function parseDelay(s: string): number | null {
  const t = s.trim().toLowerCase();
  if (!t || t === '-' || t === '?' || t === 'n/a') return null;
  let m = /^(\d+)\s*[:h]\s*(\d{1,2})$/.exec(t);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = /^-?\d+(\.\d+)?$/.exec(t);
  if (m) return Math.round(Number(t));
  return null;
}

// ---------------------------------------------------------------- evaluation rows

export type DelaySource = 'fsm' | 'measured';
export interface EvalFlight {
  id: string;
  acid: string; origin: string; center: string; type: string;
  cta: number | null; eta: number | null; ctd: number | null; etd: number | null;
  delay: number | null; source: DelaySource;
  controlled: boolean;
  exempt: boolean; cancelled: boolean; ctlType: string;
  /** AADC only: arrived, or seen controlled but not before control (delay not measurable) */
  arrived?: boolean; unmeasured?: boolean;
  /** AADC only: first seen after departure — whether it was controlled is unknown */
  unseen?: boolean;
  /** AADC only: other spellings of the call sign the flight was listed under (merged) */
  aka?: string[];
}

export function flightsFromTable(t: Table, cols: ColKey[], ref: number): EvalFlight[] {
  const at = (row: string[], k: ColKey) => { const i = cols.indexOf(k); return i >= 0 ? row[i] ?? '' : ''; };
  return t.rows.map((row, i) => {
    const ctl = at(row, 'ctl'), ex = at(row, 'exempt'), cnx = at(row, 'cnx');
    const cta = parseCellTime(at(row, 'cta'), ref), ctd = parseCellTime(at(row, 'ctd'), ref);
    const exempt = /^(Y|YES|E|EXEMPT|TRUE|1)$/i.test(ex.trim());
    return {
      id: `fsm${i}`,
      acid: at(row, 'acid'), origin: at(row, 'origin').toUpperCase(), center: at(row, 'center').toUpperCase(), type: at(row, 'type'),
      cta, eta: parseCellTime(at(row, 'eta'), ref), ctd, etd: parseCellTime(at(row, 'etd'), ref),
      // an exempt flight has no program delay
      delay: parseDelay(at(row, 'delay')) ?? (exempt ? 0 : null), source: 'fsm' as const,
      controlled: cta != null || ctd != null || Boolean(ctl.trim()),
      // an A-prefixed ETA is the actual arrival time
      arrived: /^A\d/.test(at(row, 'eta').trim().toUpperCase()),
      exempt,
      cancelled: Boolean(cnx.trim()) && !/^(N|NO|-|0|FALSE)$/i.test(cnx.trim()),
      ctlType: ctl.trim(),
    };
  });
}

// ---------------------------------------------------------------- arrivals + FSM delays

/** One flight across lists: call sign without the leading zeros of its number, and origin. */
export const flightKey = (f: Pick<EvalFlight, 'acid' | 'origin'>) => `${acidNorm(f.acid.trim())}|${f.origin.trim().toUpperCase()}`;
const sameApt = (a: string, b: string) => !a || !b || a === b || `K${a}` === b || a === `K${b}`;
/** When the flight arrives or arrived: actual arrival once landed, else its CTA, else its ETA. */
const arrivalOf = (f: EvalFlight) => (f.arrived ? f.eta ?? f.cta : f.cta ?? f.eta);

/**
 * The arrivals of Vigie's log with the program delays of an FSM list: rows are matched by call sign (leading zeros
 * ignored) and origin, the nearest in time when a call sign flies twice; a matched flight takes the FSM delay (and
 * its DCENTR when the log has none). FSM rows with no match in the log are added as they are.
 */
export function mergeFsm(log: EvalFlight[], fsm: EvalFlight[]): { flights: EvalFlight[]; matched: number; added: number } {
  const byAcid = new Map<string, EvalFlight[]>();
  for (const f of log) { const k = acidNorm(f.acid.trim()); byAcid.set(k, [...(byAcid.get(k) ?? []), f]); }
  const out = new Map<string, EvalFlight>(log.map(f => [f.id, f]));
  const extra: EvalFlight[] = [];
  let matched = 0;
  for (const x of fsm) {
    if (!x.acid.trim()) continue;
    const tx = arrivalOf(x);
    let best: EvalFlight | null = null, gap = Infinity;
    for (const f of byAcid.get(acidNorm(x.acid.trim())) ?? []) {
      if (!sameApt(f.origin, x.origin)) continue;
      const tf = arrivalOf(f);
      const d = tx != null && tf != null ? Math.abs(tx - tf) : 0;
      if (d < gap) { best = f; gap = d; }
    }
    if (!best || gap > 6 * 3600_000) { extra.push(x); continue; }
    matched++;
    const cur = out.get(best.id)!;
    out.set(best.id, {
      ...cur, center: cur.center || x.center, cancelled: cur.cancelled || x.cancelled,
      ...(x.delay != null ? { delay: x.delay, source: 'fsm' as const, unmeasured: false, unseen: false, exempt: x.exempt } : {}),
    });
  }
  return { flights: [...out.values(), ...extra], matched, added: extra.length };
}

// ---------------------------------------------------------------- scope, period, results

/** Which time puts a flight in the period: 'arr' = when it arrives (actual once landed, else CTA, else ETA). */
export type PeriodBy = 'arr' | 'cta' | 'eta' | 'ctd' | 'etd' | 'all';
export interface EvalParams {
  individual?: { matches: (flight: EvalFlight) => boolean; start: number; end: number };
  scope: Scope; from: number; to: number; by: PeriodBy;
  /** a captured flight with no delay figure had no program delay: count it as a known 0 */
  emptyAsZero: boolean;
  /** manual include (true) / exclude (false) by flight id */
  overrides: Record<string, boolean>;
  /** when the table has no departure-centre column, match facility codes against the origin (with a warning) */
  hasCenter: boolean;
  /** program delays typed by the user, by flightKey — they replace any other figure */
  delays?: Record<string, number>;
}
/** Where a row's delay figure comes from; null = no figure. */
export type Figure = 'typed' | 'fsm' | 'measured' | 'notctl' | 'zero' | null;
export interface EvalRow extends EvalFlight {
  individual: boolean;
  at: number | null; auto: boolean; inScope: boolean; manual: boolean; emptyCenter: boolean;
  /** within the scope and not cancelled: part of the average */
  captured: boolean;
  key: string;
  /** the delay used (typed, else the flight's own, else 0 when asked) and where it comes from */
  delayEff: number | null; fig: Figure;
}
export interface EvalResult {
  rows: EvalRow[];
  /** flights arriving in the period (cancelled ones left out) */
  arrivals: number;
  /** of them, the flights within the scope: the divisor of the average */
  captured: number;
  outOfScope: number; cancelled: number; emptyCenter: number; noTime: number;
  /** total program delay of the captured flights (min) and average = total ÷ captured */
  total: number; avg: number | null; impact: ImpactLevel | null;
  /** captured flights with no delay figure (counted as 0: total and average are then minimums), of which those
   *  seen controlled but not measurable, and those whose control is unknown */
  noFigure: number; unmeasured: number; unseen: number;
  /** captured flights by where their figure comes from */
  bySource: { typed: number; fsm: number; measured: number; notctl: number; zero: number };
  /** largest program delay among the captured flights, and whose it is */
  max: number | null; maxAcid: string | null;
}

export const timeOf = (f: EvalFlight, by: PeriodBy) => (by === 'arr' ? arrivalOf(f) : by === 'cta' ? f.cta ?? (f.controlled ? null : f.eta) : by === 'eta' ? f.eta : by === 'ctd' ? f.ctd : by === 'etd' ? f.etd : f.cta ?? f.eta);

export function evaluate(flights: EvalFlight[], p: EvalParams, impactTable?: ImpactLevel[]): EvalResult {
  const rows: EvalRow[] = [];
  let noTime = 0;
  for (const f of flights) {
    const at = timeOf(f, p.by);
    if (p.by !== 'all') {
      if (at == null) { noTime++; continue; }
      if (at < p.from || at >= p.to) continue;
    }
    const emptyCenter = p.hasCenter && !f.center.trim();
    const auto = !f.cancelled && (p.hasCenter ? inScope({ center: f.center, origin: f.origin }, p.scope) : inScope({ center: f.origin, origin: f.origin }, p.scope));
    const ov = p.overrides[f.id];
    const arrival = arrivalOf(f);
    const individual = !!p.individual && (auto || ov === true) && !f.cancelled && arrival != null
      && arrival >= p.individual.start && arrival < p.individual.end
      && p.individual.matches(f);
    const manual = !individual && ov != null && ov !== auto;
    const scoped = !individual && (manual ? ov! : auto);
    const key = flightKey(f);
    const typed = p.delays?.[key];
    const fig: Figure = typed != null ? 'typed' : f.delay != null ? (f.source === 'fsm' ? 'fsm' : f.controlled ? 'measured' : 'notctl') : p.emptyAsZero ? 'zero' : null;
    rows.push({ ...f, individual, at, auto, inScope: scoped, manual, emptyCenter, captured: scoped && !f.cancelled, key, delayEff: typed ?? f.delay ?? (p.emptyAsZero ? 0 : null), fig });
  }
  rows.sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || a.acid.localeCompare(b.acid));
  const cap = rows.filter(r => r.captured);
  const total = cap.reduce((s, r) => s + (r.delayEff ?? 0), 0);
  const avg = cap.length ? total / cap.length : null;
  const top = cap.reduce<EvalRow | null>((m, r) => (r.delayEff != null && (!m || r.delayEff > (m.delayEff ?? -1)) ? r : m), null);
  const none = cap.filter(r => r.delayEff == null);
  const n = (k: Figure) => cap.filter(r => r.fig === k).length;
  return {
    rows,
    arrivals: rows.filter(r => !r.cancelled).length, captured: cap.length,
    outOfScope: rows.filter(r => !r.inScope && !r.cancelled).length, cancelled: rows.filter(r => r.cancelled).length,
    emptyCenter: rows.filter(r => r.emptyCenter).length, noTime,
    total, avg, impact: impactOf(avg, impactTable),
    noFigure: none.length, unmeasured: none.filter(r => r.unmeasured).length, unseen: none.filter(r => r.unseen).length,
    bySource: { typed: n('typed'), fsm: n('fsm'), measured: n('measured'), notctl: n('notctl'), zero: n('zero') },
    max: top?.delayEff ?? null, maxAcid: top?.acid ?? null,
  };
}

/** The smallest tier (first in published order) whose facilities include the flight. */
export function smallestTier(f: Pick<EvalFlight, 'center' | 'origin'>, tiers: GdpTier[]): string | null {
  for (const t of tiers) if (inScope(f, parseScope(t.scope))) return t.name;
  return null;
}

export interface HourLog { start: number; arrivals: number; captured: number; noFigure: number; total: number; avg: number | null; impact: ImpactLevel | null; trend: 'up' | 'down' | 'flat' | null }
/** Hour-by-hour evaluation from the program start to `until` (the program log). */
export function hourlyLog(flights: EvalFlight[], p: Omit<EvalParams, 'from' | 'to'>, start: number, until: number, impactTable?: ImpactLevel[]): HourLog[] {
  const H = 3600_000;
  const out: HourLog[] = [];
  for (let h = Math.floor(start / H) * H; h < until; h += H) {
    const r = evaluate(flights, { ...p, from: Math.max(h, start), to: Math.min(h + H, until) }, impactTable);
    const prev = out[out.length - 1];
    const trend = prev?.avg != null && r.avg != null ? (r.avg > prev.avg + 2 ? 'up' : r.avg < prev.avg - 2 ? 'down' : 'flat') : null;
    out.push({ start: h, arrivals: r.arrivals, captured: r.captured, noFigure: r.noFigure, total: r.total, avg: r.avg, impact: r.impact, trend });
  }
  return out;
}

// ---------------------------------------------------------------- AAR of the evaluated period

export interface RateRun { from: number; to: number; rate: number }

/** The AAR over [from, to): the program rate unless a clock hour has its own (keys are clock-hour ISO strings),
 *  merged into runs of the same rate, the first and last hours clipped to the period. */
export function periodRates(from: number, to: number, rate: number, byHour: Record<string, number>): RateRun[] {
  const H = 3600_000;
  const out: RateRun[] = [];
  for (let h = Math.floor(from / H) * H; h < to; h += H) {
    const r = byHour[new Date(h).toISOString()] ?? rate;
    const a = Math.max(h, from), b = Math.min(h + H, to);
    const last = out[out.length - 1];
    if (last && last.rate === r && last.to === a) last.to = b; else out.push({ from: a, to: b, rate: r });
  }
  return out;
}

/** "AAR 30", or "AAR 1600Z–1659Z 30, 1700Z–1759Z 28" when it changes within the period. */
export function aarText(runs: RateRun[], fmt: (ms: number) => string): string {
  if (!runs.length) return '';
  if (runs.length === 1) return `AAR ${runs[0].rate}`;
  return `AAR ${runs.map(x => `${fmt(x.from)}–${fmt(x.to - 60_000)} ${x.rate}`).join(', ')}`;
}

/** Arrivals the AAR allows over the runs (rate × time, rounded). */
export const aarCapacity = (runs: RateRun[]) => Math.round(runs.reduce((s, x) => s + (x.rate * (x.to - x.from)) / 3600_000, 0));

/** Plain-text report (editable before copying): the count, the sum and the division, as done by hand. */
export function reportText(o: {
  icao: string; tier: string; scopeText: string; start: number; end: number; from: number; to: number; by: PeriodBy; source: string;
  r: EvalResult; fmt: (ms: number) => string; levelName: (n: string) => string;
  /** AAR of the evaluated period, e.g. aarText(periodRates(...)) */
  aar?: string;
}): string {
  const { r } = o;
  const min = r.noFigure > 0 ? 'at least ' : '';
  const byText = o.by === 'arr' ? 'arrival time' : o.by === 'all' ? 'all rows' : o.by.toUpperCase();
  const lines = [
    `${o.icao} GDP evaluation — ${o.fmt(o.from)}–${o.fmt(o.to - 60_000)} (by ${byText})${o.aar ? ` · ${o.aar}` : ''}`,
    `Program ${o.fmt(o.start)}–${o.fmt(o.end - 60_000)} · scope ${o.tier} (${o.scopeText.trim()})`,
    `Source: ${o.source}`,
    `Arrivals in the period: ${r.arrivals} · captured (in scope): ${r.captured}`,
    r.avg != null
      ? `Total program delay: ${min}${r.total} min ÷ ${r.captured} captured flights = average ${min}${r.avg.toFixed(1)} min · maximum ${r.max != null ? `${r.max} min (${r.maxAcid})` : '—'}`
      : 'No captured flight in the period.',
    `Impact: ${r.impact ? `${min}${o.levelName(r.impact.name)}` : '—'}`,
  ];
  if (r.noFigure) lines.push(`${r.noFigure} captured flights have no delay figure (counted as 0): the total, the average and the impact are minimums`);
  if (r.rows.some(x => x.manual)) lines.push(`Manual changes: ${r.rows.filter(x => x.manual).map(x => `${x.acid} ${x.inScope ? 'added' : 'removed'}`).join(', ')}`);
  if (r.bySource.typed) lines.push(`Delays typed by hand: ${r.rows.filter(x => x.captured && x.fig === 'typed').map(x => `${x.acid} ${x.delayEff}`).join(', ')}`);
  return lines.join('\n');
}

const FIG_TEXT: Record<string, string> = { typed: 'typed', fsm: 'FSM list', measured: 'measured by Vigie', notctl: 'not controlled', zero: 'counted as 0' };
export function toCsv(r: EvalResult, tierOf: (f: EvalFlight) => string | null, fmt: (ms: number | null) => string): string {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const head = ['Arrival', 'ACID', 'Origin', 'DCENTR', 'Smallest tier', 'Program delay (min)', 'Delay source', 'Captured', 'Manual'];
  const body = r.rows.map(x => [fmt(x.at), x.acid, x.origin, x.center, tierOf(x) ?? '', x.delayEff == null ? '' : String(x.delayEff), x.fig ? FIG_TEXT[x.fig] : 'no figure', x.cancelled ? 'cancelled' : x.captured ? 'yes' : 'no', x.individual ? 'individual exemption' : x.manual ? 'yes' : ''].map(esc).join(','));
  return [head.join(','), ...body].join('\n');
}
