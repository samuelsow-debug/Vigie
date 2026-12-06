// GDP evaluation: FSM table import (paste/photo text), scope/period/impact, hourly log, and the ETA log that
// lets Vigie measure program delays from successive AADC readings. Inputs are constructed; scopes are examples.
import { describe, expect, it } from 'vitest';
import { parseAadc } from '../shared/aadc';
import { acidNorm, dedupeLog, flightsFromLog, measuredDelay, modelTimes, updateEtaLog, type EtaLog } from '../shared/etaLog';
import { parseScope } from '../shared/gdp';
import { aarCapacity, aarText, detectColumns, evaluate, flightsFromTable, hourlyLog, parseCellTime, parseDelay, parseTable, periodRates, reportText, smallestTier, toCsv, type EvalParams } from '../shared/gdpEval';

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
    expect(txt).toContain(`Recap: ${r.inPeriod} arrivals in the period · ${r.inScope} in scope · 2 flights counted · total program delay 75 min · average 38 min · maximum ${r.max} min (${r.maxAcid}) · impact Moderate`);
    expect(r.max).toBe(Math.max(...r.rows.filter(x => x.counted).map(x => x.delay ?? 0)));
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
    log = updateEtaLog(log, reading('E30/1915', 'P30/1800', 'JZA303', 'CZU'), T('17:30'));
    log = updateEtaLog(log, reading('E30/1920', 'A30/1800', 'TST404', 'CZU'), T('18:10')); // first seen airborne
    const r = evaluate(flightsFromLog(log), { scope: parseScope('CZY CZU'), from: T('19:00'), to: T('20:00'), by: 'cta', emptyAsZero: false, overrides: {}, hasCenter: true });
    expect(r.counted).toBe(1);
    expect(r.total).toBe(30);
    expect(r.missingDelay).toBe(1); // ACA202: controlled, not seen before
    expect(r.exempt).toBe(1);       // JZA303: seen on the ground, never controlled
    expect(r.unseen).toBe(1);       // TST404: control unknown
  });
  it('a controlled flight stays controlled after take-off (the FAA list drops the C prefix when airborne)', () => {
    let log = updateEtaLog({}, reading('E30/1900'), T('17:00'));
    log = updateEtaLog(log, reading('C30/1930'), T('17:30'));               // controlled, on the ground
    log = updateEtaLog(log, reading('E30/1928', 'A30/1818'), T('18:20'));   // airborne: an ordinary ETA again
    const r = log['ACA101|CYYZ'];
    expect(r.ctlAt).toBe(T('17:30'));
    expect(r.cta).toBe(T('19:30'));
    expect(r.preEta).toBe(T('19:00')); // the ETA before control is not overwritten by the airborne ETA
    expect(measuredDelay(r)).toBe(30);
    log = updateEtaLog(log, reading('A30/1929', 'A30/1818'), T('19:35'));   // landed
    expect(flightsFromLog(log)[0]).toMatchObject({ controlled: true, delay: 30, arrived: true, exempt: false, cta: T('19:30') });
    // an estimated airborne time (E-prefixed ETD) counts as departed too
    let l2 = updateEtaLog({}, reading('E30/1900'), T('17:00'));
    l2 = updateEtaLog(l2, reading('C30/1930'), T('17:30'));
    l2 = updateEtaLog(l2, reading('E30/1931', 'E30/1820'), T('18:25'));
    expect(measuredDelay(l2['ACA101|CYYZ'])).toBe(30);
  });
  it('a flight first seen after departure is flagged, not called exempt', () => {
    const air = updateEtaLog({}, reading('E30/1915', 'A30/1800', 'TST303'), T('18:10'));
    expect(flightsFromLog(air)[0]).toMatchObject({ controlled: false, exempt: false, unseen: true });
    let gnd = updateEtaLog({}, reading('E30/1915', 'P30/1800', 'TST304'), T('17:10'));
    gnd = updateEtaLog(gnd, reading('E30/1916', 'A30/1802', 'TST304'), T('18:10'));
    expect(flightsFromLog(gnd)[0]).toMatchObject({ controlled: false, exempt: true });
    expect(flightsFromLog(gnd)[0].unseen).toBeUndefined();
    // a record kept from an earlier version (no flag) keeps its earlier reading
    const old: EtaLog = { 'TST303|CYYZ': { ...air['TST303|CYYZ'] } };
    delete old['TST303|CYYZ'].gnd;
    expect(flightsFromLog(old)[0]).toMatchObject({ exempt: true });
  });
  it('reads an FSM arrivals list: type-prefixed times (A30/1909), no CTA column', () => {
    // invented flights in the layout of an FSM "Arrivals" list
    const txt = ['ACID\tTYPE\tETD\tETA\tDCENTR\tORIG\tDEST\tProgramDelay',
      'TST11\tB738\tA30/1756\tA30/1909\tCZU\tCYOW\tCYUL\t28', 'TST12\tA320\tA30/1537\tA30/1901\tZLA\tKLAX\tCYUL\t0', 'TST13\tDH8D\tA30/1803\tA30/1912\tCZY\tCYTZ\tCYUL\t18'].join('\n');
    const t = parseTable(txt, true);
    const cols = detectColumns(t.headers);
    expect(cols).toEqual(['acid', 'type', 'etd', 'eta', 'center', 'origin', 'ignore', 'delay']);
    const fl = flightsFromTable(t, cols, T('19:00'));
    expect(fl[0].eta).toBe(T('19:09'));
    expect(fl[0].etd).toBe(T('17:56'));
    const r = evaluate(fl, { scope: parseScope('CZY CZU'), from: T('19:00'), to: T('19:15'), by: 'eta', emptyAsZero: false, overrides: {}, hasCenter: true });
    expect(r).toMatchObject({ inPeriod: 3, inScope: 2, counted: 2, total: 46, max: 28, maxAcid: 'TST11', outOfScope: 1 });
    expect(parseCellTime('C30/1945', T('19:00'))).toBe(T('19:45'));
    expect(parseCellTime('E01/0005', T('23:00'))).toBe(Date.parse('2026-12-01T00:05:00Z'));
    expect(parseCellTime('ABC', T('19:00'))).toBeNull();
  });
  it('one flight under two spellings of its call sign (leading zero) is one record; its history is kept', () => {
    expect(acidNorm('KAL071')).toBe('KAL71');
    expect(acidNorm('ACA0101')).toBe('ACA101');
    expect(acidNorm('XXXXXXX')).toBe('XXXXXXX');
    expect(acidNorm('N071AB')).toBe('N071AB');
    // invented: listed as TST71 before control, renamed TST071 when the program controls it
    let log = updateEtaLog({}, reading('E30/1900', 'P30/1700', 'TST71'), T('17:00'));
    log = updateEtaLog(log, reading('C30/1925', 'P30/1700', 'TST071'), T('17:30'));
    expect(Object.keys(log)).toEqual(['TST071|CYYZ']);
    expect(log['TST071|CYYZ'].aka).toEqual(['TST71']);
    const f = flightsFromLog(log)[0];
    expect(f).toMatchObject({ acid: 'TST071', controlled: true, delay: 25, aka: ['TST71'] }); // ETA seen as TST71
    expect(modelTimes(log).pre['TST071|CYYZ']).toBe(Date.parse('2026-11-30T19:00:00Z'));
  });
  it('a log kept before the fix is healed: the stale spelling merges into the one seen last', () => {
    const a = updateEtaLog({}, reading('E30/1848', 'P30/1700', 'TST71'), T('17:00'));
    const b = updateEtaLog({}, reading('A30/1852', 'A30/0841', 'TST071'), T('19:30'));
    const both: EtaLog = { ...a, ...b };
    expect(Object.keys(both)).toHaveLength(2);
    const fl = flightsFromLog(both);
    expect(fl.map(x => x.acid)).toEqual(['TST071']);
    expect(fl[0].aka).toEqual(['TST71']);
    expect(Object.keys(dedupeLog(both))).toEqual(['TST071|CYYZ']);
  });
  it('not merged: other origin, more than 3 h apart, or a different flight number', () => {
    const x = updateEtaLog({}, reading('E30/1848', 'P30/1700', 'TST71'), T('17:00'));
    const far = updateEtaLog({}, reading('E30/2300', 'P30/2100', 'TST071'), T('17:00'));
    expect(flightsFromLog({ ...x, ...far })).toHaveLength(2); // 4 h 12 apart: two legs
    const other = updateEtaLog({}, reading('E30/1850', 'P30/1700', 'TST710'), T('17:00'));
    expect(flightsFromLog({ ...x, ...other })).toHaveLength(2);
    const o2 = { ...x['TST71|CYYZ'], acid: 'TST071', origin: 'KJFK' };
    expect(flightsFromLog({ ...x, 'TST071|KJFK': o2 })).toHaveLength(2);
  });
  it('drops flights not seen for 36 h', () => {
    const log = updateEtaLog({}, reading('E30/1900'), T('17:00'));
    const later = updateEtaLog(log, reading('E01/1900', 'P01/1700', 'XXX1'), T('17:00') + 37 * 3600_000);
    expect(Object.keys(later)).toEqual(['XXX1|CYYZ']);
  });
});

describe('AAR of the evaluated period (1.31)', () => {
  const H = 3600_000;
  const at = (hhmm: string) => Date.UTC(2026, 0, 10, Number(hhmm.slice(0, 2)), Number(hhmm.slice(2)));
  const k = (hhmm: string) => new Date(at(hhmm)).toISOString();
  const fmt = (ms: number) => new Date(ms).toISOString().slice(11, 16).replace(':', '') + 'Z';

  it('takes the program rate where no hour has its own, merged into runs clipped to the period', () => {
    expect(periodRates(at('1630'), at('1715'), 40, {})).toEqual([{ from: at('1630'), to: at('1715'), rate: 40 }]);
    const runs = periodRates(at('1600'), at('1900'), 40, { [k('1700')]: 25, [k('1800')]: 25 });
    expect(runs).toEqual([{ from: at('1600'), to: at('1700'), rate: 40 }, { from: at('1700'), to: at('1900'), rate: 25 }]);
    expect(periodRates(at('1700'), at('1700'), 40, {})).toEqual([]);
  });

  it('writes one AAR, or the runs when it changes within the period', () => {
    expect(aarText(periodRates(at('1600'), at('1800'), 40, { [k('1600')]: 22, [k('1700')]: 22 }), fmt)).toBe('AAR 22');
    expect(aarText(periodRates(at('1615'), at('1800'), 40, { [k('1700')]: 25 }), fmt)).toBe('AAR 1615Z–1659Z 40, 1700Z–1759Z 25');
    expect(aarText([], fmt)).toBe('');
  });

  it('gives the arrivals the AAR allows over the period', () => {
    expect(aarCapacity(periodRates(at('1630'), at('1715'), 40, {}))).toBe(30);
    expect(aarCapacity(periodRates(at('1600'), at('1800'), 40, { [k('1700')]: 25 }))).toBe(65);
    expect(aarCapacity(periodRates(at('1600'), at('1600') + 2 * H, 12, {}))).toBe(24);
  });

  it('puts the period AAR on the report heading', () => {
    const r = evaluate([], { scope: parseScope('AAA'), from: at('1600'), to: at('1700'), by: 'cta', emptyAsZero: false, overrides: {}, hasCenter: true });
    const txt = reportText({ icao: 'TEST', tier: 'Example', scopeText: 'AAA', start: at('1500'), end: at('1900'), from: at('1600'), to: at('1700'), by: 'cta', source: 'x', r, fmt, levelName: n => n, aar: 'AAR 31' });
    expect(txt.split('\n')[0]).toBe('TEST GDP evaluation — 1600Z–1659Z (by CTA) · AAR 31');
  });
});
