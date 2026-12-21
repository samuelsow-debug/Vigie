// ICAO-format NOTAM parser (as distributed by NAV CANADA CFPS), schedule expansion, classification,
// and collection logic (replacement, cancellation, expiry).
import { monthIndex, parseYYMMDDHHMM } from './time';
import type { Notam, NotamCategory, NotamInterval, RscReport } from './types';

const ITEM_RE = /(?:^|\s)([A-G])\)\s?/g;

export function splitBilingual(raw: string): { en: string; fr: string | null } {
  const idx = raw.search(/\n\s*FR:\s*\n?/);
  if (idx < 0) return { en: raw, fr: null };
  const en = raw.slice(0, idx);
  const fr = raw.slice(idx).replace(/^\s*FR:\s*/, '');
  return { en, fr };
}

const stripParens = (s: string) => s.replace(/^\s*\(/, '').replace(/\)\s*$/, '').trim();

export interface ParseNotamOpts {
  queriedFor: string;
  source: string;
  issued?: string | null;
  /** FIR identifier(s) of the queried airport, used to decide relation */
  airportFir?: string | null;
}

export function parseNotam(rawText: string, opts: ParseNotamOpts): Notam | null {
  const errors: string[] = [];
  const raw = rawText.replace(/\r/g, '');
  const { en, fr } = splitBilingual(raw);
  const body = stripParens(en);
  const head = /^([A-Z]\d{3,4}\/\d{2})\s+NOTAM([NRC])(?:\s+([A-Z]\d{3,4}\/\d{2}))?/.exec(body);
  if (!head) return null;
  const id = head[1];
  const kind = head[2] as 'N' | 'R' | 'C';
  const ref = head[3];

  // Q) line
  let fir: string | null = null, qcode: string | null = null, scope: string | null = null;
  const q = /Q\)\s*([A-Z]{4})\/Q([A-Z]{4,5})\/([A-Z]*)\/([A-Z]*)\/([A-Z]*)\/(\d{3})\/(\d{3})\/(\S*)/.exec(body);
  if (q) { fir = q[1]; qcode = q[2].slice(0, 4); scope = q[5] || null; } else errors.push('no Q line');

  // Items A)–G): find positions (only after the Q line)
  const qEnd = q ? q.index + q[0].length : 0;
  const items: Record<string, string> = {};
  const positions: Array<{ key: string; start: number; contentStart: number }> = [];
  ITEM_RE.lastIndex = qEnd;
  let m: RegExpExecArray | null;
  while ((m = ITEM_RE.exec(body))) {
    const key = m[1];
    // E) text may legitimately contain "A)" etc. — only accept items in order
    if (positions.length && key <= positions[positions.length - 1].key) continue;
    // F) and G) are vertical limits: "(SEE NOTE F) ..." inside E) is text, not an item
    if (key >= 'F' && !/^(?:SFC|GND|FL\s?\d|UNL|\d{1,5}\s?(?:FT|M)\b)/.test(body.slice(m.index + m[0].length))) continue;
    positions.push({ key, start: m.index, contentStart: m.index + m[0].length });
  }
  positions.forEach((p, k) => {
    const end = k + 1 < positions.length ? positions[k + 1].start : body.length;
    items[p.key] = body.slice(p.contentStart, end).trim();
  });

  const locations = (items.A || '').split(/\s+/).filter(x => /^[A-Z]{4}$/.test(x));
  const startD = items.B ? parseYYMMDDHHMM(items.B.slice(0, 10)) : null;
  let end: string | null = null, endEst = false, perm = false;
  if (items.C) {
    if (/PERM/.test(items.C)) perm = true;
    else {
      const d = parseYYMMDDHHMM(items.C.slice(0, 10));
      if (d) end = d.toISOString(); else errors.push('unparsed C)');
      endEst = /EST/.test(items.C);
    }
  }
  if (!startD) errors.push('unparsed B)');
  const start = startD ? startD.toISOString() : opts.issued ?? new Date(0).toISOString();
  const text = (items.E || '').trim();
  const textFr = fr ? stripParens(fr).trim() : null;
  const schedule = items.D ? items.D.trim() : null;

  const { intervals, parsed } = expandSchedule(schedule, start, end);
  const { category, subjects } = classify(qcode, text);
  const relation: Notam['relation'] = locations.includes(opts.queriedFor)
    ? 'AD'
    : locations.some(l => /^CZ[A-Z]{2}$/.test(l)) || (scope && /E|W/.test(scope) && !/A/.test(scope))
      ? 'FIR'
      : 'AREA';

  return {
    id, kind, ...(ref ? { ref } : {}), fir, qcode, scope, locations, start, end, endEst, perm,
    schedule, scheduleParsed: parsed, intervals, text, textFr,
    lower: items.F ?? null, upper: items.G ?? null, raw,
    category, subjects, relation, queriedFor: opts.queriedFor, issued: opts.issued ?? null, source: opts.source, errors,
  };
}

// ---------------------------------------------------------------- classification

const RWY_SUBJECTS = new Set(['MR', 'MT', 'MD', 'MS', 'MU', 'MW', 'MB']);
const TWY_SUBJECTS = new Set(['MX', 'MY', 'MG']);
const APRON_SUBJECTS = new Set(['MN', 'MP', 'MK']);

export type RunwayClosure = { ref: string; state: 'full' | 'partial' | 'restricted' };

const RWY_ID = String.raw`\d{2}[LRC]?(?:\/\d{2}[LRC]?)?`;
const SIDE = '(?:N|S|E|W|NE|NW|SE|SW|NORTH|SOUTH|EAST|WEST)';
// "BTN 0500 AND 1100" is a time window: the whole runway is closed during it.
const TIME = String.raw`(?:\d{4}(?:Z|UTC)?\b(?!\s*(?:FT|M)\b)|SR\b|SS\b|(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|MON|TUE|WED|THU|FRI|SAT|SUN)\b)`;
const PART = String.raw`(?:(?:FIRST|LAST)\s+\d+\s*(?:FT|M)\b|(?:BTN|BETWEEN|FM|FROM)\s+(?!${TIME})|${SIDE}\s+OF\b)`;
const partAfter = new RegExp(String.raw`^\s+${PART}`);
// The portion can also come before CLSD: "RWY 05/23 BTN TWY C AND TWY U CLSD".
const partBefore = new RegExp(String.raw`\bRWY\s+(${RWY_ID})\s+${PART}(?:(?!\b(?:CLSD|CLOSED)\b)[^.,;])*\b(?:CLSD|CLOSED)\b`, 'g');
// Closed to everyone: "TO TFC", "TO ALL ACFT". Anything else after TO (wingspan, weight, operation) is a restriction.
const toEveryone = /^\s+TO\s+(?:ALL(?:\s+(?:TFC|TRAFFIC|ACFT|AIRCRAFT|OPS|OPERATIONS))?|TFC|TRAFFIC|ACFT|AIRCRAFT|OPS|OPERATIONS)\s*(?:[.,;)]|$|\b(?:EXC|EXCEPT|DUE|WIP|MAINT|BTN|AVBL|DLY)\b|\d{4}-\d{4}\b)/;
// Only an operation or an aircraft type restricts. A reason (MAINT, ACFT RECOVERY, IFR FLT CHECK) closes the runway.
const forSome = /^\s+FOR\s+(?:(?:LDG|TKOF|LANDINGS?|TAKE[ -]?OFFS?|WINGSPAN|TAXI?|ARR|DEP|HELICOPTERS?|HEL(?:I)?|CIRCUITS?|CCTS?|TRAINING|TRG|(?:CIV(?:ILIAN)?|MIL(?:ITARY)?|JET|TURBOPROP)\s+(?:ACFT|AIRCRAFT)|[AB]\d{3}[A-Z]?|DH8[A-D]|CRJ\d)\b|(?:ACFT|AIRCRAFT)\b(?!\s+(?:REMOVAL|RECOVERY|INCIDENT|ACCIDENT|PARKING|TOWING)\b)|(?:IFR|VFR)\b(?!\s+(?:FLT|FLIGHT)\s+(?:CK|CHECK|INSPECTION)\b))/;

/** `after` is the text that follows CLSD. */
function closureState(after: string): RunwayClosure['state'] {
  if (partAfter.test(after)) return 'partial';
  if (/^\s+TO\b/.test(after) && !toEveryone.test(after) || forSome.test(after)) return 'restricted';
  return 'full';
}

/** Every runway E) names as closed, each judged on its own statement: a taxiway or another runway mentioned
 * later in the notice never downgrades a full closure. */
export function runwayClosures(text: string): RunwayClosure[] {
  const T = text.toUpperCase().replace(/\b(?:HOLDING|TURNING|TURN)\s+BAY\s+RWY\b/g, 'BAY');
  const out: RunwayClosure[] = [];
  const add = (ref: string, state: RunwayClosure['state']) => { if (!out.some(x => x.ref === ref && x.state === state)) out.push({ ref, state }); };
  const list = new RegExp(String.raw`\bRWYS?\s+(${RWY_ID}(?:\s*(?:,|&|\bAND\b)\s*(?:RWY\s+)?${RWY_ID})*)\s+(?:CLSD|CLOSED)\b`, 'g');
  for (const m of T.matchAll(list)) {
    const before = T.slice(0, m.index);
    // "TWY B BTN TWY C AND RWY 15/33 CLSD": the runway is only a boundary.
    if (/\b(?:BTN|BETWEEN|FM|FROM)\s(?:(?!\b(?:CLSD|CLOSED)\b)[^.,;])*\b(?:AND|TO)\s+$/.test(before)) continue;
    const state = /\b(?:FIRST|LAST)\s+\d+\s*(?:FT|M)\s+(?:OF\s+)?$/.test(before) ? 'partial' : closureState(T.slice(m.index + m[0].length));
    for (const ref of m[1].match(new RegExp(RWY_ID, 'g')) ?? []) add(ref, state);
  }
  for (const m of T.matchAll(partBefore)) add(m[1], 'partial');
  return out;
}

/** Runways closed over their whole length. Shared by the diagram, the capacity check and the briefing. */
export const explicitClosedRunways = (text: string): string[] =>
  runwayClosures(text).filter(c => c.state === 'full').map(c => c.ref);

export function classify(qcode: string | null, text: string): { category: NotamCategory; subjects: string[] } {
  const subjects = extractSubjects(text);
  const subj = qcode?.slice(0, 2) ?? '';
  const cond = qcode?.slice(2, 4) ?? '';
  const T = text.toUpperCase();
  let category: NotamCategory = 'OTHER';
  if (/^RSC\b|\bRSC\s+\d{2}[LRC]?\s+\d\/\d\/\d/.test(T)) category = 'RSC';
  else if (RWY_SUBJECTS.has(subj) || (subj === 'XX' && /\bRWY\b/.test(T) && !/\bTWY\b/.test(T))) {
    // LC closes the *named facility*. Only MR identifies the runway itself.
    // In particular, CNOP §5.2.7 uses MULC for a holding bay.
    category = subj === 'MU' ? 'RWY' : runwayCategory(T, subj === 'MR' && cond === 'LC') ?? 'RWY';
  } else if (TWY_SUBJECTS.has(subj)) category = 'TWY';
  else if (APRON_SUBJECTS.has(subj)) category = 'APRON';
  else if (subj.startsWith('M')) category = 'AD';
  else if (subj.startsWith('L')) category = 'LIGHTING';
  else if (/^[INGC]/.test(subj)) category = 'NAV';
  else if (/^[ARW]/.test(subj)) category = 'AIRSPACE';
  else if (subj.startsWith('P')) category = 'PROC';
  else if (subj === 'OB' || subj === 'OL') category = 'OBST';
  else if (subj === 'OE') category = 'AIRSPACE';
  else if (subj.startsWith('F')) category = runwayCategory(T, false) ?? 'AD';
  else if (runwayCategory(T, false)) category = runwayCategory(T, false)!;
  else if (/\bTWY\b.*\bCLSD\b/.test(T)) category = 'TWY';
  else if (/\bCRANE|OBST/.test(T)) category = 'OBST';
  if (category === 'RWY_CLOSURE') {
    const named = explicitClosedRunways(T);
    return { category, subjects: named.length ? named.map(r => 'RWY ' + r) : subjects.filter(s => s.startsWith('RWY ')) };
  }
  if (subj === 'MU') {
    const bay = /\b(HOLDING|TURNING|TURN)\s+BAY(?:\s+(?:RWY\s+)?(\d{2}[LRC]?))?\b/.exec(T);
    if (bay) return { category, subjects: [bay[1] + ' BAY' + (bay[2] ? ' ' + bay[2] : '')] };
  }
  return { category, subjects };
}

/** An aerodrome closed by the text of its NOTAM: to everyone, or only to some traffic or with exceptions. */
export function aerodromeClosure(text: string): 'full' | 'partial' | null {
  let found: 'partial' | null = null;
  for (const s of text.toUpperCase().replace(/\s+/g, ' ').split(/\.(?!\d)|;|\bAMEND PUBLICATIONS:/)) {
    if (/^\s*(?:AD|AERODROME|AIRPORT|ARPT)\s+(?:NOT AVBL TO\b|AVBL (?:PPR|\d+\s*(?:MIN|HR) PN)\b)/.test(s)) found = 'partial';
    const m = /^\s*(?:(?!RWY|TWY|APN|APRON|HELIPAD|TERMINAL)[A-Z0-9'’()\/-]+ ){0,6}?(?:AD|AERODROME|AIRPORT|ARPT)\s+(?:IS\s+)?(?:PERMANENTLY\s+)?(?:CLSD|CLOSED)\b(.*)$/.exec(s);
    if (!m || /\b(?:WHEN|IF|NOT)\b/.test(s.slice(0, s.length - m[1].length))) continue;
    const after = m[1];
    // "FOR MAINT" describes the reason, while "TO NON-SKED ACFT" limits the scope.
    const reason = /^\s+FOR\s+(?:MAINT(?:ENANCE)?|SNOW REMOVAL|WIP|CONSTRUCTION|REPAIRS?|WORKS?)\b/.test(after);
    if (/\b(?:EXC|EXCEPT|EXCP|PPR|AVBL|WHEN|IF)\b/.test(after) ||
        (/^\s*(?:TO|FOR)\b/.test(after) && !toEveryone.test(after) && !reason)) found = 'partial';
    else return 'full';
  }
  return found;
}

export function airportRestriction(n: Notam) {
  return n.category === 'AD' ? aerodromeClosure(n.text) : null;
}

export function isBayClosure(n: Notam): boolean {
  return n.category === 'RWY' && n.qcode === 'MULC' && /^(?:HOLDING|TURNING|TURN) BAY\b/.test(n.subjects[0] ?? '')
    && !/\b(?:CLSD|CLOSED)\s+(?:TO|FOR)\b/i.test(n.text);
}

function runwayCategory(T: string, codedClosed: boolean): 'RWY_CLOSURE' | 'RWY_PARTIAL' | null {
  const closures = runwayClosures(T);
  if (closures.some(c => c.state === 'full')) return 'RWY_CLOSURE';
  if (closures.some(c => c.state === 'partial')) return 'RWY_PARTIAL';
  // QMRLC without a runway statement this reads: closed, unless every CLSD in the text is limited.
  if (closures.length || !codedClosed) return null;
  const said = [...T.matchAll(/\b(?:CLSD|CLOSED)\b/g)];
  return said.length && said.every(m => closureState(T.slice(m.index + m[0].length)) !== 'full') ? null : 'RWY_CLOSURE';
}

export function extractSubjects(text: string): string[] {
  const out = new Set<string>();
  let T = text.toUpperCase();
  const NAV = /\b(ILS|LOC|GP|GS|DME|PAPI|ALS|RVR)\s+RWY\s+(\d{2}[LRC]?)/g;
  for (const m of T.matchAll(NAV)) out.add(`${m[1]} ${m[2]}`);
  T = T.replace(NAV, ' ');
  for (const m of T.matchAll(/\bRWY\s+(\d{2}[LRC]?(?:\/\d{2}[LRC]?)?)/g)) out.add(`RWY ${m[1]}`);
  for (const m of T.matchAll(/\bTWY\s+([A-Z]{1,2}(?:\d{1,2}[A-Z]?)?\b(?:\s*(?:,|AND)\s*[A-Z]{1,2}(?:\d{1,2}[A-Z]?)?\b)*)/g)) {
    for (const t of m[1].split(/\s*(?:,|AND)\s*/)) if (t && !/^(BTN|AND|FM|TO|EXC|CLSD|NOT|ON|AT|S|N|E|W)$/.test(t)) out.add(`TWY ${t}`);
  }
  for (const m of T.matchAll(/\b(VOR|NDB|DME|ILS)\b(?!\s+RWY)/g)) out.add(m[1]);
  return [...out].slice(0, 6);
}

// ---------------------------------------------------------------- schedule (D) expansion

const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

/**
 * Expand an item D) schedule into concrete UTC intervals within [start, end].
 * Supported: "0500-1100", "DLY/DAILY 0500-1100", "DEC 01-04 08-09 0500-1100", "MON-FRI 0300-1100",
 * "MON WED 0300-1100", "DEC 01 2300-DEC 02 0500", "H24", "EXC SAT SUN", comma/newline separated lists,
 * windows crossing midnight. Anything else (SR/SS, unrecognised tokens) => parsed=false and the whole
 * B–C period is returned so the notice is never hidden.
 */
export function expandSchedule(schedule: string | null, startIso: string, endIso: string | null): { intervals: NotamInterval[]; parsed: boolean } {
  const whole: NotamInterval[] = [{ start: startIso, end: endIso }];
  if (!schedule) return { intervals: whole, parsed: true };
  const S = schedule.toUpperCase().replace(/\s+/g, ' ').trim();
  if (/^H24$/.test(S)) return { intervals: whole, parsed: true };
  const start = new Date(startIso);
  // Without an end we cannot enumerate a schedule — show whole period, flagged.
  if (!endIso) return { intervals: whole, parsed: false };
  const end = new Date(endIso);
  if (end.getTime() - start.getTime() > 400 * 86400_000) return { intervals: whole, parsed: false };

  const out: NotamInterval[] = [];
  const segments = S.split(/\s*[,;]\s*|\s+AND\s+(?=[A-Z]{3}\s|\d{4}-)/);
  let month = start.getUTCMonth();
  let year = start.getUTCFullYear();
  for (const seg of segments) {
    const toks = seg.split(' ').filter(Boolean);
    let days: number[] | null = null; // day-of-month list
    let weekdays: Set<number> | null = null;
    let exclude: Set<number> | null = null;
    let inExc = false;
    const windows: Array<[number, number]> = []; // minutes from 00Z
    let spanning: { from: Date; to: Date } | null = null;
    for (let k = 0; k < toks.length; k++) {
      const t = toks[k];
      if (t === 'DLY' || t === 'DAILY') continue;
      if (t === 'EXC') { inExc = true; continue; }
      const mi = monthIndex(t);
      if (mi >= 0) {
        // "DEC 01 2300-DEC 02 0500" (spanning) form
        const sp = /^(\d{2})$/.test(toks[k + 1] ?? '') && /^(\d{4})-([A-Z]{3})$/.exec(toks[k + 2] ?? '');
        if (sp && /^\d{2}$/.test(toks[k + 3] ?? '') && /^\d{4}$/.test(toks[k + 4] ?? '')) {
          const m2 = monthIndex(sp[2]);
          const y1 = mi < month - 6 ? year + 1 : year;
          const from = new Date(Date.UTC(y1, mi, Number(toks[k + 1]), Number(sp[1].slice(0, 2)), Number(sp[1].slice(2))));
          const y2 = m2 < mi ? y1 + 1 : y1;
          const to = new Date(Date.UTC(y2, m2, Number(toks[k + 3]), Number(toks[k + 4].slice(0, 2)), Number(toks[k + 4].slice(2))));
          spanning = { from, to };
          k += 4;
          continue;
        }
        if (mi < month && month - mi > 6) year += 1;
        month = mi;
        continue;
      }
      let mm = /^(\d{2})-(\d{2})$/.exec(t);
      if (mm && !/^\d{4}/.test(t)) {
        days = days ?? [];
        for (let d = Number(mm[1]); d <= Number(mm[2]); d++) days.push(d + month * 100 + (year - 2000) * 10000);
        continue;
      }
      if (/^\d{2}$/.test(t)) { days = days ?? []; days.push(Number(t) + month * 100 + (year - 2000) * 10000); continue; }
      mm = /^(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(t);
      if (mm) {
        const a = Number(mm[1]) * 60 + Number(mm[2]);
        let b = Number(mm[3]) * 60 + Number(mm[4]);
        if (b <= a) b += 1440; // crosses midnight
        windows.push([a, b]);
        continue;
      }
      const wd = /^(SUN|MON|TUE|WED|THU|FRI|SAT)(?:-(SUN|MON|TUE|WED|THU|FRI|SAT))?$/.exec(t);
      if (wd) {
        const set = new Set<number>();
        const a = DAYS.indexOf(wd[1]);
        const b = wd[2] ? DAYS.indexOf(wd[2]) : a;
        for (let d = a; ; d = (d + 1) % 7) { set.add(d); if (d === b) break; }
        if (inExc) exclude = new Set([...(exclude ?? []), ...set]);
        else weekdays = new Set([...(weekdays ?? []), ...set]);
        continue;
      }
      if (t === 'HJ' || t === 'HN' || t === 'SR' || t === 'SS' || /SR|SS/.test(t)) return { intervals: whole, parsed: false };
      // Unknown token: refuse to guess.
      return { intervals: whole, parsed: false };
    }
    if (spanning) { out.push({ start: spanning.from.toISOString(), end: spanning.to.toISOString() }); continue; }
    if (!windows.length) return { intervals: whole, parsed: false };
    // Enumerate days between start and end
    const dayCursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() - 1));
    while (dayCursor <= end) {
      const key = dayCursor.getUTCDate() + dayCursor.getUTCMonth() * 100 + (dayCursor.getUTCFullYear() - 2000) * 10000;
      const wd = dayCursor.getUTCDay();
      const okDay = (!days || days.includes(key)) && (!weekdays || weekdays.has(wd)) && (!exclude || !exclude.has(wd));
      if (okDay) {
        for (const [a, b] of windows) {
          const s = new Date(dayCursor.getTime() + a * 60000);
          const e = new Date(dayCursor.getTime() + b * 60000);
          const cs = s < start ? start : s;
          const ce = e > end ? end : e;
          if (ce > cs) out.push({ start: cs.toISOString(), end: ce.toISOString() });
        }
      }
      dayCursor.setUTCDate(dayCursor.getUTCDate() + 1);
    }
  }
  if (!out.length) return { intervals: whole, parsed: false };
  out.sort((a, b) => a.start.localeCompare(b.start));
  // merge overlaps
  const merged: NotamInterval[] = [];
  for (const iv of out) {
    const last = merged[merged.length - 1];
    if (last && last.end && Date.parse(iv.start) <= Date.parse(last.end)) {
      if (iv.end && Date.parse(iv.end) > Date.parse(last.end)) last.end = iv.end;
    } else merged.push({ ...iv });
  }
  return { intervals: merged, parsed: true };
}

// ---------------------------------------------------------------- collections

export interface NotamSetResult {
  active: Notam[];
  expired: string[];
  cancelled: string[];
  replaced: Array<{ old: string; by: string }>;
}

// How far a schedule is carried past an estimated end. Eight days always reach the next weekly window.
const CARRY_DAYS = 8;

/** The windows an item D) schedule keeps giving once the listed ones have run out. Dates that are over
 * ("DEC 18-20 0500-1100") leave their hours, taken as daily. Empty when no hours can be read. */
function carriedWindows(n: Notam, now: number): NotamInterval[] {
  if (!n.schedule || !n.scheduleParsed || !n.end || /^\s*H24\s*$/i.test(n.schedule)) return [];
  const midnight = Math.floor(Math.max(now, Date.parse(n.end)) / 86400_000) * 86400_000;
  const horizon = new Date(midnight + CARRY_DAYS * 86400_000).toISOString();
  const read = (schedule: string) => {
    const { intervals, parsed } = expandSchedule(schedule, n.start, horizon);
    return parsed ? intervals.filter(i => Date.parse(i.end!) > now).map(i => ({ ...i, estEnd: true })) : [];
  };
  const asWritten = read(n.schedule);
  // "DEC 18 2300-DEC 20 0500" is one period, not daily hours.
  if (asWritten.length || /\d{4}-[A-Z]{3}/i.test(n.schedule)) return asWritten;
  return read(n.schedule.replace(/\b(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\b|(?<![\d-])\d{2}(?:-\d{2})?(?![\d-])/gi, ' '));
}

/**
 * A notice whose C) is only an estimate stays in force until it is cancelled or replaced. Once its listed periods
 * are over it is carried on, marked `estEnd` (to verify): at its scheduled hours when D) gives any, otherwise
 * without an end from the estimated one. Also re-evaluates cached notices between source refreshes, including on a lost connection.
 * The original C) timestamp is preserved and a permanent closure is never inferred.
 */
export function atEstimatedEnd(n: Notam, now: number): Notam {
  if (!n.endEst || !n.end) return n;
  if (n.intervals.some(i => !i.estEnd && (i.end == null || Date.parse(i.end) > now))) return n;
  const carried = carriedWindows(n, now);
  if (carried.length) return { ...n, intervals: carried };
  if (n.intervals.some(i => i.estEnd && !i.end)) return n;
  const start = n.intervals.find(i => i.end === n.end)?.start ?? n.end;
  return { ...n, intervals: [{ start, end: null, estEnd: true }] };
}

/** Carried past its estimated end: shown, but to be verified. */
export const needsVerification = (n: Notam) => n.intervals.some(i => i.estEnd);

/**
 * Apply NOTAMC / NOTAMR semantics and drop notices whose validity has ended.
 * Notices without an end (PERM or missing C) are kept. Cancellation notices themselves are not shown.
 */
export function resolveNotamSet(list: Notam[], now: Date = new Date()): NotamSetResult {
  const byId = new Map<string, Notam>();
  for (const n of list) {
    const prev = byId.get(n.id);
    // same NOTAM retrieved for several airports: keep the AD-relation copy
    if (!prev || (prev.relation !== 'AD' && n.relation === 'AD')) byId.set(n.id, n);
  }
  const cancelled: string[] = [];
  const replaced: Array<{ old: string; by: string }> = [];
  for (const n of byId.values()) {
    if (n.kind === 'C' && n.ref) { if (byId.delete(n.ref)) cancelled.push(n.ref); else cancelled.push(n.ref); }
    if (n.kind === 'R' && n.ref) { if (byId.has(n.ref)) byId.delete(n.ref); replaced.push({ old: n.ref, by: n.id }); }
  }
  const expired: string[] = [];
  const active: Notam[] = [];
  for (const n of byId.values()) {
    if (n.kind === 'C') continue;
    if (n.end && Date.parse(n.end) <= now.getTime()) {
      // The source still lists this notice after its estimate. Keep C) for
      // traceability, but never turn a missed estimate into a reopening.
      if (n.endEst) active.push(atEstimatedEnd(n, now.getTime()));
      else expired.push(n.id);
      continue;
    }
    // drop past intervals but keep the notice if any interval remains
    const iv = n.intervals.filter(i => i.end == null || Date.parse(i.end) > now.getTime());
    if (iv.length) { active.push({ ...n, intervals: iv }); continue; }
    // The last listed window is over but the estimated end is not reached: keep the notice listed.
    if (n.endEst) active.push(atEstimatedEnd(n, now.getTime()));
    else expired.push(n.id);
  }
  return { active, expired, cancelled, replaced };
}

/** Runway surface condition reports embedded in RSC NOTAMs: one per "RSC <runway> [codes] <thirds>. [remarks.]
 *  [VALID ….]" block (the runway may be reported as a whole, "RSC 03/21 60 PCT 1/4IN DRY SNOW."). */
export function extractRsc(n: Notam): RscReport[] {
  if (n.category !== 'RSC') return [];
  const out: RscReport[] = [];
  const blocks = n.text.replace(/\s+/g, ' ').split(/(?=\bRSC\s+\d{2}[LRC]?(?:\/\d{2}[LRC]?)?\s)/);
  for (const b of blocks) {
    const m = /^RSC\s+(\d{2}[LRC]?(?:\/\d{2}[LRC]?)?)\s+(?:(\d\/\d\/\d)\s+)?(.*)$/.exec(b.trim());
    if (!m) continue;
    let body = m[3].replace(/\)\s*$/, '').trim();
    const valid = /\bVALID\s+([^.]*)\.?/.exec(body);
    if (valid) body = (body.slice(0, valid.index) + body.slice(valid.index + valid[0].length)).trim();
    const dot = body.search(/\.(\s|$)/);
    const desc = (dot < 0 ? body : body.slice(0, dot)).trim();
    const remarks = dot < 0 ? '' : body.slice(dot + 1).trim().replace(/\.$/, '');
    if (!desc) continue;
    out.push({ rwy: m[1], codes: m[2] ?? '', desc, ...(remarks ? { remarks } : {}), validText: valid?.[1]?.trim(), sourceId: n.id });
  }
  return out;
}

/** A stable signature to detect material changes of a notice between refreshes. */
export const notamSignature = (n: Notam) => [n.start, n.end ?? 'PERM', n.endEst ? 'EST' : '', n.schedule ?? '', n.text.replace(/\s+/g, ' ')].join('|');

export const isActiveAt = (n: Notam, t: number) => n.intervals.some(i => Date.parse(i.start) <= t && (i.end == null || Date.parse(i.end) > t));
