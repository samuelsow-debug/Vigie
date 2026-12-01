// Arrival fixes ("bedposts"): FAA public coordinates, the user's own entries, AADC counts.
import { describe, expect, it } from 'vitest';
import { AADC_FIXES_20261201, distNm, FAA_FIXES, faaDms, fixCounts, isFixName, parseLatLon, placeFixes } from '../shared/arrivalFixes';
import { getAirport } from '../src/airports';

describe('arrival fixes', () => {
  it('reads FAA coordinates as published', () => {
    expect(faaDms('45-12-19.00N 074-25-02.00W')).toEqual({ lat: 45.205278, lon: -74.417222 });
    expect(faaDms('49-27-48.00N 123-58-60.00W')).toEqual({ lat: 49.463333, lon: -123.983333 }); // 58'60" as published = 59'
    expect(() => faaDms('4512N 07425W')).toThrow(/bad FAA coordinate/);
  });

  it('every FAA position sits where a bedpost should: 25–60 NM from its airport', () => {
    for (const [icao, names] of Object.entries(AADC_FIXES_20261201)) {
      const ap = getAirport(icao)!;
      for (const n of names.filter(x => FAA_FIXES[x])) {
        const d = distNm({ lat: ap.lat, lon: ap.lon }, faaDms(FAA_FIXES[n].dms));
        expect(d, `${icao} ${n}`).toBeGreaterThan(25);
        expect(d, `${icao} ${n}`).toBeLessThan(60);
      }
    }
  });

  it('places the user’s entry first, then the FAA data; never guesses the rest', () => {
    const r = placeFixes(['BOXUM', 'LINNG', 'NUBER', 'RAGID', 'IMEBA', 'OTHER', 'AP'], { BOXUM: { lat: 43.9, lon: -79.1 }, LINNG: { lat: 43.3, lon: -79.35 } });
    expect(r.placed.map(p => `${p.name}:${p.src}`)).toEqual(['BOXUM:user', 'LINNG:user', 'NUBER:dp', 'IMEBA:nasr']);
    expect(r.missing).toEqual(['RAGID']);
    expect(isFixName('OTHER')).toBe(false);
    expect(isFixName('AP')).toBe(false);
  });

  it('reads positions typed in the usual forms, and refuses ambiguous ones', () => {
    const habbs = { lat: 45.205278, lon: -74.417222 };
    for (const s of ['N45 12 19 W074 25 02', '451219N 0742502W', '45°12\'19"N 74°25\'02"W', '45 12 19N 74 25 02W', 'N451219 W0742502', '451219N 742502W'])
      expect(parseLatLon(s), s).toEqual(habbs);
    expect(parseLatLon('45.2053 -74.4172')).toEqual({ lat: 45.2053, lon: -74.4172 });
    expect(parseLatLon('45.2053, -74.4172')).toEqual({ lat: 45.2053, lon: -74.4172 });
    expect(parseLatLon('4512.3N 07425.0W')).toEqual({ lat: 45.205, lon: -74.416667 });
    expect(parseLatLon('49 27 48N 123 59 00W')).toEqual({ lat: 49.463333, lon: -123.983333 });
    for (const s of ['', 'BOXUM', '45 12 19 74 25 02', '4512N', '45 72 19N 074 25 02W', '95.1 -74', 'N45 12 19 N074 25 02']) expect(parseLatLon(s), s).toBeNull();
  });

  it('counts arrivals per fix over the next hour from the 15-minute AADC buckets', () => {
    const b = (start: string, fix: Record<string, number>) => ({ start, fix });
    const buckets = [b('2026-12-01T11:45:00Z', { LINNG: 9 }), b('2026-12-01T12:00:00Z', { LINNG: 2, NUBER: 1 }), b('2026-12-01T12:45:00Z', { LINNG: 1 }), b('2026-12-01T13:00:00Z', { LINNG: 5 })];
    expect(fixCounts(buckets, Date.parse('2026-12-01T12:05:00Z'))).toEqual({ LINNG: 3, NUBER: 1 });
  });
});
