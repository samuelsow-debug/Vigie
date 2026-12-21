import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { ADM_V, validAdm, compactOverpass, type AdmData } from '../shared/aerodrome';
import { DEFAULT_AIRPORTS } from '../src/store';
import { getAirport } from '../src/airports';
import { forgetAdm, loadAdm } from '../src/adm';

vi.mock('idb-keyval', () => ({ del: vi.fn(async () => {}), set: vi.fn(async () => {}), get: vi.fn(async () => undefined) }));
const backup = (id: string): AdmData => JSON.parse(readFileSync('data/adm-backup/' + id + '.json', 'utf8'));
const ap = getAirport('CYUL')!;
afterEach(async () => { await forgetAdm(ap.icao); vi.unstubAllGlobals(); });

it.each([...new Set([...DEFAULT_AIRPORTS, 'CYQB'])])('ships a usable fallback at %s', id => {
  const d = backup(id);
  expect(d).toMatchObject({ icao: id, v: ADM_V });
  expect(d.source).toContain('ODbL');
  expect(Date.parse(d.fetchedAt)).toBeGreaterThan(0);
  for (const k of ['rwy', 'twy']) expect(d.ways.some(w => w.k === k && w.c.length >= 4)).toBe(true);
  expect(d.ways.every(w => w.c.length >= 2 && !(w.c.length % 2) && w.c.every(Number.isFinite))).toBe(true);
});

it('rejects an incomplete Overpass result even with elements', () => {
  expect(() => compactOverpass({ elements: [{}], remark: 'runtime error: timeout' }, 'CYUL')).toThrow(/Incomplete/);
});
const dated = (days: number) => ({ ...backup('CYUL'), fetchedAt: new Date(Date.now() - days * 86400000).toISOString() });
function serve(snapshot: AdmData, server: object) {
  vi.stubGlobal('fetch', async (path: string) => Response.json(path.includes('admfix') ? { configured: false } :
    path.includes('index.json') ? { CYUL: snapshot.fetchedAt } : path.endsWith('.json') ? snapshot : server));
}
it('keeps the newer plan with a warning when a refreshed server copy is older', async () => {
  const snap = dated(33);
  serve(snap, dated(40));
  expect((await loadAdm(ap)).fetchedAt).toBe(snap.fetchedAt);
  expect((await loadAdm(ap)).error).toBeTruthy();
});
it('retains the stale signal across reads when a server fallback is newer', async () => {
  const copy = dated(1);
  serve(dated(35), { ...copy, stale: true });
  for (let i = 0; i < 2; i++) {
    const d = await loadAdm(ap);
    expect(d.fetchedAt).toBe(copy.fetchedAt);
    expect(d.error).toBeTruthy();
  }
});
it('never substitutes another airport or a future snapshot', async () => {
  serve(dated(-1), backup('CYOW'));
  expect((await loadAdm(ap)).ways).toEqual([]);
});

it('dates the plan from the database and rejects impossible source times', () => {
  const read = (timestamp_osm_base: string) => compactOverpass({ osm3s: { timestamp_osm_base }, elements: [] }, 'CYUL', '2026-12-21T12:00Z');
  expect(read('2026-12-19T07:00Z').fetchedAt).toBe('2026-12-19T07:00:00.000Z');
  expect(() => read('2026-12-22T12:00Z')).toThrow(/timestamp/);
  expect(() => read('invalid')).toThrow(/timestamp/);
});

it('rejects malformed runways before replacing a working diagram', () => {
  const d = dated(1);
  for (const c of [[0, 0], [0, 0, 0], [0, 91, 0, 0], [0, 0, NaN, 10]])
    expect(validAdm({ ...d, ways: [{ k: 'rwy', ref: '06L', c }] }, 'CYUL')).toBe(false);
});
