// Corrections laid over an airport's extract (1.58) — invented airport, invented names: stretches added, named,
// removed; lines cut where they cross the ring of a correction.
import { describe, expect, it } from 'vitest';
import type { AdmData, AdmWay } from '../shared/aerodrome';
import { applyAdmFix, cutByRing, nextChartDay, parseAdmFixes, type AdmFix } from '../shared/admFix';
import { admNaming, admProj, admTaxiways, admWaysOf } from '../shared/admDraw';
import { admClosures } from '../shared/aerodrome';
import type { Notam } from '../shared/types';

const LAT0 = 45, LON0 = -75, K = 111_320 * Math.cos((45 * Math.PI) / 180);
const at = (x: number, y: number) => [Math.round((LON0 + x / K) * 1e6) / 1e6, Math.round((LAT0 + y / 110_540) * 1e6) / 1e6];
const line = (...p: Array<[number, number]>) => p.flatMap(([x, y]) => at(x, y));
const ring = (x0: number, y0: number, x1: number, y1: number) => line([x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]);
const P = admProj(LAT0, LON0);
const lengthOf = (c: number[]) => { let s = 0; for (let i = 2; i + 1 < c.length; i += 2) s += Math.hypot(P.x(c[i]) - P.x(c[i - 2]), P.y(c[i + 1]) - P.y(c[i - 1])); return Math.round(s); };
// runway 09/27, taxiway K parallel to it (2,000 m, in one way), stubs L and M, a connector without a name, a hold bar
// on M, an apron lane without a name and one called "Old Lane"
const WAYS: AdmWay[] = [
  { k: 'rwy', ref: '09/27', w: 60, c: line([0, 0], [2000, 0]) },
  { k: 'twy', ref: 'K', c: line([0, 200], [500, 200], [1000, 200], [1500, 200], [2000, 200]) },
  { k: 'twy', ref: 'L', c: line([500, 0], [500, 200]) },
  { k: 'twy', ref: 'M', c: line([1500, 0], [1500, 200]) },
  { k: 'twy', ref: '', c: line([1000, 200], [1200, 400]) },
  { k: 'hold', ref: '', t: 'r', c: line([1490, 100], [1510, 100]) },
  { k: 'tl', ref: '', c: line([200, 500], [800, 500]) },
  { k: 'tl', ref: '', name: 'Old Lane', c: line([200, 600], [800, 600]) },
  { k: 'apron', ref: '', area: true, c: ring(100, 450, 900, 700) },
];
const D: AdmData = { v: 2, icao: 'TEST', fetchedAt: '2026-12-09T00:00:00Z', source: 'invented', ways: WAYS };
const refs = (d: AdmData) => d.ways.filter(w => w.k === 'twy' || w.k === 'tl').map(w => `${w.k}:${w.ref || w.name || '-'}:${lengthOf(w.c)}${w.x ? `:${w.x}` : ''}`);

describe('A line cut by a ring', () => {
  it('gives the runs inside and outside, cut on the outline', () => {
    const parts = cutByRing(line([0, 200], [2000, 200]), ring(400, 100, 900, 300));
    expect(parts.map(p => [p.inside, lengthOf(p.c)])).toEqual([[false, 400], [true, 500], [false, 1100]]);
  });
  it('keeps a line whole when it stays on one side, or only touches the outline', () => {
    expect(cutByRing(line([500, 150], [800, 250]), ring(400, 100, 900, 300)).map(p => p.inside)).toEqual([true]);
    expect(cutByRing(line([0, 0], [2000, 0]), ring(400, 100, 900, 300)).map(p => p.inside)).toEqual([false]);
    expect(cutByRing(line([300, 0], [400, 100], [300, 200]), ring(400, 100, 900, 300)).map(p => p.inside)).toEqual([false]);   // touches a corner
    // a ring given without its closing point is the same ring
    expect(cutByRing(line([0, 200], [2000, 200]), line([400, 100], [900, 100], [900, 300], [400, 300])).map(p => [p.inside, lengthOf(p.c)])).toEqual([[false, 400], [true, 500], [false, 1100]]);
  });
  it('follows a line that goes in and out several times, vertices included', () => {
    const parts = cutByRing(line([0, 200], [500, 200], [500, 400], [700, 400], [700, 200], [2000, 200]), ring(400, 100, 900, 300));
    expect(parts.map(p => [p.inside, lengthOf(p.c)])).toEqual([[false, 400], [true, 200], [false, 400], [true, 300], [false, 1100]]);
  });
});

describe('Chart cycles', () => {
  it('gives the first day of the next 56-day cycle', () => {
    expect(nextChartDay('2026-10-29')).toBe('2026-12-24');
    expect(nextChartDay('2026-12-24')).toBe('2027-02-18');
    expect(nextChartDay('2028-01-20')).toBe('2028-03-16');   // across 29 February
    expect(nextChartDay('29 OCT 2026')).toBe('');
    expect(nextChartDay('')).toBe('');
  });
});

describe('Corrections laid over an extract', () => {
  it('changes nothing without corrections', () => {
    expect(applyAdmFix(D, null)).toBe(D);
    expect(applyAdmFix(D, undefined)).toBe(D);
    expect(applyAdmFix({ ...D, ways: [] }, { asof: '2026-12-01', add: [{ k: 'twy', ref: 'N', c: line([0, 0], [1, 1]) }] }).ways).toEqual([]);
  });

  it('adds a taxiway the source lacks, marked as added', () => {
    const out = applyAdmFix(D, { asof: '2026-12-01', chart: '2026-10-29', add: [{ k: 'twy', ref: 'N', w: 30, c: line([1000, 200], [1000, 450]) }] });
    expect(out.ways.at(-1)).toMatchObject({ k: 'twy', ref: 'N', w: 30, x: 'a' });
    expect(admTaxiways(out)).toEqual(['K', 'L', 'M', 'N']);
    expect(out.fix).toEqual({ asof: '2026-12-01', chart: '2026-10-29', added: ['N'], named: [], dropped: 0 });
    expect(D.ways.length).toBe(WAYS.length);                                  // the extract itself is left as it was
  });

  it('leaves out an added taxiway once the source carries that name itself', () => {
    // the map has caught up: K is already drawn, the hand-placed K is not laid over it
    const out = applyAdmFix(D, { asof: '2026-12-01', add: [{ k: 'twy', ref: 'K', c: line([0, 210], [2000, 210]) }, { k: 'twy', ref: 'N', c: line([1000, 200], [1000, 450]) }] });
    expect(out.ways.filter(w => w.x === 'a').map(w => w.ref)).toEqual(['N']);
    expect(out.fix!.added).toEqual(['N']);
    // a name given by the same correction to existing pavement does not stop the missing part from being added
    const both = applyAdmFix(D, { asof: '2026-12-01', rename: [{ from: 'L', to: 'N' }], add: [{ k: 'twy', ref: 'N', c: line([500, 200], [500, 450]) }] });
    expect(both.ways.filter(w => w.ref === 'N').map(w => w.x)).toEqual(['n', 'a']);
    expect(both.fix).toEqual({ asof: '2026-12-01', added: ['N'], named: [], dropped: 0 });
  });

  it('renames every stretch of a name, or only what lies inside a ring, cutting the way at its edge', () => {
    const all = applyAdmFix(D, { asof: '2026-12-01', rename: [{ from: 'L', to: 'L1' }] });
    expect(admTaxiways(all)).toEqual(['K', 'L1', 'M']);
    expect(all.fix!.named).toEqual(['L1']);
    // K west of x = 700 becomes K1: one way cut in two, 700 m and 1,300 m
    const part = applyAdmFix(D, { asof: '2026-12-01', rename: [{ from: 'K', to: 'K1', in: ring(-50, 150, 700, 250) }] });
    expect(refs(part)).toEqual(['twy:K1:700:n', 'twy:K:1300', 'twy:L:200', 'twy:M:200', 'twy:-:283', 'tl:-:600', 'tl:Old Lane:600']);
    expect(admWaysOf(part, 'K1').length).toBe(1);
    // two rings on the same taxiway, one after the other: K1 west, K2 in the middle, K east
    const two = applyAdmFix(D, { asof: '2026-12-01', rename: [{ from: 'K', to: 'K1', in: ring(-50, 150, 700, 250) }, { from: 'K', to: 'K2', in: ring(700, 150, 1200, 250) }] });
    expect(refs(two).slice(0, 3)).toEqual(['twy:K1:700:n', 'twy:K2:500:n', 'twy:K:800']);
    expect(two.fix!.named).toEqual(['K1', 'K2']);
  });

  it('names what the source drew without a name, inside a ring only, and can take a name away', () => {
    const out = applyAdmFix(D, { asof: '2026-12-01', rename: [{ from: '', to: 'P', in: ring(950, 150, 1250, 450) }, { from: 'M', to: '' }] });
    expect(refs(out)).toEqual(['twy:K:2000', 'twy:L:200', 'twy:-:200:n', 'twy:P:283:n', 'tl:-:600', 'tl:Old Lane:600']);
    expect(out.fix!.named).toEqual(['P']);                                     // a name taken away is not a name given
    expect(admNaming(out, P).unnamedM).toBe(200);
    // a lane called by a name is not "without a name": it is left alone
    const lanes = applyAdmFix(D, { asof: '2026-12-01', rename: [{ from: '', to: 'Q', in: ring(100, 450, 900, 700) }] });
    expect(refs(lanes).slice(-2)).toEqual(['tl:Q:600:n', 'tl:Old Lane:600']);
  });

  it('removes pavement that is no longer there, with the hold bar across it', () => {
    const out = applyAdmFix(D, { asof: '2026-12-01', drop: [{ in: ring(1400, -50, 1600, 150) }] });
    expect(refs(out)).toEqual(['twy:K:2000', 'twy:L:200', 'twy:M:50', 'twy:-:283', 'tl:-:600', 'tl:Old Lane:600']);   // M cut at the edge of the ring
    expect(out.ways.some(w => w.k === 'hold')).toBe(false);
    expect(out.ways.find(w => w.k === 'rwy')!.c).toEqual(WAYS[0].c);           // runways and aprons are never touched
    expect(out.fix!.dropped).toBe(1);
    // of one name only: the lane called "Old Lane" stays when only the nameless one is asked for
    const named = applyAdmFix(D, { asof: '2026-12-01', drop: [{ in: ring(100, 450, 900, 700), ref: '' }] });
    expect(refs(named).slice(-1)).toEqual(['tl:Old Lane:600']);
    expect(named.ways.some(w => w.k === 'hold')).toBe(true);
    // a ring that holds nothing changes nothing and is not counted
    expect(applyAdmFix(D, { asof: '2026-12-01', drop: [{ in: ring(5000, 5000, 5100, 5100) }] }).fix!.dropped).toBe(0);
  });

  it('aimed at a name, removes it with the nameless pieces beside it, and only while the source still has it', () => {
    // M, the nameless connector and the hold bar lie in the ring; K runs through it under its own name
    const big = ring(950, -50, 1600, 450);
    const out = applyAdmFix(D, { asof: '2026-12-01', drop: [{ in: big, ref: 'M', bare: true }] });
    expect(refs(out)).toEqual(['twy:K:2000', 'twy:L:200', 'tl:-:600', 'tl:Old Lane:600']);   // K, named otherwise, is whole
    expect(out.ways.some(w => w.k === 'hold')).toBe(false);
    expect(out.fix!.dropped).toBe(1);
    // without `bare`, the name alone: the connector and the bar stay
    const only = applyAdmFix(D, { asof: '2026-12-01', drop: [{ in: big, ref: 'M' }] });
    expect(refs(only)).toEqual(['twy:K:2000', 'twy:L:200', 'twy:-:283', 'tl:-:600', 'tl:Old Lane:600']);
    expect(only.ways.some(w => w.k === 'hold')).toBe(true);
    // the source has caught up (M is gone from it): nothing is taken away, not even the nameless pieces in the ring
    const caught: AdmData = { ...D, ways: WAYS.filter(w => w.ref !== 'M') };
    const later = applyAdmFix(caught, { asof: '2026-12-01', drop: [{ in: big, ref: 'M', bare: true }] });
    expect(later.ways).toEqual(caught.ways);
    expect(later.fix!.dropped).toBe(0);
    // M still in the source but elsewhere than in the ring: the same
    expect(applyAdmFix(D, { asof: '2026-12-01', drop: [{ in: ring(950, 250, 1300, 450), ref: 'M', bare: true }] }).ways).toEqual(D.ways);
  });

  it('a closure on a taxiway placed by hand is placed between the taxiways it meets', () => {
    // N leaves K between two of its points and ends on the apron lane; R leaves N half-way up: no point in common anywhere
    const out = applyAdmFix(D, { asof: '2026-12-01', add: [{ k: 'twy', ref: 'N', c: line([750, 200], [750, 500]) }, { k: 'twy', ref: 'R', c: line([750, 350], [950, 350]) }] });
    const T0 = Date.parse('2026-12-09T12:00:00Z');
    const notam = (id: string, text: string) => ({ id, category: 'TWY', text, intervals: [{ start: new Date(T0 - 3600_000).toISOString(), end: new Date(T0 + 3600_000).toISOString() }] }) as unknown as Notam;
    const cs = admClosures(out, [notam('N1/26', 'TWY N BTN TWY K AND TWY R CLSD'), notam('N2/26', 'TWY K BTN TWY L AND TWY N CLSD'), notam('N3/26', 'TWY N N OF TWY R CLSD'), notam('N4/26', 'TWY R CLSD')], T0);
    expect(cs.map(c => [c.notam, c.part, c.lines.reduce((s, l) => s + lengthOf(l), 0)])).toEqual([['N1/26', 'segment', 150], ['N2/26', 'segment', 250], ['N3/26', 'segment', 150], ['N4/26', 'whole', 200]]);
  });

  it('removes first, then renames, then adds', () => {
    const fix: AdmFix = {
      asof: '2026-12-01',
      drop: [{ in: ring(450, -50, 550, 150) }],
      rename: [{ from: 'L', to: 'L9' }],
      add: [{ k: 'twy', ref: 'L', c: line([600, 0], [600, 200]) }],
    };
    const out = applyAdmFix(D, fix);
    expect(refs(out).filter(r => /:L/.test(r))).toEqual(['twy:L9:50:n', 'twy:L:200:a']);
    expect(out.fix).toEqual({ asof: '2026-12-01', added: ['L'], named: ['L9'], dropped: 1 });
  });
});

describe('Corrections as sent by the server', () => {
  it('keeps well-formed lists, names in capitals', () => {
    const f = parseAdmFixes({ TEST: { asof: '2026-12-01', chart: '2026-10-29', add: [{ k: 'twy', ref: 'n', c: [-75, 45, -75.001, 45.001], w: 30 }], rename: [{ from: 'l', to: 'l1' }], drop: [{ in: ring(0, 0, 10, 10) }] } });
    expect(f.TEST.add).toEqual([{ k: 'twy', ref: 'N', c: [-75, 45, -75.001, 45.001], w: 30 }]);
    expect(f.TEST.rename).toEqual([{ from: 'L', to: 'L1' }]);
    expect(f.TEST.drop!.length).toBe(1);
    expect(f.TEST.chart).toBe('2026-10-29');
    // "with the nameless pieces beside it" goes with a name only
    const g = parseAdmFixes({ TEST: { asof: '2026-12-01', drop: [{ in: ring(0, 0, 10, 10), ref: 'm', bare: true }, { in: ring(0, 0, 10, 10), bare: true }, { in: ring(0, 0, 10, 10), ref: 'M', bare: 'yes' }] } });
    expect(g.TEST.drop!.map(x => [x.ref, x.bare])).toEqual([['M', true], [undefined, undefined], ['M', undefined]]);
  });
  it('leaves out what is malformed, never throws', () => {
    expect(parseAdmFixes(null)).toEqual({});
    expect(parseAdmFixes([1, 2])).toEqual({});
    expect(parseAdmFixes({ test: { asof: '2026-12-01' }, TEST: 'x', ABCD: { add: [] } })).toEqual({});
    const f = parseAdmFixes({ TEST: { asof: '2026-12-01', add: [{ k: 'rwy', ref: 'N', c: [1, 2, 3, 4] }, { k: 'twy', ref: 'N', c: [1, 2, 3] }, { k: 'twy', ref: 7, c: [1, 2, 3, 4] }], rename: [{ from: '', to: 'P' }, { from: 'A', to: 'B', in: [1, 2, 3] }, { from: 'A' }], drop: [{ in: [1, 2] }, {}] } });
    expect(f.TEST).toEqual({ asof: '2026-12-01', add: [], rename: [], drop: [] });   // naming the nameless needs a ring
    expect(applyAdmFix(D, f.TEST).fix).toEqual({ asof: '2026-12-01', added: [], named: [], dropped: 0 });
  });
});
