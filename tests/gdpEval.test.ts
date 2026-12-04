// GDP evaluation: FSM table import (paste/photo text), scope/period/impact, hourly log, and the ETA log that
// lets Vigie measure program delays from successive AADC readings. Inputs are constructed; scopes are examples.
import { describe, expect, it } from 'vitest';
import { parseAadc } from '../shared/aadc';
import { flightsFromLog, measuredDelay, updateEtaLog, type EtaLog } from '../shared/etaLog';
import { parseScope } from '../shared/gdp';
import { aarText, detectColumns, evaluate, flightsFromTable, hourlyLog, parseCellTime, parseDelay, parseTable, rateRuns, reportText, smallestTier, toCsv, type EvalParams } from '../shared/gdpEval';

const T = (iso: string) => Date.parse(`2026-11-30T${iso}:00Z`);
const REF = T('19:00');

describe('table import', () => {
  it('splits tab, pipe, semicolon, comma and space-aligned tables', () => {
    expect(parseTable('ACID\tDCENTR\tPGM DLY\nACA1\tCZY\t30').rows).toEqual([['ACA1', 'CZY', '30']]);
    expect(parseTable('| ACID | DCENTR |\n|---|---|\n| ACA1 | CZY |').rows).toEqual([['ACA1', 'CZY']]);
    expect(parseTable('ACID;DCENTR\nACA1;CZY').delimiter).toBe(';');
    expect(parseTable('ACID,DCENTR\nACA1,CZY').delimiter).toBe(',');
    expect(parseTable('ACID     DCENTR   PROGRAM DELAY\nACA1     CZY      30').rows[0]).toEqual(['ACA1', 'CZY', '30']);
    expect(parseTable('ACA1\tCZY', false).headers).toEqual(['Col 1', 'Col 2']);
  });
  it('recognises FSM headers with generous synonyms', () => {
    expect(detectColumns(['ACID', 'ORIG', 'DCNTR', 'EDCT', 'CTA', 'ETA', 'PGM DELAY', 'Type', 'CTL_TYPE', 'Ctl Exempt', 'CNX status', 'Remarks']))
      .toEqual(['acid', 'origin', 'center', 'ctd', 'cta', 'eta', 'delay', 'type', 'ctl', 'exempt', 'cnx', 'ignore']);
    expect(detectColumns(['Dep center', 'Prog dly', 'CTOT'])).toEqual(['center', 'delay', 'ctd']);
  });
  it('reads times and delays in the usual forms', () => {
    expect(parseCellTime('1930', REF)).toBe(T('19:30'));
    expect(parseCellTime('1930Z', REF)).toBe(T('19:30'));
    expect(parseCellTime('30/2345', REF)).toBe(T('23:45'));
    expect(parseCellTime('300015', T('23:50'))).toBe(Date.parse('2026-11-30T00:15:00Z'));
    expect(parseCellTime('0015', T('23:50'))).toBe(Date.parse('2026-12-01T00:15:00Z')); // nearest day
    expect(parseCellTime('?', REF)).toBeNull();
    expect(parseDelay('45')).toBe(45);
    expect(parseDelay('1:05')).toBe(65);
    expect(parseDelay('')).toBeNull();
  });
});

const TABLE = [
  'ACID\tORIG\tDCENTR\tCTA\tPROGRAM DELAY\tCTL_TYPE\tCNX',
  'ACA101\tCYYZ\tCZY\t1905\t30\tGDP\t',
  'ACA102\tCYOW\tCZU\t1920\t45\tGDP\t',
  'DAL200\tKATL\tZTL\t1930\t60\tGDP\t',      // outside the example scope
  'JZA300\tCYHZ\tCZM\t1945\t\tGDP\t',        // no delay
  'WJA400\tCYYC\t\t1950\t15\tGDP\t',         // empty centre
  'ACA500\tCYYZ\tCZY\t1955\t20\tGDP\tCNX',   // cancelled
  'ACA600\tCYYZ\tCZY\t2010\t90\tGDP\t',      // next hour
].join('\n');

describe('evaluation', () => {
  const t = parseTable(TABLE);
  const flights = flightsFromTable(t, detectColumns(t.headers), REF);
  const base: EvalParams = { scope: parseScope('CZY CZU CZM ZBW ZNY'), from: T('19:00'), to: T('20:00'), by: 'cta', emptyAsZero: false, overrides: {}, hasCenter: true };

  it('counts in-scope flights of the period and classifies the rounded average', () => {
    const r = evaluate(flights, base);
    expect(r.inPeriod).toBe(6);
    expect(r.counted).toBe(2); // ACA101 30 + ACA102 45
    expect(r.total).toBe(75);
    expect(r.avg).toBe(37.5);
    expect(r.impact!.name).toBe('Moderate');
    expect(r.missingDelay).toBe(1);
    expect(r.emptyCenter).toBe(1);
    expect(r.cancelled).toBe(1);
    expect(r.rows.map(x => x.acid)).toEqual(['ACA101', 'ACA102', 'DAL200', 'JZA300', 'WJA400', 'ACA500']);
  });
  it('counts an empty delay as 0 when asked, and honours manual include/exclude', () => {
    const r = evaluate(flights, { ...base, emptyAsZero: true, overrides: { fsm2: true, fsm0: false } });
    // DAL200 added (60), ACA101 removed, JZA300 counted at 0 → 45 + 60 + 0
    expect(r.counted).toBe(3);
    expect(r.total).toBe(105);
    expect(r.rows.filter(x => x.manual).map(x => x.acid)).toEqual(['ACA101', 'DAL200']);
  });
  it('without a centre column, matches the origin and says so', () => {
    const t2 = parseTable(TABLE.split('\n').map(l => l.split('\t').filter((_, i) => i !== 2).join('\t')).join('\n'));
    const f2 = flightsFromTable(t2, detectColumns(t2.headers), REF);
    const r = evaluate(f2, { ...base, hasCenter: false, scope: parseScope('CYYZ CYOW') });
    expect(r.counted).toBe(2);
  });
  it('gives the smallest tier, an hourly log with trend, a report and CSV', () => {
    const tiers = [{ name: 'Tier 1', scope: 'CZY CZU' }, { name: 'Tier 2', scope: 'CZY CZU CZM ZTL' }];
    expect(smallestTier({ center: 'CZU', origin: 'CYOW' }, tiers)).toBe('Tier 1');
    expect(smallestTier({ center: 'ZTL', origin: 'KATL' }, tiers)).toBe('Tier 2');
    expect(smallestTier({ center: 'ZLA', origin: 'KLAX' }, tiers)).toBeNull();
    const log = hourlyLog(flights, base, T('19:00'), T('21:00'));
    expect(log.map(h => [h.counted, h.avg, h.trend])).toEqual([[2, 37.5, null], [1, 90, 'up']]);
    const r = evaluate(flights, base);
    const txt = reportText({ icao: 'CYUL', tier: 'Example', scopeText: 'CZY CZU CZM ZBW ZNY', start: T('19:00'), end: T('23:00'), from: T('19:00'), to: T('20:00'), by: 'cta', source: 'FSM table', r, fmt: ms => new Date(ms).toISOString().slice(11, 16).replace(':', '') + 'Z', levelName: n => n });
    expect(txt.split('\n')[0]).toBe('CYUL GDP evaluation — 1900Z–1959Z (by CTA)');
    expect(txt).toContain('2 flights counted · total program delay 75 min · average 38 min · impact Moderate');
    const csv = toCsv(r, () => 'Tier 1', ms => (ms == null ? '' : new Date(ms).toISOString()));
    expect(csv.split('\n')).toHaveLength(7);
  });
});

describe('ETA log (delays measured by Vigie from AADC)', () => {
  const reading = (eta: string, etd = 'P30/1700', acid = 'ACA101', center = 'CZY') => parseAadc({
    name: 'CYUL', dateTime: '301700', month: 11, day: 30, year: 2026, defaultAarRate: 32, control: 'No GDP', rates: [], fixes: [],
    timeBuckets: [{ day: 30, time: '1900', counts: [], flights: [{ acid, type: 'A320', origin: 'CYYZ', etd, destination: 'CYUL', eta, ete: '70', departureCenter: center, majorAirline: 'ACA' }] }],
  }, new Date('2026-11-30T17:00:00Z'));

  it('keeps the last ETA before control and measures CTA − ETA', () => {
    let log: EtaLog = {};
    log = updateEtaLog(log, reading('E30/1900'), T('17:00'));
    log = updateEtaLog(log, reading('E30/1905'), T('17:30'));
    log = updateEtaLog(log, reading('C30/1945'), T('18:00')); // GDP issued
    log = updateEtaLog(log, reading('C30/1950'), T('18:30')); // revision
    const r = log['ACA101|CYYZ'];
    expect([r.preEta, r.cta]).toEqual([T('19:05'), T('19:50')]);
    expect(measuredDelay(r)).toBe(45);
    log = updateEtaLog(log, reading('A30/1952', 'A30/1840'), T('19:55'));
    expect(measuredDelay(log['ACA101|CYYZ'])).toBe(45); // still counted once landed
    const f = flightsFromLog(log)[0];
    expect(f).toMatchObject({ controlled: true, delay: 45, cta: T('19:50'), eta: T('19:52'), arrived: true, exempt: false });
  });
  it('cannot measure a flight first seen already controlled', () => {
    const log = updateEtaLog({}, reading('C30/1945'), T('18:00'));
    expect(measuredDelay(log['ACA101|CYYZ'])).toBeNull();
    expect(flightsFromLog(log)[0]).toMatchObject({ controlled: true, delay: null, unmeasured: true });
  });
  it('handles release from control and a new flight with the same call sign', () => {
    let log = updateEtaLog({}, reading('E30/1900'), T('17:00'));
    log = updateEtaLog(log, reading('C30/1930'), T('17:30'));
    log = updateEtaLog(log, reading('E30/1910'), T('18:00')); // program cancelled
    expect(log['ACA101|CYYZ']).toMatchObject({ cta: null, ctlAt: null, preEta: T('19:10') });
    const next = parseAadc({ name: 'CYUL', dateTime: '011700', month: 12, day: 1, year: 2026, rates: [], fixes: [], timeBuckets: [{ day: 1, time: '1900', counts: [], flights: [{ acid: 'ACA101', origin: 'CYYZ', etd: 'P01/1700', eta: 'E01/1900', departureCenter: 'CZY' }] }] }, new Date('2026-12-01T17:00:00Z'));
    log = updateEtaLog(log, next, Date.parse('2026-12-01T17:00:00Z'));
    expect(log['ACA101|CYYZ'].firstSeen).toBe(Date.parse('2026-12-01T17:00:00Z'));
  });
  it('evaluates the log: measured delays counted, unmeasured flagged, never-controlled flights exempt', () => {
    let log = updateEtaLog({}, reading('E30/1900'), T('17:00'));
    log = updateEtaLog(log, reading('C30/1930'), T('17:30'));
    log = updateEtaLog(log, reading('C30/1940', 'P30/1700', 'ACA202'), T('17:30'));
    log = updateEtaLog(log, reading('E30/1915', 'A30/1800', 'JZA303', 'CZU'), T('17:30'));
    const r = evaluate(flightsFromLog(log), { scope: parseScope('CZY CZU'), from: T('19:00'), to: T('20:00'), by: 'cta', emptyAsZero: false, overrides: {}, hasCenter: true });
    expect(r.counted).toBe(1);
    expect(r.total).toBe(30);
    expect(r.missingDelay).toBe(1); // ACA202: controlled, not seen before
    expect(r.exempt).toBe(1);       // JZA303: never controlled
  });
  it('drops flights not seen for 36 h', () => {
    const log = updateEtaLog({}, reading('E30/1900'), T('17:00'));
    const later = updateEtaLog(log, reading('E01/1900', 'P01/1700', 'XXX1'), T('17:00') + 37 * 3600_000);
    expect(Object.keys(later)).toEqual(['XXX1|CYYZ']);
  });
});

describe('typed times and AAR by hour', () => {
  it('reads clock times typed by hand', async () => {
    const { parseClock } = await import('../shared/tz');
    expect(parseClock('1430')).toEqual({ day: null, h: 14, m: 30 });
    expect(parseClock('14:30')).toEqual({ day: null, h: 14, m: 30 });
    expect(parseClock('14h30')).toEqual({ day: null, h: 14, m: 30 });
    expect(parseClock(' 1430Z ')).toEqual({ day: null, h: 14, m: 30 });
    expect(parseClock('930')).toEqual({ day: null, h: 9, m: 30 });
    expect(parseClock('14')).toEqual({ day: null, h: 14, m: 0 });
    expect(parseClock('04/1430')).toEqual({ day: 4, h: 14, m: 30 });
    expect(parseClock('04 1430')).toEqual({ day: 4, h: 14, m: 30 });
    expect(parseClock('041430')).toEqual({ day: 4, h: 14, m: 30 });
    for (const bad of ['', '2460', '1475', '25', 'abc', '32/1200', '1430x']) expect(parseClock(bad)).toBeNull();
  });
  it('merges the hours whose AAR differs into runs and writes them in the report', () => {
    const by = { [new Date(T('20:00')).toISOString()]: 30, [new Date(T('21:00')).toISOString()]: 30, [new Date(T('23:00')).toISOString()]: 28 };
    const runs = rateRuns(T('19:30'), T('23:45'), 34, by);
    expect(runs).toEqual([{ from: T('20:00'), to: T('22:00'), rate: 30 }, { from: T('23:00'), to: T('23:45'), rate: 28 }]);
    const fmt = (ms: number) => new Date(ms).toISOString().slice(11, 16).replace(':', '') + 'Z';
    expect(aarText(34, runs, fmt)).toBe('AAR 34 (2000Z–2159Z 30, 2300Z–2344Z 28)');
    expect(aarText(34, [], fmt)).toBe('AAR 34');
    // a changed first hour counts from the (non-hour) program start
    expect(rateRuns(T('19:30'), T('21:00'), 34, { [new Date(T('19:00')).toISOString()]: 25 })).toEqual([{ from: T('19:30'), to: T('20:00'), rate: 25 }]);
    const r = evaluate([], { scope: { all: true, centers: new Set(), airports: new Set(), unknown: [] } as never, from: T('19:00'), to: T('20:00'), by: 'cta', emptyAsZero: false, overrides: {}, hasCenter: true });
    const txt = reportText({ icao: 'CYUL', tier: 'Example', scopeText: 'ALL', start: T('19:30'), end: T('23:45'), from: T('19:30'), to: T('20:00'), by: 'cta', source: 'FSM table', r, fmt, levelName: n => n, aar: aarText(34, runs, fmt) });
    expect(txt.split('\n')[1]).toBe('Program 1930Z–2344Z · AAR 34 (2000Z–2159Z 30, 2300Z–2344Z 28) · scope Example (ALL)');
  });
});
