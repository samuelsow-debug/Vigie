// Airport diagram, drawing side (1.57) — invented airport: the frame, and the names set without overlap.
import { describe, expect, it } from 'vitest';
import { runwaysOf, type AdmData, type AdmWay } from '../shared/aerodrome';
import { ADM_STAND_SCALE, admBox, admCoverage, admExtent, admLabels, admNaming, admProj, admTaxiways, admWaysOf, type AdmLabel } from '../shared/admDraw';

// 45°N: runway 09/27 along x (3,000 m), taxiway A parallel 200 m north in two ways joined at x = 1500 (no junction
// there), stubs B, C, D, E from the runway to A, an unnamed connector, a taxilane, an apron, stands and a gate
const LAT0 = 45, LON0 = -75, K = 111_320 * Math.cos((45 * Math.PI) / 180);
const at = (x: number, y: number) => [Math.round((LON0 + x / K) * 1e6) / 1e6, Math.round((LAT0 + y / 110_540) * 1e6) / 1e6];
const line = (...p: Array<[number, number]>) => p.flatMap(([x, y]) => at(x, y));
const stub = (ref: string, x: number): AdmWay => ({ k: 'twy', ref, c: line([x, 0], [x, 200]) });
const WAYS: AdmWay[] = [
  { k: 'bound', ref: '', area: true, c: line([-4000, -4000], [8000, -4000], [8000, 5000], [-4000, 5000], [-4000, -4000]) },
  { k: 'rwy', ref: '09/27', w: 60, c: line([0, 0], [600, 0], [1200, 0], [1800, 0], [2400, 0], [3000, 0]) },
  { k: 'twy', ref: 'A', c: line([0, 200], [600, 200], [1200, 200], [1500, 200]) },
  { k: 'twy', ref: 'A', c: line([1500, 200], [1800, 200], [2400, 200], [3000, 200]) },
  stub('B', 600), stub('C', 1200), stub('D', 1800), stub('E', 2400),
  { k: 'twy', ref: '', c: line([2400, 200], [2700, 500]) },
  { k: 'tl', ref: '', name: 'North Lane', c: line([600, 200], [600, 700]) },
  { k: 'tl', ref: 'A', c: line([3000, 200], [3100, 200]) },
  { k: 'apron', ref: '', name: 'Invented Apron', area: true, c: line([700, 400], [1700, 400], [1700, 800], [700, 800], [700, 400]) },
  { k: 'stand', ref: '11', c: line([800, 600]) }, { k: 'stand', ref: '12', c: line([900, 600]) },
  { k: 'stand', ref: '11', c: line([800, 560], [800, 640]) },   // the lead-in line of stand 11
  { k: 'gate', ref: '12', c: line([900, 640]) },                // the gate of stand 12
  { k: 'gate', ref: 'G7', c: line([1500, 780]) },
];
const D: AdmData = { v: 2, icao: 'TEST', fetchedAt: '2026-12-09T00:00:00Z', source: 'invented', ways: WAYS };
const P = admProj(LAT0, LON0), RWS = runwaysOf(D);
const overlaps = (ls: AdmLabel[], u: number) => { let n = 0; for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) if (Math.abs(ls[i].x - ls[j].x) / u < (ls[i].w + ls[j].w) / 2 && Math.abs(ls[i].y - ls[j].y) / u < (ls[i].h + ls[j].h) / 2) n++; return n; };
const of = (ls: AdmLabel[], kind: string, text?: string) => ls.filter(l => l.kind === kind && (text == null || l.text === text));

describe('airport diagram — drawing', () => {
  it('the frame holds the pavement, not the whole property', () => {
    const [x, y, w, h] = admBox(D, P);
    expect(Math.round(x)).toBe(-40);
    expect(Math.round(w)).toBe(3180);        // 0 … 3,100 m and 40 m each side
    expect(Math.round(y + h)).toBe(40);      // the runway at y = 0, 40 m below it
    expect(h).toBeLessThan(1000);
  });

  it('every named taxiway has its sign, between its junctions, and no two names touch', () => {
    for (const u of [8, 5, 2.5, 1, 0.5]) {
      const ls = admLabels(D, P, u, RWS);
      expect(overlaps(ls, u)).toBe(0);
      expect(admCoverage(D, P, u, RWS)).toEqual({ named: 5, shown: 5, missing: [] });
    }
    const ls = admLabels(D, P, 5, RWS);
    // a stub's sign sits on the stub, off the runway and short of taxiway A
    const b = of(ls, 'twy', 'B')[0];
    expect(Math.round(b.x)).toBe(600);
    expect(-b.y).toBeGreaterThan(60); expect(-b.y).toBeLessThan(190);
    // taxiway A: its two ways make one stretch from B to C … its signs lie on y = 200 m (north is up: y = -200)
    for (const a of of(ls, 'twy', 'A')) expect(Math.round(a.y)).toBe(-200);
    // the short taxilane that carries on from A past its end is not signed on its own
    expect(of(ls, 'tl', 'A').length).toBe(0);
  });

  it('runway ends are named beyond the ends: 09 at the west end, 27 at the east end', () => {
    const ls = of(admLabels(D, P, 5, RWS), 'rwy');
    expect(ls.map(l => l.text).sort()).toEqual(['09', '27']);
    expect(ls.find(l => l.text === '09')!.x).toBeLessThan(0);
    expect(ls.find(l => l.text === '27')!.x).toBeGreaterThan(3000);
  });

  it('two runways ending side by side: both ends named, the names apart', () => {
    // runways 09/27 and 12/30 meeting at their east ends (a V): the names of 27 and 30 would sit on one another
    const d: AdmData = { v: 2, icao: 'TEST', fetchedAt: '', source: 'invented', ways: [
      { k: 'rwy', ref: '09/27', w: 45, c: line([0, 0], [3000, 0]) },
      { k: 'rwy', ref: '12/30', w: 45, c: line([500, 1500], [3000, 40]) },
    ] };
    const rws = runwaysOf(d);
    for (const u of [12, 6, 3]) {
      const ls = admLabels(d, P, u, rws);
      expect(ls.map(l => l.text).sort()).toEqual(['09', '12', '27', '30']);
      expect(overlaps(ls, u)).toBe(0);
    }
  });

  it('zooming in repeats the sign along a long taxiway and brings the stand and gate numbers', () => {
    const far = admLabels(D, P, 5, RWS), near = admLabels(D, P, 1, RWS);
    expect(of(near, 'twy', 'A').length).toBeGreaterThan(of(far, 'twy', 'A').length);
    expect(of(near, 'twy', 'A').length).toBeGreaterThanOrEqual(8);            // 3,000 px of taxiway, a sign every 230 px or so
    expect(of(far, 'stand').length + of(far, 'gate').length).toBe(0);
    expect(ADM_STAND_SCALE).toBeGreaterThan(1);
    // stand 11 once (its point, not its lead-in line as well); gate 12 is stand 12's: only the gate with its own number
    expect(of(near, 'stand').map(l => l.text).sort()).toEqual(['11', '12']);
    expect(of(near, 'gate').map(l => l.text)).toEqual(['G7']);
    // the names of places come when they fit
    expect(of(near, 'area').map(l => l.text)).toEqual(['Invented Apron']);
    expect(of(near, 'lane').map(l => l.text)).toEqual(['North Lane']);
    expect(of(admLabels(D, P, 20, RWS), 'area').length).toBe(0);            // 50 px of apron for an 84 px name
    // an apron known by a designator only is named with the word for it, in the language asked
    const five: AdmData = { ...D, ways: [...WAYS.filter(w => w.k !== 'apron'), { k: 'apron', ref: '5', area: true, c: line([700, 400], [1700, 400], [1700, 800], [700, 800], [700, 400]) }] };
    expect(of(admLabels(five, P, 1, runwaysOf(five)), 'area').map(l => l.text)).toEqual(['Apron 5']);
    expect(of(admLabels(five, P, 1, runwaysOf(five), { apron: 'Aire' }), 'area').map(l => l.text)).toEqual(['Aire 5']);
  });

  it('a sign keeps its place from one scale to the next', () => {
    const b5 = of(admLabels(D, P, 5, RWS), 'twy', 'B')[0], b2 = of(admLabels(D, P, 2, RWS), 'twy', 'B')[0];
    expect([b5.x, b5.y]).toEqual([b2.x, b2.y]);
  });

  it('the map layer: small plain names, without the runway ends', () => {
    const ls = admLabels(D, P, 10, RWS, { small: true, ends: false });
    expect(of(ls, 'rwy').length).toBe(0);
    expect(of(ls, 'twy').map(l => l.text).sort()).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(Math.max(...ls.map(l => l.h))).toBe(12);
    expect(overlaps(ls, 10)).toBe(0);
    // at the scale of the map's closest zoom (27 m per pixel) a 200 m stub has no room clear of the runway: A alone
    const tiny = admLabels(D, P, 27, RWS, { small: true, ends: false });
    expect(tiny.map(l => l.text)).toEqual(['A']);
  });

  it('short taxiways side by side (de-icing bays): each still gets its sign, beside it on a leader when there is no room on it', () => {
    // nine bays 50 m apart and 250 m long between two taxiways: 5 pixels apart at 10 m per pixel, signs are 14 high
    const bays: AdmWay[] = Array.from({ length: 9 }, (_, i) => ({ k: 'twy', ref: String(i + 1), c: line([i * 50, 0], [i * 50, 250]) }));
    const d: AdmData = { v: 2, icao: 'TEST', fetchedAt: '', source: 'invented', ways: [
      { k: 'twy', ref: 'H', c: line([-300, 0], ...bays.map((_, i) => [i * 50, 0] as [number, number]), [700, 0]) },
      { k: 'twy', ref: 'J', c: line([-300, 250], ...bays.map((_, i) => [i * 50, 250] as [number, number]), [700, 250]) },
      ...bays,
    ] };
    for (const u of [10, 6, 3]) {
      const ls = admLabels(d, P, u, []);
      expect(overlaps(ls, u)).toBe(0);
      expect(admCoverage(d, P, u, [])).toMatchObject({ named: 11, shown: 11 });
      // a sign beside its taxiway points at it: the leader ends on the bay of that number
      for (const l of ls.filter(x => x.ax != null && /^\d$/.test(x.text))) expect(Math.round(l.ax!)).toBe((Number(l.text) - 1) * 50);
    }
    expect(admLabels(d, P, 10, []).some(l => l.ax != null)).toBe(true);     // crowded: leaders are needed
    expect(admLabels(d, P, 1, []).some(l => l.ax != null)).toBe(false);     // close up: every sign on its taxiway
    // the map layer draws no leader lines: only signs on or right beside their taxiway
    expect(admLabels(d, P, 10, [], { small: true, ends: false }).every(l => l.ax == null || Math.hypot(l.ax - l.x, l.ay! - l.y) / 10 < 16)).toBe(true);
  });

  it('the list of taxiways, in natural order, and where each one lies', () => {
    expect(admTaxiways(D)).toEqual(['A', 'B', 'C', 'D', 'E']);
    const more: AdmData = { ...D, ways: [...WAYS, { k: 'twy', ref: 'A10', c: line([0, 900], [100, 900]) }, { k: 'twy', ref: 'A2', c: line([0, 950], [100, 950]) }, { k: 'tl', ref: 'S', c: line([0, 990], [100, 990]) }, { k: 'twy', ref: '3', c: line([0, 800], [100, 800]) }] };
    expect(admTaxiways(more)).toEqual(['3', 'A', 'A2', 'A10', 'B', 'C', 'D', 'E', 'S']);    // a name carried by a taxilane only comes last
    expect(admExtent(D, P, 'B')!.map(Math.round)).toEqual([600, -200, 0, 200]);
    expect(admExtent(D, P, 'A')!.map(Math.round)).toEqual([0, -200, 3100, 0]);               // with the taxilane that carries on from it
    expect(admExtent(D, P, 'ZZ')).toBeNull();
    expect(admWaysOf(D, '').length).toBe(1);                                                  // the connector mapped without a name
    // 1.58: a taxilane with neither designator nor name counts as drawn without a name; one called by a name does not
    const lanes: AdmData = { ...D, ways: [...WAYS, { k: 'tl', ref: '', c: line([1000, 500], [1300, 500]) }] };
    expect(admWaysOf(lanes, '').map(w => w.k)).toEqual(['twy', 'tl']);
  });

  it('says how much of the taxiways carries no name in the source', () => {
    expect(admNaming(D, P)).toEqual({ named: 5, unnamedM: 424, totalM: 4224, laneUnnamedM: 0, laneTotalM: 600 });
    // 1.58: the apron taxilanes are counted apart — the named lane (500 m) and the one carrying A (100 m) are named
    const lanes: AdmData = { ...D, ways: [...WAYS, { k: 'tl', ref: '', c: line([1000, 500], [1300, 500]) }] };
    expect(admNaming(lanes, P)).toEqual({ named: 5, unnamedM: 424, totalM: 4224, laneUnnamedM: 300, laneTotalM: 900 });
  });
});
