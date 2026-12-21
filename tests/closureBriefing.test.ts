import { describe, expect, it } from 'vitest';
import { parseMetar } from '../shared/metar';
import { atEstimatedEnd, classify, explicitClosedRunways, extractSubjects, parseNotam, isActiveAt, needsVerification, resolveNotamSet } from '../shared/notam';
import { closedItems } from '../shared/aerodrome';
import { buildAirportView } from '../src/derive';
import { defaultPrefs } from '../src/store';
import { limitsFor } from '../shared/wind';
import { closureSubject, summarize } from '../src/overview';
import { activeClosures, eventText, gaps, outlook } from '../src/shift/Brief';
import { book, sample, type Site } from '../src/shift/model';
import { tmiContext } from '../shared/canadianTmi';

const en = (s: string) => s;
const fr = (_: string, s: string) => s;
const before = Date.parse('2026-12-18T03:30Z');
const during = Date.parse('2026-12-18T06:30Z');

function notice(code: string, text: string, id = 'X0001/26') {
  return parseNotam(`(${id} NOTAMN
Q) CZUL/Q${code}/IV/NBO/A/000/999/4528N07344W005
A) CYUL B) 2612180500 C) 2612181100
E) ${text})`, { source: 'fixture', queriedFor: 'CYUL' })!;
}
const bay = notice('MULC', 'HOLDING BAY 06R CLSD');
const rwy = notice('MRLC', 'RWY 06R/24L CLSD AVBL AS TWY NORTH OF TWY F1.', 'X0002/26');

function site(now: number, notams = [bay, rwy]): Site {
  const notam = {
    generatedAt: new Date(now).toISOString(), notams, perSite: { CYUL: { ok: true, source: 'test' } },
    rsc: {}, removed: { expired: [], replaced: [], cancelled: [] }, parseErrors: [],
  };
  const v = buildAirportView('CYUL', {
    wx: null, atis: null, notam, alerts: [], staleMetarMin: 75, staleAtisMin: 60, now,
    limits: limitsFor('CYUL', defaultPrefs.windLimits, defaultPrefs.windLimitsAp, null),
  });
  const feed = (data: unknown) => ({ data, loading: false, lastOk: now, lastAttempt: now, error: null });
  return {
    ...summarize(v, { wx: feed({}), atis: feed({}), notam: feed(notam), demand: feed({}), health: feed({}), outlook: feed({}) }, {}, now),
    tmi: tmiContext({ date: '2026-12-18', checked: notam.generatedAt, health: 'ok', notices: [], reports: [], gaps: [] }, 'CYUL', now, null, false),
  };
}

describe('Runway, taxi and bay notices in Vigie', () => {
  it('keeps taxi limits in the source without turning them into closures or invented taxiway names', () => {
    const text = 'RWY 15R/33L CLSD AVBL AS TWY NORTH OF TWY F1.';
    expect(classify('MRLC', text)).toEqual({ category: 'RWY_CLOSURE', subjects: ['RWY 15R/33L'] });
    expect(extractSubjects(text)).toEqual(['RWY 15R/33L', 'TWY F1']);
    expect(rwy.text).toContain('NORTH OF TWY F1');
    expect(closedItems(text, 'RWY_CLOSURE').map(x => x.ref)).toEqual(['15R/33L']);
    expect(extractSubjects('TWY NO, BM1 AND B4 CLSD')).toEqual(['TWY NO', 'TWY BM1', 'TWY B4']);
    expect(extractSubjects('TWY B6L CLSD')).toEqual(['TWY B6L']);
  });
  it('distinguishes closed runways from crossing references, including lists and line breaks', () => {
    expect(classify('MRLC', 'RWY 04/22 CLSD. NOT AVBL FOR TAXI ACROSS AT RWY 15/33 INT.'))
      .toEqual({ category: 'RWY_CLOSURE', subjects: ['RWY 04/22'] });
    expect(classify('MRLC', 'RWY 06L/24R AND\nRWY 06R/24L CLSD. RWY 10/28 AVBL.').subjects)
      .toEqual(['RWY 06L/24R', 'RWY 06R/24L']);
    expect(classify('MRLT', 'RWY 04/22 CLSD. AVBL FOR MEDEVAC ONLY.').category).toBe('RWY_CLOSURE');
    expect(classify('MWLC', 'SHOULDER RWY 04/22 WEST SIDE CLSD').category).toBe('RWY');
    expect(closedItems('RWY 04/22 CLSD. NOT AVBL FOR TAXI ACROSS AT RWY 15/33 INT.', 'RWY_CLOSURE'))
      .toEqual([{ kind: 'rwy', ref: '04/22', restricted: false }]);
    expect(closedItems('RWY 06L/24R AND RWY 06R/24L CLSD.', 'RWY_CLOSURE').map(i => i.ref))
      .toEqual(['06L/24R', '06R/24L']);
  });
  it('does not turn a bay code into an active or future runway closure or an airport-diagram highlight', () => {
    for (const ms of [before, during]) {
      const v = site(ms, [bay]).v;
      expect(v.movement).toEqual([bay]);
      expect(v.closures).toEqual([]);
      expect(v.closuresNow).toEqual([]);
      expect(v.nextClosure).toBeNull();
      expect(v.attention.map(a => a.code)).not.toContain('CLSD');
      expect(closedItems(bay.text, bay.category)).toEqual([]);
    }
    expect(site(during).v.closuresNow).toEqual([rwy]);
    expect(classify('MULC', 'HOLDING BAY RWY 06R CLSD')).toEqual({ category: 'RWY', subjects: ['HOLDING BAY 06R'] });
    expect(closedItems('HOLDING BAY RWY 06R CLSD', 'RWY')).toEqual([]);
  });
  it('shows each closure once and keeps both subjects, schedules and language choices distinct', () => {
    const events = outlook([site(before)], before, 3);
    expect(events.map(c => eventText(c, en))).toEqual(['Closure · RWY 06R/24L', 'Closure · HOLDING BAY 06R']);
    expect(events.map(c => eventText(c, fr))).toEqual(['Fermeture · RWY 06R/24L', 'Fermeture · AIRE D’ATTENTE 06R']);
    const active = site(during);
    expect(activeClosures(active, during, en, true)).toEqual(['RWY 06R/24L CLSD X0002/26', 'HOLDING BAY 06R CLSD X0001/26']);
    expect(outlook([active], during, 6).map(c => eventText(c, fr))).toContain('Fin prévue · AIRE D’ATTENTE 06R');
    expect(activeClosures(active, Date.parse(bay.end!), en)).toEqual([]);
    active.old.push('NOTAM');
    expect(activeClosures(active, during, en)).toEqual([]);
    expect(outlook([active], during, 6)).toEqual([]);
  });
  it('handles an unresolved schedule without announcing a confirmed closure', () => {
    const row = site(during, [{ ...bay, schedule: 'SR-SS', scheduleParsed: false }]);
    expect(activeClosures(row, during, en)).toEqual(['HOLDING BAY 06R Check schedule']);
    expect(outlook([row], during, 6)).toEqual([]);
  });
  it('keeps cached non-runway references out of extension alerts', () => {
    const old = { ...rwy, subjects: ['RWY 06R/24L', 'TWY NO', 'TWY F1'] };
    expect(closureSubject(old)).toBe('RWY 06R/24L');
    const b = sample(book(), [site(before, [old])], before, {});
    const next = { ...old, id: 'X0003/26', ref: old.id, end: '2026-12-18T13:00:00Z' };
    const updated = sample(b, [site(during, [next])], during, {});
    expect(updated.signals[0].detail).toMatch(/^RWY 06R\/24L · X0003\/26/);
  });
  it('distinguishes a missing NOC report from missing program data', () => {
    const r = site(before);
    r.tmi.reportGap = true;
    expect(gaps(r, en)).toContain('NOC restrictions');
    expect(gaps(r, fr)).toContain('restrictions NOC');
    expect(gaps(r, en)).not.toContain('TMI');
    r.tmi.conflict = true;
    expect(gaps(r, en)).toContain('TMI');
  });
});

describe('airport status under incomplete information', () => {
  it('keeps an overdue estimate open only while supplied and respects cancellation and replacement', () => {
    const now = new Date('2026-12-18T11:05Z');
    const fixed = notice('MRLC', 'RWY 06L/24R CLSD');
    const est = parseNotam(fixed.raw.replace('2612181100', '2612181100EST'), { source: 'fixture', queriedFor: 'CYUL' })!;
    const [active] = resolveNotamSet([est], now).active;
    expect(site(+now, [est]).v.closuresNow[0]?.intervals[0]).toMatchObject({ end: null, estEnd: true });
    expect(active.end).toBe(fixed.end);
    expect(active.intervals[0]).toMatchObject({ end: null, estEnd: true });
    expect(isActiveAt(active, +now)).toBe(true);
    expect(resolveNotamSet([fixed], now).active).toEqual([]);
    expect(resolveNotamSet([], now).active).toEqual([]);
    for (const kind of ['C','R'] as const) {
      const update = { ...fixed, id: 'X0002/26', kind, ref: est.id };
      expect(resolveNotamSet([est, update], now).active).toEqual([]);
    }
  });
  it.each(['CLSD FOR MAINT', 'CLOSED FOR SNOW REMOVAL', 'CLSD. AVBL FOR TAX', 'CLSD. AVBL FOR PN ONLY'])('recognizes a closure for regular traffic (%s)', suffix => {
    const n = notice('MRLC', 'RWY 06L/24R ' + suffix);
    expect(n.category).toBe('RWY_CLOSURE');
    expect(closedItems(n.text, n.category)).toEqual([{ kind:'rwy', ref:'06L/24R', restricted:false }]);
    expect(site(during, [n]).v.closuresNow).toHaveLength(1);
  });
  it('separates restrictions and partial closures from full closures', () => {
    for (const suffix of ['CLSD FOR LDG', 'CLSD TO ACFT WINGSPAN ABOVE 50M', 'CLSD FOR TKOF'])
      expect(classify('MRLC', 'RWY 05/23 ' + suffix).category).toBe('RWY');
    const n = notice('MRLC', 'RWY 05/23 FIRST 1000FT CLSD');
    expect(n.category).toBe('RWY_PARTIAL');
    expect(site(during, [n]).v.closuresNow).toEqual([]);
    expect(closedItems(n.text, n.category)).toEqual([]);
  });
  const withoutAtis = (wind: string, now = during) => buildAirportView('CYYC', {
    now, alerts: [], atis: null, notam: null, staleMetarMin: 75, staleAtisMin: 60,
    limits: limitsFor('CYYC', defaultPrefs.windLimits, defaultPrefs.windLimitsAp, null),
    wx: { CYYC: { metar: parseMetar('METAR CYYC 180630Z ' + wind + ' P6SM FEW050 M02/M08 A3000', new Date(during)),
      metarSource: 'fixture', taf: null, tafSource: null, recent: [], alternates: [], errors: [] } },
  });
  it('flags gusts and potential wind components without claiming a confirmed runway violation', () => {
    const v = withoutAtis('31022G35KT');
    expect(v.windStatus).toBe('unknown');
    expect(v.attention.map(a => a.code)).toEqual(expect.arrayContaining(['NOATIS','GUST','POSS_XW','POSS_TW']));
    expect(v.attention.some(a => a.level === 'crit' || a.code === 'TW' || a.code === 'XW')).toBe(false);
    expect(withoutAtis('VRB10G30KT').attention.some(a => a.code === 'GUST')).toBe(true);
    expect(withoutAtis('VRB10G29KT').attention.some(a => a.code === 'GUST')).toBe(false);
    expect(withoutAtis('31022G35KT', during + 7200000).attention.some(a => a.code === 'GUST')).toBe(false);
  });
});

describe('each runway is judged on its own closure statement', () => {
  it.each([
    ['CLSD. TWY A CLSD TO ACFT WINGSPAN ABOVE 50M', 'a taxiway restriction'],
    ['CLSD. TWY C CLSD FOR TAXI', 'a taxiway closed for taxi'],
    ['CLSD. RWY 15/33 FIRST 1000FT CLSD', 'another runway partly closed'],
    ['CLSD. RWY 15/33 CLSD TO ARR', 'another runway closed to arrivals'],
    ['CLSD BTN 0500 AND 1100', 'a time window, not a portion'],
    ['CLSD TO TFC', 'all traffic'],
    ['CLSD TO ALL ACFT EXC MEDEVAC', 'all aircraft'],
    ['CLSD FOR AIRCRAFT RECOVERY', 'a reason naming aircraft'],
    ['CLSD FOR IFR FLT CHECK', 'a reason naming IFR'],
  ])('keeps the full closure in "RWY 05/23 %s" (%s)', suffix => {
    const text = 'RWY 05/23 ' + suffix;
    expect(classify('MRLC', text)).toEqual({ category: 'RWY_CLOSURE', subjects: ['RWY 05/23'] });
    expect(explicitClosedRunways(text)).toEqual(['05/23']);
  });
  it.each([
    'RWY 05/23 BTN TWY C AND TWY U CLSD', 'RWY 05/23 CLSD BTN TWY C AND TWY U', 'RWY 05/23 CLSD E OF TWY C',
    'RWY 05/23 CLSD BTN 1000 FT AND 3000 FT', 'FIRST 1000FT RWY 05 CLSD', 'RWY 05/23 BTN TWY C AND RWY 15/33 CLSD',
  ])('does not announce a whole runway closed in "%s"', text => {
    expect(classify('MRLC', text).category).toBe('RWY_PARTIAL');
    expect(explicitClosedRunways(text)).toEqual([]);
  });
  it.each(['TO ACFT 50M WINGSPAN OR MORE', 'TO ALL ACFT WITH WINGSPAN ABOVE 50M', 'TO ALL ARR', 'FOR IFR ARR'])('keeps "CLSD %s" a restriction', suffix => {
    expect(classify('MRLC', 'RWY 05/23 CLSD ' + suffix).category).toBe('RWY');
  });
  it('draws the restricted runway of a mixed notice as restricted and leaves out the partial one', () => {
    expect(closedItems('RWY 05/23 CLSD. RWY 15/33 CLSD TO ARR. RWY 10/28 FIRST 1000FT CLSD.', 'RWY_CLOSURE')).toEqual([
      { kind: 'rwy', ref: '05/23', restricted: false }, { kind: 'rwy', ref: '15/33', restricted: true }]);
  });
});

describe('a scheduled closure whose end is only estimated', () => {
  const scheduled = (d: string, c: string) => parseNotam(`(X0009/26 NOTAMN
Q) CZUL/QMRLC/IV/NBO/A/000/999/4528N07344W005
A) CYUL B) 2612180500 C) ${c}
D) ${d}
E) RWY 06L/24R CLSD)`, { source: 'fixture', queriedFor: 'CYUL' })!;
  const T = (s: string) => Date.parse('2026-12-' + s + 'Z');
  const read = (n: ReturnType<typeof scheduled>, at: number) => resolveNotamSet([n], new Date(at)).active[0];
  const daily = scheduled('DLY 0500-1100', '2612202359EST');

  it('stays listed between its last window and the estimated end, without being closed', () => {
    const now = T('20T12:00'), n = read(daily, now);
    expect(resolveNotamSet([daily], new Date(now)).expired).toEqual([]);
    expect(needsVerification(n)).toBe(true);
    expect(isActiveAt(n, now)).toBe(false);
    expect(n.end).toBe(daily.end);
    expect(n.intervals[0]).toEqual({ start: '2026-12-21T05:00:00.000Z', end: '2026-12-21T11:00:00.000Z', estEnd: true });
  });
  it('is closed only at its daily hours once the estimated end has passed', () => {
    for (const [at, closed] of [['21T02:00', false], ['21T06:00', true], ['21T12:00', false], ['25T06:00', true]] as const)
      expect(isActiveAt(read(daily, T(at)), T(at)), at).toBe(closed);
  });
  it('is not marked while a listed window is still to come', () => {
    expect(needsVerification(read(daily, T('20T04:00')))).toBe(false);
  });
  it('finishes a window cut short by the estimated end', () => {
    const cut = scheduled('DLY 0500-1100', '2612200800EST');
    expect(read(cut, T('20T07:00')).intervals).toEqual([{ start: '2026-12-20T05:00:00.000Z', end: '2026-12-20T08:00:00.000Z' }]);
    expect(isActiveAt(read(cut, T('20T09:00')), T('20T09:00'))).toBe(true);
    expect(isActiveAt(read(cut, T('20T12:00')), T('20T12:00'))).toBe(false);
  });
  it('waits for the next weekly window', () => {
    const n = read(scheduled('MON 0300-1100', '2612211100EST'), T('21T12:00'));
    expect(isActiveAt(n, T('21T12:00'))).toBe(false);
    expect(n.intervals[0].start).toBe('2026-12-28T03:00:00.000Z');
  });
  it('keeps the open, to-be-verified closure when the schedule gives no later window', () => {
    for (const d of ['DEC 18 0500-DEC 20 1100', 'SR-SS', 'H24']) {
      const n = read(scheduled(d, '2612201100EST'), T('20T12:00'));
      expect(n.intervals.at(-1), d).toMatchObject({ end: null, estEnd: true });
      expect(isActiveAt(n, T('20T12:00'))).toBe(true);
    }
  });
  it('carries the hours of a dated schedule once its dates are over', () => {
    for (const d of ['DEC 18-20 0500-1100', 'DEC 18 19 20 0500-1100', 'DEC 18-19 0500-1100, DEC 20 0500-1100'])
      for (const c of ['2612201100EST', '2612202359EST']) {
        const n = scheduled(d, c), closed = (at: string) => isActiveAt(read(n, T(at)), T(at));
        expect(needsVerification(read(n, T('20T12:00'))), d + c).toBe(true);
        expect([closed('20T12:00'), closed('21T06:00'), closed('21T12:00')], d + c).toEqual([false, true, false]);
      }
  });
  it('stays listed until the estimated end after one dated period, then open and to be verified', () => {
    const n = scheduled('DEC 18 0500-DEC 20 1100', '2612202359EST');
    expect(read(n, T('20T12:00')).intervals).toEqual([{ start: n.end, end: null, estEnd: true }]);
    expect(isActiveAt(read(n, T('20T12:00')), T('20T12:00'))).toBe(false);
    expect(isActiveAt(read(n, T('21T00:30')), T('21T00:30'))).toBe(true);
  });
  it('moves on with the clock when a cached notice is read again, and still ends on a firm end or cancellation', () => {
    const cached = atEstimatedEnd(read(daily, T('20T12:00')), T('22T12:00'));
    expect(cached.intervals[0].start).toBe('2026-12-23T05:00:00.000Z');
    const firm = scheduled('DLY 0500-1100', '2612202359');
    expect(resolveNotamSet([firm], new Date(T('20T12:00'))).active).toEqual([]);
    const cancel = { ...daily, id: 'X0010/26', kind: 'C' as const, ref: daily.id };
    expect(resolveNotamSet([daily, cancel], new Date(T('21T06:00'))).active).toEqual([]);
  });
  it('says so in the shift brief, whether closed now or due to close again', () => {
    const off = T('21T03:30'), on = T('21T06:30');
    expect(site(off, [daily]).v.closuresNow).toEqual([]);
    expect(outlook([site(off, [daily])], off, 3).map(c => eventText(c, en))).toEqual(['Closure · RWY 06L/24R · after estimated end, verify']);
    expect(activeClosures(site(on, [daily]), on, en)).toEqual(['RWY 06L/24R CLSD · estimated end passed, verify']);
  });
});
