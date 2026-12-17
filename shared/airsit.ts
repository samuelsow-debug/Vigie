import { emergencyOf, type TrafficAc } from './traffic';

// Vigie's input contract for an approved point feed. Never infer a position from a screen pixel.
export const AIRSIT_TTL = 30_000;
export const AIRSIT_MAX = 3000;
export interface AirSitTrack extends TrafficAc {
  observed: number;
  origin: string | null;
  destination: string | null;
}
export interface AirSitSnapshot { observed: number; aircraft: AirSitTrack[] }
export type AirSitResult = { status: 'off' | 'error' | 'expired' } | { status: 'ok'; snapshot: AirSitSnapshot };
export type AirSitFlow = 'all' | 'arr' | 'dep';

function record(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}
function instant(x: unknown) {
  if (typeof x !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(x)) return NaN;
  const ms = Date.parse(x);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,19) === x.slice(0,19) ? ms : NaN;
}
const code = (value: unknown, format: RegExp) =>
  typeof value === 'string' && format.test(value.trim().toUpperCase()) ? value.trim().toUpperCase() : null;
const numberIn = (value: unknown, lo: number, hi: number) =>
  typeof value === 'number' && value >= lo && value <= hi ? value : null;

export function parseAirSit(data: unknown, now: number): AirSitSnapshot {
  if (!record(data) || data.type !== 'FeatureCollection' || !Array.isArray(data.features) ||
      data.features.length > AIRSIT_MAX || data.error || data.stale) throw Error('Invalid snapshot');
  const observed = instant(data.observedAt);
  if (!Number.isFinite(observed) || observed > now + 2000) throw Error('Invalid observation time');
  const byHex = new Map<string, AirSitTrack>();
  for (const f of data.features) {
    if (!record(f) || f.type !== 'Feature' || !record(f.properties) || !record(f.geometry) ||
        f.geometry.type !== 'Point' || !Array.isArray(f.geometry.coordinates)) continue;
    const p = f.properties, [lng, la] = f.geometry.coordinates;
    const lat = numberIn(la, -90, 90), lon = numberIn(lng, -180, 180);
    const h = code(p.icao24, /^[A-F0-9]{6}$/)?.toLowerCase();
    const at = instant(p.observedAt);
    if (!h || h === '000000' || h === 'ffffff' || lat == null || lon == null ||
        !Number.isFinite(at) || at > observed || p.stale || (byHex.get(h)?.observed ?? -Infinity) >= at) continue;
    byHex.set(h, {
      h, lat, lon, observed: at, src: 'NC-AirSit', c: code(p.callsign, /^[A-Z0-9-]{1,12}$/),
      t: code(p.aircraftType, /^[A-Z0-9]{2,6}$/), a: p.onGround === true ? 'gnd' : numberIn(p.altitudeFt, -1500, 100000),
      gs: numberIn(p.groundSpeedKt, 0, 2000), trk: numberIn(p.trackTrueDeg, 0, 360),
      origin: code(p.origin, /^[A-Z]{4}$/), destination: code(p.destination, /^[A-Z]{4}$/),
      r: null, vr: null, sq: null, em: null, age: null,
    });
  }
  if (data.features.length && !byHex.size) throw Error('No usable positions');
  return { observed, aircraft: [...byHex.values()] };
}

// Recheck on both sides of the wire. A newly retrieved response can contain old positions.
export function currentAirSit(snapshot: AirSitSnapshot, now: number): AirSitResult {
  const fresh = (ms: number) => Number.isFinite(ms) && ms <= now + 2000 && now - ms < AIRSIT_TTL;
  if (!fresh(snapshot.observed)) return { status: 'expired' };
  const aircraft = snapshot.aircraft.filter(x => fresh(x.observed));
  if (snapshot.aircraft.length && !aircraft.length) return { status: 'expired' };
  return { status: 'ok', snapshot: { observed: snapshot.observed, aircraft } };
}

export function airSitRole(x: AirSitTrack, airport: string) {
  return x.destination === airport ? 'arr' : x.origin === airport ? 'dep' : null;
}

// Keep emergencies visible. Only suppress a matching aircraft when its replacement is drawn.
export function partitionTraffic(adsb: TrafficAc[], air: AirSitTrack[]) {
  if (!air.length || !adsb.length) return { adsb, air };
  const priority = new Set(adsb.filter(emergencyOf).map(x => x.h));
  const visible = air.filter(x => !priority.has(x.h));
  const matched = new Set(visible.map(x => x.h));
  return { adsb: adsb.filter(x => !matched.has(x.h)), air: visible };
}
