// Weather discussion helpers (invented data): GFA frame lists, SIGMET areas near the airport, upper winds, the period.
import { describe, expect, it } from 'vitest';
import { around, bedpostLines, compass, cfpsUtc, framesFor, nmToArea, rangeBearing, parseGfa, parseUpperWind, periodError, splitBriefing, upperWindText, warningsNear, zSpan } from '../shared/wxdisc';
import { wxDiscPrompt } from '../server/wxdisc';

const T = (s: string) => Date.parse(`2026-01-10T${s}:00Z`);
const H = 3600_000;

describe('GFA frame lists (CFPS image product)', () => {
  const text = JSON.stringify({ product: 'GFA', sub_product: 'CLDWX', geography: 'GFACN99', frame_lists: [
    { id: 2, sv: '2026-01-10T06:00:00', frames: [
      { sv: '2026-01-10T06:00:00', ev: '2026-01-10T12:00:00', images: [{ id: 5, created: '2026-01-10T05:30:00' }] },
      { sv: '2026-01-10T12:00:00', ev: '2026-01-10T18:00:00', images: [{ id: 7, created: '2026-01-10T07:10:00' }, { id: 6, created: '2026-01-10T05:30:00' }] },
      { sv: '2026-01-10T18:00:00', ev: '2026-01-11T00:00:00', images: [{ id: 8, created: '2026-01-10T05:30:00' }] },
    ] },
    { id: 1, sv: '2026-01-10T00:00:00', frames: [{ sv: '2026-01-10T00:00:00', ev: '2026-01-10T06:00:00', images: [{ id: 1 }] }] },
  ] });
  it('takes the latest issue and the newest image of each frame (amendments)', () => {
    const g = parseGfa(text)!;
    expect(g).toMatchObject({ product: 'CLDWX', region: 'GFACN99', issued: '2026-01-10T06:00:00.000Z' });
    expect(g.frames.map(f => f.image)).toEqual([5, 7, 8]);
    expect(parseGfa('not json')).toBeNull();
    expect(parseGfa(JSON.stringify({ frame_lists: [] }))).toBeNull();
    expect(cfpsUtc('2026-01-10T06:00:00')).toBe('2026-01-10T06:00:00.000Z');
  });
  it('keeps the frames over the period and the next chart after it', () => {
    const g = parseGfa(text)!;
    expect(framesFor(g, T('13:00'), T('16:00')).map(f => f.image)).toEqual([7, 8]);
    expect(framesFor(g, T('07:00'), T('20:00')).map(f => f.image)).toEqual([5, 7, 8]);
    expect(framesFor(g, T('23:30') + 2 * H, T('23:30') + 5 * H)).toEqual([]);
  });
});

describe('SIGMET areas near the airport', () => {
  const at = { lat: 45, lon: -75 };
  const box = [{ lat: 44, lon: -76 }, { lat: 44, lon: -74 }, { lat: 46, lon: -74 }, { lat: 46, lon: -76 }, { lat: 44, lon: -76 }];
  it('measures the distance to an area (0 inside), a line or a point', () => {
    expect(nmToArea(at, box)).toBe(0);
    expect(nmToArea({ lat: 47, lon: -75 }, box)).toBeCloseTo(60, 0);
    expect(nmToArea(at, [{ lat: 46, lon: -80 }, { lat: 46, lon: -70 }])).toBeCloseTo(60, 0);
    expect(nmToArea(at, [{ lat: 45.5, lon: -75 }])).toBeCloseTo(30, 0);
    // an open ring marked as an area is closed for the test
    expect(nmToArea(at, box.slice(0, 4), true)).toBe(0);
  });
  it('keeps the warnings valid in the period and within the distance, nearest first', () => {
    const w = (raw: string, coords: typeof box, from: number, to: number) => ({ raw, coords, from, to, area: true });
    const list = [w('FAR', box.map(c => ({ lat: c.lat + 10, lon: c.lon })), T('00:00'), T('12:00')), w('LATER', box, T('09:00'), T('12:00')), w('NEAR', box.map(c => ({ lat: c.lat + 2.5, lon: c.lon })), T('00:00'), T('06:00')), w('OVER', box, T('00:00'), T('06:00'))];
    expect(warningsNear(list, at, T('01:00'), T('05:00')).map(x => x.raw)).toEqual(['OVER', 'NEAR']);
  });
});

describe('upper winds (FB)', () => {
  it('reads the levels and writes the low ones', () => {
    const u = parseUpperWind(JSON.stringify(['FBCN99', 'CWAO', '2026-01-10T03:00:00+00:00', '2026-01-10T00:00:00+00:00', '2026-01-10T12:00:00+00:00', '2026-01-10T09:00:00+00:00', '2026-01-10T18:00:00+00:00', null, [[24000, 250, 80, -40, 0], [3000, 180, 35, null, 0], [6000, 990, 2, 1, 0]]]))!;
    expect(u.useFrom).toBe('2026-01-10T09:00:00.000Z');
    expect(upperWindText(u)).toBe('3000 ft 180°/35 kt; 6000 ft light and variable +1°C');
    expect(parseUpperWind('{}')).toBeNull();
  });
});

describe('the period', () => {
  const now = T('12:00');
  it('accepts up to 36 h, from 6 h ago to 48 h ahead', () => {
    expect(periodError(now, now + 12 * H, now)).toBeNull();
    expect(periodError(now, now, now)).toMatch(/after its start/);
    expect(periodError(now, now + 37 * H, now)).toMatch(/36 h/);
    expect(periodError(now - 7 * H, now, now)).toMatch(/6 h ago/);
    expect(periodError(now + 20 * H, now + 49 * H, now)).toMatch(/48 h/);
    expect(periodError(NaN, now, now)).toMatch(/required/);
    expect(zSpan(T('17:00'), T('23:00'))).toBe('1700Z–2259Z');
  });
});

describe('stations around the airport', () => {
  it('gives range and bearing, and keeps the other stations within the distance, nearest first', () => {
    const rb = rangeBearing({ lat: 45, lon: -75 }, { lat: 46, lon: -75 });
    expect(rb.nm).toBeCloseTo(60, 0);
    expect(Math.round(rb.brg)).toBe(0);
    expect(Math.round(rangeBearing({ lat: 45, lon: -75 }, { lat: 45, lon: -74 }).brg)).toBe(90);
    expect([0, 22, 45, 100, 180, 260, 350].map(compass)).toEqual(['N', 'NNE', 'NE', 'E', 'S', 'W', 'N']);
    const me = { id: 'AAAA', lat: 45, lon: -75 };
    const list = [{ id: 'AAAA', lat: 45, lon: -75 }, { id: 'FAR', lat: 46.5, lon: -75 }, { id: 'B', lat: 45.5, lon: -75 }, { id: 'C', lat: 45, lon: -74.8 }];
    expect(around(me, list, 60, 8).map(x => `${x.id} ${x.where}`)).toEqual(['C 8 NM E', 'B 30 NM N']);
    expect(around(me, list, 60, 1).map(x => x.id)).toEqual(['C']);
  });
});

describe('the briefing (read aloud at the ops briefing)', () => {
  const TXT = '## Briefing\nSouthwest winds 20 knots gusting 35 from 2100Z. **Moderate rain** from 2200Z, visibility 2 miles, ceilings 600 feet, IFR.\n## Summary\nIFR in rain this evening.\n## Discussion\nA warm front.\n## Timeline\n- 2200Z IFR.\n## Confidence\nModerate.';
  it('is taken apart from the other sections, without bold markers', () => {
    const r = splitBriefing(TXT);
    expect(r.briefing).toBe('Southwest winds 20 knots gusting 35 from 2100Z. Moderate rain from 2200Z, visibility 2 miles, ceilings 600 feet, IFR.');
    expect(r.rest.startsWith('## Summary\nIFR in rain')).toBe(true);
    expect(r.rest).not.toMatch(/Briefing|Southwest/);
    expect(r.rest.match(/^## /gm)).toHaveLength(4);
  });
  it('in French, while it streams in, and when the model left it out', () => {
    expect(splitBriefing('## Breffage\nVents du sud-ouest de 20 nœuds.\n## Résumé\nIFR.').briefing).toBe('Vents du sud-ouest de 20 nœuds.');
    expect(splitBriefing('## Briefing\nSouthwest winds 20 kn')).toEqual({ briefing: 'Southwest winds 20 kn', rest: '' });
    expect(splitBriefing('## Briefing')).toEqual({ briefing: '', rest: '' });
    expect(splitBriefing('## Summary\nVFR.')).toEqual({ briefing: null, rest: '## Summary\nVFR.' });
  });
  it('the prompt asks for it first, only for what could happen, in both languages', () => {
    const en = wxDiscPrompt('en'), fr = wxDiscPrompt('fr');
    expect(en.indexOf('## Briefing')).toBeGreaterThan(0);
    expect(en.indexOf('## Briefing')).toBeLessThan(en.indexOf('## Summary'));
    expect(en).toMatch(/never say that something will not happen/);
    for (const k of ['wind direction and speed', 'intensity', 'visibility and ceiling', 'thunderstorms', 'bedposts', 'accumulation in centimetres', 'runway surface conditions', 'could disrupt']) expect(en).toContain(k);
    expect(fr).toContain('Section titles in French: Breffage, Résumé, Discussion, Chronologie, Confiance.');
    expect(fr).toContain('nœuds, milles, pieds, centimètres');
  });
});

describe('bedposts sent to the discussion', () => {
  const AP = { lat: 45.0, lon: -75.0 };   // invented airport and fixes
  it('gives each one its range and bearing, and drops what is not a fix with a position', () => {
    const l = bedpostLines(AP, [
      { name: 'TESTA', dir: 'S/SE', point: 'TESTA', lat: 44.4, lon: -74.7 },
      { name: 'TSTAR', point: 'TESTB', lat: 45.5, lon: -75.9 },
      { name: 'bad name!', lat: 45, lon: -75 },
      { name: 'TESTC', lat: 'x', lon: -75 },
      { name: 'TESTD', lat: 52, lon: -75 },          // 420 NM away
      { name: 'TESTE', dir: '<script>', lat: 45.2, lon: -75.1 },
    ]);
    expect(l).toEqual([
      '- TESTA, S/SE arrivals: 38 NM SSE of the airport (44.40, -74.70)',
      '- TSTAR (at TESTB): 48 NM NW of the airport (45.50, -75.90)',   // 30 NM north, 38 NM west
      '- TESTE: 13 NM NNW of the airport (45.20, -75.10)',
    ]);
    expect(bedpostLines(AP, 'nope')).toEqual([]);
    expect(bedpostLines(AP, Array.from({ length: 20 }, (_, i) => ({ name: `TST${i}`, lat: 45.1, lon: -75 })))).toHaveLength(12);
  });
});
