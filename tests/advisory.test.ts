// GDP advisories → model inputs (shared/advisory.ts). The CYVR text is the NAV CANADA advisory of 2026-12-04 as
// published on the ATCSCC advisory page (public); the EWR one is invented, in the FAA layout.
import { describe, expect, it } from 'vitest';
import { advisoryProgram, parseAdvisory, sameAirport, tierFor } from '../shared/advisory';

const CYVR = `ATCSCC Advisory
NAV CANADA ADVZY 011 CYVR/CZV 12/04/2026 CDM PROPOSED GROUND DELAY PROGRAM
MESSAGE: CTL ELEMENT: CYVR
ELEMENT TYPE: APT
ADL TIME: 2119Z
DELAY ASSIGNMENT MODE: UDP
ARRIVALS ESTIMATED FOR: 04/2245Z – 05/0314Z
ANTICIPATED CUMULATIVE PROGRAM PERIOD: 04/2245Z – 05/0314Z
ANTICIPATED PROGRAM RATE: 24/27/27/24/24/24
FLT INCL: ALL CNDN AND CONTIGUOUS US DEP
DEP SCOPE: (2NDTIER) CZW ZLA ZLC ZDV ZOA ZSE CZE CZV
ANTICIPATED MAXIMUM DELAY: 71
ANTICIPATED AVERAGE DELAY: 20
IMPACTING CONDITION: VOLUME / VOLUME
COMMENTS:
USER UPDATES MUST BE RECEIVED BY: 04/2200Z
EFFECTIVE TIME: 042123-042259
SIGNATURE: 26/12/04 21:25`;

const EWR = `ATCSCC ADVZY 045 EWR/ZNY 12/31/2026 CDM GROUND DELAY PROGRAM
CTL ELEMENT: EWR
ELEMENT TYPE: APT
ADL TIME: 01/0022Z
DELAY ASSIGNMENT MODE: UDP
ARRIVALS ESTIMATED FOR: 01/0100Z - 01/0359Z
PROGRAM RATE: 36/32/32
FLT INCL: ALL CONTIGUOUS US DEP
DEP FACILITIES INCLUDED: (MANUAL) ZNY ZDC ZBW ZOB
CANADIAN DEP ARPTS INCLUDED: CYYZ CYUL
DELAY LIMIT: 180
MAXIMUM DELAY: 112
AVERAGE DELAY: 41
IMPACTING CONDITION: WEATHER / LOW CEILINGS`;

describe('GDP advisory', () => {
  it('reads the NAV CANADA proposed GDP (end minute included, ADL the same day)', () => {
    const a = parseAdvisory(CYVR)!;
    expect(a).toMatchObject({
      number: '011', airport: 'CYVR', proposed: true, mode: 'UDP',
      adl: '2026-12-04T21:19:00.000Z', start: '2026-12-04T22:45:00.000Z', end: '2026-12-05T03:15:00.000Z',
      rates: [24, 27, 27, 24, 24, 24], tier: '2NDTIER', avgDelay: 20, maxDelay: 71, delayLimit: null, reason: 'VOLUME / VOLUME',
    });
    expect(a.scope).toEqual(['CZW', 'ZLA', 'ZLC', 'ZDV', 'ZOA', 'ZSE', 'CZE', 'CZV']);
  });
  it('reads an FAA advisory across midnight and the year end, with Canadian airports and a delay limit', () => {
    const a = parseAdvisory(EWR)!;
    expect(a).toMatchObject({ airport: 'EWR', proposed: false, start: '2027-01-01T01:00:00.000Z', end: '2027-01-01T04:00:00.000Z', adl: '2027-01-01T00:22:00.000Z', rates: [36, 32, 32], tier: 'MANUAL', delayLimit: 180, maxDelay: 112, avgDelay: 41 });
    expect(a.scope).toEqual(['ZNY', 'ZDC', 'ZBW', 'ZOB', 'CYYZ', 'CYUL']);
    expect(sameAirport(a, 'KEWR')).toBe(true);
    expect(sameAirport(a, 'CYVR')).toBe(false);
  });
  it('refuses text that is not a GDP advisory, and maps tier labels', () => {
    expect(parseAdvisory('ATCSCC ADVZY 012 DCC 12/04/2026 OPERATIONS PLAN\nNothing here')).toBeNull();
    expect(parseAdvisory(CYVR.replace(/ANTICIPATED PROGRAM RATE.*\n/, ''))).toBeNull();
    expect(tierFor('2NDTIER', ['Tier 1', 'Tier 2', 'Tier 3'])).toBe('Tier 2');
    expect(tierFor('MANUAL', ['Tier 1'])).toBeNull();
  });
});

describe('program set by an advisory (1.54)', () => {
  it('window, first rate, the other hours by clock hour, and a custom scope when no tier matches', () => {
    const a = parseAdvisory(EWR)!;
    const p = advisoryProgram(a, [{ name: 'Test tier 1', scope: 'ZNY ZDC' }]);
    expect([p.start, p.end, p.rate]).toEqual(['2027-01-01T01:00:00.000Z', '2027-01-01T04:00:00.000Z', 36]);
    expect(p.byHour).toEqual({ '2027-01-01T02:00:00.000Z': 32, '2027-01-01T03:00:00.000Z': 32 });
    expect([p.tier, p.scopeText.split(' ').sort().join(' ')]).toEqual([null, 'CYUL CYYZ ZBW ZDC ZNY ZOB']);
  });
  it('the configured tier when its facilities are exactly the advisory’s (tier list written from the public advisory above)', () => {
    const a = parseAdvisory(CYVR)!;
    const p = advisoryProgram(a, [{ name: 'Test tier 1', scope: 'CZV' }, { name: 'Test tier 2', scope: 'CZW ZLA ZLC ZDV ZOA ZSE CZE CZV' }]);
    expect([p.tier, p.rate, Object.values(p.byHour)]).toEqual(['Test tier 2', 24, [27, 27]]);
  });
});
