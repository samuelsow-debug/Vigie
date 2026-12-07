// ATCSCC / NAV CANADA ground delay program advisories (proposed, actual, revision) → GDP model inputs and the
// figures FSM anticipated. Pasted as text (from the advisory page or an email), so the reader tolerates line breaks,
// "MESSAGE:" prefixes and either dash. Field names as in FAA Order JO 7210.3 (GDP advisory items) and the advisories
// themselves, e.g. "ARRIVALS ESTIMATED FOR: 04/2245Z – 05/0314Z", "PROGRAM RATE: 24/27/27/24/24/24".
// FSM times are inclusive minutes: a program "until 0314Z" covers arrivals up to 0314:59, so the end becomes 0315Z.

export interface Advisory {
  number: string | null;
  airport: string | null;
  proposed: boolean;
  kind: 'gdp' | 'other';
  /** ISO times */
  adl: string | null;
  start: string; end: string;
  rates: number[];
  mode: string | null;
  /** departure facilities in scope (centres and airports) and the tier label printed with them, e.g. "2NDTIER" */
  scope: string[]; tier: string | null;
  exempt: string[];
  flightsIncluded: string | null;
  avgDelay: number | null; maxDelay: number | null; delayLimit: number | null;
  reason: string | null;
}

/** Day-of-month + HHMM against the advisory date (month roll-over either way). */
function at(day: number, hhmm: string, ref: { y: number; m: number; d: number }): number {
  let { y, m } = ref;
  if (day < ref.d - 15) { m++; if (m > 12) { m = 1; y++; } }
  else if (day > ref.d + 15) { m--; if (m < 1) { m = 12; y--; } }
  return Date.UTC(y, m - 1, day, Number(hhmm.slice(0, 2)), Number(hhmm.slice(2, 4)));
}

/** Value of "LABEL: …" up to the end of its line (the label may be preceded by "MESSAGE:"). */
function field(text: string, label: string): string | null {
  const m = new RegExp(`(?:^|\\n|\\s)${label}\\s*:\\s*([^\\n]*)`, 'i').exec(text);
  return m ? m[1].trim() : null;
}
const num = (s: string | null) => {
  const m = s ? /(\d+)/.exec(s) : null;
  return m ? Number(m[1]) : null;
};
const facilities = (s: string | null) => (s ?? '').toUpperCase().replace(/\([^)]*\)/g, ' ').split(/[\s,]+/).filter(t => /^(CZ[A-Z]|Z[A-Z]{2}|[CK][A-Z0-9]{3}|[A-Z]{3})$/.test(t) && !['ALL', 'AND', 'DEP', 'ARR', 'THE'].includes(t));

/** Reads an advisory; null when it is not a GDP advisory with a program window and rates. */
export function parseAdvisory(raw: string, fallback = new Date()): Advisory | null {
  const text = raw.replace(/\r/g, '').replace(/[–—−]/g, '-').replace(/ /g, ' ');
  const head = /ADVZY\s+(\d+)\s+([A-Z0-9]{3,4})(?:\/[A-Z0-9]{3})?\s+(\d{2})\/(\d{2})\/(\d{4})\s+([^\n]*)/i.exec(text);
  const title = head?.[6] ?? '';
  const isGdp = /GROUND\s+DELAY\s+PROGRAM|\bGDP\b/i.test(title || text);
  const y = head ? Number(head[5]) : fallback.getUTCFullYear(), mo = head ? Number(head[3]) : fallback.getUTCMonth() + 1, dd = head ? Number(head[4]) : fallback.getUTCDate();
  const ref = { y, m: mo, d: dd };
  const win = /(?:ARRIVALS\s+ESTIMATED\s+FOR|PROGRAM\s+PERIOD|ANTICIPATED\s+CUMULATIVE\s+PROGRAM\s+PERIOD)\s*:\s*(\d{2})\/(\d{4})Z?\s*-\s*(\d{2})\/(\d{4})Z?/i.exec(text);
  const rateTxt = field(text, '(?:ANTICIPATED\\s+)?PROGRAM\\s+RATE');
  const rates = (rateTxt ?? '').split('/').map(x => Number(x.trim())).filter(x => Number.isFinite(x) && x > 0);
  if (!isGdp || !win || !rates.length) return null;
  const start = at(Number(win[1]), win[2], ref);
  const end = at(Number(win[3]), win[4], ref) + 60_000; // inclusive end minute
  const adlTxt = field(text, 'ADL\\s+TIME');
  let adl: number | null = null;
  const am = adlTxt ? /(?:(\d{2})\/)?(\d{4})Z?/.exec(adlTxt) : null;
  if (am) {
    adl = at(am[1] ? Number(am[1]) : new Date(start).getUTCDate(), am[2], ref);
    if (!am[1] && adl > start) adl -= 24 * 3600_000; // ADL is before the program
  }
  const scopeTxt = field(text, '(?:DEP\\s+SCOPE|DEP\\s+FACILITIES\\s+INCLUDED|DEPARTURE\\s+FACILITIES\\s+INCLUDED)');
  const tier = scopeTxt ? /\(([^)]+)\)/.exec(scopeTxt)?.[1]?.replace(/\s+/g, '').toUpperCase() ?? null : null;
  const extra = facilities(field(text, 'ADDITIONAL\\s+DEP\\s+FACILITIES\\s+INCLUDED'));
  const cdn = facilities(field(text, 'CANADIAN\\s+DEP(?:ARTURE)?\\s+(?:ARPTS|AIRPORTS)\\s+INCLUDED'));
  const scope = [...new Set([...facilities(scopeTxt), ...extra, ...cdn])];
  const airport = field(text, 'CTL\\s+ELEMENT')?.split(/\s/)[0]?.toUpperCase() ?? head?.[2]?.toUpperCase() ?? null;
  return {
    number: head?.[1] ?? null,
    airport,
    proposed: /PROPOSED/i.test(title),
    kind: 'gdp',
    adl: adl != null ? new Date(adl).toISOString() : null,
    start: new Date(start).toISOString(), end: new Date(end).toISOString(),
    rates,
    mode: field(text, 'DELAY\\s+ASSIGNMENT\\s+MODE')?.split(/\s/)[0]?.toUpperCase() ?? null,
    scope, tier,
    exempt: facilities(field(text, 'EXEMPT\\s+DEP\\s+FACILITIES')),
    flightsIncluded: field(text, 'FLT\\s+INCL'),
    avgDelay: num(field(text, '(?:ANTICIPATED\\s+)?AVERAGE\\s+DELAY')),
    maxDelay: num(field(text, '(?:ANTICIPATED\\s+)?MAXIMUM\\s+DELAY')),
    delayLimit: num(field(text, 'DELAY\\s+LIMIT')),
    reason: field(text, '(?:IMPACTING\\s+CONDITION|REASON)'),
  };
}

/** "2NDTIER" → the configured tier whose name carries the same number ("Tier 2"), if any. */
export function tierFor(label: string | null, names: string[]): string | null {
  const n = label ? /(\d+)/.exec(label)?.[1] : null;
  if (!n) return null;
  return names.find(x => new RegExp(`(^|\\D)${n}(\\D|$)`).test(x)) ?? null;
}

/** Same airport? Advisories name US airports by their 3-letter id (EWR = KEWR). */
export function sameAirport(adv: Pick<Advisory, 'airport'>, icao: string): boolean {
  const a = (adv.airport ?? '').toUpperCase(), b = icao.toUpperCase();
  return !a || a === b || (a.length === 3 && b.length === 4 && b.slice(1) === a);
}

/** The program an advisory sets: window, first hour's rate and the other hours' rates by clock hour (ISO keys, only
 *  where they differ from the first), and the scope — the configured tier when its facilities are exactly the
 *  advisory's, otherwise the advisory's facilities as a custom scope. Shared by the GDP model and the GDP evaluation. */
export function advisoryProgram(a: Advisory, tiers: Array<{ name: string; scope: string }>): {
  start: string; end: string; rate: number; byHour: Record<string, number>; tier: string | null; scopeText: string;
} {
  const H = 3600_000, s = Date.parse(a.start), e = Date.parse(a.end);
  const byHour: Record<string, number> = {};
  let i = 0;
  for (let h = Math.floor(s / H) * H; h < e; h += H, i++) {
    const v = a.rates[Math.min(i, a.rates.length - 1)];
    if (v !== a.rates[0]) byHour[new Date(h).toISOString()] = v;
  }
  const tn = tierFor(a.tier, tiers.map(x => x.name));
  const tScope = tiers.find(x => x.name === tn)?.scope ?? null;
  const words = (x: string) => [...new Set(x.toUpperCase().split(/[\s,]+/).filter(Boolean))].sort().join(' ');
  const match = tScope != null && words(tScope) === words(a.scope.join(' '));
  return { start: a.start, end: a.end, rate: a.rates[0], byHour, tier: match ? tn : null, scopeText: match ? tScope! : a.scope.join(' ') };
}
