import { describe, expect, it } from 'vitest';
import { condSummary, smMetres, visShort, visText } from '../src/decode';
import { DICT, metricKey } from '../src/i18n';
import { parseRvr, rvrFtToM, rvrText } from '../shared/rvr';

describe('metric equivalents (Settings → Visibility / RVR)', () => {
  it('statute miles: nearest 100 m under 5 km, then km', () => {
    expect([0.125, 0.25, 0.5, 0.75, 1, 1.5, 3].map(v => smMetres(v, 'en'))).toEqual(['200 m', '400 m', '800 m', '1,200 m', '1,600 m', '2,400 m', '4,800 m']);
    expect([5, 6, 15].map(v => smMetres(v, 'en'))).toEqual(['8 km', '9.7 km', '24 km']);
    expect(smMetres(6, 'fr')).toBe('9,7 km');
    expect(smMetres(0, 'en')).toBe('0 m');
  });
  it('visibility texts carry the metres only when asked', () => {
    const c = { vis: { sm: 0.25, plus: false, minus: false, raw: '1/4SM' }, cavok: false };
    expect(visShort(c)).toBe('¼ SM');
    expect(visShort(c, 'en', true)).toBe('¼ SM (400 m)');
    expect(visShort({ vis: { sm: 6, plus: true, minus: false, raw: 'P6SM' }, cavok: false }, 'en', true)).toBe('6+ SM (9.7 km)');
    expect(visText({ sm: 0.25, plus: false, minus: true, raw: 'M1/4SM' }, false, 'en', true)).toBe('less than ¼ SM (400 m)');
    expect(visText({ sm: 6, plus: true, minus: false, raw: 'P6SM' }, false, 'fr', true)).toBe('6 SM ou plus (9,7 km)');
    expect(visText(null, true, 'en', true)).toBe('CAVOK (10 km or more)');
    expect(condSummary({ vis: { sm: 2, plus: false, minus: false, raw: '2SM' }, cavok: false, ceilingFt: 800, clouds: [], wx: [], nsw: false } as never, 'en', true)).toBe('2 SM (3,200 m) · CIG 800 ft');
  });
  it('RVR feet: nearest 50 m, matching TP 1490 at the CAT values', () => {
    expect([2600, 1200, 1000, 600, 6000].map(rvrFtToM)).toEqual([800, 350, 300, 200, 1850]);
    expect(rvrText(parseRvr('R06L/1200FT/D')!, 'en', true)).toBe('06L 1,200 ft (350 m), falling');
    expect(rvrText(parseRvr('R06L/2600V4500FT/U')!, 'en', true)).toBe('06L 2,600–4,500 ft (800–1,350 m), rising');
    expect(rvrText(parseRvr('R06L/1200FT/D')!, 'en')).toBe('06L 1,200 ft, falling');
    expect(rvrText(parseRvr('R27/0550N')!, 'en', true)).toBe('27 550 m, steady'); // already metric
  });
  it('labels switch to their metric versions, which exist in both languages', () => {
    expect(metricKey('att.RVR2', { rvr: true })).toBe('att.RVR2@rvr');
    expect(metricKey('att.RVR2', { sm: true })).toBe('att.RVR2');
    expect(metricKey('wx.catNote', { sm: true })).toBe('wx.catNote@sm');
    expect(metricKey('wx.catNote', {})).toBe('wx.catNote');
    for (const k of Object.keys(DICT).filter(k => k.includes('@'))) expect(DICT[k.split('@')[0]], k).toBeTruthy();
  });
});
