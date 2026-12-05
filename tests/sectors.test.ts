// ACC sectors layer (1.41) — helpers on invented data; gzipped sealed format.
import { createCipheriv, randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { unseal, type Sealed } from '../server/privateData';
import { bandHas, bandText, drawItems, inRing, labelPoint, levelText, searchSectors, sectorId, specId, type Poly, type SectorData } from '../shared/sectors';

const sq = (x: number, y: number, w: number): Poly => [[[x, y], [x + w, y], [x + w, y + w], [x, y + w], [x, y]]];
const DATA: SectorData = {
  title: 'TEST SECTORS', volume: 'VOLUME 1 | 1 JANUARY 2026',
  firs: [{
    id: 'CZZZ', doc: 'TEST DOC', outline: [sq(0, 0, 10)],
    specialties: [
      { name: 'NORTH HIGH', area: [sq(0, 5, 10)], sectors: [
        { code: 'AA', name: 'ALPHA', effective: '1 JANUARY 2026', freq: ['132.1 Testville'], layers: [{ band: '29000-60000', lo: 29000, hi: 60000, polys: [sq(0, 5, 5)] }] },
        { code: 'BB', name: 'BRAVO', effective: null, freq: [], layers: [
          { band: '00000-12999', lo: 0, hi: 12999, polys: [sq(5, 5, 5)] }, { band: '13000-28999', lo: 13000, hi: 28999, polys: [sq(5, 6, 4)] }] },
      ] },
      { name: 'SOUTH LOW', area: [sq(0, 0, 10)], sectors: [{ code: null, name: 'TEST MTCA', effective: null, freq: ['123.4'], layers: [{ band: null, lo: null, hi: null, polys: [sq(1, 1, 2)] }] }] },
    ],
  }],
};

describe('ACC sectors', () => {
  it('levels and bands: SFC, feet below 18,000, flight levels above', () => {
    expect(levelText(0)).toBe('SFC');
    expect(levelText(12999)).toBe('12,999 ft');
    expect(levelText(18000)).toBe('FL180');
    expect(levelText(6000)).toBe('6,000 ft');
    expect(bandText({ band: '00000-12999', lo: 0, hi: 12999 })).toBe('SFC–12,999 ft');
    expect(bandText({ band: '13000-28999', lo: 13000, hi: 28999 })).toBe('13,000 ft–FL289'); // below FL290: never rounded up
    expect(bandText({ band: '21001-28999', lo: 21001, hi: 28999 })).toBe('FL210–FL289');
    expect(bandText({ band: '29000-60000', lo: 29000, hi: 60000 })).toBe('FL290–FL600');
    expect(bandText({ band: null, lo: null, hi: null })).toBe('');
  });
  it('level filter: inclusive limits; bands without levels always shown', () => {
    expect(bandHas({ lo: 29000, hi: 60000 }, 29000)).toBe(true);
    expect(bandHas({ lo: 29000, hi: 60000 }, 28000)).toBe(false);
    expect(bandHas({ lo: null, hi: null }, 5000)).toBe(true);
    expect(bandHas({ lo: 0, hi: 12999 }, null)).toBe(true);
  });
  it('draws exactly what is ticked: FIR outline, specialty outline, sector bands at the level', () => {
    const fir = 'CZZZ', bravo = sectorId(fir, 'NORTH HIGH', { code: 'BB', name: 'BRAVO' });
    expect(bravo).toBe('CZZZ|NORTH HIGH|BB BRAVO');
    const all = drawItems(DATA, new Set([fir, specId(fir, 'SOUTH LOW'), bravo]), null);
    expect(all.map(i => [i.kind, i.band?.band ?? null])).toEqual([['fir', null], ['sector', '00000-12999'], ['sector', '13000-28999'], ['spec', null]]);
    expect(all.find(i => i.kind === 'spec')?.color).not.toBe(all.find(i => i.kind === 'sector')?.color);
    const fl200 = drawItems(DATA, new Set([bravo]), 20000);
    expect(fl200.map(i => i.band?.band)).toEqual(['13000-28999']);
    expect(drawItems(DATA, new Set(), null)).toEqual([]);
  });
  it('search by sector code, name, specialty, FIR or frequency', () => {
    expect([...searchSectors(DATA, 'bravo')!.sectors]).toEqual(['CZZZ|NORTH HIGH|BB BRAVO']);
    expect([...searchSectors(DATA, '132.1')!.sectors]).toEqual(['CZZZ|NORTH HIGH|AA ALPHA']);
    expect([...searchSectors(DATA, 'south')!.specs]).toEqual(['CZZZ|SOUTH LOW']);
    expect(searchSectors(DATA, '  ')).toBeNull();
  });
  it('label point inside the polygon, also for a U shape whose centroid falls outside', () => {
    const u: Poly = [[[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3], [0, 0]]];
    const p = labelPoint([u])!;
    expect(inRing(p, u[0])).toBe(true);
    expect(labelPoint([])).toBeNull();
  });
  it('sealed data can be gzipped before encryption (large files)', () => {
    const key = randomBytes(32), iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([c.update(gzipSync(Buffer.from(JSON.stringify(DATA)))), c.final()]);
    const sealed: Sealed = { v: 1, alg: 'aes-256-gcm', z: 'gzip', iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
    expect(unseal(sealed, key.toString('base64'))).toEqual(DATA);
  });
});
