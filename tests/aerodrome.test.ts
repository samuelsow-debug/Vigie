// Airport diagram (1.43) — invented airport and NOTAMs: Overpass compaction, closures placed on the diagram.
import { describe, expect, it } from 'vitest';
import { ADM_V, admClosures, admV1, alignedEnds, bearingTo, inRing, runwayFor, runwayNamed, runwaysOf, admRadius, closedItems, compactOverpass, normRwy, overpassQuery, type AdmData } from '../shared/aerodrome';
import type { Notam } from '../shared/types';

// a straight runway 06/24 and a parallel taxiway A at 45° N, crossed by taxiways B, C and D (shared nodes)
const lat = (dy: number) => 45 + dy / 110_540, lon = (dx: number) => -75 + dx / (111_320 * Math.cos((45 * Math.PI) / 180));
const N = (id: number, x: number, y: number) => ({ id, x, y });
const nodes = [N(1, 0, 0), N(2, 3000, 0), // runway
  N(10, 0, 200), N(11, 600, 200), N(12, 1200, 200), N(13, 1800, 200), N(14, 2400, 200), N(15, 3000, 200), // taxiway A (B at 11, C at 13, D at 14)
  N(20, 600, 0), N(21, 600, 400), N(30, 1800, 0), N(31, 1800, 400), N(40, 2400, 200), N(41, 2400, 500)];
const way = (id: number, aeroway: string, ref: string, ids: number[], extra: Record<string, string> = {}) => ({
  type: 'way', id, nodes: ids, tags: { aeroway, ref, ...extra }, geometry: ids.map(i => { const n = nodes.find(x => x.id === i)!; return { lat: lat(n.y), lon: lon(n.x) }; }),
});
const OVERPASS = { elements: [
  way(100, 'runway', '06/24', [1, 2], { width: '60' }),
  way(101, 'taxiway', 'A', [10, 11, 12, 13]), way(102, 'taxiway', 'A', [13, 14, 15]),
  way(103, 'taxiway', 'B', [20, 11, 21]), way(104, 'taxiway', 'C', [30, 13, 31]), way(105, 'taxiway', 'D', [14, 41]),
  way(106, 'apron', '', [21, 31, 31, 21]),
] };
const D: AdmData = compactOverpass(OVERPASS, 'TEST', '2026-12-05T00:00:00Z');
const T0 = Date.parse('2026-12-05T12:00:00Z');
const notam = (id: string, text: string, category: string, start: number, end: number | null): Notam =>
  ({ id, category, text, intervals: [{ start: new Date(start).toISOString(), end: end == null ? null : new Date(end).toISOString() }] } as unknown as Notam);
const H = 3600_000;

describe('airport diagram', () => {
  it('Overpass query and search radius', () => {
    expect(overpassQuery(45, -75, 3500)).toContain('around:3500,45.00000,-75.00000');
    expect(admRadius({ lat: 45, lon: -75, runways: [{ ends: [{ lat: lat(0), lon: lon(3000) }] }] })).toBeGreaterThan(3500);
    expect(admRadius({ lat: 45, lon: -75, runways: [] })).toBe(1500);
  });
  it('compaction keeps the junctions (shared nodes) and drops points on straight lines', () => {
    const a = D.ways.filter(w => w.k === 'twy' && w.ref === 'A');
    expect(a.map(w => w.c.length / 2)).toEqual([3, 3]); // 10, 11 (B), 13 (C) | 13, 14 (D), 15 — node 12 dropped
    expect(D.ways.find(w => w.k === 'rwy')).toMatchObject({ ref: '06/24', w: 60 });
    expect(D.ways.filter(w => w.k === 'apron')[0].area).toBe(true);
  });
  it('reads what a NOTAM closes', () => {
    expect(closedItems('TWY A BTN TWY B AND TWY C CLSD.', 'TWY')).toEqual([{ kind: 'twy', ref: 'A', between: ['TWY B', 'TWY C'], restricted: false }]);
    expect(closedItems('TWY A CLSD BTN RWY 06/24 AND TWY D', 'TWY')).toEqual([{ kind: 'twy', ref: 'A', between: ['RWY 06/24', 'TWY D'], restricted: false }]);
    expect(closedItems('TWY A W OF TWY B CLSD', 'TWY')).toEqual([{ kind: 'twy', ref: 'A', side: ['W', 'TWY B'], restricted: false }]);
    expect(closedItems('TWY B, C AND TWY D CLSD', 'TWY').map(x => x.ref)).toEqual(['B', 'C', 'D']);
    // a whole taxiway listed before a part of another (form seen in a live NOTAM; letters invented)
    expect(closedItems('TWY Q1, TWY Q BTN TWY R AND TWY QA CLSD.', 'TWY')).toEqual([
      { kind: 'twy', ref: 'Q', between: ['TWY R', 'TWY QA'], restricted: false }, { kind: 'twy', ref: 'Q1', restricted: false }]);
    expect(closedItems('TWY K BTN TWY L AND TWY M AND TWY N EAST OF TWY K CLSD', 'TWY')).toEqual([
      { kind: 'twy', ref: 'K', between: ['TWY L', 'TWY M'], restricted: false }, { kind: 'twy', ref: 'N', side: ['E', 'TWY K'], restricted: false }]);
    expect(closedItems('TWY C CLSD TO ACFT WINGSPAN MORE THAN 118FT', 'TWY')[0].restricted).toBe(true);
    expect(closedItems('RWY 06/24 CLSD', 'RWY_CLOSURE')).toEqual([{ kind: 'rwy', ref: '06/24', restricted: false }]);
    expect(closedItems('TWY A NOT AUTH TO ACFT WITH WINGSPAN GREATER THAN 118FT', 'TWY')).toEqual([]);
    expect(normRwy('RWY 6/24')).toBe(normRwy('24/06'));
  });
  it('places a closure between two taxiways on that stretch only', () => {
    const [c] = admClosures(D, [notam('A1/26', 'TWY A BTN TWY B AND TWY C CLSD', 'TWY', T0 - H, T0 + H)], T0);
    expect(c).toMatchObject({ kind: 'twy', ref: 'A', state: 'now', part: 'segment' });
    const xs = c.lines[0].filter((_, i) => i % 2 === 0);
    expect(Math.min(...xs)).toBeCloseTo(lon(600), 5);
    expect(Math.max(...xs)).toBeCloseTo(lon(1800), 5);
  });
  it('between a runway and a taxiway; on one side of a taxiway; whole taxiways; runway', () => {
    const cs = admClosures(D, [
      notam('A2/26', 'TWY B BTN RWY 06/24 AND TWY A CLSD', 'TWY', T0 - H, T0 + H),
      notam('A3/26', 'TWY A W OF TWY B CLSD', 'TWY', T0 - H, null),
      notam('A4/26', 'TWY D CLSD', 'TWY', T0 - H, T0 + H),
      notam('A5/26', 'RWY 06/24 CLSD', 'RWY_CLOSURE', T0 - H, T0 + H),
    ], T0);
    const b = cs.find(c => c.notam === 'A2/26')!;
    expect(b.part).toBe('segment');
    expect(b.lines[0].filter((_, i) => i % 2).map(y => Math.round((y - 45) * 110_540))).toEqual([0, 200]);
    const w = cs.find(c => c.notam === 'A3/26')!;
    expect(w.part).toBe('segment');
    expect(Math.max(...w.lines.flat().filter((_, i) => i % 2 === 0))).toBeCloseTo(lon(600), 5);
    expect(cs.find(c => c.notam === 'A4/26')).toMatchObject({ part: 'whole', state: 'now' });
    expect(cs.find(c => c.notam === 'A5/26')).toMatchObject({ kind: 'rwy', part: 'whole' });
    expect(cs.find(c => c.notam === 'A5/26')!.lines).toHaveLength(1);
  });
  it('later today, restricted, not on the map, unplaced part, nothing beyond 24 h', () => {
    const cs = admClosures(D, [
      notam('B1/26', 'TWY D CLSD', 'TWY', T0 + 3 * H, T0 + 5 * H),
      notam('B2/26', 'TWY C CLSD TO ACFT WINGSPAN MORE THAN 118FT', 'TWY', T0 - H, null),
      notam('B3/26', 'TWY Q CLSD', 'TWY', T0 - H, T0 + H),
      notam('B6/26', 'TWY QX BTN TWY A AND TWY B CLSD', 'TWY', T0 - H, T0 + H),
      notam('B4/26', 'TWY A BTN TWY B AND TWY Z CLSD', 'TWY', T0 - H, T0 + H),
      notam('B5/26', 'TWY D CLSD', 'TWY', T0 + 30 * H, T0 + 32 * H),
    ], T0);
    expect(cs.map(c => [c.notam, c.state, c.part, c.lines.length > 0])).toEqual([
      ['B1/26', 'later', 'whole', true], ['B2/26', 'restricted', 'whole', true], ['B3/26', 'now', 'whole', false], ['B6/26', 'now', 'segment', false], ['B4/26', 'now', 'unplaced', true]]);
    expect(cs.find(c => c.notam === 'B6/26')?.where).toBe('BTN TWY A AND TWY B'); // not on the map, still says which part
    expect(cs[0].start).toBe(new Date(T0 + 3 * H).toISOString());
  });
  it('taxiways that meet without a common point: the stretch runs to where they cross or end on each other', () => {
    // K has points at its two ends only. L ends on it, M crosses it, N stops 3 m short of it, P stops 30 m short; Q leaves the top of M
    const c = (...p: Array<[number, number]>) => p.flatMap(([x, y]) => [lon(x), lat(y)]);
    const d: AdmData = { v: ADM_V, icao: 'TEST', fetchedAt: '2026-12-05T00:00:00Z', source: 'invented', ways: [
      { k: 'twy', ref: 'K', c: c([0, 1000], [2000, 1000]) }, { k: 'twy', ref: 'L', c: c([500, 1400], [500, 1000]) },
      { k: 'twy', ref: 'M', c: c([1200, 800], [1200, 1200]) }, { k: 'twy', ref: 'N', c: c([1700, 1300], [1700, 1003]) },
      { k: 'twy', ref: 'P', c: c([1900, 1300], [1900, 1030]) }, { k: 'twy', ref: 'Q', c: c([1200, 1200], [1500, 1200]) },
    ] };
    const cs = admClosures(d, [
      notam('J1/26', 'TWY K BTN TWY L AND TWY M CLSD', 'TWY', T0 - H, T0 + H),
      notam('J2/26', 'TWY K BTN TWY M AND TWY N CLSD', 'TWY', T0 - H, T0 + H),
      notam('J3/26', 'TWY M BTN TWY K AND TWY Q CLSD', 'TWY', T0 - H, T0 + H),
      notam('J4/26', 'TWY K E OF TWY M CLSD', 'TWY', T0 - H, T0 + H),
      notam('J5/26', 'TWY L BTN TWY K AND TWY M CLSD', 'TWY', T0 - H, T0 + H),
      notam('J6/26', 'TWY K BTN TWY L AND TWY P CLSD', 'TWY', T0 - H, T0 + H),
    ], T0);
    const span = (id: string, i: 0 | 1) => { const v = cs.find(x => x.notam === id)!.lines.flat().filter((_, j) => j % 2 === i).map(q => (i ? Math.round((q - 45) * 110_540) : Math.round((q + 75) * 111_320 * Math.cos((45 * Math.PI) / 180)))); return [Math.min(...v), Math.max(...v)]; };
    expect(cs.map(x => [x.notam, x.part])).toEqual([['J1/26', 'segment'], ['J2/26', 'segment'], ['J3/26', 'segment'], ['J4/26', 'segment'], ['J5/26', 'unplaced'], ['J6/26', 'unplaced']]);
    expect(span('J1/26', 0)).toEqual([500, 1200]);     // from the end of L to the crossing with M, neither a point of K
    expect(span('J2/26', 0)).toEqual([1200, 1700]);    // N, 3 m short, joins; the stretch stops abreast of it
    expect(span('J3/26', 1)).toEqual([1000, 1200]);    // M from where it crosses K to the point it shares with Q
    expect(span('J4/26', 0)).toEqual([1200, 2000]);
    // L never meets M, and P stops too far from K to count as joining it: the whole taxiway is shown, marked as such
    expect(span('J6/26', 0)).toEqual([0, 2000]);
  });
  it('without map data, closures are still listed', () => {
    expect(admClosures(null, [notam('C1/26', 'TWY A BTN TWY B AND TWY C CLSD', 'TWY', T0 - H, T0 + H)], T0)).toMatchObject([{ ref: 'A', part: 'segment', lines: [] }]);
  });
  it('the query asks for everything tagged as part of an aerodrome: nodes, ways, relations and pavement areas', () => {
    const q = overpassQuery(45, -75, 3500);
    expect(q).toContain('nwr["aeroway"](around:3500,45.00000,-75.00000)');
    expect(q).toContain('way["area:aeroway"](around:3500,45.00000,-75.00000)');
    expect(q).toContain('out body geom');
  });

  it('the fuller diagram (1.57): names, areas with holes, stands, gates, holding bars, the airport\'s own boundary', () => {
    // invented airport: the layout above, plus what the fuller extract reads
    const g = (...p: Array<[number, number]>) => p.map(([x, y]) => ({ lat: lat(y), lon: lon(x) }));
    const node = (id: number, x: number, y: number, tags: Record<string, string>) => ({ type: 'node', id, lat: lat(y), lon: lon(x), tags });
    const w = (id: number, tags: Record<string, string>, pts: Array<[number, number]>, ids?: number[]) => ({ type: 'way', id, tags, geometry: g(...pts), ...(ids ? { nodes: ids } : {}) });
    const box = (x0: number, y0: number, x1: number, y1: number): Array<[number, number]> => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
    const j = { elements: [
      ...OVERPASS.elements,
      w(200, { aeroway: 'taxiway', name: 'Q' }, [[3000, 200], [3000, 600]], [15, 50]),              // designator written as a name
      w(201, { aeroway: 'taxiway', name: 'Taxiway B6L', ref: 'B6L' }, [[600, 400], [900, 400]]),     // name repeating the reference
      w(202, { aeroway: 'taxilane', name: 'West Lane' }, [[0, 500], [400, 500]]),                    // a real name stays a name
      w(203, { aeroway: 'hangar', building: 'yes', name: 'Invented Air' }, box(1000, 600, 1200, 700)),
      w(204, { aeroway: 'aerodrome', icao: 'TEST' }, box(-500, -500, 3500, 1500)),
      w(205, { aeroway: 'aerodrome', icao: 'XXXX' }, box(5000, 5000, 6000, 6000)),                   // a neighbour
      w(206, { aeroway: 'apron' }, box(5200, 5200, 5400, 5400)),                                     // the neighbour's apron: dropped
      w(207, { aeroway: 'taxiway', ref: 'Z' }, [[5000, 5100], [5600, 5100]]),                        // a taxiway is never dropped
      w(208, { 'area:aeroway': 'runway', area: 'yes' }, box(0, -30, 3000, 30)),
      w(209, { aeroway: 'parking_position', ref: '7' }, [[1500, 620], [1500, 660]]),
      w(210, { aeroway: 'holding_position', 'holding_position:type': 'runway' }, [[1790, 100], [1810, 100]]),
      { type: 'relation', id: 300, tags: { type: 'multipolygon', aeroway: 'apron', name: 'Apron One' }, members: [
        { type: 'way', ref: 1, role: 'outer', geometry: g([2000, 600], [2600, 600], [2600, 1000]) },
        { type: 'way', ref: 2, role: 'outer', geometry: g([2000, 600], [2000, 1000], [2600, 1000]) },  // drawn the other way round
        { type: 'way', ref: 3, role: 'inner', geometry: g(...box(2200, 700, 2300, 800)) },
      ] },
      node(11, 600, 200, { aeroway: 'holding_position' }),                                           // on taxiway A (node 11)
      node(60, 2100, 650, { aeroway: 'parking_position', ref: 'S3' }),
      node(61, 2050, 600, { aeroway: 'gate', name: '12' }),
      node(62, 1100, 720, { aeroway: 'tower' }),
      node(63, 100, 100, { aeroway: 'windsock' }),                                                   // not drawn
      node(64, 5300, 5300, { aeroway: 'gate', ref: '99' }),                                          // the neighbour's gate: dropped
    ] };
    const d = compactOverpass(j, 'TEST', '2026-12-09T00:00:00Z', [lon(1500), lat(0)]);
    expect(d.v).toBe(ADM_V);
    const of = (k: string) => d.ways.filter(x => x.k === k);
    expect(of('twy').map(x => x.ref).sort()).toEqual(['A', 'A', 'B', 'B6L', 'C', 'D', 'Q', 'Z']);
    expect(of('twy').find(x => x.ref === 'B6L')!.name).toBeUndefined();
    expect(of('tl')).toMatchObject([{ ref: '', name: 'West Lane' }]);
    expect(of('bldg')).toMatchObject([{ name: 'Invented Air', area: true }]);
    expect(of('twr').map(x => x.c.length)).toEqual([2]);
    // the boundary tagged with the airport's code, and nothing of the neighbour's but its taxiway
    expect(of('bound').length).toBe(1);
    expect(inRing(lon(1500), lat(0), of('bound')[0].c)).toBe(true);
    expect(of('gate').map(x => x.ref)).toEqual(['12']);
    expect(of('stand').map(x => [x.ref, x.c.length / 2]).sort()).toEqual([['7', 2], ['S3', 1]]);
    // one apron from the two halves of the multipolygon, with its island; the plain apron of the layout is kept too
    const one = of('apron').find(x => x.name === 'Apron One')!;
    expect(one.h?.length).toBe(1);
    expect(inRing(lon(2100), lat(900), one.c)).toBe(true);
    expect(of('apron').length).toBe(2);
    expect(of('rwy').filter(x => x.area).length).toBe(1);
    // holding positions: the mapped line as it is; the point becomes a bar across taxiway A (23 m, north–south)
    const holds = of('hold');
    expect(holds.length).toBe(2);
    expect(holds.find(x => x.t === 'r')).toBeTruthy();
    const bar = holds.find(x => !x.t)!.c;
    expect(Math.abs(bar[0] - bar[2])).toBeLessThan(1e-6);                       // same longitude: across an east–west taxiway
    expect(Math.round(Math.abs(bar[1] - bar[3]) * 110_540)).toBe(23);
    // what a page of an earlier version is given: the five kinds it knows, without holes
    const old = admV1(d);
    expect(old.v).toBeUndefined();
    expect([...new Set(old.ways.map(x => x.k))].sort()).toEqual(['apron', 'rwy', 'tl', 'twy']);
    expect(old.ways.every(x => !('h' in x) && !('t' in x) && x.c.length >= 4)).toBe(true);
  });

  it('a taxiway named with a letter after its number (B6L) is read from a NOTAM', () => {
    expect(closedItems('TWY B6L CLSD', 'TWY')).toEqual([{ kind: 'twy', ref: 'B6L', restricted: false }]);
    expect(closedItems('TWY B6 BTN TWY B6L AND RWY 06L/24R CLSD', 'TWY')).toEqual([{ kind: 'twy', ref: 'B6', between: ['TWY B6L', 'RWY 06L/24R'], restricted: false }]);
  });

  it('runways as drawn: untagged pieces in line with a runway belong to it; matched to the bundled ends', () => {
    // invented airport at 45°N: runway 09/27 along x, 2000 m, with a 300 m untagged extension east and a 150 m
    // untagged piece west, an untagged piece 40 m off its axis (not part of it), and a runway mapped with no ref
    const k = 111_320 * Math.cos(45 * Math.PI / 180);
    const at = (x: number, y: number) => [-73 + x / k, 45 + y / 110_540];
    const line = (...p: Array<[number, number]>) => p.flatMap(([x, y]) => at(x, y));
    const d = { icao: 'TEST', fetchedAt: '', source: '', ways: [
      { k: 'rwy', ref: '09/27', w: 45, c: line([0, 0], [1000, 0], [2000, 0]) },
      { k: 'rwy', ref: '', c: line([2000, 0], [2300, 0]) },
      { k: 'rwy', ref: '', c: line([-150, 0], [-5, 0]) },
      { k: 'rwy', ref: '', c: line([500, 40], [900, 40]) },
      { k: 'rwy', ref: '', c: line([0, 1000], [1500, 2000]) },
      { k: 'twy', ref: 'A', c: line([0, 100], [2000, 100]) },
    ] } as unknown as AdmData;
    const rs = runwaysOf(d);
    const main = rs.find(r => r.ref === '27/9')!;
    expect(main.ways.sort()).toEqual([0, 1, 2]);
    const xs = main.ends.map(e => Math.round((e[0] + 73) * k)).sort((a, b) => a - b);
    expect(xs).toEqual([-150, 2300]);
    expect(rs.filter(r => r.ref === '').length).toBe(2); // the off-axis piece and the runway without a designator
    expect(runwayNamed(rs, '27')).toBe(main);
    expect(runwayNamed(rs, '9')).toBe(main);
    // bundled ends 30 m beside, named differently (re-designated runway): matched by position
    const end = (id: string, x: number, y: number) => ({ id, lon: at(x, y)[0], lat: at(x, y)[1] });
    expect(runwayFor(rs, end('10', 0, 30), end('28', 2000, 30))).toBe(main);
    expect(runwayFor(rs, end('05', 0, 300), end('23', 2000, 300))).toBeNull();
    // bundled ends 30 m beside and 60 m short: drawn at the diagram's ends, in the same order, with its bearing
    const al = alignedEnds(rs, { ...end('09', 60, 30), hdgTrue: 91 }, { ...end('27', 1940, 30), hdgTrue: 271 })!;
    expect(al.map(e => e.id)).toEqual(['09', '27']);
    expect(al.map(e => [Math.round((e.lon! + 73) * k), Math.round((e.lat! - 45) * 110_540)])).toEqual([[-150, 0], [2300, 0]]);
    expect(al.map(e => Math.round(e.hdgTrue!))).toEqual([90, 270]);
    expect(alignedEnds(rs, { ...end('05', 0, 300), hdgTrue: 90 }, { ...end('23', 2000, 300), hdgTrue: 270 })).toBeNull();
    expect(Math.round(bearingTo([45, -73], [46, -73]))).toBe(0);
    // with the bundled runway at hand (-160 m to 2010 m): the west piece is an extension, the east one (to 2300 m,
    // beyond the bundled end) is not taken as runway — a blast pad or stopway mapped as runway
    const bundled = [{ ends: [end('09', -160, 10), end('27', 2010, 10)] }];
    const clamped = runwaysOf(d, bundled).find(r => r.ref === '27/9')!;
    expect(clamped.ways.sort()).toEqual([0, 2]);
    expect(clamped.ends.map(e => Math.round((e[0] + 73) * k)).sort((a, b) => a - b)).toEqual([-150, 2000]);
    // a runway closure covers the whole runway as drawn, extensions included
    const cl = admClosures(d, [notam('R1/26', 'RWY 09/27 CLSD', 'RWY_CLOSURE', T0 - H, T0 + H)], T0);
    expect(cl[0].lines.length).toBe(1);
    expect(cl[0].lines[0].filter((_, i) => i % 2 === 0).map(x => Math.round((x + 73) * k)).sort((a, b) => a - b)).toEqual([-150, 2300]);
  });
});

