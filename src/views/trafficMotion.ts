import { destination, distBrg, type LatLon } from '../../shared/procedures';
import type { TrafficAc, TrailPt } from '../../shared/traffic';

export const nearestLon = (lon: number, ref: number) => lon + 360 * Math.round((ref - lon) / 360);

export interface Motion {
  fix: LatLon;
  at: number;
  until: number;
  track: number;
  knots: number;
  correction?: { from: LatLon; start: number };
}

// Display-only dead reckoning. Never add predicted locations to the history,
// derive airport roles from them, or send them to the aircraft card.
export function motionFor(ac: TrafficAc, lon: number, fetchedAt: number, now: number, previous?: Motion, slowFeed = false): Motion | undefined {
  if (ac.a === 'gnd' || ac.gs == null || !Number.isFinite(ac.gs) || ac.gs < 25 || ac.gs > 850 ||
      ac.trk == null || !Number.isFinite(ac.trk) || ac.trk < 0 || ac.trk > 360 || Math.abs(ac.lat) > 85) return;
  const at = ac.observedAt ?? fetchedAt - Math.max(0, ac.age ?? 0) * 1000;
  if (!Number.isFinite(at) || at > now + 1000) return;
  // Cover one minute plus transport jitter at altitude, never project
  // across the multi-minute gaps of a rolling national sweep.
  const altitude = typeof ac.a === 'number' ? ac.a : 0;
  const until = at + (altitude < 5000 ? 10000 : slowFeed && altitude >= 10000 ? 65000 : 30000);
  // The same report can appear in many rolling Canada updates. Don't restart it.
  if (previous && previous.at === at && previous.fix[0] === ac.lat && previous.fix[1] === lon && previous.until === until) return previous;
  if (now >= until) return;
  const next: Motion = { fix: [ac.lat, lon], at, until, track: ac.trk, knots: ac.gs };
  if (previous && at > previous.at && now - previous.until < 15000 && until - now >= 1200) {
    const from = positionAt(previous, now);
    const target = positionAt(next, now);
    if (Math.abs(from[1] - lon) < 180 && distBrg(from, target).nm < 1.5)
      next.correction = { from, start: now };
  }
  return next;
}

export function positionAt(m: Motion, now: number): LatLon {
  const elapsed = Math.max(0, Math.min(now, m.until) - m.at);
  const [lat, lon] = destination(m.fix, m.track, m.knots * elapsed / 3600000);
  const lng = nearestLon(lon, m.fix[1]);
  if (!m.correction || now >= m.correction.start + 1200) return [lat, lng];
  const { from, start } = m.correction;
  const remaining = Math.max(0, 1 - (now - start) / 1200) ** 2;
  return [lat + (from[0] - lat) * remaining, lng + (from[1] - lng) * remaining];
}

// Keep nearby points in the same world copy, even across the date line.
// Split implausible jumps. Dashes flag widely spaced samples, not extra fixes.
export function reportedSegments(piece: TrailPt[], ref: number) {
  const parts: { sparse: boolean; points: TrailPt[] }[] = [];
  let next = { ...piece[piece.length - 1], lon: nearestLon(piece[piece.length - 1].lon, ref) };
  for (let i = piece.length - 2; i >= 0; i--) {
    const p = { ...piece[i], lon: nearestLon(piece[i].lon, next.lon) };
    const ms = next.t - p.t, sparse = ms > 90000;
    const distance = distBrg([p.lat, p.lon], [next.lat, next.lon]).nm;
    if (ms > 0 && distance <= 0.25 + ms * 950 / 3600000) {
      const last = parts[parts.length - 1];
      if (last && last.sparse === sparse && last.points[0] === next) last.points.unshift(p);
      else parts.push({ sparse, points: [p, next] });
    }
    next = p;
  }
  return parts.reverse();
}
