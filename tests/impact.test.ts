import { describe, expect, it } from 'vitest';
import { parseAadc } from '../shared/aadc';
import { parseAtis } from '../shared/atis';
import { parseMetar } from '../shared/metar';
import { parseTaf } from '../shared/taf';
import type { AirportView } from '../src/derive';
import { summarize } from '../src/overview';
import {
  analyse, blankStudy, blocks, combined, findWindows, guide, horizon, hubData, n, recovery,
  sourceLabel, span, width, wxBlocks, type Point,
} from '../src/shift/impact';
import { Q } from '../src/shift/impactCapacity';
import type { L } from '../src/shift/model';

const en: L = a => a;
const fr: L = (_, b) => b;
const start = Date.parse('2026-12-18T17:00Z');
const at = (i: number) => start + i * Q;
const ref = new Date(start);
const bank = [16, 12, 8, 8, 8, 8, 10, 11];
const trial = { from: start, duration: 4, raw: '36', choice: 'fsm' } as const;

// Exercise the same parsers and summary flags as the desk, with each source optional.
function fixture(counts = bank, id = 'CYYZ') {
  const data = parseAadc({
    name: id, dateTime: '181659', rates: Array(12).fill('48'), defaultAarRate: '80',
    timeBuckets: Array.from({ length: 48 }, (_, i) => {
      const time = new Date(at(i)).toISOString();
      return { day: time.slice(8, 10), time: time.slice(11, 16).replace(':', ''),
        counts: [{ type: 'STATUS', name: 'Flight Active', count: counts[i] ?? 7 }] };
    }),
  }, ref);
  const atis = parseAtis(id + ' ATIS Z 1650Z. LDG RWY 24L AND 23. DEP RWY 23.', { source: 'manual', ref });
  const v: Partial<AirportView> = {
    icao: id, atis, arr: atis.arrRunways, dep: atis.depRunways, attention: [],
    metar: parseMetar('METAR ' + id + ' 181655Z 25009KT 10SM BKN040 M02/M06 A3000', ref),
    taf: parseTaf('TAF ' + id + ' 181640Z 1817/1917 25009KT P6SM BKN040 TEMPO 1817/1818 2SM -SN OVC008', ref),
  };
  const feed = (data: unknown) => ({ data, error: null, loading: false, lastOk: start, lastAttempt: start });
  const feeds = {
    wx: feed({}), atis: feed({}), notam: feed(null), health: feed(null), outlook: feed(null),
    demand: feed({ airports: { [id]: { data, ok: true, covered: true, fetchedAt: ref.toISOString() } } }),
  };
  const row = summarize(v as AirportView, feeds, {}, start);
  const read = (now = start) => hubData(id, row, data, { base: 20 }, undefined, now);
  return { row, data, read };
}

describe('impact windows and UTC boundaries', () => {
  it('merges only adjacent like pressures, keeping the earliest maximum and separate weather kinds', () => {
    const base = fixture().read().points[0];
    const p = (i: number, changes: Partial<Point> = {}): Point => ({
      ...base, at: at(i), demand: 13, possible: false, cpt: 20, ...changes,
    });
    const result = findWindows([
      p(0), p(1, { demand: 15 }), p(2, { demand: 15 }), p(3, { possible: true }),
      p(4, { possible: true, hazard: true }), p(5, { missing: true }), p(6, { demand: null }),
      p(7, { missing: true }), p(8, { fsm: null }), p(9, { demand: 12 }), p(10, { fsm: 47 }),
    ]);
    expect(result).toEqual([
      { from: at(0), until: at(3), kind: 'demand', peak: 3, at: at(1) },
      { from: at(3), until: at(4), kind: 'conditional', peak: 1, at: at(3) },
      { from: at(4), until: at(5), kind: 'main', peak: 1, at: at(4) },
      { from: at(5), until: at(6), kind: 'unknown', peak: 1, at: at(5) },
      { from: at(7), until: at(8), kind: 'unknown', peak: 1, at: at(7) },
      { from: at(10), until: at(11), kind: 'demand', peak: 1.25, at: at(10) },
    ]);
    expect(result.filter(combined).map(w => w.kind)).toEqual(['conditional', 'main']);
  });

  it('dates both sides at UTC midnight and breaks a block at missing quarters', () => {
    const points = fixture().read().points;
    expect(span(at(0), at(2))).toBe('1700Z–1730Z');
    expect(span(at(27), at(28))).toBe('12-18 2345Z–12-19 0000Z');
    expect(blocks([points[27], points[28], points[30]], p => p.main).map(b => [b.from, b.until]))
      .toEqual([[at(27), at(29)], [at(30), at(31)]]);
    expect(wxBlocks(points.slice(0, 8)).map(b => [b.from, b.until])).toEqual([[start, at(4)], [at(4), at(8)]]);
    expect([n(null), n(0), n(7.125)]).toEqual(['—', '0', '7.13']);
  });
});

describe('hub source boundaries', () => {
  it('keeps the current bin for history, starts studies on the next full quarter, and screens only six hours', () => {
    const counts = Array(26).fill(7);
    counts[1] = counts[24] = counts[25] = 16;
    const { read, row } = fixture(counts);
    const hub = read(start + 1);
    expect(hub.snapshot.slots).toHaveLength(48);
    expect(hub.snapshot.slots[0].at).toBe(start);
    expect(Object.keys(hub.snapshot.slots[0]).sort()).toEqual(['at', 'conditional', 'demand', 'fsm', 'main']);
    expect(hub.points[0].at).toBe(at(1));
    expect(hub.windows.map(w => [w.from, w.until])).toEqual([[at(1), at(2)], [at(24), at(25)]]);
    expect(hub).toMatchObject({
      config: 'ARR 23/24L · DEP 23', atisStamp: 'ATIS MAN 1650Z', updated: '1659Z', fetched: '1700Z',
      taf: '1640Z', partial: false, available: true, monitored: true, stale: false,
    });
    expect(hub.observed).toContain('METAR 1655Z');
    expect(row.v.arr).toEqual(['24L', '23']);
    expect(read().points[0].at).toBe(start);
  });

  it('never substitutes overrides for FSM or carries stale demand into comparisons', () => {
    const { read, row, data } = fixture();
    data.rates[0].aar = null;
    expect(read().points[0]).toMatchObject({ fsm: null, manual: 20, demand: 16 });
    expect(read().windows).toEqual([]);
    row.d.stale = true;
    const stale = read();
    expect(stale).toMatchObject({ partial: true, stale: true, windows: [] });
    expect(stale.points[0]).toMatchObject({ demand: null, fsm: null, possible: true });
    expect(guide(stale, analyse(stale, trial), en).facts.join(' ')).not.toMatch(/AADC|modelled peak/);
  });

  it('prioritises a later joint weather and demand window over an isolated larger overage', () => {
    const { read, row } = fixture([19, 7, 7, 7, 13, 7, 7, 7]);
    row.v.taf = parseTaf('TAF CYYZ 181640Z 1817/1917 25009KT P6SM BKN040 FM181800 24010KT 1SM -SN OVC008', ref);
    const hub = read();
    expect(hub.windows.map(w => w.kind)).toEqual(['demand', 'main']);
    expect(hub.first).toMatchObject({ from: at(4), peak: 1, kind: 'main' });
    const note = guide(hub, analyse(hub, blankStudy()), en);
    expect(note.facts.join(' ')).toContain('1800Z · 13 arrivals vs 12');
    expect(note.questions.find(q => q.unit === 'ODM')?.text).toContain('1800Z–1815Z');
  });

  it('withholds inferred arrivals, rejected bulletins and stale local reports', () => {
    const { read, row } = fixture();
    row.v.atis!.arrInferred = true;
    expect(read().config).toBe('DEP 23');
    row.v.atis!.stationMismatch = true;
    expect(read()).toMatchObject({ config: '', atisStamp: '' });
    row.v.atis!.stationMismatch = false;
    row.old.push('TAF', 'ATIS', 'METAR');
    expect(read()).toMatchObject({ config: '', atisStamp: '', taf: '', observed: '', partial: true, first: { kind: 'unknown' } });
  });

  it('does not relabel observations, rates or forecasts from another station', () => {
    const { read, row, data } = fixture();
    const other = hubData('CYVR', row, data, {}, undefined, start);
    expect(other).toMatchObject({ config: '', observed: '', taf: '', windows: [] });
    expect(other.points[0]).toMatchObject({ fsm: null, demand: null, missing: true });
    row.v.taf!.station = 'CYUL';
    expect(read().taf).toBe('');
  });

  it('allows a study and an explicit request for missing input when no feeds are available', () => {
    const hub = hubData('CYVR', undefined, undefined, {}, undefined, start);
    expect(hub).toMatchObject({ available: false, monitored: false, partial: true, windows: [] });
    const a = analyse(hub, blankStudy());
    expect(a.points).toHaveLength(width);
    expect(a.reference).toMatchObject({ complete: false, peak: null });
    const note = guide(hub, a, fr);
    expect(note.questions.map(q => q.unit)).toEqual(['CMAC Ouest', 'ODM', 'NTMU']);
    expect(note.facts.join(' ')).toContain('Données incomplètes');
    expect(note.facts.join(' ')).not.toMatch(/AADC|AAR\d|ARR |METAR|Sans file/);
  });
});

describe('what-if studies and call guide', () => {
  it('discards expired and out-of-horizon studies without migrating their trial to another period', () => {
    const hub = fixture().read();
    for (const from of [at(-1), at(horizon), start + 1]) {
      const result = analyse(hub, { ...trial, from, duration: 1, choice: 'cpt' });
      expect(result).toMatchObject({ expired: true, from: start, until: at(8), raw: '', choice: 'fsm', trial: null });
      expect(result.test).toBeUndefined();
    }
    const last = analyse(hub, { ...trial, from: at(horizon - 1) });
    expect(last).toMatchObject({ expired: false, index: 23, from: at(23), until: at(31) });
    expect(last.points).toHaveLength(width);
  });

  it('rejects malformed rates and durations while accepting zero as an explicit rate', () => {
    const hub = fixture().read();
    for (const raw of [' 36', '1e2', '-1', '500.1', 'NaN', '32.123'])
      expect(analyse(hub, { ...trial, raw })).toMatchObject({ invalid: true, trial: null });
    for (const duration of [0, -1, 1.5, NaN, Infinity, width + 1])
      expect(analyse(hub, { ...trial, duration })).toMatchObject({ invalid: true, trial: null });
    expect(analyse(hub, { ...trial, raw: '0' }).trial?.rows[0].cap).toBe(0);
    expect(analyse(hub, { ...trial, raw: '35.25' }).trial?.rows[0].cap).toBe(8.8125);
    expect(analyse(hub, blankStudy()).trial).toBeNull();
  });

  it('separates the published and trial queues and directs conditional weather questions to CMAC East', () => {
    const hub = fixture().read();
    const a = analyse(hub, trial);
    const note = guide(hub, a, en);
    expect(note).toMatchObject({ id: 'CYYZ', from: start, until: at(8) });
    expect(note.facts).toEqual(expect.arrayContaining([
      expect.stringContaining('TEMPO 1700Z–1800Z'),
      expect.stringContaining('81 arrivals / 2 h'),
      expect.stringMatching(/FSM .*peak 4 .*1715Z .*1745Z/),
      expect.stringMatching(/Simulation only .*AAR36 .*1800Z AAR48 .*peak 10 .*1730Z .*1830Z/),
    ]));
    expect(note.questions.map(q => q.unit)).toEqual(['CMAC East', 'ODM', 'NTMU']);
    expect(note.questions[0].text).toContain('conditional');
    expect(note.questions[1].text).toContain('AAR48');
    expect(note.questions[2].text).toContain('If AAR36 applies until 1800Z');
    expect(guide(hub, a, fr).questions[0].unit).toBe('CMAC Est');
  });

  it('does not imply a queue or a TMI from weather alone and keeps recovery labels distinct', () => {
    const hub = fixture([], 'CYYC').read();
    const a = analyse(hub, blankStudy());
    expect(hub.windows).toEqual([]);
    expect(guide(hub, a, en).questions.map(q => q.unit)).toEqual(['CMAC West', 'ODM']);
    expect(recovery(a.reference, en)).toBe('No queue');
    expect(recovery(analyse(hub, { ...trial, raw: '0', duration: 8 }).trial!, en)).toBe('Beyond 2 h');
    expect(recovery(analyse(hub, { ...blankStudy(), choice: 'cpt' }).trial!, en)).toBe('—');
    expect(sourceLabel('manual', fr)).toBe('Mon AAR');
    expect(sourceLabel('cpt', en)).toBe('Reviewed CPT');
  });
});
