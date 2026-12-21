// ATIS / D-ATIS text parser and arrival-bulletin selection.
// Rules:
//  * "LDG AND DEP RWY 23 AND 24R" -> both runways serve arrivals AND departures (never split arbitrarily).
//  * Departure runways are reported only when the bulletin being used states them.
//  * CAT II/III is flagged only when explicitly reported as in progress/in use — never inferred from weather.
import { resolveDayTime } from './time';
import type { AtisBulletin } from './types';

const PHONETIC: Record<string, string> = {
  ALFA: 'A', ALPHA: 'A', BRAVO: 'B', CHARLIE: 'C', DELTA: 'D', ECHO: 'E', FOXTROT: 'F', GOLF: 'G', HOTEL: 'H', INDIA: 'I',
  JULIET: 'J', JULIETT: 'J', KILO: 'K', LIMA: 'L', MIKE: 'M', NOVEMBER: 'N', OSCAR: 'O', PAPA: 'P', QUEBEC: 'Q', ROMEO: 'R',
  SIERRA: 'S', TANGO: 'T', UNIFORM: 'U', VICTOR: 'V', WHISKEY: 'W', WHISKY: 'W', XRAY: 'X', 'X-RAY': 'X', YANKEE: 'Y', ZULU: 'Z',
};

const RWY = '(?:0[1-9]|[12]\\d|3[0-6])[LRC]?';
const RWYWORD = '(?:RWYS?|RUNWAYS?)';
const SEP = '\\s*(?:,|&|\\/|\\bAND\\b|\\bOR\\b)\\s*';
// runway qualifiers seen in real NAV CANADA D-ATIS: "26R PRI AND 26L SRY", "RWY IFR 24R AND 24L AND VFR 24L"
const QUAL = '(?:PRI|PRIMARY|SRY|SECONDARY|IFR|VFR|ONLY)';
const ITEM = `(?:${QUAL}\\s+)?${RWY}(?:\\s+${QUAL}\\b)?`;
// list: "23 AND 24R", "05, 06L", "RWY 05 AND RWY 06L", "26R PRI AND 26L SRY", "IFR 24R AND 24L AND VFR 24L"
const LIST = `(${ITEM}(?:${SEP}(?:${RWYWORD}\\s+)?${ITEM})*)`;
const ARRW = '(?:LDG|LNDG|LANDING|LAND|ARR|ARRS|ARRIVALS?|ARRIVING|INBOUND)';
const DEPW = '(?:DEP|DEPS|DEPARTURES?|DEPARTING|TKOF|TAKE-?OFFS?|OUTBOUND)';

const listToRunways = (s: string) => {
  const out: string[] = [];
  for (const m of s.matchAll(new RegExp(`\\b${RWY}\\b`, 'g'))) if (!out.includes(m[0])) out.push(m[0]);
  return out;
};
const pushAll = (target: string[], items: string[]) => { for (const x of items) if (!target.includes(x)) target.push(x); };

/**
 * Collect runway qualifiers. IFR/VFR apply to the runways that follow them ("IFR 24R AND 24L AND VFR 24L"
 * -> IFR: 24R, 24L; VFR: 24L); PRI/SRY/ONLY apply to the runway just before them ("26R PRI AND 26L SRY").
 */
const QUAL_ORDER = ['IFR', 'VFR', 'PRI', 'SRY', 'ONLY'];
function collectQualifiers(list: string, into: Record<string, string[]>) {
  const toks = list.split(/[\s,&/]+/).filter(Boolean);
  let group: string | null = null;
  let last: string | null = null;
  const add = (r: string, q: string) => {
    const set = new Set([...(into[r] ?? []), q]);
    into[r] = QUAL_ORDER.filter(x => set.has(x));
  };
  for (const tk of toks) {
    const q = tk === 'PRIMARY' ? 'PRI' : tk === 'SECONDARY' ? 'SRY' : tk;
    if (q === 'IFR' || q === 'VFR') { group = q; continue; }
    if ((q === 'PRI' || q === 'SRY' || q === 'ONLY') && last) { add(last, q); continue; }
    if (new RegExp(`^${RWY}$`).test(tk)) { last = tk; if (group) add(tk, group); }
  }
}

export function parseAtis(rawIn: string, opts: { station?: string; source: string; retrievedAt?: string; ref?: Date }): AtisBulletin {
  const ref = opts.ref ?? new Date();
  const raw = rawIn.replace(/\r/g, '').trim();
  const T = raw.toUpperCase().replace(/\s+/g, ' ');
  const warnings: string[] = [];

  // The bulletin's own airport: first token of the header ("CYVR ARR ATIS K"), else "INFORM CYEG ATC".
  const headerStation = /^\s*([CK][A-Z]{3})\b/.exec(T)?.[1] ?? /\bINFORM\s+([CK][A-Z]{3})\s+(?:ATC|TWR|ARR|APP)\b/.exec(T)?.[1] ?? null;
  const station = opts.station ?? headerStation ?? '????';
  const stationMismatch = Boolean(opts.station && headerStation && headerStation !== opts.station);
  if (stationMismatch) warnings.push(`bulletin header is ${headerStation}, requested ${opts.station} — rejected`);

  // kind
  let kind: AtisBulletin['kind'] = 'COMBINED';
  if (/\bARR(?:IVAL)?S?\s+(?:D-?ATIS|ATIS|INFO|INFORMATION)\b/.test(T)) kind = 'ARR';
  else if (/\bDEP(?:ARTURE)?S?\s+(?:D-?ATIS|ATIS|INFO|INFORMATION)\b/.test(T)) kind = 'DEP';

  // letter
  let letter: string | null = null;
  const lm = /\b(?:D-?ATIS|ATIS|INFO|INFORMATION)\s+(?:CODE\s+)?([A-Z])\b(?![-'])/.exec(T);
  const pm = /\b(?:INFORMATION|INFO|ATIS)\s+(ALFA|ALPHA|BRAVO|CHARLIE|DELTA|ECHO|FOXTROT|GOLF|HOTEL|INDIA|JULIETT?|KILO|LIMA|MIKE|NOVEMBER|OSCAR|PAPA|QUEBEC|ROMEO|SIERRA|TANGO|UNIFORM|VICTOR|WHISK(?:E)?Y|X-?RAY|YANKEE|ZULU)\b/.exec(T);
  if (pm) letter = PHONETIC[pm[1]];
  else if (lm) letter = lm[1];
  if (!letter) warnings.push('ATIS letter not found');

  // broadcast time: prefer "HHMMZ" closest after the letter, or METAR-style DDHHMMZ, or "WEATHER AT 0100 ZULU"
  let broadcastTime: string | null = null;
  const tm = /\b(\d{2})(\d{2})(\d{2})Z\b/.exec(T);
  const hm = /\b([01]\d|2[0-3])([0-5]\d)\s*(?:Z|ZULU|UTC)\b/.exec(T);
  if (hm) {
    // HHMM without a date: choose the most recent occurrence not more than 10 min in the future
    const h = Number(hm[1]), mi = Number(hm[2]);
    const d = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate(), h, mi));
    if (d.getTime() - ref.getTime() > 10 * 60000) d.setUTCDate(d.getUTCDate() - 1);
    broadcastTime = d.toISOString();
  } else if (tm) {
    broadcastTime = resolveDayTime(Number(tm[1]), Number(tm[2]), Number(tm[3]), ref).toISOString();
  } else warnings.push('broadcast time not found');

  const arrRunways: string[] = [], depRunways: string[] = [], bothRunways: string[] = [], approaches: string[] = [];
  const qualifiers: Record<string, string[]> = {};
  const runwaysOf = (list: string) => { collectQualifiers(list, qualifiers); return listToRunways(list); };
  const rsc: string[] = [], notes: string[] = [];
  // D-ATIS text is line-wrapped at ~24–32 characters: join lines, then split on sentence punctuation.
  const sentences = T.split(/\.(?!\d)|;/).map(x => x.trim()).filter(Boolean);
  for (let s of sentences) {
    // both (either order)
    const bothRe = new RegExp(`\\b(?:${ARRW}\\s*(?:AND|&|\\/)\\s*${DEPW}|${DEPW}\\s*(?:AND|&|\\/)\\s*${ARRW})\\s+(?:ON\\s+)?${RWYWORD}\\s+${LIST}`, 'g');
    for (const m of s.matchAll(bothRe)) pushAll(bothRunways, runwaysOf(m[1]));
    s = s.replace(bothRe, ' ');
    // "RWY 24R FOR ARR AND DEP"
    const postBoth = new RegExp(`\\b${RWYWORD}\\s+${LIST}\\s+(?:FOR|IN USE FOR)\\s+(?:${ARRW}\\s*(?:AND|&|\\/)\\s*${DEPW}|${DEPW}\\s*(?:AND|&|\\/)\\s*${ARRW})\\b`, 'g');
    for (const m of s.matchAll(postBoth)) pushAll(bothRunways, runwaysOf(m[1]));
    s = s.replace(postBoth, ' ');
    const arrRe = new RegExp(`\\b${ARRW}\\s+(?:ON\\s+|EXPECT(?:ED)?\\s+|IN USE\\s+)?${RWYWORD}\\s+${LIST}`, 'g');
    const depRe = new RegExp(`\\b${DEPW}\\s+(?:ON\\s+|IN USE\\s+)?${RWYWORD}\\s+${LIST}`, 'g');
    const postArr = new RegExp(`\\b${RWYWORD}\\s+${LIST}\\s+(?:FOR\\s+|IN USE FOR\\s+)?${ARRW}\\b`, 'g');
    const postDep = new RegExp(`\\b${RWYWORD}\\s+${LIST}\\s+(?:FOR\\s+|IN USE FOR\\s+)?${DEPW}\\b`, 'g');
    // Consume each matched statement so a following statement is not re-read with the wrong role
    // (e.g. "LDG RWY 06R AND 05 DEP RWY 05": the arrival list must not be read as "RWY 06R AND 05 DEP").
    for (const m of s.matchAll(arrRe)) pushAll(arrRunways, runwaysOf(m[1]));
    s = s.replace(arrRe, ' | ');
    for (const m of s.matchAll(depRe)) pushAll(depRunways, runwaysOf(m[1]));
    s = s.replace(depRe, ' | ');
    for (const m of s.matchAll(postArr)) pushAll(arrRunways, runwaysOf(m[1]));
    s = s.replace(postArr, ' | ');
    for (const m of s.matchAll(postDep)) pushAll(depRunways, runwaysOf(m[1]));
    // approaches
    if (/\b(APCH|APCHS|APPROACH|APPROACHES)\b/.test(s) && new RegExp(RWYWORD).test(s)) {
      approaches.push(s.replace(/\s+/g, ' '));
    }
    // generic "RWY 24R IN USE" / "RUNWAY IN USE 24R" / "ACTIVE RWY 24R"
    const gen = [
      new RegExp(`\\b${RWYWORD}\\s+${LIST}\\s+IN\\s+USE\\b(?!\\s+FOR)`, 'g'),
      new RegExp(`\\b${RWYWORD}\\s+IN\\s+USE\\s+${LIST}`, 'g'),
      new RegExp(`\\bACTIVE\\s+${RWYWORD}\\s+${LIST}`, 'g'),
    ];
    for (const re of gen) for (const m of s.matchAll(re)) {
      const r = runwaysOf(m[1]);
      if (kind === 'ARR') pushAll(arrRunways, r);
      else if (kind === 'DEP') pushAll(depRunways, r);
      else pushAll(bothRunways, r);
    }
    if (/\bRSC\b|\bRWYCC\b|\bCRFI\b|\bRWY COND/.test(s)) rsc.push(s);
    if (/\bSIMUL|\bLAHSO|\bBIRD|\bLVOP|\bLOW VIS|\bWIND SHEAR|\bWS\b|\bCLSD\b|\bU\/S\b/.test(s) && notes.length < 6) notes.push(s);
  }

  // Approach runways only used when no explicit landing statement exists (flagged as inferred).
  let arrInferred = false;
  if (!arrRunways.length && !bothRunways.length && approaches.length && kind !== 'DEP') {
    for (const a of approaches) pushAll(arrRunways, listToRunways(a.replace(new RegExp(`^.*?\\b${RWYWORD}\\b`), '')));
    arrInferred = arrRunways.length > 0;
  }

  // CAT II/III — explicit statements only
  const catRe = /\bCAT(?:EGORY)?\s*(II\/III|2\/3|IIIA|IIIB|III|II|3A|3B|3|2)\b[^.]*/;
  const cm = catRe.exec(T);
  let cat23 = { reported: false, text: null as string | null, negative: false };
  if (cm) {
    const frag = cm[0].slice(0, 120);
    const negative = /\bNOT\s+(AVBL|AVAILABLE|AUTH|AUTHORIZED|IN EFFECT)|\bU\/S\b|\bUNSERVICEABLE|\bUNAVBL/.test(frag);
    const positive = /\b(IN PROGRESS|IN EFFECT|IN USE|OPS|OPERATIONS|APCH|APPROACHES?|AVBL|ACTIVE)\b/.test(frag);
    cat23 = { reported: positive && !negative, text: frag.trim(), negative };
  }

  // "EXPECT ILS CAT II RWY 06L": the approach given to arrivals is itself a CAT II/III approach
  if (cm && !cat23.reported && !cat23.negative) {
    const s = sentences.find(x => catRe.test(x)) ?? '';
    if (new RegExp(`\\b(?:ILS|APCHS?|APPROACH(?:ES)?|EXPECT)\\b.*\\bCAT(?:EGORY)?\\s*(?:II|III|2|3)[AB]?(?:\\/III|\\/3)?\\b.*\\b${RWYWORD}\\s+${RWY}`).test(s) &&
        !/\b(?:NOT|NO|U\/S|UNAVBL|UNAVAILABLE|UNSERVICEABLE|OUT OF SERVICE|OTS|CNL|CANCELLED|TERMINATED|SUSPENDED|HOLD(?:ING)?|MARKINGS?|LGT|LIGHTS?)\b/.test(s)) cat23 = { reported: true, text: s.slice(0, 120), negative: false };
  }
  const lvp = sentences.some(x => /\b(?:LVPS?|LVOPS?|LVO|LOW VIS(?:IBILITY)? (?:PROC(?:EDURE)?S?|OPS|OPERATIONS?))\b.*\b(?:IN EFFECT|IN PROGRESS|IN USE|IN FORCE|ACTIVE)\b/.test(x) &&
    !/\b(?:NOT|NO|NO LONGER|TERMINATED|CANCELLED|CNL|SUSPENDED|MAY|IF|WHEN)\b/.test(x));

  if (!arrRunways.length && !bothRunways.length && kind !== 'DEP') warnings.push('no arrival runway statement found');
  return {
    station, source: opts.source, kind, letter, broadcastTime,
    retrievedAt: opts.retrievedAt ?? new Date().toISOString(),
    raw, headerStation, stationMismatch, qualifiers, arrRunways, depRunways, bothRunways, approaches, arrInferred, cat23, ...(lvp ? { lvp } : {}), rsc, notes, warnings,
  };
}

/** Runways used by arrivals (explicit arrival + combined statements). */
export const arrivalRunways = (b: AtisBulletin) => [...new Set([...b.bothRunways, ...b.arrRunways])];
/** Departure runways — only those stated in this bulletin. */
export const departureRunways = (b: AtisBulletin) => [...new Set([...b.bothRunways, ...b.depRunways])];

export interface Selection {
  selected: AtisBulletin | null;
  reason: string;
  considered: Array<{ source: string; kind: string; letter: string | null; broadcastTime: string | null; usable: boolean; why?: string }>;
}

/**
 * Pick the newest valid ARRIVAL bulletin by its own broadcast time (not retrieval time).
 * Compare current AeroView and ARINC arrivals by issue time, including combined reports with explicit arrivals.
 */
export function selectArrivalBulletin(list: AtisBulletin[], opts: { now?: Date; staleMin: number; sourceOrder?: string[] }): Selection {
  const now = (opts.now ?? new Date()).getTime();
  const order = ['aeroview','arinc',...(opts.sourceOrder ?? [])];
  const automatic = (b:AtisBulletin) => b.source === 'aeroview' || b.source === 'arinc';
  const considered: Selection['considered'] = [];
  const usable: AtisBulletin[] = [];
  for (const b of list) {
    let why: string | undefined;
    if (b.stationMismatch) why = `bulletin is for ${b.headerStation}, not ${b.station}`;
    else if (b.kind === 'DEP') why = 'departure bulletin';
    else if (!b.broadcastTime || !Number.isFinite(Date.parse(b.broadcastTime))) why = 'no broadcast time';
    else if (Date.parse(b.broadcastTime) - now > (automatic(b) ? 0 : 15 * 60000)) why = 'broadcast time in the future';
    else if (!b.letter) why = 'no ATIS letter';
    else if (automatic(b) && !arrivalRunways(b).length) why = 'no arrival runways';
    considered.push({ source: b.source, kind: b.kind, letter: b.letter, broadcastTime: b.broadcastTime, usable: !why, ...(why ? { why } : {}) });
    if (!why) usable.push(b);
  }
  const fresh = (b: AtisBulletin) => now - Date.parse(b.broadcastTime!) <= opts.staleMin * 60000;
  const newest = (xs: AtisBulletin[]) =>
    xs.slice().sort((a, b) => {
      const d = Date.parse(b.broadcastTime!) - Date.parse(a.broadcastTime!);
      if (d !== 0) return d;
      const rank = (s:string) => order.includes(s) ? order.indexOf(s) : order.length;
      return rank(a.source) - rank(b.source);
    })[0] ?? null;
  // Compare the two providers before applying the legacy separate/combined preference to
  // optional feeds. Never construct a configuration from parts of different bulletins.
  const pair = usable.filter(automatic);
  const best = newest(pair);
  const candidates = usable.filter(b => !automatic(b) || b === best);
  const arr = candidates.filter(b => b.kind === 'ARR');
  const comb = candidates.filter(b => b.kind === 'COMBINED');
  const arrFresh = arr.filter(fresh), combFresh = comb.filter(fresh);
  if (arrFresh.length) return { selected: newest(arrFresh), reason: 'newest current arrival bulletin', considered };
  if (combFresh.length) return { selected: newest(combFresh), reason: 'newest current combined bulletin', considered };
  if (arr.length) return { selected: newest(arr), reason: 'stale arrival bulletin (no current bulletin)', considered };
  if (comb.length) return { selected: newest(comb), reason: 'stale combined bulletin (no current bulletin)', considered };
  return { selected: null, reason: list.length ? 'no usable arrival bulletin' : 'no bulletin from enabled sources', considered };
}

/** Signature of a runway configuration for change detection. */
export const configSignature = (b: AtisBulletin | null) =>
  b ? `A:${arrivalRunways(b).slice().sort().join(',')}|D:${departureRunways(b).slice().sort().join(',')}` : '';
