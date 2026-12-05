// Recommended runway from an airport view (1.40): RSC, precipitation, closures and runways in use wired into the
// ranking. Invented airport, RSC and NOTAM.
import { describe, expect, it } from 'vitest';
import type { Airport } from '../src/airports';
import type { AirportView } from '../src/derive';
import { endsFor, recommendNow } from '../src/rwyRec';
import { DEFAULT_LIMITS } from '../shared/wind';
import type { Notam, Wind } from '../shared/types';

const T = (hhmm: string) => Date.UTC(2026, 11, 5, Number(hhmm.slice(0, 2)), Number(hhmm.slice(2)));
const e = (id: string, hdg: number) => ({ id, lat: null, lon: null, elevFt: null, dispFt: null, hdgTrue: hdg, hdgSrc: 'geometry' as const });
const ap = {
  icao: 'TEST', iata: null, name: 'Test', city: null, region: 'CA-ON', type: 'large_airport', sched: true, lat: 45, lon: -75, elevFt: 0, tz: 'America/Toronto', magVar: -10,
  runways: [
    { ends: [e('06', 60), e('24', 240)], lengthFt: 10000, widthFt: 200, surface: 'ASP', lighted: true },
    { ends: [e('15', 150), e('33', 330)], lengthFt: 8000, widthFt: 200, surface: 'ASP', lighted: true },
  ],
} as Airport;
const W = (dir: number, speed: number): Wind => ({ dir, speed, gust: null, variable: false, calm: speed === 0 });
const closure = (rwy: string, from: string, to: string): Notam => ({ id: 'A0042/26', category: 'RWY_CLOSURE', subjects: [`RWY ${rwy}`], intervals: [{ start: new Date(T(from)).toISOString(), end: new Date(T(to)).toISOString() }] } as unknown as Notam);
const view = (p: Partial<AirportView>): AirportView => ({
  icao: 'TEST', ap, tz: 'America/Toronto', metar: { wx: [] }, rsc: [], closures: [], inUse: [], condOverride: null, limits: DEFAULT_LIMITS, taf: null, ...p,
} as unknown as AirportView);

describe('recommended runway from the airport view', () => {
  it('RSC on one end applies to both ends of the runway; RWYCC kept', () => {
    const ends = endsFor(view({ rsc: [{ rwy: '24', codes: '2/2/2', desc: '100 PCT 1/4IN SLUSH, 100 PCT 1/4IN SLUSH, 100 PCT 1/4IN SLUSH', sourceId: 'S1' }] }), T('1200'), null);
    const by = Object.fromEntries(ends.map(x => [x.id, x]));
    expect(by['06'].cond).toBe('contam');
    expect(by['06'].codes).toBe('2/2/2');
    expect(by['24'].condFrom).toBe('rsc');
    expect(by['15'].cond).toBe('dry');
    expect(by['15'].condFrom).toBe('default');
  });

  it('METAR rain makes runways without RSC wet; a TAF time uses the TAF weather', () => {
    const v = view({ metar: { wx: ['-RA'] } as AirportView['metar'] });
    expect(endsFor(v, T('1200'), null).every(x => x.cond === 'wet' && x.condFrom === 'metar')).toBe(true);
    expect(endsFor(v, T('1800'), []).every(x => x.cond === 'dry')).toBe(true);
  });

  it('a closure NOTAM removes both ends while it is active, only then', () => {
    const v = view({ closures: [closure('06/24', '1300', '1500')] });
    expect(endsFor(v, T('1400'), null).filter(x => x.closedBy).map(x => x.id)).toEqual(['06', '24']);
    expect(endsFor(v, T('1600'), null).some(x => x.closedBy)).toBe(false);
    expect(recommendNow(v, W(260, 15), T('1400')).best?.id).toBe('33');
    expect(recommendNow(v, W(260, 15), T('1600')).best?.id).toBe('24');
  });

  it('runways in use from the ATIS (leading zero or not)', () => {
    const v = view({ inUse: ['6'] });
    const r = recommendNow(v, W(150, 8), T('1200'));
    expect(endsFor(v, T('1200'), null).find(x => x.id === '06')?.inUse).toBe(true);
    expect(r.best?.id).toBe('06'); // within limits: kept
    expect(r.windBest?.id).toBe('15');
  });

  it('contaminated runway in use with a clean one within limits: change suggested', () => {
    const v = view({ inUse: ['24'], rsc: [{ rwy: '24', codes: '2/2/2', desc: '100 PCT 1/4IN SLUSH, 100 PCT 1/4IN SLUSH, 100 PCT 1/4IN SLUSH', sourceId: 'S1' }] });
    const r = recommendNow(v, W(260, 6), T('1200'));
    expect(r.best?.id).toBe('33');
    expect(r.inUseOk).toBe(false);
  });

  it('the user’s surface choice applies to every runway', () => {
    const v = view({ condOverride: 'wet' });
    expect(endsFor(v, T('1200'), null).every(x => x.cond === 'wet' && x.condFrom === 'manual')).toBe(true);
  });
});
