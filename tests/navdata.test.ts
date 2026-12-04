// Waypoints & navaids (shared/navdata.ts). All records are invented.
import { describe, expect, it } from 'vitest';
import {
  dahExpired, distNm, dmsText, F_CA, F_COMP, F_HI, F_LO, faaNavaidsToWire, faaPointKind, faaPointsToWire, findNav, inStrata, mergeNavdata,
  navaidTypeFromClass, parseFaaDms, type DahNavdata, type FaaNavdata, type OaNavdata,
} from '../shared/navdata';

describe('FAA records', () => {
  it('point kinds and navaid types from the FAA codes', () => {
    expect(['WPT', 'RNAV', 'NRS', 'RPT', 'MRPT', 'OTHER', 'CNF', null].map(faaPointKind)).toEqual(['rnav', 'rnav', 'rnav', 'fix', 'fix', 'fix', 'cnf', 'fix']);
    expect(['H-VORTACW', 'L-VORW/DME', 'H-VORW', 'T-TACAN', 'L-DME', 'H-DME', 'MHW', 'HW/LOM', 'H', 'MHW/DME', '', 'FAN MARKER'].map(navaidTypeFromClass))
      .toEqual(['VORTAC', 'VORDME', 'VOR', 'TACAN', 'DME', 'DME', 'NDB', 'NDB', 'NDB', 'NDBDME', null, null]);
  });
  it('reads the FAA degree-minute-second text', () => {
    expect(parseFaaDms('43-30-00.000N')).toBe(43.5);
    expect(parseFaaDms('076-15-00.000W')).toBe(-76.25);
    expect(parseFaaDms('bad')).toBeNull();
  });
  it('keeps only points charted low or high, once each, with their flags', () => {
    const w = faaPointsToWire([
      { attributes: { IDENT: 'AAAAA', TYPE_CODE: 'WPT', REPATC: 'C-High', COUNTRY: 'UNITED STATES', US_LOW: 0, US_HIGH: 1 }, geometry: { x: -70.123456, y: 40.654321 } },
      { attributes: { IDENT: 'AAAAA', TYPE_CODE: 'WPT', REPATC: 'C-High', COUNTRY: 'UNITED STATES', US_LOW: 0, US_HIGH: 1 }, geometry: { x: -70.123456, y: 40.654321 } },
      { attributes: { IDENT: 'BBBBB', TYPE_CODE: 'RPT', REPATC: 'R', COUNTRY: 'Canada', US_LOW: 1, US_HIGH: 1, LATITUDE: '45-00-00.000N', LONGITUDE: '070-30-00.000W' }, geometry: null },
      { attributes: { IDENT: 'CCCCC', TYPE_CODE: 'RPT', US_LOW: 0, US_HIGH: 0 }, geometry: { x: -71, y: 41 } },
      { attributes: { IDENT: 'DDDDD', TYPE_CODE: 'CNF', AK_LOW: 1 }, geometry: { x: -150, y: 61 } },
    ]);
    expect(w).toEqual([
      ['AAAAA', 40.65432, -70.12346, F_HI | F_COMP, 'r'],
      ['BBBBB', 45, -70.5, F_LO | F_HI | F_CA, 'f'],
      ['DDDDD', 61, -150, F_LO, 'c'],
    ]);
  });
  it('navaids: closed ones left out, frequency and channel from the components', () => {
    const w = faaNavaidsToWire([
      { attributes: { GLOBAL_ID: '{G1}', IDENT: 'AAA', CLASS_TXT: 'L-VORW/DME', NAME_TXT: 'ALPHA', COUNTRY: 'UNITED STATES', STATUS: 'IFR', US_LOW: 1 }, geometry: { x: -70, y: 40 } },
      { attributes: { GLOBAL_ID: '{G2}', IDENT: 'BB', CLASS_TXT: 'HW', NAME_TXT: 'BRAVO', COUNTRY: 'Canada', STATUS: 'IFR', US_LOW: 1 }, geometry: { x: -71, y: 41 } },
      { attributes: { GLOBAL_ID: '{G3}', IDENT: 'CCC', CLASS_TXT: 'H-VORTACW', NAME_TXT: 'CHARLIE', STATUS: 'DECOMM', US_HIGH: 1 }, geometry: { x: -72, y: 42 } },
      { attributes: { GLOBAL_ID: '{G4}', IDENT: 'DDD', CLASS_TXT: 'H-VORTACW', NAME_TXT: 'DELTA', STATUS: 'IFR', US_LOW: 0, US_HIGH: 0 }, geometry: { x: -73, y: 43 } },
    ], [
      { attributes: { NAVSYS_ID: 'g1', FREQUENCY: 112.3, CHANNEL: null } }, { attributes: { NAVSYS_ID: 'G1', FREQUENCY: null, CHANNEL: '70X' } },
      { attributes: { NAVSYS_ID: 'G2', FREQUENCY: 251.0 } },
    ]);
    expect(w).toEqual([
      ['AAA', 'ALPHA', 'VORDME', 40, -70, F_LO, '112.30', '70X'],
      ['BB', 'BRAVO', 'NDB', 41, -71, F_LO | F_CA, '251', null],
    ]);
  });
});

const FAA: FaaNavdata = {
  updated: '2026-10-29',
  points: [
    ['QAAAA', 50, -80, F_LO | F_HI | F_CA, 'r'],
    ['QBBBB', 51, -81, F_HI | F_CA, 'r'],
    ['QCCCC', 40, -100, F_LO, 'f'],
  ],
  navaids: [['QQA', 'QUEBEC ALPHA', 'VORDME', 46, -72, F_LO | F_HI | F_CA, '115.00', '97X']],
};
const DAH: DahNavdata = {
  issue: 999, effective: '2026-01-01', next: '2026-02-26',
  fixes: [
    ['QAAAA', 'ON', 50.001, -80.001],   // same point as the FAA one, slightly different position
    ['QDDDD', 'QC', 47, -73],           // DAH only
    ['QCCCC', 'MB', 55, -100],          // same name, far away: a different point
  ],
  navaids: [
    ['Testford', 'ON', 'VOR', 48.0005, -76.0005],  // matches the OurAirports VOR/DME
    ['Lonely', 'QC', 'NDB', 49, -77],              // in no other source
    ['Mixup', 'ON', 'VOR', 47.5, -75.0001],         // only an NDB there: not the same aid
  ],
};
const OA: OaNavdata = {
  source: 'test', read: '2026-12-04',
  navaids: [
    ['QQA', 'Quebec Alpha', 'VORDME', 46.001, -72.001, 3, '115.00', '097X'], // the FAA copy is kept
    ['TF', 'Testford', 'VORDME', 48, -76, 3, '116.30', '110X'],
    ['MX', 'Mixup', 'NDB', 47.5, -75, 1, '300', null],
  ],
};

describe('merge', () => {
  const m = mergeNavdata(FAA, DAH, OA);
  it('DAH position wins for a point both list; DAH-only points added; same name far away stays separate', () => {
    const a = m.points.find(p => p.id === 'QAAAA')!;
    expect([a.lat, a.lon, a.src, a.lo, a.hi]).toEqual([50.001, -80.001, 'dah+faa', true, true]);
    expect(a.diffNm).toBeCloseTo(distNm(50, -80, 50.001, -80.001), 3);
    expect(m.points.find(p => p.id === 'QDDDD')).toMatchObject({ src: 'dah', lo: true, hi: false, ca: true });
    expect(m.points.filter(p => p.id === 'QCCCC').map(p => p.src).sort()).toEqual(['dah', 'faa']);
    expect(m.counts).toMatchObject({ faaPts: 3, dahFixes: 3, both: 1 });
  });
  it('navaids: FAA copy kept over OurAirports, DAH confirms by type and distance, unmatched DAH aids added', () => {
    expect(m.navaids.filter(n => n.id === 'QQA')).toHaveLength(1);
    expect(m.navaids.find(n => n.id === 'QQA')!.src).toBe('faa');
    expect(m.navaids.find(n => n.id === 'TF')).toMatchObject({ src: 'oa', dah: true, lat: 48.0005, lon: -76.0005 });
    expect(m.navaids.find(n => n.name === 'Lonely')).toMatchObject({ id: null, src: 'dah', type: 'NDB' });
    expect(m.navaids.find(n => n.id === 'MX')).toMatchObject({ dah: false, lat: 47.5 });
    expect(m.navaids.find(n => n.name === 'Mixup' && n.src === 'dah')).toMatchObject({ type: 'VOR' });
    expect(m.counts).toMatchObject({ faaNav: 1, oaNav: 2, dahConfirmed: 1, dahNav: 2 });
  });
  it('works with any source missing', () => {
    expect(mergeNavdata(null, null, OA).navaids).toHaveLength(3);
    expect(mergeNavdata(null, DAH, null).points).toHaveLength(3);
    expect(mergeNavdata(FAA, null, null).points).toHaveLength(3);
  });
  it('structure filter, find, expiry, coordinates', () => {
    expect(m.points.filter(p => inStrata(p, 'hi')).map(p => p.id).sort()).toEqual(['QAAAA', 'QBBBB']);
    expect(m.points.filter(p => inStrata(p, 'lo')).length).toBe(4);
    expect(findNav(m, 'qa').map(x => x.id)).toEqual(['QAAAA']);
    expect(findNav(m, 'qqa')[0]).toMatchObject({ id: 'QQA', label: 'QQA QUEBEC ALPHA VORDME' });
    expect(findNav(m, 'test').map(x => x.id)).toEqual(['TF']);
    expect(dahExpired(DAH, Date.parse('2026-02-26T09:00:00Z'))).toBe(false);
    expect(dahExpired(DAH, Date.parse('2026-02-26T09:01:00Z'))).toBe(true);
    expect(dmsText(45.5, true)).toBe(`N45°30'00.0"`);
    expect(dmsText(-73.75, false)).toBe(`W073°45'00.0"`);
    expect(dmsText(44.99999999, true)).toBe(`N45°00'00.0"`);
  });
});
