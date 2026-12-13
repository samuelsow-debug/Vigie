// Airport reference data (OurAirports + WMM2025 + IANA tz), bundled at build time.
import db from './data/airports.json';

export interface RunwayEnd { id: string; lat: number | null; lon: number | null; elevFt: number | null; dispFt: number | null; hdgTrue: number | null; hdgSrc: 'geometry' | 'database' | null; }
export interface Runway { ends: RunwayEnd[]; lengthFt: number | null; widthFt: number | null; surface: string | null; lighted: boolean; }
export interface Airport { icao: string; iata: string | null; name: string; city: string | null; region: string; type: string; sched: boolean; lat: number; lon: number; elevFt: number | null; tz: string; magVar: number; runways: Runway[]; }

const DB = db as unknown as { meta: { generated: string; sources: Record<string, string>; count: number }; airports: Airport[] };
const byIcao = new Map(DB.airports.map(a => [a.icao, a]));
export const AIRPORT_META = DB.meta;
export const allAirports = () => DB.airports;
export const getAirport = (icao: string): Airport | null => byIcao.get(icao) ?? null;
export const airportTz = (icao: string) => getAirport(icao)?.tz ?? 'UTC';

const normRwy = (r: string) => r.replace(/^0?(\d)([LRC]?)$/, '0$1$2').toUpperCase();

export function findEnd(ap: Airport | null, rwy: string): { end: RunwayEnd; runway: Runway } | null {
  if (!ap) return null;
  const k = normRwy(rwy);
  for (const runway of ap.runways) for (const end of runway.ends) if (normRwy(end.id) === k) return { end, runway };
  return null;
}

export const allEnds = (ap: Airport | null) => (ap ? ap.runways.flatMap(r => r.ends.map(end => ({ end, runway: r }))) : []);

/** Display heading in the chosen reference (true or magnetic, WMM2025 variation; east positive). */
export function displayHeading(hdgTrue: number, ap: Airport | null, magnetic: boolean): number {
  const v = magnetic && ap ? hdgTrue - ap.magVar : hdgTrue;
  const r = Math.round(((v % 360) + 360) % 360);
  return r === 0 ? 360 : r;
}

export const fmtHdg = (h: number) => String(h).padStart(3, '0');

// Fold French accents, punctuation and hyphens identically for typing and for the directory.
const searchText = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase()
  .replace(/['’]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim();

export function searchAirports(q: string, limit = 12): Airport[] {
  const s = searchText(q);
  if (!s) return [];
  // Codes outrank substrings. For a city, prefer the main scheduled airport over nearby fields.
  const rank = (a: Airport) => {
    if (a.icao === s) return 0;
    if (a.iata === s) return 1;
    if (a.icao.startsWith(s) || a.iata?.startsWith(s)) return 2;
    const city = searchText(a.city ?? '');
    if (city === s) return 3;
    if (city.startsWith(s)) return 4;
    if (city.includes(s) || searchText(a.name).includes(s)) return 5;
    return -1;
  };
  return DB.airports.map(a => ({ a, rank: rank(a) })).filter(x => x.rank >= 0)
    .sort((x, y) => x.rank - y.rank || Number(y.a.sched) - Number(x.a.sched)
      || Number(y.a.type === 'large_airport') - Number(x.a.type === 'large_airport') || x.a.icao.localeCompare(y.a.icao))
    .slice(0, limit).map(x => x.a);
}
