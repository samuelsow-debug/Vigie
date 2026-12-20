import { describe, expect, it, vi, afterEach } from 'vitest';
import { HOUR, traffic } from '../src/overview';
import { blank, book, callWindow, mergeNotes, simulate, sample, type Site, z } from '../src/shift/model';
import { exchange, secret } from '../src/shift/pair';
import { POST } from '../server/shiftRelay';
import { sessionToken } from '../server/http';
import type { DemandAirport } from '../shared/aadc';

const start = Date.parse('2026-12-18T00:00Z');
const at = (h: number) => new Date(start + h * HOUR).toISOString();
const row = (demand: number, cap: number, i: number) => ({ hour: start + i * HOUR, demand, cap });
const note = { ...blank(), text: 'Synthetic log', id: 'test', created: start, updated: start, due: start + 5000 };
function source() {
  return {
    icao: 'CYUL',
    updated: at(0),
    control: null,
    defaultAar: 30,
    rates: [],
    totalFlights: null,
    cancelled: null,
    fixes: [],
    buckets: [0, 1, 2, 3].map((i) => ({
      start: at(1 + i / 4),
      total: 10,
      fix: {},
      center: {},
      flights: [],
      raw: {},
      status: { arrived: 8, active: 2, edct: 0, pastDept: 0, departing: 0, irregular: 0 },
    })),
  } satisfies DemandAirport;
}
function site(ms: number, data: DemandAirport = source()): Site {
  return {
    old: [],
    missing: [],
    v: { icao: 'CYUL', metar: { time: new Date(ms).toISOString(), vis: { sm: 5 } }, closures: [] },
    d: traffic({ ok: true, data }, {}, ms, false),
    tmi: { health: 'ok', notices: [] },
  } as unknown as Site;
}
describe('Shift desk', () => {
  it('uses actual conference windows across UTC midnight', () => {
    expect(z(callWindow(start).last)).toBe('2245Z');
    expect(callWindow(start).next).toBe(start + .75 * HOUR);
    expect(callWindow(start + 22.75 * HOUR).next).toBe(start + 24.75 * HOUR);
    expect(callWindow(start + 24.75 * HOUR).next).toBe(start + 36.75 * HOUR);
  });
  it('merges simultaneous edits deterministically without reopening closed actions', () => {
    const closed = { ...note, updated: start + 1, done: true };
    expect(mergeNotes([closed], [note])).toEqual([closed]);
    expect(mergeNotes([note], [closed])).toEqual([closed]);
    const clash = { ...note, text: 'Edit' };
    expect(mergeNotes([note], [clash])).toEqual(mergeNotes([clash], [note]));
  });
  it('keeps historical log entries without sending reminders for them', () => {
    const b = sample({ ...book(), notes: [note] }, [], start + 6000, {});
    expect(b.notes).toEqual([note]);
    expect(b.signals).toEqual([]);
  });
  it('tracks due FIR actions across refreshes and removes closed reminders', () => {
    const note = { ...blank(), fir: 'CZUL', text: 'Sector', id: 'fir', created: start, updated: start, due: start + 5000 };
    const b = sample({ ...book(), notes: [note] }, [], start + 6000, {});
    expect(b.signals.length).toBe(1);
    b.signals[0].ack = true;
    expect(sample(b, [], start + 8000, {}).signals[0].ack).toBe(true);
    expect(sample({ ...b, notes: [{ ...note, done: true }] }, [], start + 10000, {}).signals).toEqual([]);
  });
  it('handles capacity recovery within the hour and conserves unmet demand across release limits', () => {
    const rows = [row(40, 30, 0), row(10, 30, 1)];
    const no = simulate(rows, null, 1),
      limited = simulate(rows, 30, 1);
    expect(no.peak).toBe(10);
    expect(no.total).toBe(450);
    expect(limited.ground).toBe(300);
    expect(limited.air).toBe(150);
    expect(limited.cleared).toBe(start + 1.5 * HOUR);
    expect(limited.total).toBe(no.total);
    expect(simulate([row(10, 0, 0)], 0, 1).remaining).toBe(10);
    expect(simulate([row(0, 0, 0)], 0, 1).total).toBe(0);
  });
  it('counts projected and observed only with a complete hour and never fills retrospective forecasts', () => {
    const data = source(),
      raw = { CYUL: { data } };
    const before = sample(book(), [site(start)], start, raw);
    expect(before.bins[0]).toMatchObject({ total: 40, cap: 30 });
    expect(before.bins[0].arrived).toBeUndefined();
    const end = start + 2 * HOUR;
    expect(sample(before, [site(end)], end, raw).bins[0].arrived).toBe(32);
    expect(sample(book(), [site(end)], end, raw).bins).toHaveLength(0);
    data.buckets.pop();
    expect(sample(before, [site(end, data)], end, raw).bins[0].arrived).toBeUndefined();
    expect(sample(book(), [site(start, data)], start, raw).bins).toHaveLength(0);
  });
  it('deduplicates programs, AAR drops, extended closures and reduced visibility', () => {
    const first = site(start);
    first.v.closures = [{ id: 'A', subjects: ['RWY 24'], end: at(1) } as never];
    first.tmi.notices = [
      { kind: 'GS', number: '012', start: at(0), until: at(1), sent: at(0), phase: 'active' } as never,
    ];
    const b = sample(book(), [first], start, {});
    const second = site(start + 60000);
    second.v.metar!.vis!.sm = 1;
    second.d.rate = 24;
    second.v.closures = [{ id: 'B', ref: 'A', subjects: ['RWY 24'], end: at(3) } as never];
    second.tmi = first.tmi;
    const c = sample(b, [second], start + 60000, {});
    const d = sample(c, [second], start + 90000, {});
    expect(d.signals.map((s) => s.code).sort()).toEqual(['closure', 'over', 'program', 'rate', 'visibility']);
  });
  it('ignores stale readings and incomplete forecasts', () => {
    const r = site(start);
    r.old = ['METAR', 'NOTAM'];
    r.d.stale = true;
    const b = sample(book(), [r], start, {});
    expect(b.signals).toEqual([]);
    expect(b.bins).toEqual([]);
    expect(b.last.CYUL.vis).toBeUndefined();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
describe('Private journal relay', () => {
  it('requires a configured passcode, session and same origin', async () => {
    const req = new Request('https://example.test/api/health', { method: 'POST' });
    vi.stubEnv('VIGIE_PASSCODE', '');
    expect((await POST(req)).status).toBe(403);
    vi.stubEnv('VIGIE_PASSCODE', 'local-test');
    expect((await POST(req)).status).toBe(401);
    const cookie = 'vigie_session=' + (await sessionToken('local-test'));
    const cross = new Request(req, { headers: { cookie, origin: 'https://other.test' } });
    expect((await POST(cross)).status).toBe(403);
  });
  it('round trips encrypted entries between only two paired clients', async () => {
    vi.stubEnv('VIGIE_PASSCODE', 'local-test');
    const cookie = 'vigie_session=' + (await sessionToken('local-test'));
    const pair = secret(),
      signal = new AbortController().signal;
    const request = async (path: string, init: RequestInit) => {
      const body = String(init.body);
      expect(body).not.toContain('Synthetic log');
      expect(body).not.toContain(pair);
      return POST(
        new Request('https://example.test' + path, {
          ...init,
          headers: {
            cookie,
            origin: 'https://example.test',
            'content-type': 'application/json',
            'content-length': String(body.length),
          },
        }),
      );
    };
    vi.stubGlobal('fetch', request);
    expect(await exchange({ secret: pair, slot: 'a' }, [note], signal)).toBeNull();
    expect(await exchange({ secret: secret(), slot: 'b' }, [], signal)).toBeNull();
    expect(await exchange({ secret: pair, slot: 'b' }, [], signal)).toEqual([note]);
    expect(await exchange({ secret: pair, slot: 'a' }, [note], signal)).toEqual([]);
  });
});
