import { describe, expect, it } from 'vitest';
import { activeUpdate, dispatchList, distanceTrial, firstMatch, formScope, isTrialTier, northernRule, parseUpdate,
  publishedTiers, targetStatus, type Scenario } from '../shared/gdpPolicy';
import { gdpFromModel } from '../shared/mail';
import { tierFor } from '../shared/advisory';
import { revision as u } from './fixtures/gdpUpdate';

const standing = [{ name: 'Internal', scope: 'CYXX' }, { name: 'Tier 1', scope: 'CZY' },
  { name: 'Tier 2', scope: 'ZZZ' }, { name: 'Tier 2.10', scope: 'ZTH' }, { name: 'ALL', scope: 'ALL' }];
const ul = activeUpdate(u, 'CYUL', Date.parse(u.ul.from))!;
const yz = publishedTiers(standing, 'CYYZ', u);
describe('dated scope changes', () => {
  it('validates and strips extras and rejects bad dates, duplicate facilities or missing additions', () => {
    expect(parseUpdate({ ...u, privateField: 1 })).toEqual(u);
    for (const bad of [null, {}, { ...u, steps: u.steps.slice(1) }, { ...u, until: u.from },
      { ...u, base: ['ZAA'] }, { ...u, ul: { ...u.ul, one: ['CZY'] } }, { ...u, from: '2026-02-30T00:00:00Z' },
      { ...u, target: [3, 2] }, { ...u, ul: { ...u.ul, north: 99 } }]) expect(() => parseUpdate(bad)).toThrow();
  });
  it('tests both start instants and exclusive expiries independently', () => {
    expect(activeUpdate(u, 'CYUL', Date.parse(u.ul.from) - 1)).toBeUndefined();
    expect(distanceTrial(ul)).toBe(true);
    expect(activeUpdate(u, 'CYYZ', Date.parse(u.from) - 1)).toBeUndefined();
    expect(activeUpdate(u, 'CYYZ', Date.parse(u.from))).toEqual(u);
    expect(distanceTrial(activeUpdate(u, 'CYUL', Date.parse(u.ul.until) - 1))).toBe(true);
    const later = activeUpdate(u, 'CYUL', Date.parse(u.ul.until));
    expect(distanceTrial(later)).toBe(false);
    expect(publishedTiers(standing, 'CYUL', later)[1].scope).toBe('CZY ZBW');
    for (const a of ['CYUL', 'CYYZ']) expect(activeUpdate(u, a, Date.parse(u.until))).toBeUndefined();
    for (const a of ['CYYC', 'CYVR']) expect(activeUpdate(u, a, Date.parse(u.from))).toBeUndefined();
    expect(publishedTiers(standing, 'CYYZ')).toBe(standing);
  });
  it('uses only the two prescribed tiers for distance exemptions and keeps ALL separate', () => {
    const tiers = publishedTiers(standing, 'CYUL', ul);
    expect(tiers.slice(0, 3).map(t => t.scope)).toEqual(['CZY ZBW', 'CZY ZBW ZAA', 'ALL']);
    expect(tiers.filter(t => isTrialTier(t.name)).map(t => t.name)).toEqual(['Tier 1','Tier 2']);
    expect(formScope({ tier: 'Tier 1', scopeText: 'CZY' }, tiers, standing, 'CYUL', ul)).toMatchObject({ text: 'CZY ZBW', missing: false });
    expect(formScope({ tier: 'Tier 1', scopeText: 'CZY', adv: {} }, tiers, standing, 'CYUL', ul)).toMatchObject({ text: 'CZY', missing: true });
  });
  it('cumulates five ordered expansions, preserving other scopes and custom text', () => {
    expect(yz.map(t => t.name)).toEqual(['Internal','Tier 1','Tier 2','Tier 2.1','Tier 2.2','Tier 2.3','Tier 2.4','Tier 2.5','ALL']);
    expect(yz.slice(2,-1).map(t => t.scope.split(' ').length)).toEqual([1,2,4,5,6,7]);
    expect(yz.at(-2)?.scope).toEqual([ ...u.base, ...u.steps.flat() ].join(' '));
    expect(formScope({ tier: 'Tier 2.10', scopeText: 'ZTH' }, yz, standing, 'CYYZ', u)).toMatchObject({ retired: true, text: 'ZTH' });
    expect(formScope({ tier: 'Tier 2', scopeText: 'ZXY' }, yz, standing, 'CYYZ', u)).toMatchObject({ edited: true, text: 'ZXY' });
  });
  it('compares unrounded averages and never auto-widens past missing or below-range data', () => {
    const row = (avgDelay: number | null, scopeName = 'Tier 2'): Scenario => ({ avgDelay, scopeName, controlled: 1, maxDelay: 160 });
    for (const n of [80, 90]) expect(targetStatus(row(n), u.target)).toBe('inside');
    const good = row(82, 'Tier 2.1');
    expect(firstMatch([row(90.001), good, row(80, 'Tier 2.2')], u.target)).toBe(good);
    for (const r of [row(79.999), row(null), { ...row(82), incomplete: true }, { ...row(88), controlled: 0 }])
      expect(firstMatch([r, good], u.target)).toBeNull();
    expect(firstMatch([row(91), row(85, 'ALL')], u.target)).toBeNull();
  });
  it('retains decimal scope numbers on mail and advisory handoff', () => {
    expect(tierFor('2.4', yz.map(t => t.name))).toBe('Tier 2.4');
    for (const tier of ['Tier 2.4', 'ALL']) expect(gdpFromModel('CYYZ', {
      tier, start: u.from, end: '2026-11-30T14:00:00Z', rate: 30, byHour: {},
    }).tier).toBe(tier.replace('Tier ', ''));
  });
});

describe('daily dispatch list', () => {
  const lat = (s: string) => ({ CAAA: 55.001, CBBB: 55, CCCC: 54.9 } as Record<string, number>)[s];
  const parse = (s: string) => dispatchList(s, Date.parse('2026-11-30T23:00Z'), Date.parse('2026-12-01T01:00Z'), 55, lat);
  it('accepts four columns, exact duplicates and overnight ETAs but rejects malformed records', () => {
    const r = parse('ACID ORIG ETD ETA\nabc1, caaa, 2200Z, 23:00\nABC1 CAAA 2200 2300\nQWE4\tCZZZ\t2340\t0020\nABC7 CAAA 2240 0100\nXYZ1 CBBB 2230 2300\nOTH1 CCCC 2100 2345\nABC* CAAA 2359 2460\nXYZ2\nABC1 CAAA 2240 2310');
    expect(r.valid.map(f => [f.acid, f.unverified])).toEqual([['ABC1', false],['QWE4', true]]);
    expect(r.south).toEqual([6, 7]);
    expect(r.outside).toEqual([5]);
    expect(r.invalid).toEqual([8, 9, 10]);
  });
  it('uses latitude strictly north with no carrier filter and keys manual matches by flight and origin', () => {
    const rule = northernRule(55, lat, parse('QWE4 CZZZ 2300 0010').valid);
    expect(rule({ acid: 'OTH45', origin: 'CAAA' })).toBe(true);
    for (const origin of ['CBBB', 'CCCC', 'CXXX']) expect(rule({ acid: 'QWE4', origin })).toBe(false);
    expect(rule({ acid: 'qwe4', origin: 'czzz' })).toBe(true);
    expect(rule({ acid: 'QWE5', origin: 'CZZZ' })).toBe(false);
  });
});
