import { describe, expect, it } from 'vitest';
import { classify, extractSubjects, parseNotam } from '../shared/notam';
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
    expect(classify('MRLT', 'RWY 04/22 CLSD. AVBL FOR MEDEVAC ONLY.').category).toBe('RWY');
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
