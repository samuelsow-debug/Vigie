// ILS and CAT II/III (1.44): which runways have an ILS, a CAT II or a CAT II/III approach — from the Canada Air Pilot
// charts read by the NOC (sealed procedure data) or entered by the user — and what the NOTAMs take away on a given
// day: the ILS (or its localizer) or glide path out of service, CAT II/III not authorized, and the approach
// lighting, touchdown-zone or centre-line lights and RVR that low-visibility operations depend on.
// Availability is read from the NOTAM text and Q-code only; the NOTAM itself is always one tap away.
import type { AirportProcedures } from './procedures';
import type { Notam } from './types';

export type IlsLevel = 'ils' | 'cat2' | 'cat23';
export const LEVEL_RANK: Record<IlsLevel, number> = { ils: 1, cat2: 2, cat23: 3 };
export const LEVEL_LABEL: Record<IlsLevel, string> = { ils: 'ILS', cat2: 'CAT II', cat23: 'CAT II/III' };

/** Two-digit runway designator: "6L" → "06L". */
export const normEnd = (r: string) => r.toUpperCase().replace(/^(\d)(?=[LRC]?$)/, '0$1');

/** Highest level among approach chart titles: "ILS RWY 06L", "ILS CAT II RWY 06L", "ILS CAT II or III RWY 05". */
export function levelFromProcs(names: string[]): IlsLevel | null {
  let best: IlsLevel | null = null;
  for (const n of names.map(s => s.toUpperCase())) {
    if (!/\bILS\b/.test(n)) continue;
    const l: IlsLevel = /\bCAT\s*(?:III|3)\b|\bCAT\s*II\s*(?:OR|AND|\/)\s*III\b/.test(n) ? 'cat23' : /\bCAT\s*(?:II|2)\b/.test(n) ? 'cat2' : 'ils';
    if (!best || LEVEL_RANK[l] > LEVEL_RANK[best]) best = l;
  }
  return best;
}

/**
 * What a NOTAM takes away:
 *  ils      the ILS or its localizer: no ILS approach (so no CAT II/III either)
 *  gp       the glide path: localizer-only approach, no ILS minima, no CAT II/III
 *  cat23    CAT II and III (or CAT II) not available / not authorized
 *  cat3     CAT III only (CAT II still possible)
 *  aid      ILS DME or a marker: approaches that need it are affected
 *  support  approach / touchdown-zone / centre-line lights or RVR: may restrict CAT II/III (see the NOTAM)
 */
export type IlsEffect = 'ils' | 'gp' | 'cat23' | 'cat3' | 'aid' | 'support';
export const EFFECT_RANK: Record<IlsEffect, number> = { ils: 6, gp: 5, cat23: 4, cat3: 3, support: 2, aid: 1 };
export interface IlsImpact {
  notam: Notam;
  effect: IlsEffect;
  /** runway ends named (empty: the NOTAM names none, e.g. an ILS DME by its identifier) */
  rwys: string[];
  /** the item, as short as the NOTAM allows: "ILS", "GP", "CAT II/III", "ALS", "RVR", "DME IMK" */
  item: string;
  /** the condition as written: "U/S", "NOT AUTH", "UNREL", "OUT OF SEQUENCE" */
  cond: string;
}

const COND = /\b(U\/S|UNSERVICEABLE|OUT OF SERVICE|NOT\s+(?:AVBL|AVAILABLE|AUTH|AUTHORIZED|AUTHORISED|USABLE|MONITORED|IN SERVICE)|UNREL(?:IABLE)?|ON TEST|SUSPENDED|WITHDRAWN|DOWNGRADED(?:\s+TO\s+CAT\s*I\b)?|OUT OF SEQUENCE|INOP(?:ERATIVE)?|FLASHING OUT OF SEQUENCE)\b/;
/** chart amendments and new minima are not outages */
const AMEND = /\bTO READ\b|\bAMEND(?:ED)?\s+(?:PUB|PUBLICATION|CAP|CANADA AIR PILOT)|\bINSTEAD OF\b/;
const ILS_WORD = /\bILS\b/, LOC_WORD = /\b(?:LOC|LLZ|LOCALIZER|LOCALISER)\b/, GP_WORD = /\b(?:GP|GS|GLIDE ?PATH|GLIDE ?SLOPE)\b/;
const SUPPORT: Array<[RegExp, string]> = [
  [/\bRVR\b|\bTRANSMISSOMETER\b/, 'RVR'],
  [/\bTDZ(?:L| LGT| LIGHTS?)?\b|\bTOUCHDOWN ZONE\b/, 'TDZ LGT'],
  [/\bRCLL\b|\bCL LGT\b|\bCENT(?:RE|ER) ?LINE (?:LGT|LIGHTS?)\b/, 'RCLL'],
  [/\b(?:ALS|ALSF-?[12]|MALSR?|SSALR|ODALS|HIALS|LIALS)\b|\bAPCH LGT\b|\bAPPROACH LIGHT/, 'ALS'],
];

/** Runway ends named in the text, kept to the airport's own ends when they are known. */
export function endsIn(T: string, ends: string[]): string[] {
  const known = new Set(ends.map(normEnd));
  const out: string[] = [];
  for (const m of T.matchAll(/(?<![\d.\w])(\d{1,2}[LRC]?)(?:\/(\d{1,2}[LRC]?))?(?![\d.\w])/g)) {
    for (const r of [m[1], m[2]].filter(Boolean).map(x => normEnd(x!))) {
      const n = Number(r.slice(0, 2));
      if (n < 1 || n > 36) continue;
      if (known.size ? !known.has(r) : !/\bRWY\b/.test(T)) continue;
      if (!out.includes(r)) out.push(r);
    }
  }
  return out;
}

/** The ILS / CAT II-III / low-visibility support item a NOTAM puts out of service, or null. */
export function ilsImpact(n: Notam, ends: string[]): IlsImpact | null {
  const T = n.text.toUpperCase().replace(/\s+/g, ' ');
  if (AMEND.test(T)) return null;
  const q = (n.qcode ?? '').slice(0, 2), qc = (n.qcode ?? '').slice(2, 4);
  const c = T.match(COND)?.[1] ?? (qc === 'AS' ? 'U/S' : qc === 'AU' ? 'NOT AVBL' : qc === 'CT' ? 'ON TEST' : null);
  if (!c) return null;
  const rwys = endsIn(T, ends);
  const mk = (effect: IlsEffect, item: string): IlsImpact => ({ notam: n, effect, rwys, item, cond: c });
  const has = (re: RegExp) => re.test(T);
  // "ILS RWY 05 AND RWY 23 U/S": the whole ILS, even when a DME or marker is named elsewhere in the text
  const ilsOut = has(/\b(?:ILS|LOC|LLZ)\s+(?:RWY\s+)?\d{1,2}[LRC]?(?:\s*(?:,|AND)\s*(?:RWY\s+)?\d{1,2}[LRC]?)*\s+(?:U\/S|UNSERV|NOT\b|UNREL|ON TEST|OUT OF SERVICE|SUSPENDED|WITHDRAWN)/);
  const dmeId = T.match(/\bDME\s+([A-Z]{3,4})\b/)?.[1];
  if (q === 'IT' || has(/\bCAT\s*(?:II|2)\b/)) return mk('cat23', has(/\bCAT\s*(?:II|2)\b[^.]*\b(?:III|3)\b/) ? 'CAT II/III' : 'CAT II');
  if (q === 'IU' || has(/\bCAT\s*(?:III|3)\b/)) return mk('cat3', 'CAT III');
  // a DME or marker counts only when it is the ILS's own (Q-code ID…, or named with the ILS); a VOR/DME is not
  const ilsCtx = ILS_WORD.test(T) || LOC_WORD.test(T);
  if (!ilsOut && (q === 'ID' || (ilsCtx && has(/\bDME\b/) && !has(/\bILS\s*\/\s*DME\b/)))) return mk('aid', `DME${dmeId ? ' ' + dmeId : ''}`);
  if (!ilsOut && (['IM', 'IO', 'II', 'IX', 'IY'].includes(q) || (ilsCtx && has(/\b(?:OM|MM|IM|OUTER MARKER|MIDDLE MARKER|INNER MARKER)\b/)))) return mk('aid', 'MKR');
  if (q === 'IG' || GP_WORD.test(T)) return LOC_WORD.test(T) ? mk('ils', 'ILS') : mk('gp', 'GP');
  if (['IC', 'IL', 'IS', 'IN'].includes(q) || ILS_WORD.test(T) || LOC_WORD.test(T)) return mk('ils', LOC_WORD.test(T) && !ILS_WORD.test(T) ? 'LOC' : 'ILS');
  for (const [re, item] of SUPPORT) if (re.test(T)) return mk('support', item);
  if (['LA', 'LZ', 'LC', 'LF'].includes(q) || q === 'FT') return mk('support', q === 'LZ' ? 'TDZ LGT' : q === 'LC' ? 'RCLL' : q === 'FT' ? 'RVR' : 'ALS');
  return null;
}

/** All ILS impacts among an airport's NOTAMs (aerodrome notices only). */
export function ilsImpacts(notams: Notam[], ends: string[]): IlsImpact[] {
  const out: IlsImpact[] = [];
  for (const n of notams) {
    if (n.relation !== 'AD' || n.kind === 'C') continue;
    const x = ilsImpact(n, ends);
    if (x) out.push(x);
  }
  return out;
}

export interface Window { start: number; end: number; fromBefore: boolean; toAfter: boolean }
/** The parts of a NOTAM's active periods inside [from, to). */
export function windowsIn(n: Notam, from: number, to: number): Window[] {
  const out: Window[] = [];
  for (const i of n.intervals) {
    const s = Date.parse(i.start), e = i.end == null ? null : Date.parse(i.end);
    if (s >= to || (e != null && e <= from)) continue;
    out.push({ start: Math.max(s, from), end: Math.min(e ?? to, to), fromBefore: s < from, toAfter: e == null || e > to });
  }
  return out;
}

/** Does this impact take away the runway's ILS approach, or only its CAT II/III, or neither (support / aid)? */
export function blocks(effect: IlsEffect): 'ils' | 'cat23' | 'cat3' | 'maybe' {
  return effect === 'ils' || effect === 'gp' ? 'ils' : effect === 'cat23' ? 'cat23' : effect === 'cat3' ? 'cat3' : 'maybe';
}

// ---------------------------------------------------------------- equipment from the approach charts

export interface CapIls { source: string; validTo: number | null; rwys: Record<string, { level: IlsLevel; procs: string[] }> }
const MON: Record<string, number> = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
/** "… effective 0901Z 29 OCT 2026 to 0901Z 24 DEC 2026 …" → end of the chart cycle. */
export function capValidTo(source: string): number | null {
  const m = source.toUpperCase().match(/\bTO\s+(\d{2})(\d{2})Z\s+(\d{1,2})\s+([A-Z]{3})\s+(\d{4})/);
  return m && MON[m[4]] != null ? Date.UTC(Number(m[5]), MON[m[4]], Number(m[3]), Number(m[1]), Number(m[2])) : null;
}

export function capIlsOf(airports: Record<string, AirportProcedures>): Record<string, CapIls> {
  const out: Record<string, CapIls> = {};
  for (const [icao, p] of Object.entries(airports)) {
    const rwys: CapIls['rwys'] = {};
    for (const iap of p.iaps ?? []) {
      const procs = iap.procs.map(x => x.name);
      const level = levelFromProcs(procs);
      if (level) rwys[normEnd(iap.rwy)] = { level, procs: procs.filter(x => /\bILS\b/i.test(x)) };
    }
    if (Object.keys(rwys).length) out[icao] = { source: p.source, validTo: capValidTo(p.source), rwys };
  }
  return out;
}

