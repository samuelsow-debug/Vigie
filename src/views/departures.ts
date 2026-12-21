import { distBrg } from '../../shared/procedures';
import { emergencyOf, emptyFlowSet, idIn, mergeFlowSets, roleAirport, roleOf, type FlowSet, type TrafficAc, type TrailPt, type TrailStore } from '../../shared/traffic';
import type { Airport } from '../airports';

const angle = (a: number, b: number) => Math.abs((a - b + 540) % 360 - 180);
type Sets = { arr: FlowSet | null; dep: FlowSet | null };

/** A circuit or a missed approach brings the aircraft down and up again within this time; no airline turnaround is as short. */
const CIRCUIT_MS = 6 * 60_000;
/** ft: a descent smaller than this before the climb is noise */
const CIRCUIT_FT = 400;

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

// Barometric height above field elevation is approximate. Require a low,
// outbound climb and either runway alignment or a recent track near the field.
function origin(x: TrafficAc, airports: Airport[], trails: TrailStore, at: number, altim?: (icao: string) => number | null) {
  // A helicopter leaves slowly and in any direction: it needs a track from the field, never a runway alignment alone.
  const heli = x.hl === true;
  if (typeof x.a !== 'number' || x.gs == null || x.gs < (heli ? 40 : 65) || x.gs > 340 ||
      x.vr == null || x.vr < (heli ? 300 : 400) || x.trk == null || (x.age ?? 0) > 30 || emergencyOf(x)) return;
  const time = at - (x.age ?? 0) * 1000;
  const track = trails.get(x.h).filter(p => p.t < time - 5000 && p.t >= time - CIRCUIT_MS);
  const previous = track.filter(p => p.t >= time - 100000);
  let match: Airport | undefined;
  for (const ap of airports) {
    if (ap.elevFt == null || Math.abs(ap.lat - x.lat) > 0.26) continue;
    // the ADS-B altitude is on 29.92 inHg: brought to the field's altimeter setting when its METAR gives one
    const inHg = x.ag ? null : altim?.(ap.icao);
    const offset = (inHg != null && inHg > 27 && inHg < 32 ? (inHg - 29.92) * 1000 : 0) - ap.elevFt;
    const height = x.a + offset;
    const { nm, brg } = distBrg([ap.lat, ap.lon], [x.lat, x.lon]);
    if (nm < 0.5 || nm > 15 || height < 100 || height > Math.min(9000, 1300 + nm * 800) ||
        angle(brg, x.trk) > 65) continue;
    const distances = previous.map(p => distBrg([ap.lat, ap.lon], [p.lat, p.lon]).nm);
    if (distances.length && distances[distances.length - 1] >= nm) continue;
    const fromField = distances.some(d => d < (heli ? 1 : 2) && nm - d > 0.4);
    const aligned = !heli && nm <= 9 && ap.runways.some(r => r.ends.some(end => {
      if (end.hdgTrue == null || end.lat == null || end.lon == null || angle(end.hdgTrue, x.trk!) > 22) return false;
      const axis = distBrg([end.lat, end.lon], [x.lat, x.lon]);
      return angle(axis.brg, end.hdgTrue) < 18 && axis.nm * Math.sin(angle(axis.brg, end.hdgTrue) * Math.PI / 180) < 1;
    }));
    if ((!aligned && !fromField) || flewBefore(track, ft => ft + offset)) continue;
    if (match) return; // Competing nearby fields are ambiguous.
    match = ap;
  }
  return match;
}

export function departureRoles(list: TrafficAc[], airports: Airport[], trails: TrailStore, at: number, known: Sets, altim?: (icao: string) => number | null) {
  const probable = new Set<string>(), faa = new Set<string>();
  const local = emptyFlowSet();
  let arr = known.arr;
  for (const x of list) {
    const role = roleOf(x, known);
    if (role === 'dep') continue;
    const field = origin(x, airports, trails, at, altim);
    if (!field) continue;
    if (role === 'arr') {
      // A flight to another monitored airport can still be taking off here.
      // Only an explicit origin match can override the arrival at this stage.
      const id = known.arr ? idIn(known.arr.ids, x.c) : null;
      const from = id && known.arr?.origin.get(id)?.trim().toUpperCase();
      if (!id || !from || !known.arr || !arr || (from !== field.icao && from !== field.iata) ||
          roleAirport(x, known.arr) === field.icao) continue;
      if (arr === known.arr) arr = { ...arr, ids: new Set(arr.ids) };
      arr.ids.delete(id);
      faa.add(x.h);
    } else probable.add(x.h);
    local.hexes.add(x.h);
    local.airport!.set(x.h, field.icao);
  }
  const dep = !local.hexes.size ? known.dep : known.dep ?
    mergeFlowSets([{ ap: '', set: known.dep }, { ap: '', set: local }]) : local;
  return { arr, dep, probable, faa };
}
