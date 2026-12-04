// Procedures and runway geometry (shared/procedures.ts) and the sealed private data (server/privateData.ts).
// Test data only: invented points near a made-up airport — the real chart data never appears in this repository.
import { describe, expect, it } from 'vitest';
import { createCipheriv, randomBytes } from 'node:crypto';
import { approachShortName, centreline, destination, distBrg, initialClimb, procKey, restrictionAt, restrictionText, rwyDir, selectProcedures, selectSids, trackEnd, withoutHidden, type AirportProcedures, type Sid } from '../shared/procedures';
import { unseal } from '../server/privateData';

const P: AirportProcedures = {
  source: 'test', var: -15,
  wpts: { AAAAA: [45, -74], BBBBB: [45.1, -73.9], CCCCC: [45.2, -73.8], DDDDD: [45.3, -73.9], EEEEE: [45.05, -73.95] },
  computed: ['EEEEE'],
  stars: [{
    id: 'TEST1', name: 'TEST ONE', code: 'AAAAA.TEST1', chart: 'X',
    trans: [{ name: 'AAAAA', pts: ['AAAAA', 'BBBBB'] }],
    routes: [{ rwys: ['06L', '06R'], pts: ['BBBBB', 'CCCCC'], trk: 237 }, { rwys: ['24L', '24R'], pts: ['BBBBB', 'DDDDD'], trk: 57 }],
    restr: { BBBBB: 'A11000', CCCCC: 'B4000 A3000 S210' }, restrRwy: { '06': { BBBBB: 'B9000 S220' } },
  }],
  iaps: [{ rwy: '06L', crs: 57, fixes: [{ n: 'EEEEE', role: 'FAF', alt: 'GP1520 A1500' }], procs: [{ name: 'ILS RWY 06L', missed: 'Climb.' }] },
    { rwy: '24R', crs: 237, fixes: [{ n: 'DDDDD', role: 'IF', alt: '3000' }], procs: [{ name: 'ILS RWY 24R', missed: 'Climb.' }] }],
};

describe('geodesy', () => {
  it('destination and distance/bearing agree both ways', () => {
    const a: [number, number] = [45.4678, -73.7423];
    const b = destination(a, 42.4, 12.5);
    const r = distBrg(a, b);
    expect(r.nm).toBeCloseTo(12.5, 6);
    expect(r.brg).toBeCloseTo(42.4, 4);
  });
  it('a charted magnetic track is drawn on its true bearing (variation 15°W)', () => {
    const a: [number, number] = [45, -74];
    expect(distBrg(a, trackEnd(a, 237, -15, 6)).brg).toBeCloseTo(222, 4);
  });
});

describe('extended centrelines', () => {
  it('leave the threshold opposite the landing heading, one tick per NM, longer every 5', () => {
    const thr: [number, number] = [45.461, -73.765];
    const c = centreline(thr, 42.6, 10);
    expect(distBrg(thr, c.line[1]).nm).toBeCloseTo(10, 6);
    expect(distBrg(thr, c.line[1]).brg).toBeCloseTo(222.6, 3);
    expect(c.ticks).toHaveLength(10);
    const len = (k: number) => distBrg(c.ticks[k][0], c.ticks[k][1]).nm;
    expect(len(0)).toBeCloseTo(0.36, 2);
    expect(len(4)).toBeCloseTo(0.7, 2);
  });
});

describe('procedures', () => {
  it('shows the routes and approaches of the arrival runways in use; all of them when asked or when the ATIS is unknown', () => {
    const use06 = selectProcedures(P, ['06L', '06R'], false);
    expect(use06.stars[0].routes.map(r => r.rwys.join())).toEqual(['06L,06R']);
    expect(use06.iaps.map(i => i.rwy)).toEqual(['06L']);
    expect(selectProcedures(P, ['24R'], false).iaps.map(i => i.rwy)).toEqual(['24R']);
    expect(selectProcedures(P, ['06L'], true).stars[0].routes).toHaveLength(2);
    expect(selectProcedures(P, [], false).stars[0].routes).toHaveLength(2);
    expect(selectProcedures(P, ['15'], false).stars).toEqual([]);
  });
  it('leaves out the STARs and runway approaches the user unticked, for that airport only', () => {
    const sel = selectProcedures(P, [], true);
    expect(withoutHidden(sel, 'CTST', [])).toBe(sel);
    const a = withoutHidden(sel, 'CTST', [procKey('star', 'CTST', 'TEST1'), procKey('iap', 'CTST', '24R')]);
    expect(a.stars).toEqual([]);
    expect(a.iaps.map(i => i.rwy)).toEqual(['06L']);
    const other = withoutHidden(sel, 'CTST', [procKey('star', 'CXXX', 'TEST1'), procKey('iap', 'CXXX', '06L')]);
    expect(other.stars).toHaveLength(1);
    expect(other.iaps).toHaveLength(2);
    expect(procKey('star', 'CYUL', 'CARTR5')).toBe('star:CYUL:CARTR5');
  });
  it('names approaches without their runway', () => {
    expect(approachShortName('ILS RWY 06L')).toBe('ILS');
    expect(approachShortName('ILS CAT II RWY 06L')).toBe('ILS CAT II');
    expect(approachShortName('RNAV (GNSS) Z RWY 24R')).toBe('RNAV (GNSS) Z');
    expect(approachShortName('LOC BC')).toBe('LOC BC');
  });
  it('a runway-direction restriction wins over the general one', () => {
    const s = P.stars[0];
    expect(restrictionAt(s, 'BBBBB', s.routes[0])).toBe('B9000 S220');
    expect(restrictionAt(s, 'BBBBB', s.routes[1])).toBe('A11000');
    expect(restrictionAt(s, 'CCCCC')).toBe('B4000 A3000 S210');
    expect(rwyDir('24L')).toBe('24');
  });
  it("a route's own restriction (its chart page) wins over the runway-direction and general ones", () => {
    const s = { ...P.stars[0], routes: [{ ...P.stars[0].routes[0], restr: { BBBBB: '@7000 S=220' } }, P.stars[0].routes[1]] };
    expect(restrictionAt(s, 'BBBBB', s.routes[0])).toBe('@7000 S=220');
    expect(restrictionAt(s, 'BBBBB', s.routes[1])).toBe('A11000');
    expect(restrictionAt(s, 'CCCCC', s.routes[0])).toBe('B4000 A3000 S210');
  });
  it('writes restrictions in each language', () => {
    expect(restrictionText('B4000 A3000 S210', 'en')).toBe('≤ 4,000 · ≥ 3,000 · max 210 kt');
    expect(restrictionText('@11000', 'en')).toBe('at 11,000');
    expect(restrictionText('BFL250', 'fr')).toBe('≤ FL250');
    expect(restrictionText('GP1520 A1500', 'fr')).toBe('alignement de descente 1 520 · ≥ 1 500');
    expect(restrictionText('3000', 'en')).toBe('3000');
    expect(restrictionText('@6000 S=210', 'en')).toBe('at 6,000 · at 210 kt');
    expect(restrictionText('B13000 A10000 S=250', 'fr')).toBe('≤ 13 000 · ≥ 10 000 · à 250 kt');
  });
});

// invented SIDs on the test airport: one jet RNAV SID with two runway groups and a transition, one non-jet, one vectors-only
const SID_J: Sid = {
  id: 'TSTJ1', name: 'TEST JET ONE', code: 'TSTJ1', chart: 'X-1', kind: 'RNAV', acft: 'jet', climb: 5000,
  rwys: [{ rwy: '06L', hdg: 57, to: 1000, hdg2: 57, vec: 'AAAAA', grad: [400, 2700] }, { rwy: '24R', hdg: 237, to: 1000, turn: 'L', hdg2: 235, vec: 'DDDDD' }],
  routes: [{ rwys: ['06L', '06R'], pts: ['AAAAA', 'BBBBB'] }, { rwys: ['24L', '24R'], pts: ['DDDDD', 'BBBBB'] }],
  trans: [{ name: 'CCCCC', pts: ['BBBBB', 'CCCCC'] }], restr: { CCCCC: 'BFL220' },
};
const SID_N: Sid = { ...SID_J, id: 'TSTN1', name: 'TEST PROP ONE', code: 'TSTN1', acft: 'nonjet', climb: 3000, routes: [{ rwys: ['06L', '06R', '24L', '24R'], pts: ['EEEEE'] }], trans: [], restr: {} };
const SID_V: Sid = { id: 'TSTV1', name: 'TEST VECTOR', code: 'TSTV1', chart: 'X-3', kind: 'VECTOR', rwys: [{ rwy: '06L', text: 'Depart hdg 057° (test).' }], routes: [], trans: [], restr: {} };
const PS: AirportProcedures = { ...P, sids: [SID_J, SID_N, SID_V] };

describe('SIDs', () => {
  it('draws the routes of the departure runways in use; every runway when asked or when none is known', () => {
    const r = (dep: string[], all = false) => selectSids(PS, 'CTST', dep, all).map(s => `${s.sid.id}:${s.routes.map(x => x.pts[0]).join('/')}`);
    expect(r(['24R'])).toEqual(['TSTJ1:DDDDD', 'TSTN1:EEEEE']);
    expect(r(['06L'])).toEqual(['TSTJ1:AAAAA', 'TSTN1:EEEEE']);
    expect(r(['24R'], true)).toEqual(['TSTJ1:AAAAA/DDDDD', 'TSTN1:EEEEE']);
    expect(r([])).toEqual(['TSTJ1:AAAAA/DDDDD', 'TSTN1:EEEEE']);
    expect(r(['15'])).toEqual([]);
  });
  it('never draws a vectors-only SID; keeps jet or non-jet SIDs on request; leaves out the ones unticked at that airport', () => {
    expect(selectSids(PS, 'CTST', [], true).map(s => s.sid.id)).not.toContain('TSTV1');
    expect(selectSids(PS, 'CTST', [], true, 'jet').map(s => s.sid.id)).toEqual(['TSTJ1']);
    expect(selectSids(PS, 'CTST', [], true, 'nonjet').map(s => s.sid.id)).toEqual(['TSTN1']);
    expect(selectSids(PS, 'CTST', [], true, 'all', [procKey('sid', 'CTST', 'TSTJ1')]).map(s => s.sid.id)).toEqual(['TSTN1']);
    expect(selectSids(PS, 'CTST', [], true, 'all', [procKey('sid', 'CXXX', 'TSTJ1')]).map(s => s.sid.id)).toEqual(['TSTJ1', 'TSTN1']);
    expect(selectSids(P, 'CTST', [], true)).toEqual([]);
    expect(procKey('sid', 'CYYZ', 'ANCOL5')).toBe('sid:CYYZ:ANCOL5');
  });
  it('initial climb: take-off heading, then the heading after the turn, on their true bearings, short and schematic', () => {
    const end: [number, number] = [45.47, -73.73];
    const [a, b, c] = initialClimb(end, SID_J.rwys[1], -15);
    expect(a).toEqual(end);
    expect(distBrg(a, b).brg).toBeCloseTo(222, 3);
    expect(distBrg(a, b).nm).toBeCloseTo(1.5, 6);
    expect(distBrg(b, c).brg).toBeCloseTo(220, 1);
    expect(distBrg(b, c).nm).toBeCloseTo(3, 6);
    const same = initialClimb(end, SID_J.rwys[0], -15);
    expect(distBrg(same[1], same[2]).brg).toBeCloseTo(42, 1);
    expect(initialClimb(end, SID_V.rwys[0], -15)).toEqual([]);
  });
});

describe('sealed private data', () => {
  const seal = (obj: unknown, key: Buffer) => {
    const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([c.update(Buffer.from(JSON.stringify(obj))), c.final()]);
    return { v: 1 as const, alg: 'aes-256-gcm' as const, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
  };
  it('opens with the right key only, and refuses a tampered file', () => {
    const key = randomBytes(32), s = seal({ TEST: P }, key);
    expect(unseal(s, key.toString('base64'))).toEqual({ TEST: P });
    expect(() => unseal(s, randomBytes(32).toString('base64'))).toThrow();
    expect(() => unseal({ ...s, data: Buffer.from('x' + s.data).toString('base64') }, key.toString('base64'))).toThrow();
    expect(() => unseal(s, 'short')).toThrow(/32 bytes/);
  });
});
