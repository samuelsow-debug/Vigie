import { distBrg } from '../../shared/procedures';
import { emergencyOf, emptyFlowSet, idIn, mergeFlowSets, roleAirport, roleOf, type FlowSet, type TrafficAc, type TrailStore } from '../../shared/traffic';
import type { Airport } from '../airports';

const angle = (a: number, b: number) => Math.abs((a - b + 540) % 360 - 180);
type Sets = { arr: FlowSet | null; dep: FlowSet | null };

// Barometric height above field elevation is approximate. Require a low,
// outbound climb and either runway alignment or a recent track near the field.
function origin(x: TrafficAc, airports: Airport[], trails: TrailStore, at: number, altim?: (icao: string) => number | null) {
  if (typeof x.a !== 'number' || x.gs == null || x.gs < 65 || x.gs > 340 ||
      x.vr == null || x.vr < 400 || x.trk == null || (x.age ?? 0) > 30 || emergencyOf(x)) return;
  const time = at - (x.age ?? 0) * 1000;
  const previous = trails.get(x.h).filter(p => p.t < time - 5000 && p.t >= time - 100000);
  let match: Airport | undefined;
  for (const ap of airports) {
    if (ap.elevFt == null || Math.abs(ap.lat - x.lat) > 0.26) continue;
    // the ADS-B altitude is on 29.92 inHg: brought to the field's altimeter setting when its METAR gives one
    const inHg = x.ag ? null : altim?.(ap.icao);
    const height = x.a + (inHg != null && inHg > 27 && inHg < 32 ? (inHg - 29.92) * 1000 : 0) - ap.elevFt;
    const { nm, brg } = distBrg([ap.lat, ap.lon], [x.lat, x.lon]);
    if (nm < 0.5 || nm > 15 || height < 100 || height > Math.min(9000, 1300 + nm * 800) ||
        angle(brg, x.trk) > 65) continue;
    const distances = previous.map(p => distBrg([ap.lat, ap.lon], [p.lat, p.lon]).nm);
    if (distances.length && distances[distances.length - 1] >= nm) continue;
    const fromField = distances.some(d => d < 2 && nm - d > 0.4);
    const aligned = nm <= 9 && ap.runways.some(r => r.ends.some(end => {
      if (end.hdgTrue == null || end.lat == null || end.lon == null || angle(end.hdgTrue, x.trk!) > 22) return false;
      const axis = distBrg([end.lat, end.lon], [x.lat, x.lon]);
      return angle(axis.brg, end.hdgTrue) < 18 && axis.nm * Math.sin(angle(axis.brg, end.hdgTrue) * Math.PI / 180) < 1;
    }));
    if (!aligned && !fromField) continue;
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
