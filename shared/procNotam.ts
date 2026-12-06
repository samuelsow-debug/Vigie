// SID and STAR NOTAMs (1.45): which aerodrome NOTAMs are about departure (SID) or arrival (STAR) procedures, the
// procedures they name ("FRASER NINE DEP", "STAR ALOET FOUR ARR") and whether they restrict them (not authorized,
// not available, suspended) or amend them (route description, altitudes, notes). Read from the Q-code (PD = SID,
// PA = STAR) and the text; an approach (PI) notice counts only when it names a SID or a STAR.
import type { Notam } from './types';

export type ProcKind = 'sid' | 'star';
export interface ProcName { kind: ProcKind; name: string }
export interface ProcNotam {
  notam: Notam;
  kinds: ProcKind[];
  /** procedures named, e.g. { kind: 'star', name: 'ALOET FOUR' } (empty when the text names none) */
  names: ProcName[];
  effect: 'restricted' | 'amended' | 'other';
}

const NUM = ['ZERO', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE'];
const NUM_RE = NUM.join('|');
/** "ALOET4" → "ALOET FOUR"; names are compared in words, as the charts and NOTAMs write them. */
export const procNameKey = (s: string) => s.toUpperCase().replace(/\s+/g, ' ').trim().replace(/^([A-Z]{3,})\s?(\d)$/, (_, a: string, d: string) => `${a} ${NUM[Number(d)]}`);

const RESTRICT = /\b(?:NOT\s+(?:AUTH|AUTHORIZED|AUTHORISED|AVBL|AVAILABLE|IN USE)|SUSPENDED|WITHDRAWN|CANCELLED|U\/S|CLSD)\b/;
const AMEND = /\b(?:AMEND(?:ED|MENT)?|TO READ|INSTEAD OF|CHANGED?|ADD(?:ED)?|DELETE[DS]?|REVISED|CORRECTION)\b/;
const WORDS = (re: RegExp, T: string) => re.test(T);

export function procNotam(n: Notam): ProcNotam | null {
  if (n.relation !== 'AD' || n.kind === 'C') return null;
  const T = n.text.toUpperCase().replace(/\s+/g, ' ');
  const q = (n.qcode ?? '').slice(0, 2);
  const names: ProcName[] = [];
  const add = (kind: ProcKind, name: string) => { const k = procNameKey(name); if (!names.some(x => x.kind === kind && x.name === k)) names.push({ kind, name: k }); };
  for (const m of T.matchAll(new RegExp(`\\b([A-Z]{3,})\\s+(${NUM_RE})\\s+(?:\\(?RNAV\\)?\\s+)?(DEP|ARR)\\b`, 'g'))) add(m[3] === 'DEP' ? 'sid' : 'star', `${m[1]} ${m[2]}`);
  for (const m of T.matchAll(/\b([A-Z]{3,})(\d)\s+(?:\(?RNAV\)?\s+)?(DEP|ARR)\b/g)) add(m[3] === 'DEP' ? 'sid' : 'star', `${m[1]}${m[2]}`);
  const kinds = new Set<ProcKind>(names.map(x => x.kind));
  if (WORDS(/\bSIDS?\b|\bDEP(?:ARTURE)?\s+PROC(?:EDURES?)?\b|\bSTANDARD INSTRUMENT DEPARTURES?\b/, T)) kinds.add('sid');
  if (WORDS(/\bSTARS?\b|\bSTANDARD (?:TERMINAL|INSTRUMENT) ARRIVALS?\b/, T)) kinds.add('star');
  // the Q-code only when the text names none (a STAR notice can be filed under the SID subject)
  if (!names.length && q === 'PD') kinds.add('sid');
  if (!names.length && q === 'PA') kinds.add('star');
  if (!kinds.size) return null;
  const effect = RESTRICT.test(T) ? 'restricted' : AMEND.test(T) || (n.qcode ?? '').slice(2, 4) === 'CH' ? 'amended' : 'other';
  return { notam: n, kinds: (['sid', 'star'] as const).filter(k => kinds.has(k)), names, effect };
}

export function procNotams(notams: Notam[]): ProcNotam[] {
  return notams.map(procNotam).filter((x): x is ProcNotam => !!x);
}

/** Short, language-neutral summary for an alert: "STAR ALOET FOUR, HABBS SEVEN · SID FRASER NINE", or "STAR". */
export function procSummary(p: ProcNotam): string {
  return (['star', 'sid'] as const).filter(k => p.kinds.includes(k))
    .map(k => { const ns = p.names.filter(x => x.kind === k).map(x => x.name); return `${k.toUpperCase()}${ns.length ? ' ' + ns.join(', ') : ''}`; })
    .join(' · ');
}
