import { describe, expect, it } from 'vitest';
import { parseMetar } from '../shared/metar';
import { parseTaf } from '../shared/taf';
import type { Summary } from '../src/overview';
import { observe, wxSlots } from '../src/shift/impactWx';

const at = (hhmm: string) => Date.parse(`2026-12-18T${hhmm}:00Z`);
const ref = new Date(at('12:00'));
const vfr = '25009KT P6SM SCT030 BKN060';
const fixture = (body = vfr) => ({
  v: {
    icao: 'CYYZ',
    taf: parseTaf('TAF AMD CYYZ 181140Z 1812/1912 ' + body, ref),
    metar: parseMetar('METAR CYYZ 181153Z 26015G28KT 2SM -SN OVC008 M03/M05 A2988', ref),
  },
  old: [], missing: [],
} as unknown as Summary);

describe('NOM weather and demand quarters', () => {
  it('retains both sides of an FM inside the quarter, with the actual minute of onset', () => {
    const row = fixture(vfr + ' FM181308 29016G29KT 1 1/2SM -SN OVC006 FM181315 27009KT P6SM SCT040');
    const [before, during, after] = wxSlots(row, at('12:45'), 3);
    expect(before).toMatchObject({ hazard: false, main: 'VFR 25009KT P6SM BKN060', missing: false });
    expect(during).toMatchObject({ at: at('13:00'), hazard: true, possible: false });
    expect(during.main).toBe('VFR 25009KT P6SM BKN060 → FM 1308Z IFR 29016G29KT 1 1/2SM -SN OVC006');
    expect(after).toMatchObject({ main: 'FM 1315Z VFR 27009KT P6SM', hazard: false });
  });

  it('keeps both endpoints throughout a BECMG, then carries only the new prevailing conditions', () => {
    const row = fixture('09005KT 1/2SM FG VV002 BECMG 1813/1815 P6SM NSW BKN050');
    const slots = wxSlots(row, at('12:45'), 10);
    expect(slots[0].main).not.toContain('BECMG');
    for (const slot of slots.slice(1, 9)) {
      expect(slot.main).toBe('LIFR 09005KT 1/2SM FG VV002 → BECMG 1300Z–1500Z VFR 09005KT P6SM BKN050');
      expect(slot.hazard).toBe(true);
      expect(slot.conditional).toBe('');
    }
    expect(slots[9]).toMatchObject({ main: 'VFR 09005KT P6SM BKN050', hazard: false });
  });

  it('keeps simultaneous temporary and probabilistic groups independent, including across midnight', () => {
    const row = fixture(vfr + ' TEMPO 1823/1901 2SM -SN OVC008 PROB30 TEMPO 1900/1902 1/2SM FZFG VV002');
    const slots = wxSlots(row, at('22:45'), 14);
    expect(slots[0].conditional).toBe('');
    expect(slots[1].conditional).toBe('TEMPO 2300Z–0100Z IFR 2SM -SN OVC008');
    expect(slots[5].conditional).toBe(slots[1].conditional + ' · PROB30 TEMPO 0000Z–0200Z LIFR 1/2SM FZFG VV002');
    expect(slots[9].conditional).toMatch(/^PROB30 TEMPO/);
    expect(slots[13]).toMatchObject({ conditional: '', possible: false });
    expect(slots.slice(1, 13).every(s => s.possible && !s.hazard && !s.main.includes('SN'))).toBe(true);
  });

  it('does not duplicate prevailing hazards in wind-only or benign temporary groups', () => {
    const row = fixture('22015G28KT 2SM -SN OVC007 TEMPO 1812/1813 21010KT PROB40 1813/1814 29016G32KT');
    const slots = wxSlots(row, at('12:45'), 2);
    expect(slots[0]).toMatchObject({ hazard: true, possible: false, conditional: 'TEMPO 1200Z–1300Z 21010KT' });
    expect(slots[1]).toMatchObject({ hazard: true, possible: true, conditional: 'PROB40 1300Z–1400Z 29016G32KT' });
  });

  it('preserves partial changes, including a temporary improvement and a visibility-only deterioration', () => {
    const row = fixture('22010KT 180V260 P6SM BKN010 TEMPO 1812/1813 SCT020 PROB30 1813/1814 2SM BR');
    const [a, b] = wxSlots(row, at('12:45'), 2);
    expect(a.main).toContain('22010KT 180V260');
    expect(a).toMatchObject({ possible: false, conditional: 'TEMPO 1200Z–1300Z SCT020' });
    expect(b).toMatchObject({ possible: true, conditional: 'PROB30 1300Z–1400Z IFR 2SM BR' });
  });

  it.each([
    ['19014G24KT 5SM -RA OVC015', false],
    ['VRB03KT P6SM SCT015', false],
    ['25025KT P6SM BKN070', true],
    ['23016G25KT P6SM SCT050', true],
    ['27010KT 3SM BR BKN020', true],
    ['05007KT P6SM BKN010', true],
    ['15005KT P6SM -FZRA BKN045', true],
    ['02007KT P6SM VCTS SCT040CB', true],
    ['02007KT P6SM BKN035 WS020/28050KT', true],
    ['18009KT P6SM +SHRA OVC050', true],
  ])('screens %s without turning a category into an arrival rate', (body, hazard) => {
    const [slot] = wxSlots(fixture(body), at('12:00'), 1);
    expect(slot).toMatchObject({ hazard, possible: false, missing: false });
    expect(slot.main).not.toMatch(/AAR|GDP/);
    if (body.includes('WS020')) expect(slot.main).toContain('WS020/28050KT');
  });

  it('rejects incomplete intervals, coverage holes, cancellations, stale reviews and wrong stations', () => {
    const row = fixture();
    const none = { main: '', conditional: '', missing: true, hazard: false, possible: false };
    expect(wxSlots(row, at('11:55'), 1)[0]).toMatchObject(none);
    expect(wxSlots(row, Date.parse('2026-12-19T11:45Z'), 2).map(s => s.missing)).toEqual([false, true]);
    expect(wxSlots(undefined, at('12:00'), 1)[0]).toMatchObject(none);
    expect(wxSlots(fixture('CNL'), at('12:00'), 1)[0]).toMatchObject(none);
    for (const key of ['old', 'missing'] as const) {
      expect(wxSlots({ ...row, [key]: ['TAF'] }, at('12:00'), 1)[0]).toMatchObject(none);
    }
    row.v.tafExpired = true;
    expect(wxSlots(row, at('12:00'), 1)[0]).toMatchObject(none);
    row.v.tafExpired = false;
    row.v.taf!.prevailing[0].from = new Date(at('12:01')).toISOString();
    expect(wxSlots(row, at('12:00'), 1)[0]).toMatchObject(none);
    row.v.icao = 'CYUL';
    expect(wxSlots(row, at('12:15'), 1)[0]).toMatchObject(none);
  });

  it('reports fresh METAR/SPECI separately and never substitutes observations for a missing TAF', () => {
    const row = fixture();
    row.v.taf = null;
    expect(observe(row)).toBe('METAR 1153Z · IFR 26015G28KT 2SM -SN OVC008');
    expect(wxSlots(row, at('12:00'), 1)[0].missing).toBe(true);
    row.v.metar = parseMetar('SPECI CYYZ 181158Z 00000KT M1/4SM FG VV001 M01/M01 A2987', ref);
    expect(observe(row)).toBe('SPECI 1158Z · LIFR 00000KT M1/4SM FG VV001');
    expect(observe(undefined)).toBe('');
    expect(observe({ ...row, old: ['METAR'] })).toBe('');
    row.v.metarStale = true;
    expect(observe(row)).toBe('');
    row.v.metarStale = false;
    row.v.metar = parseMetar('METAR CYYZ 00000KT P6SM SCT015', ref);
    expect(observe(row)).toBe('');
  });
});
