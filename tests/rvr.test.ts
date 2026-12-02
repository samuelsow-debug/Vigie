import { describe, expect, it } from 'vitest';
import { parseRvr, rvrText, worstBand } from '../shared/rvr';
import { parseMetar } from '../shared/metar';

describe('RVR (METAR groups)', () => {
  it('reads runway, value, unit, bounds and trend', () => {
    expect(parseRvr('R06L/1200FT/D')).toMatchObject({ rwy: '06L', min: 1200, unit: 'ft', trend: 'D', band: 'belowCat1' });
    expect(parseRvr('R06L/2600V4500FT/U')).toMatchObject({ rwy: '06L', min: 2600, max: 4500, trend: 'U', band: 'ok' });
    expect(parseRvr('R24R/P6000FT')).toMatchObject({ rwy: '24R', min: 6000, minMod: 'P', band: 'ok' });
    expect(parseRvr('R33/M0600FT')).toMatchObject({ rwy: '33', min: 600, minMod: 'M', band: 'belowCat2' });
    expect(parseRvr('R27/0550N')).toMatchObject({ rwy: '27', unit: 'm', min: 550, trend: 'N', band: 'belowCat1' });
    expect(parseRvr('R27/0300')).toMatchObject({ unit: 'm', band: 'belowCat2' });
    expect(parseRvr('R05/////')).toBeNull();
  });
  it('bands: 2,600 ft and more is fine, under 2,600 below CAT I, under 1,200 the CAT II/III range', () => {
    expect(parseRvr('R05/2600FT')!.band).toBe('ok');
    expect(parseRvr('R05/2400FT')!.band).toBe('belowCat1');
    expect(parseRvr('R05/1200FT')!.band).toBe('belowCat1');
    expect(parseRvr('R05/1000FT')!.band).toBe('belowCat2');
    expect(parseRvr('R05/M1200FT')!.band).toBe('belowCat2');
    expect(parseRvr('R05/1800V3000FT')!.band).toBe('belowCat1'); // judged on the lowest value
    expect(parseRvr('R05/P1500FT')!.band).toBe('unknown'); // "more than 1,500" says nothing about 2,600
  });
  it('plain language in English and French', () => {
    expect(rvrText(parseRvr('R06L/1200FT/D')!, 'en')).toBe('06L 1,200 ft, falling');
    expect(rvrText(parseRvr('R06L/2600V4500FT/U')!, 'en')).toBe('06L 2,600–4,500 ft, rising');
    expect(rvrText(parseRvr('R24R/P6000FT')!, 'en')).toBe('24R more than 6,000 ft');
    expect(rvrText(parseRvr('R33/M0600FT/N')!, 'fr')).toBe('33 moins de 600 pi, stable');
    expect(rvrText(parseRvr('R06L/1200FT/D')!, 'fr')).toMatch(/^06L 1\s200 pi, en baisse$/);
  });
  it('worst band over the runways in use, else over all', () => {
    const l = ['R06L/1000FT/D', 'R06R/2200FT', 'R24R/P6000FT'].map(x => parseRvr(x)!);
    expect(worstBand(l).band).toBe('belowCat2');
    expect(worstBand(l, ['06R']).rvr!.rwy).toBe('06R');
    expect(worstBand(l, ['24R']).band).toBe('ok');
    expect(worstBand([]).band).toBe('ok');
  });
  it('the METAR parser hands the groups over unchanged', () => {
    const m = parseMetar('METAR CYYT 011200Z 15008KT 1/4SM R16/1000FT/D R11/2200FT/N FG VV002 03/03 A2983');
    expect(m!.rvr).toEqual(['R16/1000FT/D', 'R11/2200FT/N']);
  });
});
