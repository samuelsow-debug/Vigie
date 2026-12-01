// Gander FIRs (CZQX) from NAV CANADA's Designated Airspace Handbook, edition 29 OCT 2026, §3.7.1-1 and §3.7.2-1.
import { describe, expect, it } from 'vitest';
import { dahPoint, GANDER_DOMESTIC_DAH, GANDER_OCEANIC_DAH, ganderFirFeatures, withGander } from '../shared/ganderFir';
import { canadianFirs, firAt } from '../src/kml';
import { boundaryLabel } from '../src/views/firLabelGeom';

type P = [number, number];
const cross = (o: P, a: P, b: P) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const segsCross = (a: P, b: P, c: P, d: P) => cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;

describe('Gander FIRs from the DAH', () => {
  it('reads DAH coordinates (degrees, minutes, seconds) into GeoJSON [lon, lat]', () => {
    expect(dahPoint(`N58°28'16.00" W060°21'04.00"`)).toEqual([-60.351111, 58.471111]);
    expect(dahPoint(`N45°00'00.00" W030°00'00.00"`)).toEqual([-30, 45]);
    expect(dahPoint(`N44°26'48.00" W056°03'06.00"`)).toEqual([-56.051667, 44.446667]);
    expect(() => dahPoint('4500N 03000W')).toThrow(/bad DAH coordinate/);
  });

  it('both areas close on their point of beginning and never cross themselves (catches a mistyped point)', () => {
    for (const pts of [GANDER_OCEANIC_DAH, GANDER_DOMESTIC_DAH]) {
      const r = pts.map(dahPoint);
      expect(r[0]).toEqual(r[r.length - 1]);
      for (let i = 0; i < r.length - 1; i++)
        for (let j = i + 2; j < r.length - 1; j++) {
          if (i === 0 && j === r.length - 2) continue; // first and last edges meet at the start point
          expect(segsCross(r[i], r[i + 1], r[j], r[j + 1]), `edges ${i} and ${j}`).toBe(false);
        }
    }
  });

  it('domestic and oceanic share the same boundary from 45N 051W to 5828N 06021W, as the DAH describes it', () => {
    const shared = [`N45°00'00.00" W051°00'00.00"`, `N49°00'00.00" W051°00'00.00"`, `N53°00'00.00" W054°00'00.00"`, `N57°00'00.00" W059°00'00.00"`, `N58°28'16.00" W060°21'04.00"`];
    for (const p of shared) {
      expect(GANDER_OCEANIC_DAH).toContain(p);
      expect(GANDER_DOMESTIC_DAH).toContain(p);
    }
  });

  it('named along their boundaries like ForeFlight', () => {
    expect(ganderFirFeatures().map(f => boundaryLabel(f.properties ?? {}, 'FIR'))).toEqual(['GANDER OCEANIC (CZQX)', 'GANDER DOMESTIC (CZQX)']);
  });

  it('places mid-Atlantic, St. John’s and Gander in CZQX; east of 30W and south of 45N are outside', () => {
    const firs = canadianFirs(withGander({ type: 'FeatureCollection', features: [] }) as Parameters<typeof canadianFirs>[0]);
    expect(firAt([-45, 50], firs)).toBe('CZQX'); // oceanic
    expect(firAt([-52.752, 47.619], firs)).toBe('CZQX'); // St. John's
    expect(firAt([-54.568, 48.937], firs)).toBe('CZQX'); // Gander
    expect(firAt([-25, 50], firs)).toBeNull(); // Shanwick side
    expect(firAt([-45, 43], firs)).toBeNull(); // Santa Maria / New York side
  });

  it('adds Gander to the FAA FIR data and replaces, never doubles, a CZQX FIR the FAA might publish later', () => {
    const faa: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { IDENT: 'CZQM', NAME: 'MONCTON FIR', TYPE_CODE: 'FIR' }, geometry: { type: 'Polygon', coordinates: [[[-70, 44], [-60, 44], [-60, 50], [-70, 44]]] } },
        { type: 'Feature', properties: { IDENT: 'CZQX', NAME: 'GANDER FIR', TYPE_CODE: 'FIR' }, geometry: { type: 'Polygon', coordinates: [[[-50, 50], [-40, 50], [-40, 55], [-50, 50]]] } },
      ],
    };
    const out = withGander(faa);
    expect(out.features.map(f => f.properties?.NAME)).toEqual(['MONCTON FIR', 'GANDER OCEANIC FIR', 'GANDER DOMESTIC FIR']);
    expect(out.features.slice(1).every(f => /DAH/.test(String(f.properties?.SOURCE)))).toBe(true);
  });
});
