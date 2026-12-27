// Which leg an aircraft is flying now, from the FAA arrival lists. A list covers many hours: the same callsign may
// already have landed, or be listed for its return tonight. The callsign alone therefore says nothing of the leg:
// the times (and the ground / air state) must fit too.
import { acidNorm } from './etaLog';
import { distBrg } from './procedures';
import type { TrafficAc } from './traffic';

export interface Leg { origin: string; dest: string; etd: number | null; eta: number | null; left: boolean; landed: boolean }
type Listed = { acid?: string; origin?: string; etd?: string; eta?: string; etdIso?: string | null; etaIso?: string | null };
export type ArrivalLists = Record<string, { ok?: boolean; data?: { buckets?: Array<{ flights?: Listed[] }> } } | undefined>;
export type Legs = Map<string, Leg[]>;
/** Coordinates of an airport by ICAO or IATA code, when known. */
export type Place = (code: string) => { icao: string; iata: string | null; lat: number; lon: number } | null;

const MIN = 60_000;
/** Blocked or missing identities ("XXXXXXX", "00000000") belong to nobody in particular. */
const keyOf = (c: string | null | undefined) => {
  const id = acidNorm((c ?? '').trim());
  return id && !/^(.)\1+$/.test(id) ? id : null;
};
const ms = (iso: string | null | undefined) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? t : null; };

/** Every leg of every list, by callsign. */
export function readLegs(lists: ArrivalLists | null | undefined): Legs {
  const out: Legs = new Map();
  for (const [dest, a] of Object.entries(lists ?? {})) for (const b of a?.data?.buckets ?? []) for (const f of b.flights ?? []) {
    const id = keyOf(f.acid);
    if (!id) continue;
    const leg: Leg = { origin: (f.origin ?? '').trim().toUpperCase(), dest, etd: ms(f.etdIso), eta: ms(f.etaIso), left: /^[AE]/.test(f.etd ?? ''), landed: /^A/.test(f.eta ?? '') };
    const had = out.get(id);
    if (had) had.push(leg); else out.set(id, [leg]);
  }
  return out;
}

const near = (x: TrafficAc, p: ReturnType<Place>) => p ? distBrg([p.lat, p.lon], [x.lat, x.lon]).nm : null;

/** The leg being flown at `at` (or just finished / about to start, on the ground); null when no listed leg fits. */
export function currentLeg(x: TrafficAc, legs: Legs, at: number, place: Place): Leg | null {
  const id = keyOf(x.c);
  let best: Leg | null = null;
  for (const l of (id && legs.get(id)) || []) {
    const from = near(x, place(l.origin)), to = near(x, place(l.dest));
    if (x.a === 'gnd') {
      const arrived = to != null && to < 5 && (l.left || l.landed) && l.eta != null && Math.abs(at - l.eta) <= 45 * MIN;
      const leaving = from != null && from < 5 && !l.landed && l.etd != null && l.etd - at <= 60 * MIN && at - l.etd <= 90 * MIN;
      if (!arrived && !leaving) continue;
    } else {
      // landed: whatever flies under this callsign now is on another leg
      if (l.landed || (l.eta != null && at - l.eta > 30 * MIN)) continue;
      if (l.etd == null ? !l.left && l.eta != null : l.etd - at > (l.left ? 5 : 15) * MIN) continue;
      // Not reported off yet: the list may lag a take-off by minutes, but the aircraft may also still be flying
      // the leg before. It must be climbing or level, and no farther from the origin than the time allows.
      if (!l.left && l.etd != null && ((x.vr ?? 0) < -300 || (from != null && from > 20 + Math.max(0, at - l.etd + 15 * MIN) / MIN * 9))) continue;
    }
    if (!best || (l.etd ?? 0) > (best.etd ?? 0)) best = l;
  }
  return best;
}
