// A feed that answers while its sources failed (src/feedHealth.ts). Invented data.
import { describe, expect, it } from 'vitest';
import { carryOver, sourcesDown } from '../src/feedHealth';

const st = (metar: string | null, taf: string | null) => ({ metar: metar ? { raw: metar } : null, metarSource: metar ? 'awc' : null, taf: taf ? { raw: taf } : null, tafSource: taf ? 'awc' : null, recent: metar ? [{ raw: metar }] : [], alternates: [], errors: [...(metar ? [] : ['no METAR/SPECI from any source']), ...(taf ? [] : ['no TAF from any source'])] });
const wx = (stations: Record<string, ReturnType<typeof st>>, ok: boolean[]) => ({ generatedAt: 'x', stations, sources: ok.map((o, i) => ({ source: `s${i}`, ok: o, ...(o ? {} : { error: 'fetch failed' }) })) });
const nt = (notams: Array<{ id: string; queriedFor: string }>, sites: Record<string, boolean>, rsc: Record<string, unknown[]> = {}) => ({
  generatedAt: 'x', notams, removed: { expired: [], cancelled: [], replaced: [] }, rsc, parseErrors: [],
  perSite: Object.fromEntries(Object.entries(sites).map(([k, ok]) => [k, ok ? { ok, fetchedAt: '2026-12-07T12:00:00.000Z' } : { ok, error: 'fetch failed' }])),
});

describe('sources down', () => {
  it('weather: only when every source failed', () => {
    expect(sourcesDown('wx', wx({}, [false, false, false]))).toBe(true);
    expect(sourcesDown('wx', wx({}, [false, true, false]))).toBe(false);
    expect(sourcesDown('wx', wx({}, []))).toBe(false);
    // the airport-by-airport source answered for some airports: not down, even if marked as not fully ok
    const part = wx({}, [false, false, false]); (part.sources[2] as any).note = '7 requests ok';
    expect(sourcesDown('wx', part)).toBe(false);
    (part.sources[2] as any).note = '0 requests ok';
    expect(sourcesDown('wx', part)).toBe(true);
    expect(sourcesDown('wx', null)).toBe(false);
  });
  it('NOTAM: only when every airport failed', () => {
    expect(sourcesDown('notam', nt([], { XXAA: false, XXBB: false }))).toBe(true);
    expect(sourcesDown('notam', nt([], { XXAA: false, XXBB: true }))).toBe(false);
    expect(sourcesDown('notam', nt([], {}))).toBe(false);
  });
  it('other feeds are never judged this way', () => {
    expect(sourcesDown('atis', { stations: {}, sources: [{ ok: false }] })).toBe(false);
    expect(sourcesDown('demand', { airports: {} })).toBe(false);
  });
});

describe('what could not be refreshed keeps the last data received', () => {
  it('weather: a station left empty by failed sources keeps its last METAR and TAF', () => {
    const prev = wx({ XXAA: st('METAR XXAA 071200Z', 'TAF XXAA 071140Z'), XXBB: st('METAR XXBB 071200Z', null) }, [true, true]);
    const next = wx({ XXAA: st(null, null), XXBB: st('METAR XXBB 071300Z', null), XXCC: st(null, null) }, [false, true]);
    const out = carryOver('wx', prev, next) as any;
    expect(out.stations.XXAA.metar).toEqual({ raw: 'METAR XXAA 071200Z' });
    expect(out.stations.XXAA.taf).toEqual({ raw: 'TAF XXAA 071140Z' });
    expect(out.stations.XXAA.metarSource).toBe('awc');
    expect(out.stations.XXAA.carried).toEqual(['metar', 'taf']);
    expect(out.stations.XXAA.errors).toEqual(['METAR and TAF not refreshed: the last one received is shown']);
    expect(out.stations.XXBB.metar).toEqual({ raw: 'METAR XXBB 071300Z' });   // refreshed: the new one
    expect(out.stations.XXBB.carried).toBeUndefined();
    expect(out.stations.XXBB.errors).toEqual(['no TAF from any source']);     // there was none before either
    expect(out.stations.XXCC.metar).toBeNull();                               // nothing to keep
    expect(next.stations.XXAA.metar).toBeNull();                              // the answer itself is not changed
  });
  it('weather: when every source answered, an empty station stays empty', () => {
    const prev = wx({ XXAA: st('METAR XXAA 071200Z', null) }, [true]);
    const next = wx({ XXAA: st(null, null) }, [true, true]);
    expect(carryOver('wx', prev, next)).toBe(next);
    expect(carryOver('wx', null, next)).toBe(next);
  });
  it('NOTAM: a failed airport keeps its NOTAMs and surface reports, and stays marked as failed', () => {
    const prev = nt([{ id: 'A1/26', queriedFor: 'XXAA' }, { id: 'B1/26', queriedFor: 'XXBB' }], { XXAA: true, XXBB: true }, { XXAA: [{ rwy: '09' }] });
    const next = nt([{ id: 'B2/26', queriedFor: 'XXBB' }], { XXAA: false, XXBB: true });
    const out = carryOver('notam', prev, next) as any;
    expect(out.notams.map((n: any) => n.id).sort()).toEqual(['A1/26', 'B2/26']);   // XXBB refreshed: B1 is gone
    expect(out.perSite.XXAA).toEqual({ ok: false, error: 'fetch failed', fetchedAt: '2026-12-07T12:00:00.000Z', carried: true });
    expect(out.rsc.XXAA).toEqual([{ rwy: '09' }]);
    // the server's own last good copy comes with its time: that time is kept
    const copy = nt([{ id: 'A1/26', queriedFor: 'XXAA' }], { XXAA: false, XXBB: true }); (copy.perSite.XXAA as any).fetchedAt = '2026-12-07T12:30:00.000Z';
    const viaCopy = carryOver('notam', prev, copy) as any;
    expect(viaCopy.notams.map((n: any) => n.id)).toEqual(['A1/26']);
    expect(viaCopy.perSite.XXAA).toMatchObject({ ok: false, carried: true, fetchedAt: '2026-12-07T12:30:00.000Z' });
    // a second failure in a row still keeps them, with the time they were received
    const again = carryOver('notam', out, nt([], { XXAA: false, XXBB: false })) as any;
    expect(again.notams.map((n: any) => n.id).sort()).toEqual(['A1/26', 'B2/26']);
    expect(again.perSite.XXAA.fetchedAt).toBe('2026-12-07T12:00:00.000Z');
    expect(again.perSite.XXBB).toMatchObject({ ok: false, carried: true });
  });
  it('arrival lists: an airport that could not be retrieved again keeps its last list, marked as not refreshed', () => {
    const prev = { airports: { XXAA: { ok: true, covered: true, fetchedAt: '2026-12-07T12:00:00.000Z', stale: false, data: { buckets: [1] } }, XXBB: { ok: true, covered: true, fetchedAt: '2026-12-07T12:00:00.000Z', data: { buckets: [2] } } } };
    const next = { airports: { XXAA: { ok: false, covered: true, error: 'fetch failed' }, XXBB: { ok: true, covered: true, fetchedAt: '2026-12-07T12:05:00.000Z', data: { buckets: [3] } }, XXCC: { ok: false, covered: false, error: 'not covered by the FAA AADC' }, XXDD: { ok: false, covered: null, error: 'fetch failed' } } };
    const out = carryOver<unknown>('demand', prev, next) as any;
    expect(out.airports.XXAA).toEqual({ ok: true, covered: true, fetchedAt: '2026-12-07T12:00:00.000Z', stale: true, error: 'fetch failed', data: { buckets: [1] } });
    expect(out.airports.XXBB.data).toEqual({ buckets: [3] });
    expect(out.airports.XXCC.ok).toBe(false);   // not covered: nothing to keep
    expect(out.airports.XXDD.ok).toBe(false);   // never received
    expect(carryOver<unknown>('demand', prev, { airports: { XXBB: next.airports.XXBB } })).toEqual({ airports: { XXBB: next.airports.XXBB } });
  });
  it('NOTAM: nothing is kept for an airport that never answered, or when nothing failed', () => {
    const prev = nt([], { XXAA: false });
    const next = nt([], { XXAA: false });
    expect(carryOver('notam', prev, next)).toBe(next);
    const ok = nt([{ id: 'A1/26', queriedFor: 'XXAA' }], { XXAA: true });
    expect(carryOver('notam', ok, ok)).toBe(ok);
  });
});
