// Runway surface condition reports (shared/rsc.ts, extractRsc in shared/notam.ts). Report texts follow NAV CANADA's
// published RSC NOTAM examples; runway numbers and values are illustrative.
import { describe, expect, it } from 'vitest';
import { decodeThirds, depthMm, rscCovers, summarizeRsc, surfaceClass } from '../shared/rsc';
import { extractRsc } from '../shared/notam';
import { guessCondition } from '../shared/wind';
import type { Notam } from '../shared/types';

const notam = (text: string) => ({ id: 'X1', category: 'RSC', text } as unknown as Notam);

describe('RSC reports', () => {
  it('reads each runway block: codes, thirds, remarks and validity — also a runway reported as a whole', () => {
    const r = extractRsc(notam(`RSC 05 3/5/3 30 PCT 1/8IN DRY SNOW, 50 PCT 1/8IN SLUSH, 40 PCT 1/8IN DRY SNOW. 175FT WIDTH. CHEMICALLY TREATED AT 1430. REMAINING WIDTH 1/4IN DRY SNOW ON TOP OF COMPACTED SNOW. RWYCC DOWNGRADED, RWY MARKINGS OBSCURED. VALID FEB 12 1445 – FEB 12 2245.
RSC 23 3/5/3 40 PCT 1/8IN DRY SNOW, 50 PCT 1/8IN SLUSH, 30 PCT 1/8IN DRY SNOW. VALID FEB 12 1445 – FEB 12 2245.
RSC 03/21 60 PCT 1/4IN DRY SNOW. 70FT WIDTH. VALID FEB 12 1345 – FEB 12 2145.`));
    expect(r.map(x => [x.rwy, x.codes, x.desc])).toEqual([
      ['05', '3/5/3', '30 PCT 1/8IN DRY SNOW, 50 PCT 1/8IN SLUSH, 40 PCT 1/8IN DRY SNOW'],
      ['23', '3/5/3', '40 PCT 1/8IN DRY SNOW, 50 PCT 1/8IN SLUSH, 30 PCT 1/8IN DRY SNOW'],
      ['03/21', '', '60 PCT 1/4IN DRY SNOW'],
    ]);
    expect(r[0].remarks).toBe('175FT WIDTH. CHEMICALLY TREATED AT 1430. REMAINING WIDTH 1/4IN DRY SNOW ON TOP OF COMPACTED SNOW. RWYCC DOWNGRADED, RWY MARKINGS OBSCURED');
    expect(r[0].validText).toBe('FEB 12 1445 – FEB 12 2245');
    expect(r[2]).toMatchObject({ remarks: '70FT WIDTH', validText: 'FEB 12 1345 – FEB 12 2145' });
    // the simple dry report used so far still reads the same
    expect(extractRsc(notam('RSC 06L 6/6/6 DRY, DRY, DRY. VALID NOV 29 2144 - NOV 30 0544.'))).toEqual([{ rwy: '06L', codes: '6/6/6', desc: 'DRY, DRY, DRY', validText: 'NOV 29 2144 - NOV 30 0544', sourceId: 'X1' }]);
  });
  it('decodes thirds, layers and depths', () => {
    expect(decodeThirds('30 PCT 1/8IN DRY SNOW, 100 PCT WET, 25 PCT 1/4IN DRY SNOW ON TOP OF COMPACTED SNOW')).toEqual([
      { pct: 30, depth: '1/8in', layers: ['drySnow'], raw: '30 PCT 1/8IN DRY SNOW' },
      { pct: 100, depth: null, layers: ['wet'], raw: '100 PCT WET' },
      { pct: 25, depth: '1/4in', layers: ['drySnow', 'compacted'], raw: '25 PCT 1/4IN DRY SNOW ON TOP OF COMPACTED SNOW' },
    ]);
    expect(decodeThirds('ICE, WET ICE, STANDING WATER').map(t => t.layers[0])).toEqual(['ice', 'wetIce', 'water']);
    expect(depthMm('1/8in')).toBeCloseTo(3.175, 3);
    expect(depthMm('6mm')).toBe(6);
  });
  it('dry, wet or contaminated — from the codes, or the words when there are none', () => {
    expect(surfaceClass('6/6/6', decodeThirds('DRY, DRY, DRY'))).toBe('dry');
    expect(surfaceClass('5/5/5', decodeThirds('100 PCT WET, 100 PCT WET, 100 PCT WET'))).toBe('wet');
    expect(surfaceClass('5/5/5', decodeThirds('100 PCT 1/8IN SLUSH, 100 PCT 1/8IN SLUSH, 100 PCT 1/8IN SLUSH'))).toBe('contam');
    expect(surfaceClass('3/5/3', decodeThirds('30 PCT 1/8IN DRY SNOW, 50 PCT 1/8IN SLUSH, 40 PCT 1/8IN DRY SNOW'))).toBe('contam');
    expect(surfaceClass('', decodeThirds('60 PCT 1/4IN DRY SNOW'))).toBe('contam');
    expect(surfaceClass('', decodeThirds('100 PCT WET'))).toBe('wet');
  });
  it('summary: distinct surfaces, worst first, deepest depth', () => {
    const s = summarizeRsc({ codes: '3/5/3', desc: '30 PCT 1/8IN DRY SNOW, 50 PCT 1/8IN SLUSH, 40 PCT 1/4IN DRY SNOW' });
    expect(s.items).toEqual([
      { top: 'slush', under: null, depth: '1/8in', pct: 50 },
      { top: 'drySnow', under: null, depth: '1/4in', pct: 40 },
    ]);
    expect(summarizeRsc({ codes: '6/6/6', desc: 'DRY, DRY, DRY' }).items).toEqual([{ top: 'dry', under: null, depth: null, pct: null }]);
  });
  it('a whole-runway report covers both ends; surface guess uses it', () => {
    expect(rscCovers('03/21', '21')).toBe(true);
    expect(rscCovers('06L', '6L')).toBe(true);
    expect(rscCovers('06L', '06R')).toBe(false);
    expect(guessCondition([{ rwy: '03/21', codes: '', desc: '100 PCT WET' }], ['03', '21'], [])).toMatchObject({ cond: 'wet', from: 'rsc' });
    expect(guessCondition([{ rwy: '06L', codes: '6/6/6', desc: 'DRY, DRY, DRY' }], ['06L', '24R'], ['-RA'])).toMatchObject({ cond: 'wet', from: 'metar' });
    expect(guessCondition([], ['06L', '24R'], [])).toMatchObject({ cond: 'dry', from: 'default' });
  });
});
