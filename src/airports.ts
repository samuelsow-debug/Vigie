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

export function searchAirports(q: string, limit = 12): Airport[] {
  const s = q.trim().toUpperCase();
  if (!s) return [];
  const exact = byIcao.get(s);
  const res = DB.airports.filter(a => a !== exact && (a.icao.startsWith(s) || (a.iata ?? '').startsWith(s) || a.name.toUpperCase().includes(s) || (a.city ?? '').toUpperCase().includes(s)));
  res.sort((a, b) => Number(b.sched) - Number(a.sched) || a.icao.localeCompare(b.icao));
  return (exact ? [exact, ...res] : res).slice(0, limit);
}
