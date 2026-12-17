// GDP evaluation: FSM table import (paste/photo text), scope/period/impact, hourly log, and the ETA log that
// lets Vigie measure program delays from successive AADC readings. Inputs are constructed; scopes are examples.
import { describe, expect, it } from 'vitest';
import { parseAadc } from '../shared/aadc';
import { acidNorm, dedupeLog, flightsFromLog, measuredDelay, modelTimes, updateEtaLog, type EtaLog } from '../shared/etaLog';
import { parseScope } from '../shared/gdp';
import { aarCapacity, aarText, detectColumns, evaluate, flightKey, flightsFromTable, hourlyLog, mergeFsm, parseCellTime, parseDelay, parseTable, periodRates, reportText, smallestTier, timeOf, toCsv, type EvalParams } from '../shared/gdpEval';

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
  const base: EvalParams = { scope: parseScope('CZM CZY ZOB CZU'), from: T('19:00'), to: T('20:00'), by: 'cta', emptyAsZero: false, overrides: {}, hasCenter: true };

  it('keeps individually exempt arrivals in the total but out of the average and annotates the export', () => {
    const individual = { matches: (f: {acid: string}) => f.acid === 'ACA101', start: REF, end: T('20:00') };
    const r = evaluate(flights, { ...base, individual, overrides: { fsm0: true } });
    expect(r).toMatchObject({ arrivals: 5, captured: 2, total: 45, avg: 22.5 });
    expect(toCsv(r, () => null, String)).toContain('individual exemption');
    expect(evaluate(flights, { ...base, individual: { ...individual, end: T('19:05') } }).captured).toBe(3);
  });
  it('counts the arrivals, the captured flights, the total delay, and divides: total ÷ captured', () => {
    const r = evaluate(flights, base);
    expect(r.arrivals).toBe(5);          // 6 rows in the hour, the cancelled one left out
    expect(r.captured).toBe(3);          // ACA101, ACA102, JZA300 — within the scope
    expect(r.total).toBe(75);            // 30 + 45 (+ nothing known for JZA300)
    expect(r.avg).toBe(25);              // 75 ÷ 3 captured flights
    expect(r.noFigure).toBe(1);          // JZA300: the result is a minimum
    expect(r.impact!.name).toBe('Moderate');
    expect(r.outOfScope).toBe(2);        // DAL200 (other centre), WJA400 (empty centre)
    expect(r.emptyCenter).toBe(1);
    expect(r.cancelled).toBe(1);
    expect(r.bySource).toMatchObject({ fsm: 2, typed: 0 });
    expect([r.max, r.maxAcid]).toEqual([45, 'ACA102']);
    expect(r.rows.map(x => x.acid)).toEqual(['ACA101', 'ACA102', 'DAL200', 'JZA300', 'WJA400', 'ACA500']);
    expect(r.rows.filter(x => x.captured).map(x => x.acid)).toEqual(['ACA101', 'ACA102', 'JZA300']);
  });
  it('a flight with no figure counts as a known 0 when asked; rows can be captured or left out by hand', () => {
    const r = evaluate(flights, { ...base, emptyAsZero: true, overrides: { fsm2: true, fsm0: false } });
    // DAL200 added (60), ACA101 removed, JZA300 at 0 → (45 + 60 + 0) ÷ 3
    expect(r.captured).toBe(3);
    expect(r.total).toBe(105);
    expect(r.avg).toBe(35);
    expect(r.noFigure).toBe(0);
    expect(r.rows.find(x => x.acid === 'JZA300')).toMatchObject({ delayEff: 0, fig: 'zero' });
    expect(r.rows.filter(x => x.manual).map(x => x.acid)).toEqual(['ACA101', 'DAL200']);
  });
  it('a delay typed by hand fills in or replaces a figure', () => {
    const r = evaluate(flights, { ...base, delays: { [flightKey({ acid: 'JZA300', origin: 'CYHZ' })]: 12, [flightKey({ acid: 'ACA0101', origin: 'cyyz' })]: 40 } });
    expect(r.rows.find(x => x.acid === 'JZA300')).toMatchObject({ delayEff: 12, fig: 'typed' });
    expect(r.rows.find(x => x.acid === 'ACA101')).toMatchObject({ delayEff: 40, fig: 'typed', delay: 30 }); // leading zeros ignored
    expect([r.total, r.captured, r.noFigure]).toEqual([97, 3, 0]);
    expect(r.avg).toBeCloseTo(97 / 3, 6);
  });
  it('without a centre column, matches the origin and says so', () => {
    const t2 = parseTable(TABLE.split('\n').map(l => l.split('\t').filter((_, i) => i !== 2).join('\t')).join('\n'));
    const f2 = flightsFromTable(t2, detectColumns(t2.headers), REF);
    const r = evaluate(f2, { ...base, hasCenter: false, scope: parseScope('CYYZ CYOW') });
    expect(r.captured).toBe(2);
  });
  it('gives the smallest tier, an hourly log with trend, a report with the maths, and CSV', () => {
    const tiers = [{ name: 'Tier 1', scope: 'CZY CZU' }, { name: 'Tier 2', scope: 'CZY CZU CZM ZTL' }];
    expect(smallestTier({ center: 'CZU', origin: 'CYOW' }, tiers)).toBe('Tier 1');
    expect(smallestTier({ center: 'ZTL', origin: 'KATL' }, tiers)).toBe('Tier 2');
    expect(smallestTier({ center: 'ZLA', origin: 'KLAX' }, tiers)).toBeNull();
    const log = hourlyLog(flights, base, T('19:00'), T('21:00'));
    expect(log.map(h => [h.arrivals, h.captured, h.noFigure, h.avg, h.trend])).toEqual([[5, 3, 1, 25, null], [1, 1, 0, 90, 'up']]);
    const r = evaluate(flights, { ...base, emptyAsZero: true });
    const txt = reportText({ icao: 'CYUL', tier: 'Example', scopeText: 'CZM CZY ZOB CZU', start: T('19:00'), end: T('23:00'), from: T('19:00'), to: T('20:00'), by: 'cta', source: 'FSM list only', r, fmt: ms => new Date(ms).toISOString().slice(11, 16).replace(':', '') + 'Z', levelName: n => n });
    expect(txt.split('\n')[0]).toBe('CYUL GDP evaluation — 1900Z–1959Z (by CTA)');
    expect(txt).toContain('Arrivals in the period: 5 · captured (in scope): 3');
    expect(txt).toContain('Total program delay: 75 min ÷ 3 captured flights = average 25.0 min · maximum 45 min (ACA102)');
    expect(txt).toContain('Impact: Moderate');
    const open = reportText({ icao: 'CYUL', tier: 'Example', scopeText: 'x', start: T('19:00'), end: T('23:00'), from: T('19:00'), to: T('20:00'), by: 'arr', source: 's', r: evaluate(flights, base), fmt: ms => String(ms), levelName: n => n });
    expect(open).toContain('(by arrival time)');
    expect(open).toContain('Total program delay: at least 75 min ÷ 3 captured flights = average at least 25.0 min');
    expect(open).toContain('1 captured flights have no delay figure (counted as 0)');
    const csv = toCsv(r, () => 'Tier 1', ms => (ms == null ? '' : new Date(ms).toISOString()));
    expect(csv.split('\n')).toHaveLength(7);
    expect(csv.split('\n')[0]).toContain('Program delay (min),Delay source,Captured');
  });
  it('takes the period by arrival: the actual arrival once landed, else the CTA, else the ETA', () => {
    const f = (o: Partial<Parameters<typeof timeOf>[0]>) => ({ id: 'x', acid: 'TST1', origin: 'CYOW', center: 'CZU', type: '', cta: null, eta: null, ctd: null, etd: null, delay: null, source: 'measured' as const, controlled: false, exempt: false, cancelled: false, ctlType: '', ...o });
    expect(timeOf(f({ cta: T('19:58'), eta: T('20:03'), arrived: true, controlled: true }), 'arr')).toBe(T('20:03'));
    expect(timeOf(f({ cta: T('19:58'), eta: T('19:20'), controlled: true }), 'arr')).toBe(T('19:58')); // not landed: its slot
    expect(timeOf(f({ eta: T('19:40') }), 'arr')).toBe(T('19:40'));
    expect(timeOf(f({ cta: T('19:58'), eta: T('20:03'), arrived: true, controlled: true }), 'cta')).toBe(T('19:58'));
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
    expect(r.arrivals).toBe(4);
    expect(r.captured).toBe(4);
    expect(r.total).toBe(30);       // ACA101 measured 30; JZA303 a known 0
    expect(r.avg).toBe(7.5);        // 30 ÷ 4 — a minimum:
    expect(r.noFigure).toBe(2);
    expect(r.unmeasured).toBe(1);   // ACA202: controlled, not seen before
    expect(r.unseen).toBe(1);       // TST404: first seen airborne, control unknown
    expect(r.bySource).toMatchObject({ measured: 1, notctl: 1 }); // JZA303: watched on the ground, never controlled
  });
  it('arrivals from the log take the program delays of an FSM list, matched by call sign', () => {
    let log = updateEtaLog({}, reading('E30/1920', 'A30/1800', 'TST71', 'CZU'), T('18:10'));   // first seen airborne: no figure
    log = updateEtaLog(log, reading('E30/1930', 'A30/1810', 'TST72', 'CZU'), T('18:10'));
    log = updateEtaLog(log, reading('E30/1940', 'A30/1700', 'TST73', 'ZLA'), T('18:10'));       // outside the scope
    const fl = flightsFromLog(log);
    // invented FSM list: TST071 is TST71; TST99 is not in Vigie's log
    const tb = parseTable('ACID\tETA\tDCENTR\tORIG\tProgramDelay\nTST071\tA30/1921\tCZU\tCYYZ\t28\nTST72\tA30/1931\tCZU\tCYYZ\t0\nTST99\tA30/1950\tCZY\tCYTZ\t14');
    const fsm = flightsFromTable(tb, detectColumns(tb.headers), T('19:00'));
    const m = mergeFsm(fl, fsm);
    expect([m.matched, m.added, m.flights.length]).toEqual([2, 1, 4]);
    const p: EvalParams = { scope: parseScope('CZY CZU'), from: T('19:00'), to: T('20:00'), by: 'arr', emptyAsZero: false, overrides: {}, hasCenter: true };
    const before = evaluate(fl, p);
    expect([before.arrivals, before.captured, before.total, before.noFigure]).toEqual([3, 2, 0, 2]);
    const r = evaluate(m.flights, p);
    expect([r.arrivals, r.captured, r.total, r.noFigure]).toEqual([4, 3, 42, 0]);
    expect(r.avg).toBe(14);
    expect(r.bySource.fsm).toBe(3);
    expect(r.rows.find(x => x.acid === 'TST71')).toMatchObject({ delayEff: 28, fig: 'fsm' }); // the log's row, the FSM figure
    // the same call sign from another airport is not matched
    const other = flightsFromTable(parseTable('ACID\tETA\tDCENTR\tORIG\tProgramDelay\nTST71\tA30/1921\tZNY\tKJFK\t50'), ['acid', 'eta', 'center', 'origin', 'delay'], T('19:00'));
    expect(mergeFsm(fl, other)).toMatchObject({ matched: 0, added: 1 });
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
    expect(flightsFromLog(air)[0].delay).toBeNull();
    // watched on the ground up to its departure and never controlled: no program delay, a known 0
    let gnd = updateEtaLog({}, reading('E30/1915', 'P30/1800', 'TST304'), T('17:10'));
    gnd = updateEtaLog(gnd, reading('E30/1915', 'P30/1800', 'TST304'), T('17:58'));
    gnd = updateEtaLog(gnd, reading('E30/1916', 'A30/1802', 'TST304'), T('18:05'));
    expect(flightsFromLog(gnd)[0]).toMatchObject({ controlled: false, exempt: true, delay: 0 });
    expect(flightsFromLog(gnd)[0].unseen).toBeUndefined();
    // seen on the ground, then not watched for an hour before it was seen airborne: it may have been controlled
    let gap = updateEtaLog({}, reading('E30/1915', 'P30/1800', 'TST305'), T('17:00'));
    gap = updateEtaLog(gap, reading('E30/1930', 'A30/1815', 'TST305'), T('18:20'));
    expect(flightsFromLog(gap)[0]).toMatchObject({ exempt: false, unseen: true, delay: null });
    // a record kept from before 1.48 (no sighting times): unknown too — earlier versions forgot control at take-off
    const old: EtaLog = { 'TST304|CYYZ': { ...gnd['TST304|CYYZ'] } };
    delete old['TST304|CYYZ'].gndAt; delete old['TST304|CYYZ'].offAt;
    expect(flightsFromLog(old)[0]).toMatchObject({ exempt: false, unseen: true });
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
    expect(r).toMatchObject({ arrivals: 3, captured: 2, total: 46, avg: 23, noFigure: 0, max: 28, maxAcid: 'TST11', outOfScope: 1 });
    expect(fl.every(x => x.arrived)).toBe(true); // A-prefixed ETAs are actual arrivals
    expect(evaluate(fl, { scope: parseScope('CZY CZU'), from: T('19:00'), to: T('19:15'), by: 'arr', emptyAsZero: false, overrides: {}, hasCenter: true }).captured).toBe(2);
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
  it('a second flight under the same call sign and origin does not inherit the first one\'s times', () => {
    // invented: TST500 lands at 1900Z; the same call sign leaves the same airport again later that day
    let log = updateEtaLog({}, reading('E30/1900', 'P30/1750', 'TST500'), T('17:00'));
    log = updateEtaLog(log, reading('C30/1930', 'P30/1820', 'TST500'), T('17:30'));
    log = updateEtaLog(log, reading('A30/1931', 'A30/1822', 'TST500'), T('19:35'));
    expect(log['TST500|CYYZ']).toMatchObject({ arrived: Date.parse('2026-11-30T19:31:00Z'), cta: Date.parse('2026-11-30T19:30:00Z') });
    // the next rotation, alone in the list: a new record, nothing kept from the flight that landed
    const next = updateEtaLog(log, reading('E30/2330', 'P30/2220', 'TST500'), T('21:40'));
    expect(next['TST500|CYYZ']).toMatchObject({ arrived: null, cta: null, ctlAt: null, firstSeen: T('21:40'), firstEta: Date.parse('2026-11-30T23:30:00Z') });
    expect(measuredDelay(next['TST500|CYYZ'])).toBeNull();
    // a landed flight listed again as landed (a few minutes apart) stays the same record
    const same = updateEtaLog(log, reading('A30/1933', 'A30/1822', 'TST500'), T('19:40'));
    expect(same['TST500|CYYZ'].firstSeen).toBe(T('17:00'));
    expect(measuredDelay(same['TST500|CYYZ'])).toBe(30);
  });
  it('two flights listed at once under the same call sign and origin: neither is kept', () => {
    const two = (etaA: string, etaB: string) => parseAadc({
      name: 'CYUL', dateTime: '301700', month: 11, day: 30, year: 2026, defaultAarRate: 32, control: 'No GDP', rates: [], fixes: [],
      timeBuckets: [
        { day: 30, time: '1900', counts: [], flights: [{ acid: 'TST600', type: 'A320', origin: 'CYYZ', etd: 'P30/1750', destination: 'CYUL', eta: etaA, ete: '70', departureCenter: 'CZY', majorAirline: 'TST' }] },
        { day: 30, time: '2300', counts: [], flights: [
          { acid: 'TST600', type: 'A320', origin: 'CYYZ', etd: 'P30/2150', destination: 'CYUL', eta: etaB, ete: '70', departureCenter: 'CZY', majorAirline: 'TST' },
          { acid: 'TST601', type: 'A320', origin: 'CYYZ', etd: 'P30/2155', destination: 'CYUL', eta: 'E30/2305', ete: '70', departureCenter: 'CZY', majorAirline: 'TST' },
        ] },
      ],
    }, new Date('2026-11-30T17:00:00Z'));
    let log = updateEtaLog({}, reading('E30/1900', 'P30/1750', 'TST600'), T('17:00'));
    expect(log['TST600|CYYZ']).toBeDefined();
    log = updateEtaLog(log, two('E30/1900', 'E30/2300'), T('17:05'));
    expect(log['TST600|CYYZ']).toBeUndefined();          // 4 h apart: two flights, one key
    expect(log['TST601|CYYZ']).toBeDefined();            // the other flights are logged as usual
    expect(modelTimes(log).order['TST600|CYYZ']).toBeUndefined();
    // listed twice a few minutes apart (the same flight): logged as before
    const dup = updateEtaLog({}, two('E30/2255', 'E30/2300'), T('17:05'));
    expect(dup['TST600|CYYZ']).toBeDefined();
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
