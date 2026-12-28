import { describe, expect, it } from 'vitest';
import { motionFor, positionAt, reportedSegments } from '../src/views/trafficMotion';
import { distBrg } from '../shared/procedures';
import type { TrafficAc } from '../shared/traffic';

const at = 1700000000000;
const jet: TrafficAc = { h: 'abcdef', lat: 49, lon: -99, gs: 480, trk: 90, a: 32000,
  age: 0, c: 'TEST', r: null, t: null, vr: null, sq: null, em: null, src: 'adsb_icao' };

describe('display-only aircraft motion', () => {
  it('accounts for report age and stops at 30 seconds without mutating the fix', () => {
    const x = Object.freeze({ ...jet, age: 5 });
    const m = motionFor(x, x.lon, at, at)!;
    expect(distBrg(m.fix, positionAt(m, at + 10000)).nm).toBeCloseTo(2, 5);
    expect(distBrg(m.fix, positionAt(m, at + 90000)).nm).toBeCloseTo(4, 5);
    expect(motionFor(x, x.lon, at, at + 40000, m)).toBe(m);
    expect(motionFor(x, x.lon, at, at + 40000)).toBeUndefined();
  });
  it('uses the aircraft timestamp in a rolling batch and bounds low-level estimates', () => {
    const x = { ...jet, a: 2000, observedAt: at };
    const m = motionFor(x, x.lon, at - 180000, at)!;
    expect(m.until).toBe(at + 10000);
    expect(motionFor(x, x.lon, at, at + 11000)).toBeUndefined();
  });
  it('skips ground positions, invalid data and missing vectors', () => {
    for (const fields of [{ a: 'gnd' as const }, { gs: 0 }, { gs: null }, { gs: 900 }, { trk: null }, { trk: NaN }, { age: 60 }])
      expect(motionFor({ ...jet, ...fields }, jet.lon, at, at)).toBeUndefined();
  });
  it('blends a small position correction, never a large jump', () => {
    const first = motionFor(jet, jet.lon, at, at)!;
    const now = at + 5000;
    const next = motionFor({ ...jet, trk: 45 }, jet.lon, now, now, first)!;
    expect(positionAt(next, now)).toEqual(positionAt(first, now));
    expect(positionAt(next, now + 1200)).toEqual(positionAt({ ...next, correction: undefined }, now + 1200));
    expect(motionFor(jet, -70, now, now, first)?.correction).toBeUndefined();
  });
  it('keeps markers and trails on the near side of the date line', () => {
    const m = motionFor(jet, 179.99, at, at)!;
    expect(positionAt(m, at + 30000)[1]).toBeGreaterThan(180);
    const pieces = reportedSegments([{ t: at, lat: 49, lon: 179.99 }, { t: at + 30000, lat: 49, lon: -179.99 }], -180);
    expect(pieces[0].points[0].lon).toBeCloseTo(-180.01);
  });
  it('separates sparse history and breaks impossible connections', () => {
    const pts = [0, 1, 5, 6, 7].map((n, i) => ({ t: at + n * 60000, lon: i < 3 ? -99 : -79, lat: 49 + n * 0.05 }));
    const segments = reportedSegments(pts, -79);
    expect(segments.map(p => p.sparse)).toEqual([false, true, false]);
    expect(segments.flatMap(s => s.points.slice(1))).toHaveLength(3);
  });
});

describe('one-minute feeds', () => {
  it('covers a normal refresh at altitude and freezes even when a batch repeats', () => {
    const m = motionFor(jet, jet.lon, at, at, undefined, true)!;
    expect(m.until).toBe(at + 65000);
    expect(positionAt(m, at + 60000)[1]).toBeGreaterThan(positionAt(m, at + 30000)[1]);
    expect(positionAt(m, at + 240000)).toEqual(positionAt(m, at + 65000));
    expect(motionFor(jet, jet.lon, at, at + 75000, m, true)).toBe(m);
    expect(motionFor(jet, jet.lon, at, at + 75000, undefined, true)).toBeUndefined();
  });
  it('keeps tighter limits for approaches and lower altitudes', () => {
    for (const [a, limit] of [[3000, 10000], [9999, 30000], [10000, 65000]])
      expect(motionFor({ ...jet, a }, jet.lon, at, at, undefined, true)?.until).toBe(at + limit);
  });
});
