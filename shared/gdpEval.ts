// GDP evaluation (the former GDP evaluator, inside Vigie): which flights of the evaluated period are in the
// program's scope, their total and average program delay, and the impact level. Flights come either from an FSM
// flight table (pasted or read from a photo — program delay as FSM computed it) or from Vigie's own AADC ETA log
// (delay measured by Vigie as CTA − ETA before control).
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
    return {
      id: `fsm${i}`,
      acid: at(row, 'acid'), origin: at(row, 'origin').toUpperCase(), center: at(row, 'center').toUpperCase(), type: at(row, 'type'),
      cta, eta: parseCellTime(at(row, 'eta'), ref), ctd, etd: parseCellTime(at(row, 'etd'), ref),
      delay: parseDelay(at(row, 'delay')), source: 'fsm' as const,
      controlled: cta != null || ctd != null || Boolean(ctl.trim()),
      exempt: /^(Y|YES|E|EXEMPT|TRUE|1)$/i.test(ex.trim()),
      cancelled: Boolean(cnx.trim()) && !/^(N|NO|-|0|FALSE)$/i.test(cnx.trim()),
      ctlType: ctl.trim(),
    };
  });
}

// ---------------------------------------------------------------- scope, period, results

export type PeriodBy = 'cta' | 'eta' | 'ctd' | 'etd' | 'all';
export interface EvalParams {
  scope: Scope; from: number; to: number; by: PeriodBy;
  /** count an in-scope flight with no program delay as 0 min */
  emptyAsZero: boolean;
  /** manual include (true) / exclude (false) by flight id */
  overrides: Record<string, boolean>;
  /** when the table has no departure-centre column, match facility codes against the origin (with a warning) */
  hasCenter: boolean;
}
export interface EvalRow extends EvalFlight { at: number | null; auto: boolean; inScope: boolean; manual: boolean; counted: boolean; emptyCenter: boolean }
export interface EvalResult {
  rows: EvalRow[];
  inPeriod: number; inScope: number; counted: number; missingDelay: number; outOfScope: number; emptyCenter: number; noTime: number; cancelled: number; exempt: number;
  total: number; avg: number | null; impact: ImpactLevel | null;
  /** largest program delay among the counted flights, and whose it is */
  max: number | null; maxAcid: string | null;
  /** in-scope flights first seen after departure (control unknown; not counted) */
  unseen: number;
}

export const timeOf = (f: EvalFlight, by: PeriodBy) => (by === 'cta' ? f.cta ?? (f.controlled ? null : f.eta) : by === 'eta' ? f.eta : by === 'ctd' ? f.ctd : by === 'etd' ? f.etd : f.cta ?? f.eta);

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
    const manual = ov != null && ov !== auto;
    const scoped = manual ? ov! : auto;
    const counted = scoped && !f.cancelled && (f.delay != null || p.emptyAsZero);
    rows.push({ ...f, at, auto, inScope: scoped, manual, counted, emptyCenter });
  }
  rows.sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || a.acid.localeCompare(b.acid));
  const counted = rows.filter(r => r.counted);
  const total = counted.reduce((s, r) => s + (r.delay ?? 0), 0);
  const avg = counted.length ? total / counted.length : null;
  const top = counted.reduce<EvalRow | null>((m, r) => (r.delay != null && (!m || r.delay > (m.delay ?? -1)) ? r : m), null);
  return {
    rows,
    inPeriod: rows.length, inScope: rows.filter(r => r.inScope).length, counted: counted.length,
    missingDelay: rows.filter(r => r.inScope && !r.cancelled && !r.exempt && !r.unseen && r.delay == null).length,
    unseen: rows.filter(r => r.inScope && !r.cancelled && r.unseen && r.delay == null).length,
    outOfScope: rows.filter(r => !r.inScope).length, emptyCenter: rows.filter(r => r.emptyCenter).length, noTime,
    cancelled: rows.filter(r => r.cancelled).length, exempt: rows.filter(r => r.exempt).length,
    total, avg, impact: impactOf(avg, impactTable),
    max: top?.delay ?? null, maxAcid: top?.acid ?? null,
  };
}

/** The smallest tier (first in published order) whose facilities include the flight. */
export function smallestTier(f: Pick<EvalFlight, 'center' | 'origin'>, tiers: GdpTier[]): string | null {
  for (const t of tiers) if (inScope(f, parseScope(t.scope))) return t.name;
  return null;
}

export interface HourLog { start: number; inScope: number; counted: number; total: number; avg: number | null; impact: ImpactLevel | null; trend: 'up' | 'down' | 'flat' | null }
/** Hour-by-hour evaluation from the program start to `until` (the program log). */
export function hourlyLog(flights: EvalFlight[], p: Omit<EvalParams, 'from' | 'to'>, start: number, until: number, impactTable?: ImpactLevel[]): HourLog[] {
  const H = 3600_000;
  const out: HourLog[] = [];
  for (let h = Math.floor(start / H) * H; h < until; h += H) {
    const r = evaluate(flights, { ...p, from: Math.max(h, start), to: Math.min(h + H, until) }, impactTable);
    const prev = out[out.length - 1];
    const trend = prev?.avg != null && r.avg != null ? (r.avg > prev.avg + 2 ? 'up' : r.avg < prev.avg - 2 ? 'down' : 'flat') : null;
    out.push({ start: h, inScope: r.inScope, counted: r.counted, total: r.total, avg: r.avg, impact: r.impact, trend });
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

/** Plain-text report (editable before copying). */
export function reportText(o: {
  icao: string; tier: string; scopeText: string; start: number; end: number; from: number; to: number; by: PeriodBy; source: string;
  r: EvalResult; fmt: (ms: number) => string; levelName: (n: string) => string;
  /** AAR of the evaluated period, e.g. aarText(periodRates(...)) */
  aar?: string;
}): string {
  const { r } = o;
  const lines = [
    `${o.icao} GDP evaluation — ${o.fmt(o.from)}–${o.fmt(o.to - 60_000)} (by ${o.by.toUpperCase()})${o.aar ? ` · ${o.aar}` : ''}`,
    `Program ${o.fmt(o.start)}–${o.fmt(o.end - 60_000)} · scope ${o.tier} (${o.scopeText.trim()})`,
    `Source: ${o.source}`,
    `Recap: ${r.inPeriod} arrivals in the period · ${r.inScope} in scope · ${r.counted} flights counted · total program delay ${r.total} min · average ${r.avg != null ? Math.round(r.avg) : '—'} min · maximum ${r.max != null ? `${r.max} min (${r.maxAcid})` : '—'} · impact ${r.impact ? o.levelName(r.impact.name) : '—'}`,
  ];
  if (r.missingDelay) lines.push(`${r.missingDelay} in-scope flights without a program delay (not counted)`);
  if (r.unseen) lines.push(`${r.unseen} in-scope flights first seen after departure (control unknown, not counted)`);
  if (r.outOfScope) lines.push(`${r.outOfScope} flights in the period outside the scope`);
  if (r.rows.some(x => x.manual)) lines.push(`Manual changes: ${r.rows.filter(x => x.manual).map(x => `${x.acid} ${x.inScope ? 'added' : 'removed'}`).join(', ')}`);
  return lines.join('\n');
}

export function toCsv(r: EvalResult, tierOf: (f: EvalFlight) => string | null, fmt: (ms: number | null) => string): string {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const head = ['Arrival', 'ACID', 'Origin', 'DCENTR', 'Smallest tier', 'Program delay (min)', 'Delay source', 'In scope', 'Counted', 'Manual'];
  const body = r.rows.map(x => [fmt(x.at), x.acid, x.origin, x.center, tierOf(x) ?? '', x.delay == null ? '' : String(x.delay), x.source, x.inScope ? 'yes' : 'no', x.counted ? 'yes' : 'no', x.manual ? 'yes' : ''].map(esc).join(','));
  return [head.join(','), ...body].join('\n');
}
