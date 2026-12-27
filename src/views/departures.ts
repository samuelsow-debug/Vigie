// Arrival or departure, for each aircraft on the map. In order:
//  1. Flightradar24, when it was asked; 2. the leg the FAA lists say it is flying now (origin and destination);
//  3. what adsb.fi shows of its movement: climbing out of, or descending towards, one field. An estimate, marked "?".
// An aircraft none of these explains stays unknown.
import { distBrg } from '../../shared/procedures';
import { currentLeg, type Legs, type Place } from '../../shared/flightLegs';
import { emergencyOf, emptyFlowSet, mergeFlowSets, roleOf, type FlowSet, type Role, type TrafficAc, type TrailPt, type TrailStore } from '../../shared/traffic';
import { allAirports, getAirport, type Airport } from '../airports';

const angle = (a: number, b: number) => Math.abs((a - b + 540) % 360 - 180);
type Sets = { arr: FlowSet | null; dep: FlowSet | null };
type Altim = (icao: string) => number | null;

/** A circuit or a missed approach brings the aircraft down and up again within this time; no airline turnaround is as short. */
const CIRCUIT_MS = 6 * 60_000;
/** ft: a descent smaller than this before the climb is noise */
const CIRCUIT_FT = 400;
/** NM: beyond this a climb or a descent no longer points to one field */
const CONE_NM = 60;

/** Scheduled US fields close to the border, not in the Canadian directory: they compete for the same climbs and descents. */
const US_FIELDS: Airport[] = ([
  ['KBUF', 42.9405, -78.7322, 728], ['KIAG', 43.1073, -78.9462, 589], ['KROC', 43.1189, -77.6724, 559], ['KERI', 42.0831, -80.1739, 732],
  ['KCLE', 41.4117, -81.8498, 791], ['KDTW', 42.2124, -83.3534, 645], ['KFNT', 42.9654, -83.7436, 782], ['KART', 43.9919, -76.0217, 325],
  ['KMSS', 44.9358, -74.8456, 215], ['KPBG', 44.6509, -73.4681, 234], ['KBTV', 44.4719, -73.1533, 335], ['KBLI', 48.7927, -122.5375, 170],
  ['KPAE', 47.9063, -122.2816, 606], ['KSEA', 47.449, -122.3093, 433], ['KFCA', 48.3105, -114.256, 2977],
] as const).map(([icao, lat, lon, elevFt]) => ({ icao, iata: icao.slice(1), name: icao, city: null, region: 'US', type: 'large_airport', sched: true, lat, lon, elevFt, tz: 'UTC', magVar: 0, runways: [] }));

let iata: Map<string, Airport> | undefined;
/** Canadian fields by ICAO or IATA code; the few US ones above. */
const place: Place = code => getAirport(code) ?? (iata ??= new Map([...US_FIELDS, ...allAirports()].filter(a => a.iata).map(a => [a.iata!, a]))).get(code) ?? null;

/**
 * The aircraft was already flying before this climb: it came down to its lowest point and is climbing again
 * (training circuit, touch-and-go, missed approach). `up` turns a received altitude into a height above the field.
 */
export function flewBefore(track: TrailPt[], up: (ft: number) => number): boolean {
  let highest = -Infinity;
  for (const p of track) {
    if (p.a == null) continue;
    const h = p.a === 'gnd' ? 0 : up(p.a);
    if (highest >= CIRCUIT_FT && highest - h >= CIRCUIT_FT) return true;
    highest = Math.max(highest, h);
  }
  return false;
}

const JET = /^(A[123]\d[\dNK]|A35K|B7[0-9][0-9A-Z]|B3[789]M|BCS\d|E1[79]\d|E75[LS]|E29\d|CRJ\d|MD\d\d|F70|F100)$/;
/** An airline flight does not use a field without airline service, nor an airliner a runway under 5,000 ft (Toronto Island). */
function fits(x: TrafficAc, ap: Airport): boolean {
  if (!/^[A-Z]{3}\d/.test(x.c ?? '')) return true;
  // Saint-Hubert, 14 NM from Montréal: its scheduled jets are Porter's. Without this, every climb out of Montréal would be ambiguous.
  if (ap.icao === 'CYHU' && JET.test(x.t ?? '') && !/^POE/.test(x.c!)) return false;
  return ap.sched && (!JET.test(x.t ?? '') || !ap.runways.length || ap.runways.some(r => (r.lengthFt ?? 0) >= 5000));
}

/** Where nearly all the airline jets of a region go. Low-cost and cargo carriers do use the fields around them. */
const HUBS = new Set(['CYUL', 'CYYZ', 'CYYC', 'CYVR', 'CYOW', 'CYEG', 'CYWG', 'CYHZ', 'KDTW', 'KCLE', 'KSEA']);
const ELSEWHERE = /^(POE|FLE|CJT|FDX|UPS|MAL|NRL)/;

type Guess = { role: Role; ap: string };

// Barometric height above field elevation is approximate. A strong sign (runway alignment, a track from the field)
// wins over a weak one (climbing away from the field, or descending towards it). Two fields of the same strength
// are ambiguous, and nothing is said, except for an airline jet when only one of the two is a hub.
function guess(x: TrafficAc, fields: Airport[], trails: TrailStore, at: number, altim?: Altim): Guess | null {
  // A helicopter leaves slowly and in any direction: it needs a track from the field, never a runway alignment alone.
  const heli = x.hl === true;
  if (typeof x.a !== 'number' || x.gs == null || x.vr == null || x.trk == null || (x.age ?? 0) > 30 || emergencyOf(x)) return null;
  const climbs = x.vr >= (heli ? 300 : 400), sinks = !heli && x.vr <= -200;
  if (!climbs && !sinks) return null;
  const time = at - (x.age ?? 0) * 1000;
  const track = trails.get(x.h).filter(p => p.t < time - 5000 && p.t >= time - CIRCUIT_MS);
  const previous = track.filter(p => p.t >= time - 100000);
  const strong: Guess[] = [], weak: Guess[] = [];
  for (const ap of fields) {
    if (ap.elevFt == null || Math.abs(ap.lat - x.lat) > CONE_NM / 60 + 0.01) continue;
    const { nm, brg } = distBrg([ap.lat, ap.lon], [x.lat, x.lon]);
    if (nm < 0.5 || nm > CONE_NM || !fits(x, ap)) continue;
    // the ADS-B altitude is on 29.92 inHg: brought to the field's altimeter setting when its METAR gives one
    const inHg = x.ag ? null : altim?.(ap.icao);
    const offset = (inHg != null && inHg > 27 && inHg < 32 ? (inHg - 29.92) * 1000 : 0) - ap.elevFt;
    const height = x.a + offset;
    if (height < 100) continue;
    const distances = previous.map(p => distBrg([ap.lat, ap.lon], [p.lat, p.lon]).nm);
    const before = distances.length ? distances[distances.length - 1] : null;
    if (climbs) {
      const out = angle(brg, x.trk);
      if ((before != null && before >= nm) || flewBefore(track, ft => ft + offset)) continue;
      if (nm <= 15 && x.gs >= (heli ? 40 : 65) && x.gs <= 340 && height <= Math.min(9000, 1300 + nm * 800) && out <= 65) {
        const fromField = distances.some(d => d < (heli ? 1 : 2) && nm - d > 0.4);
        const aligned = !heli && nm <= 9 && ap.runways.some(r => r.ends.some(end => {
          if (end.hdgTrue == null || end.lat == null || end.lon == null || angle(end.hdgTrue, x.trk!) > 22) return false;
          const axis = distBrg([end.lat, end.lon], [x.lat, x.lon]);
          return angle(axis.brg, end.hdgTrue) < 18 && axis.nm * Math.sin(angle(axis.brg, end.hdgTrue) * Math.PI / 180) < 1;
        }));
        if (aligned || fromField) { strong.push({ role: 'dep', ap: ap.icao }); continue; }
      }
      // farther out: a steady climb away from the field, at a height a climb from it would have reached
      if (!heli && nm >= 8 && x.vr >= 700 && x.gs >= 110 && x.a <= 30_000 && out <= (nm < 20 ? 50 : 35) &&
          height >= nm * 150 && height <= 4000 + nm * 900) weak.push({ role: 'dep', ap: ap.icao });
    } else if (x.gs >= 65) {
      const off = angle(brg + 180, x.trk);
      const final = nm <= 12 && height <= 1500 + nm * 600 && ap.runways.some(r => r.ends.some(end => {
        if (end.hdgTrue == null || end.lat == null || end.lon == null || angle(end.hdgTrue, x.trk!) > 15) return false;
        return angle(distBrg([x.lat, x.lon], [end.lat, end.lon]).brg, end.hdgTrue) < 8;
      }));
      if (final) { strong.push({ role: 'arr', ap: ap.icao }); continue; }
      if (x.vr <= -500 && x.gs >= 110 && off <= (nm < 20 ? 50 : 30) && (before == null || before > nm) &&
          height >= nm * 130 && height <= 4000 + nm * 450) weak.push({ role: 'arr', ap: ap.icao });
    }
  }
  let best = strong.length ? strong : weak;
  if (!strong.length && weak.length > 1 && JET.test(x.t ?? '') && /^[A-Z]{3}\d/.test(x.c ?? '') && !ELSEWHERE.test(x.c!)) {
    const hubs = weak.filter(g => HUBS.has(g.ap));
    if (hubs.length === 1) best = hubs;
  }
  return best.length === 1 ? best[0] : null;
}

type Seen = { ap: string; since: number };
/**
 * What each aircraft was seen doing: a departure stays one after its climb, an arrival while it is turned away on
 * the downwind. Kept for the same callsign, until it lands, does the opposite, or leaves the map for ten minutes.
 */
export class RoleMemory {
  private m = new Map<string, { c: string | null; seen: number; dep?: Seen; arr?: Seen }>();
  see(x: TrafficAc, now: Guess | null, at: number): { dep?: string; arr?: string } {
    const old = this.m.get(x.h);
    const r = old && x.a !== 'gnd' && old.c === x.c && Math.abs(at - old.seen) <= 10 * 60_000 ? old : { c: x.c, seen: at };
    r.seen = at;
    if (r.dep && at - r.dep.since > 4 * 3600_000) r.dep = undefined;
    if (r.arr && !now) {
      const ap = place(r.arr.ap), nm = ap ? distBrg([ap.lat, ap.lon], [x.lat, x.lon]).nm : 0;
      if (nm > CONE_NM + 15 || (nm > 12 && (x.vr ?? 0) > 300)) r.arr = undefined;
    }
    if (now?.role === 'arr') {
      r.arr = { ap: now.ap, since: at };
      if (r.dep?.ap === now.ap) r.dep = undefined; // back to the field it left
    } else if (now) {
      r.arr = undefined;
      r.dep ??= { ap: now.ap, since: at }; // the first field it was seen leaving is the right one
    }
    if (r.dep || r.arr) this.m.set(x.h, r); else this.m.delete(x.h);
    return { dep: r.dep?.ap, arr: r.arr?.ap };
  }
  clear(): void { this.m.clear(); }
}

/** `airports`: the selected airport, or all the monitored ones. */
export function departureRoles(list: TrafficAc[], airports: Airport[], trails: TrailStore, at: number, known: Sets, altim?: Altim, more: { legs?: Legs; memory?: RoleMemory } = {}) {
  const probable = new Set<string>(), faa = new Set<string>();
  const arrivals = emptyFlowSet(), departures = emptyFlowSet();
  const add = (x: TrafficAc, role: Role, ap: string) => {
    const s = role === 'arr' ? arrivals : departures;
    s.hexes.add(x.h.toLowerCase()); s.airport!.set(x.h.toLowerCase(), ap);
  };
  const codes = new Map<string, string>();
  for (const a of airports) { codes.set(a.icao, a.icao); if (a.iata) codes.set(a.iata, a.icao); }
  const fields = airports.length ? [...new Map([...US_FIELDS, ...allAirports(), ...airports].map(a => [a.icao, a])).values()]
    .filter(f => airports.some(a => distBrg([a.lat, a.lon], [f.lat, f.lon]).nm <= 2 * CONE_NM)) : [];
  for (const x of airports.length ? list : []) {
    const moves = guess(x, fields, trails, at, altim);
    const seen = (more.memory ?? new RoleMemory()).see(x, moves, at);
    if (roleOf(x, known)) continue;
    const leg = more.legs ? currentLeg(x, more.legs, at, place) : null;
    if (leg) {
      const from = codes.get(leg.origin), to = codes.get(leg.dest);
      // Between two monitored airports: a departure while it leaves the first, then an arrival.
      const field = from && getAirport(from);
      const leaving = from && from !== to && (!to || (x.a === 'gnd' ? field && distBrg([field.lat, field.lon], [x.lat, x.lon]).nm < 5
        : moves?.role === 'dep' && moves.ap === from));
      if (leaving) { add(x, 'dep', from); faa.add(x.h); }
      else if (to) { add(x, 'arr', to); if (x.c) arrivals.origin.set(x.c.trim().toUpperCase(), leg.origin); }
      continue; // a flight between two other airports is neither
    }
    const [role, ap] = seen.arr && codes.has(seen.arr) ? ['arr', seen.arr] as const : ['dep', seen.dep] as const;
    if (ap && codes.has(ap)) { add(x, role, ap); probable.add(x.h); }
  }
  const join = (a: FlowSet | null, b: FlowSet) => !b.hexes.size ? a : a ? mergeFlowSets([{ ap: '', set: a }, { ap: '', set: b }]) : b;
  return { arr: join(known.arr, arrivals), dep: join(known.dep, departures), probable, faa };
}
