import { describe, expect, it } from 'vitest';
import type { Wind } from '../shared/types';
import { checkRunwayWind, condFromRwycc, crossLimitFor, DEFAULT_LIMITS, guessCondition, limitsFor, lowVisMet, runwayWind, type LimitSettings, type XwRules } from '../shared/wind';
import { rvrFtFor } from '../shared/rvr';
import { decodeThirds, traceOnly } from '../shared/rsc';

const W = (dir: number | null, speed: number, gust: number | null = null, extra: Partial<Wind> = {}): Wind => ({ dir, speed, gust, variable: dir == null, calm: speed === 0, ...extra });
const L: LimitSettings = { dry: 25, wet: 15, contam: 10, tail: 5, nearXw: 3, nearTw: 1 };

describe('runway wind limits', () => {
  it('splits a direct crosswind and judges it including gusts', () => {
    // runway 090°T, wind 180/20G30: pure crosswind from the right
    const c = checkRunwayWind(runwayWind(W(180, 20, 30), '09', 90), L, 'dry');
    expect(c.cross.steady).toBe(20);
    expect(c.cross.gust).toBe(30);
    expect(c.cross.value).toBe(30);
    expect(c.cross.status).toBe('over');
    expect(c.side).toBe('R');
    expect(c.head.steady).toBe(0);
    expect(c.tail.status).toBe('ok');
    expect(c.status).toBe('over');
  });

  it('uses the limit for the surface condition', () => {
    const rw = runwayWind(W(180, 14), '09', 90);
    expect(checkRunwayWind(rw, L, 'dry').cross.status).toBe('ok');
    expect(checkRunwayWind(rw, L, 'wet').cross.status).toBe('near'); // 14 within 3 kt of 15
    expect(checkRunwayWind(rw, L, 'contam').cross.status).toBe('over');
  });

  it('is exactly at the limit = near, one knot above = over', () => {
    expect(checkRunwayWind(runwayWind(W(180, 25), '09', 90), L, 'dry').cross.status).toBe('near');
    expect(checkRunwayWind(runwayWind(W(180, 26), '09', 90), L, 'dry').cross.status).toBe('over');
    expect(checkRunwayWind(runwayWind(W(180, 25), '09', 90), { ...L, nearXw: 0 }, 'dry').cross.status).toBe('ok');
  });

  it('computes tailwind including gusts', () => {
    // runway 090°T, wind 270/04G08: pure tailwind
    const c = checkRunwayWind(runwayWind(W(270, 4, 8), '09', 90), L, 'dry');
    expect(c.tail.steady).toBe(4);
    expect(c.tail.gust).toBe(8);
    expect(c.tail.status).toBe('over');
    expect(c.head.steady).toBe(0);
    const calm = checkRunwayWind(runwayWind(W(270, 3), '09', 90), L, 'dry');
    expect(calm.tail.status).toBe('ok');
    expect(checkRunwayWind(runwayWind(W(270, 4), '09', 90), L, 'dry').tail.status).toBe('near');
  });

  it('reports headwind and no tailwind into the wind', () => {
    const c = checkRunwayWind(runwayWind(W(90, 15, 22), '09', 90), L, 'dry');
    expect(c.head.steady).toBe(15);
    expect(c.head.gust).toBe(22);
    expect(c.tail.value).toBe(0);
    expect(c.status).toBe('ok');
  });

  it('flags a variable sector that reaches the limit as near, not over', () => {
    // 060V120 at 22 kt on runway 09: steady from 090 (no crosswind), worst at 060/120 → 11 kt
    const c = checkRunwayWind(runwayWind(W(90, 22, null, { varFrom: 60, varTo: 120 }), '09', 90), { ...L, wet: 10 }, 'wet');
    expect(c.cross.value).toBe(0);
    expect(c.cross.worst).toBe(11);
    expect(c.cross.status).toBe('near');
    expect(c.cross.why).toBe('sector');
  });

  it('treats VRB as possible from any side', () => {
    const c = checkRunwayWind(runwayWind(W(null, 8, null, { variable: true }), '09', 90), L, 'dry');
    expect(c.cross.value).toBeNull();
    expect(c.tail.worst).toBe(8);
    expect(c.tail.status).toBe('near');
    expect(c.tail.why).toBe('vrb');
    expect(c.cross.status).toBe('ok');
  });

  it('calm is within limits; missing wind or geometry is unknown', () => {
    expect(checkRunwayWind(runwayWind(W(0, 0), '09', 90), L, 'dry').status).toBe('ok');
    expect(checkRunwayWind(runwayWind(null, '09', 90), L, 'dry').status).toBe('unknown');
    expect(checkRunwayWind(runwayWind(W(180, 20), '09', null), L, 'dry').status).toBe('unknown');
  });

  it('applies airport values on top of the global ones', () => {
    const l = limitsFor('CYYZ', DEFAULT_LIMITS, { CYYZ: { dry: 30, wet: 20 } });
    expect(l).toMatchObject({ dry: 30, wet: 20, contam: 10, tail: 5 });
    expect(limitsFor('CYUL', DEFAULT_LIMITS, { CYYZ: { dry: 30 } })).toBe(DEFAULT_LIMITS);
  });
});

describe('runway surface condition', () => {
  it('maps the lowest RWYCC', () => {
    expect(condFromRwycc('6/6/6')).toBe('dry');
    expect(condFromRwycc('6/5/6')).toBe('wet');
    expect(condFromRwycc('5/3/5')).toBe('contam');
    expect(condFromRwycc('')).toBeNull();
  });
  it('matches RSC on either end of the runway and keeps the stricter of RSC and present weather', () => {
    const rsc = [{ rwy: '06L', codes: '6/6/6' }];
    expect(guessCondition(rsc, ['24R', '06L'], [])).toMatchObject({ cond: 'dry', from: 'rsc' });
    expect(guessCondition(rsc, ['24R', '06L'], ['-RA', 'BR'])).toMatchObject({ cond: 'wet', from: 'metar' });
    expect(guessCondition([{ rwy: '06L', codes: '3/3/3' }], ['06L', '24R'], ['-RA'])).toMatchObject({ cond: 'contam', from: 'rsc' });
    expect(guessCondition([], ['23', '05'], ['VCSH'])).toMatchObject({ cond: 'dry', from: 'default' });
    expect(guessCondition([], ['23', '05'], ['-SN', 'BLSN'])).toMatchObject({ cond: 'wet', from: 'metar' });
  });
});

// The thresholds below are invented: the manual's values are served by the server and are not in this repository.
describe('what the criteria add to the limits: low-visibility clause and trace depth (1.55)', () => {
  const RULES: XwRules = { lowVis: { visSm: 2, rvrFt: 4000 }, own: { TEST: { trace: 13 }, OWN2: {} } };
  const base: LimitSettings = { dry: 25, wet: 15, contam: 10, tail: 5, nearXw: 3, nearTw: 1 };
  const wind = (dir: number, speed: number, gust: number | null = null): Wind => ({ dir, speed, gust, variable: false, calm: false, missing: false, varFrom: null, varTo: null, raw: '' } as unknown as Wind);

  it('the clause is met below the visibility threshold unless an RVR at or above its own is reported', () => {
    const r = RULES.lowVis;
    expect(lowVisMet(r, 1.5, null)).toBe(true);      // no RVR reported: not assumed to be above the threshold
    expect(lowVisMet(r, 1.5, 3500)).toBe(true);
    expect(lowVisMet(r, 1.5, 4000)).toBe(false);     // RVR at the threshold lifts it
    expect(lowVisMet(r, 2, null)).toBe(false);       // visibility at the threshold: not low
    expect(lowVisMet(r, null, 1000)).toBe(false);    // unknown visibility: not met
    expect(lowVisMet(null, 0.25, null)).toBe(false); // no clause for this airport
  });

  it('limitsFor: the clause for airports on the standard charts, none for airports with their own criteria; trace from those', () => {
    const std = limitsFor('CAAA', base, {}, RULES);
    expect([std.lowVis, std.trace]).toEqual([{ visSm: 2, rvrFt: 4000 }, undefined]);
    const own = limitsFor('TEST', base, { TEST: { dry: 30, wet: 20 } }, RULES);
    expect([own.dry, own.wet, own.contam, own.lowVis, own.trace]).toEqual([30, 20, 10, null, 13]);
    expect(limitsFor('OWN2', base, {}, RULES).lowVis).toBeNull();
    // without the rules (not served): exactly the limits of Settings, as before
    expect(limitsFor('CAAA', base, {})).toBe(base);
    expect(limitsFor('TEST', base, { TEST: { dry: 30 } }).lowVis ?? null).toBeNull();
  });

  it('a dry runway in low visibility takes the wet limit; wet and contaminated are unchanged', () => {
    const l = limitsFor('CAAA', base, {}, RULES);
    expect(crossLimitFor(l, 'dry', { lowVis: true })).toEqual({ limit: 15, basis: 'lowvis' });
    expect(crossLimitFor(l, 'dry', { lowVis: false })).toEqual({ limit: 25, basis: 'cond' });
    expect(crossLimitFor(l, 'wet', { lowVis: true })).toEqual({ limit: 15, basis: 'cond' });
    expect(crossLimitFor(l, 'contam', { lowVis: true })).toEqual({ limit: 10, basis: 'cond' });
    expect(crossLimitFor(base, 'dry', { lowVis: true })).toEqual({ limit: 25, basis: 'cond' });   // no clause without the rules
    // 20 kt across a dry runway: fine in good visibility, over the limit in low visibility
    const rw = runwayWind(wind(90, 20), '36', 0);
    expect(checkRunwayWind(rw, l, 'dry', { lowVis: false }).status).toBe('ok');
    const low = checkRunwayWind(rw, l, 'dry', { lowVis: true });
    expect([low.status, low.cross.limit, low.basis, low.cond]).toEqual(['over', 15, 'lowvis', 'dry']);
  });

  it('trace-depth contamination takes its own limit where the criteria give one', () => {
    const l = limitsFor('TEST', base, { TEST: { dry: 30, wet: 20 } }, RULES);
    expect(crossLimitFor(l, 'contam', { trace: true })).toEqual({ limit: 13, basis: 'trace' });
    expect(crossLimitFor(l, 'contam', { trace: false })).toEqual({ limit: 10, basis: 'cond' });
    expect(crossLimitFor(limitsFor('CAAA', base, {}, RULES), 'contam', { trace: true })).toEqual({ limit: 10, basis: 'cond' });   // no trace limit there
    const rw = runwayWind(wind(90, 12), '36', 0);
    const tr = checkRunwayWind(rw, l, 'contam', { trace: true });
    expect([tr.status, tr.cross.limit, tr.basis]).toEqual(['near', 13, 'trace']);   // 12 kt: inside the 3 kt caution band of 13
    expect(checkRunwayWind(rw, l, 'contam').status).toBe('over');                    // 12 kt against the plain 10 kt
  });

  it('TRACE in an RSC is read as a depth; "trace only" needs every contaminated third to be TRACE', () => {
    const t1 = decodeThirds('100 PCT TRACE DRY SNOW, 60 PCT TRACE DRY SNOW, 100 PCT WET');
    expect(t1.map(x => [x.pct, x.depth, x.layers[0]])).toEqual([[100, 'trace', 'drySnow'], [60, 'trace', 'drySnow'], [100, null, 'wet']]);
    expect(traceOnly(t1)).toBe(true);
    expect(traceOnly(decodeThirds('100 PCT TRACE DRY SNOW, 60 PCT 1/8IN DRY SNOW, 100 PCT TRACE DRY SNOW'))).toBe(false);
    expect(traceOnly(decodeThirds('100 PCT WET, 100 PCT WET, 100 PCT WET'))).toBe(false);   // nothing contaminated
    const g = guessCondition([{ rwy: '09', codes: '5/5/5', desc: '40 PCT TRACE DRY SNOW, 40 PCT TRACE DRY SNOW, 40 PCT TRACE DRY SNOW' }], ['09', '27'], []);
    expect([g.cond, g.trace]).toEqual(['contam', true]);
    const g2 = guessCondition([{ rwy: '09', codes: '3/3/3', desc: '40 PCT 1/4IN DRY SNOW, 40 PCT TRACE DRY SNOW, 40 PCT TRACE DRY SNOW' }], ['09', '27'], []);
    expect([g2.cond, g2.trace ?? false]).toEqual(['contam', false]);
  });

  it('the RVR of a runway: lowest value reported for either end, in feet; none when not reported', () => {
    const groups = ['R09/3500FT/D', 'R27/P6000FT', 'R14L/0800V1200FT/N'];
    expect(rvrFtFor(groups, ['09', '27'])).toBe(3500);
    expect(rvrFtFor(groups, ['27'])).toBe(6000);
    expect(rvrFtFor(groups, ['14L', '32R'])).toBe(800);
    expect(rvrFtFor(groups, ['04', '22'])).toBeNull();
    expect(rvrFtFor(['R09/0550'], ['9'])).toBe(1804);   // metres → feet
  });
});
