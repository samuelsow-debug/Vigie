import { describe, expect, it } from 'vitest';
import type { Wind } from '../shared/types';
import { checkRunwayWind, condFromRwycc, DEFAULT_LIMITS, guessCondition, limitsFor, runwayWind, type LimitSettings } from '../shared/wind';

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
