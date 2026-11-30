// Runway wind components. All directions must share one reference (TRUE here):
// METAR/TAF winds are true; runway headings come from threshold geometry (true).
// Switching the display to magnetic subtracts the same variation from both, so components are unchanged.
import type { Wind } from './types';

export interface Components {
  head: number; // + headwind, − tailwind (kt)
  cross: number; // magnitude (kt)
  side: 'L' | 'R' | null; // side the wind comes FROM, relative to the runway direction
}

const norm180 = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;
export const norm360 = (a: number) => ((a % 360) + 360) % 360;

export function components(windFromTrue: number, speed: number, runwayTrue: number): Components {
  const a = (norm180(windFromTrue - runwayTrue) * Math.PI) / 180;
  const head = speed * Math.cos(a);
  const x = speed * Math.sin(a);
  const cross = Math.abs(x);
  return { head: round1(head), cross: round1(cross), side: cross < 0.5 ? null : x > 0 ? 'R' : 'L' };
}

const round1 = (v: number) => Math.round(v * 10) / 10;

export type Uncertainty = 'none' | 'calm' | 'variable' | 'sector' | 'missing' | 'no-geometry';

export interface RunwayWind {
  runway: string;
  headingTrue: number | null;
  sustained: Components | null;
  gust: Components | null;
  uncertainty: Uncertainty;
  /** worst-case values over a variable sector (or VRB: full circle) */
  worst?: { cross: number; crossGust: number | null; tail: number; tailGust: number | null; sides: Array<'L' | 'R'> };
}

export function runwayWind(wind: Wind | null, runway: string, headingTrue: number | null): RunwayWind {
  if (headingTrue == null) return { runway, headingTrue, sustained: null, gust: null, uncertainty: 'no-geometry' };
  if (!wind || wind.missing) return { runway, headingTrue, sustained: null, gust: null, uncertainty: 'missing' };
  if (wind.calm || wind.speed === 0) {
    const z: Components = { head: 0, cross: 0, side: null };
    return { runway, headingTrue, sustained: z, gust: null, uncertainty: 'calm' };
  }
  if (wind.variable || wind.dir == null) {
    // Direction unknown: any component up to the full speed is possible.
    return {
      runway, headingTrue, sustained: null, gust: null, uncertainty: 'variable',
      worst: { cross: wind.speed, crossGust: wind.gust, tail: wind.speed, tailGust: wind.gust, sides: ['L', 'R'] },
    };
  }
  const sustained = components(wind.dir, wind.speed, headingTrue);
  const gust = wind.gust ? components(wind.dir, wind.gust, headingTrue) : null;
  if (wind.varFrom != null && wind.varTo != null) {
    let cross = 0, crossG = 0, tail = 0, tailG = 0;
    const sides = new Set<'L' | 'R'>();
    const span = norm360(wind.varTo - wind.varFrom);
    for (let d = 0; d <= span; d += 1) {
      const dir = norm360(wind.varFrom + d);
      const c = components(dir, wind.speed, headingTrue);
      cross = Math.max(cross, c.cross);
      tail = Math.max(tail, -c.head);
      if (c.side) sides.add(c.side);
      if (wind.gust) {
        const g = components(dir, wind.gust, headingTrue);
        crossG = Math.max(crossG, g.cross);
        tailG = Math.max(tailG, -g.head);
      }
    }
    return {
      runway, headingTrue, sustained, gust, uncertainty: 'sector',
      worst: { cross: round1(cross), crossGust: wind.gust ? round1(crossG) : null, tail: round1(Math.max(0, tail)), tailGust: wind.gust ? round1(Math.max(0, tailG)) : null, sides: [...sides] },
    };
  }
  return { runway, headingTrue, sustained, gust, uncertainty: 'none' };
}

/** Largest crosswind (gust if present) among a set; used for compact summaries. */
export function maxCross(rws: RunwayWind[]): RunwayWind | null {
  let best: RunwayWind | null = null;
  let bestV = -1;
  for (const r of rws) {
    const v = r.worst ? Math.max(r.worst.cross, r.worst.crossGust ?? 0) : Math.max(r.sustained?.cross ?? -1, r.gust?.cross ?? -1);
    if (v > bestV) { bestV = v; best = r; }
  }
  return best;
}

export const hasTailwind = (r: RunwayWind) =>
  (r.sustained != null && r.sustained.head <= -1) || (r.gust != null && r.gust.head <= -1) || (r.worst != null && r.worst.tail >= 1);
