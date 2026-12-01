// Arrival fixes ("bedposts"): FAA public coordinates, the user's own entries, AADC counts.
import { describe, expect, it } from 'vitest';
import { AADC_FIXES_20261201, bedpostList, parseNocPositions, placeBedposts, pointPos, distNm, FAA_FIXES, faaDms, fixCounts, isFixName, NOC_BEDPOSTS, parseLatLon, parseNameList, parsePositionLines, placeFixes } from '../shared/arrivalFixes';
import { getAirport } from '../src/airports';

describe('arrival fixes', () => {
  it('reads FAA coordinates as published', () => {
    expect(faaDms('45-12-19.00N 074-25-02.00W')).toEqual({ lat: 45.205278, lon: -74.417222 });
    expect(faaDms('49-27-48.00N 123-58-60.00W')).toEqual({ lat: 49.463333, lon: -123.983333 }); // 58'60" as published = 59'
    expect(() => faaDms('4512N 07425W')).toThrow(/bad FAA coordinate/);
  });

  it('every FAA position sits within reach of its airport (the IMPACT FOUR start, Watertown VOR, is 133 NM out)', () => {
    const lists = Object.entries(AADC_FIXES_20261201).concat(Object.entries(NOC_BEDPOSTS).map(([k, v]) => [k, v.map(b => b.fix ?? b.name)] as [string, string[]]));
    for (const [icao, names] of lists) {
      const ap = getAirport(icao)!;
      for (const n of names.filter(x => FAA_FIXES[x])) {
        const d = distNm({ lat: ap.lat, lon: ap.lon }, faaDms(FAA_FIXES[n].dms));
        expect(d, `${icao} ${n}`).toBeGreaterThan(20);
        expect(d, `${icao} ${n}`).toBeLessThan(140);
      }
    }
  });

  it('NOC bedposts (1 Dec 2026): CYYZ ten, CYUL six with spoken names and directions; CARTR not taken from the US fix of that name', () => {
    expect(NOC_BEDPOSTS.CYYZ.map(b => b.name)).toEqual(['BOXUM', 'DUVOS', 'IMEBA', 'LINNG', 'NAKBO', 'NUBER', 'RAGID', 'UDNOX', 'VERKO', 'VIBLI']);
    expect(NOC_BEDPOSTS.CYUL.map(b => `${b.name}${b.spoken ? '/' + b.spoken : ''}${b.dir ? ' ' + b.dir : ''}${b.fix ? ' @' + b.fix : ''}`)).toEqual(['ALOET NW', 'CARTR/CARTER S/SE @LATTS', 'HABBS W', 'IMPAC/IMPACT SW @ART', 'LFLER/LAFLEUR N/NW @EMPEK', 'OMBRE']);
    const yyz = placeBedposts(NOC_BEDPOSTS.CYYZ), yul = placeBedposts(NOC_BEDPOSTS.CYUL);
    // CYYZ: arrivals tied to an AADC fix by their chart code are drawn there; without the NOC positions BOXUM and RAGID are unknown
    expect(NOC_BEDPOSTS.CYYZ.filter(b => b.fix).map(b => `${b.code}`)).toEqual(['BOXUM.DUVOS4', 'NUBER.NAKBO6', 'RAGID.UDNOX5', 'LINNG.VERKO1', 'IMEBA.VIBLI6']);
    expect(NOC_BEDPOSTS.CYYZ.filter(b => b.fix).every(b => b.code!.startsWith(`${b.fix}.`))).toBe(true);
    expect(yyz.placed.map(p => `${p.name}@${p.point}`)).toEqual(['IMEBA@IMEBA', 'LINNG@LINNG', 'NAKBO@NUBER', 'NUBER@NUBER', 'VERKO@LINNG', 'VIBLI@IMEBA']);
    expect(yyz.missing).toEqual(['BOXUM', 'DUVOS', 'RAGID', 'UDNOX']);
    // CYUL: the three arrival procedures are drawn at the point they start from, all in the FAA data
    expect(yul.placed.map(p => `${p.name}@${p.point}:${p.src}`)).toEqual(['ALOET@ALOET:dp', 'CARTR@LATTS:nasr', 'HABBS@HABBS:nasr', 'IMPAC@ART:nasr', 'LFLER@EMPEK:nasr', 'OMBRE@OMBRE:dp']);
    expect(yul.missing).toEqual([]);
    expect(FAA_FIXES.CARTR).toBeUndefined();
  });

  it('positions: the user’s entry › NOC server positions › FAA data', () => {
    const noc = parseNocPositions({ boxum: { lat: 44.1, lon: -80.2 }, LINNG: { lat: 43.3, lon: -79.3 } }); // test values
    const r = placeBedposts(NOC_BEDPOSTS.CYYZ, { LINNG: { lat: 43.31, lon: -79.36 } }, noc);
    expect(r.placed.map(p => `${p.name}:${p.src}`)).toEqual(['BOXUM:noc', 'DUVOS:noc', 'IMEBA:nasr', 'LINNG:user', 'NAKBO:dp', 'NUBER:dp', 'VERKO:user', 'VIBLI:nasr']);
    expect(r.missing).toEqual(['RAGID', 'UDNOX']);
    expect(pointPos('VERKO', {}, { VERKO: { lat: 43.6, lon: -79.55 } })).toEqual({ lat: 43.6, lon: -79.55, src: 'noc' });
    expect(pointPos('VERKO')).toBeNull();
    expect(() => parseNocPositions({ BOXUM: { lat: '44' } })).toThrow(/bad entry/);
    expect(() => parseNocPositions([1])).toThrow();
  });

  it('which list: the user’s own › NOC › live AADC › AADC of 1 Dec 2026', () => {
    expect(bedpostList('CYYZ', {}, ['LINNG'])!.from).toBe('noc');
    expect(bedpostList('CYYZ', { CYYZ: ['LINNG', 'BOXUM', 'ZZZZZ'] }, null)).toEqual({ list: [{ name: 'LINNG' }, { name: 'BOXUM', proc: 'BOXUM SEVEN', code: 'BOXUM.BOXUM7' }, { name: 'ZZZZZ' }], from: 'user' });
    expect(bedpostList('CYUL', { CYUL: ['CARTR'] }, null)!.list).toEqual([{ name: 'CARTR', spoken: 'CARTER', dir: 'S/SE', proc: 'CARTER FIVE', fix: 'LATTS' }]); // keeps what the NOC list says about it
    expect(bedpostList('CYVR', {}, ['EGRET', 'AP', 'OTHER'])).toEqual({ list: [{ name: 'EGRET' }], from: 'live' });
    expect(bedpostList('CYVR', {}, null)!.from).toBe('snapshot');
    expect(bedpostList('CYOW', {}, null)).toBeNull();
  });

  it('reads an edited list and pasted CFS lines', () => {
    expect(parseNameList('boxum, DUVOS;imeba  BOXUM')).toEqual({ names: ['BOXUM', 'DUVOS', 'IMEBA'], bad: [] });
    expect(parseNameList('BOX UM LINNG').bad).toEqual(['BOX', 'UM']);
    expect(parsePositionLines('BOXUM 43 55 00N 079 00 00W\n\nduvos: N44 10 00 W079 50 00\nRAGID somewhere\nIMEBA 44.25 -79.05')).toEqual({
      ok: [{ name: 'BOXUM', lat: 43.916667, lon: -79 }, { name: 'DUVOS', lat: 44.166667, lon: -79.833333 }, { name: 'IMEBA', lat: 44.25, lon: -79.05 }],
      bad: ['RAGID somewhere'],
    });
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
