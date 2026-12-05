// Runway recommendation (1.40) — invented airport: two parallels 06L/24R (11,000 ft) and 06R/24L (9,000 ft),
// a crossing runway 15/33 (8,000 ft). Headings true. Limits: crosswind 25 / 15 / 10 kt, tailwind 5 kt.
import { describe, expect, it } from 'vitest';
import { pickRunway, type EndIn } from '../shared/rwyPick';
import type { Wind } from '../shared/types';
import { DEFAULT_LIMITS } from '../shared/wind';

const W = (dir: number | null, speed: number, gust: number | null = null, extra: Partial<Wind> = {}): Wind =>
  ({ dir, speed, gust, variable: dir == null, calm: speed === 0, missing: false, varFrom: null, varTo: null, ...extra } as Wind);
const end = (id: string, hdg: number, len: number, p: Partial<EndIn> = {}): EndIn =>
  ({ id, hdgTrue: hdg, lengthFt: len, cond: 'dry', condFrom: 'default', codes: '', closedBy: null, inUse: false, ...p });
const airport = (p: Record<string, Partial<EndIn>> = {}): EndIn[] => [
  end('06L', 60, 11000, p['06L']), end('24R', 240, 11000, p['24R']),
  end('06R', 60, 9000, p['06R']), end('24L', 240, 9000, p['24L']),
  end('15', 150, 8000, p['15']), end('33', 330, 8000, p['33']),
];
const L = DEFAULT_LIMITS;

describe('recommended runway', () => {
  it('into wind: 240/15 → 24R (longer of the parallels), 24L also; reasons', () => {
    const r = pickRunway(airport(), W(240, 15), L);
    expect(r.best?.id).toBe('24R');
    expect(r.parallels.map(o => o.id)).toEqual(['24L']);
    expect(r.why).toContain('within');
    expect(r.why).toContain('intoWind');
    expect(r.best?.head).toBe(15);
    expect(r.basis).toBe('wind');
  });

  it('the crossing runway when it has the least crosswind: 300/15 → 33 (24R also within limits, more crosswind)', () => {
    const r = pickRunway(airport(), W(300, 15), L);
    expect(r.best?.id).toBe('33');
    expect(r.best?.cross).toBe(8); // 15 × sin 30° = 7.5
    expect(r.why).toContain('leastCross');
    expect(r.options[1].id).toBe('24R');
    // gusts count: 320/20G30 → 33 with 30 × sin 10° = 5 kt
    expect(pickRunway(airport(), W(320, 20, 30), L).best?.cross).toBe(5);
  });

  it('a runway over a limit is never preferred to one within: 33 contaminated (limit 10) with 290/25 → 24R', () => {
    const r = pickRunway(airport({ '33': { cond: 'contam', codes: '3/3/3', condFrom: 'rsc' }, '15': { cond: 'contam', codes: '3/3/3', condFrom: 'rsc' } }), W(290, 25), L);
    // 33: crosswind 25 × sin 40° ≈ 16 > 10 (contaminated); 24R: crosswind 25 × sin 50° ≈ 19 < 25 dry
    expect(r.best?.id).toBe('24R');
    expect(r.options.find(o => o.id === '33')?.check.status).toBe('over');
  });

  it('a contaminated runway gives way to a clean one within limits, even with less headwind', () => {
    const r = pickRunway(airport({ '24R': { cond: 'contam', codes: '2/2/2', condFrom: 'rsc' }, '06L': { cond: 'contam', codes: '2/2/2', condFrom: 'rsc' } }), W(250, 8), L);
    expect(r.best?.id).toBe('24L');
    expect(r.why).toContain('notContam');
  });

  it('recommends the direction: every usable parallel, not just one end', () => {
    // only 06L in use: 06R is recommended with it
    const r = pickRunway(airport({ '06L': { inUse: true } }), W(60, 12), L);
    expect(r.config.map(o => o.id)).toEqual(['06L', '06R']);
    // kept in use with a better-aligned crossing runway: the parallel not in use is listed too
    const k = pickRunway(airport({ '06L': { inUse: true } }), W(110, 10), L);
    expect(k.why).toEqual(['inUseWithin']);
    expect(k.config.map(o => o.id)).toEqual(['06L', '06R']);
    // a contaminated or closed parallel is left out and named
    const c = pickRunway(airport({ '24L': { cond: 'contam', codes: '2/2/2' } }), W(240, 12), L);
    expect(c.config.map(o => o.id)).toEqual(['24R']);
    expect(c.parallelsOut.map(o => o.id)).toEqual(['24L']);
    const x = pickRunway(airport({ '24R': { closedBy: 'A0001/26' } }), W(240, 12), L);
    expect(x.config.map(o => o.id)).toEqual(['24L']);
    expect(x.parallelsOut.map(o => o.id)).toEqual(['24R']);
    // a parallel in the caution band stays in (marked by its own status), one over a limit does not
    const n = pickRunway(airport({ '24L': { cond: 'wet' } }), W(200, 22), L);
    // 24R dry: crosswind 22 × sin 40° = 14 (limit 25); 24L wet: 14 against 15 → caution
    expect(n.config.map(o => [o.id, o.check.status])).toEqual([['24L', 'near'], ['24R', 'ok']]);
  });

  it('closed runways are left out and listed last', () => {
    const r = pickRunway(airport({ '06L': { closedBy: 'A0001/26' }, '24R': { closedBy: 'A0001/26' } }), W(240, 15), L);
    expect(r.best?.id).toBe('24L');
    expect(r.options.slice(-2).map(o => o.id).sort()).toEqual(['06L', '24R']);
  });

  it('light wind: the runway in use stays, then surface, then length', () => {
    const inUse = airport({ '06R': { inUse: true }, '06L': { inUse: true } });
    const r = pickRunway(inUse, W(240, 3), L);
    expect(r.basis).toBe('light');
    expect(r.best?.id).toBe('06L');
    expect(r.why).toContain('inUse');
    expect(r.inUseOk).toBe(true);
    const calm = pickRunway(airport({ '06L': { cond: 'wet', codes: '5/5/5', condFrom: 'rsc' }, '24R': { cond: 'wet', codes: '5/5/5', condFrom: 'rsc' } }), W(0, 0), L);
    expect(calm.best?.id).toBe('06R'); // dry before wet, 06R before 24L by name at equal length
    expect(calm.why).toContain('surface');
  });

  it('the runways in use stay while within your limits, even when another runway is better aligned', () => {
    const r = pickRunway(airport({ '06R': { inUse: true }, '06L': { inUse: true } }), W(130, 10), L);
    // 06L: crosswind 10 × sin 70° = 9, headwind 3 — within limits; 15 is better aligned
    expect(r.best?.id).toBe('06L');
    expect(r.parallels.map(o => o.id)).toEqual(['06R']);
    expect(r.windBest?.id).toBe('15');
    expect(r.why).toEqual(['inUseWithin']);
    expect(r.inUseOk).toBe(true);
    // in the caution band (crosswind 22–25 with a 3 kt band): no longer kept
    const near = pickRunway(airport({ '06R': { inUse: true }, '06L': { inUse: true } }), W(140, 24), L);
    expect(near.options.find(o => o.id === '06L')?.check.status).toBe('near');
    expect(near.best?.id).toBe('15');
    expect(near.inUseOk).toBe(false);
    // contaminated in use while a clean runway is within limits: change
    const c = pickRunway(airport({ '06R': { inUse: true, cond: 'contam', codes: '3/3/3' }, '06L': { inUse: true, cond: 'contam', codes: '3/3/3' } }), W(60, 5), L);
    expect(c.best?.cond).toBe('dry');
    expect(c.inUseOk).toBe(false);
  });

  it('tailwind over the limit on the runways in use: recommendation differs', () => {
    const r = pickRunway(airport({ '06R': { inUse: true }, '06L': { inUse: true } }), W(240, 12), L);
    expect(r.best?.id).toBe('24R');
    expect(r.inUseOk).toBe(false);
    expect(r.options.find(o => o.id === '06L')?.check.tail.status).toBe('over');
  });

  it('variable wind: no direction preference, judged by the worst case', () => {
    const r = pickRunway(airport({ '06L': { inUse: true } }), W(null, 6, null, { variable: true }), L);
    expect(r.basis).toBe('variable');
    expect(r.best?.id).toBe('06L');
    expect(r.best?.check.status).toBe('near'); // VRB 6 could be a 6 kt tailwind over 5
  });

  it('no wind: still ranks by surface and runway in use; no runway at all → none', () => {
    const r = pickRunway(airport({ '24L': { inUse: true } }), null, L);
    expect(r.basis).toBe('missing');
    expect(r.best?.id).toBe('24L');
    const none = pickRunway(airport(Object.fromEntries(['06L', '24R', '06R', '24L', '15', '33'].map(k => [k, { closedBy: 'X' }]))), W(240, 10), L);
    expect(none.best).toBeNull();
  });

  it('every runway over a limit: the least bad is shown and said to be over', () => {
    const r = pickRunway(airport(), W(150, 40, 55), L);
    expect(r.best?.id).toBe('15');
    expect(r.best?.check.status).toBe('ok');
    const r2 = pickRunway([end('06', 60, 9000), end('24', 240, 9000)], W(150, 30), L);
    expect(r2.why).toContain('allOver');
    expect(r2.best?.check.status).toBe('over');
  });
});
