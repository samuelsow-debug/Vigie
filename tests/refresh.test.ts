// All responses are invented. The deferred fetch deliberately ignores cancellation:
// even an already-queued response must not be allowed to commit to the wrong feed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bulletinsFor, detectConfigChanges, detectNotamChanges, detectProcChanges, refreshAll, refreshDemand, refreshOutlook, type NotamFeed } from '../src/api';
import { defaultPrefs, useLive, usePersist } from '../src/store';
import { recordReading } from '../src/etaStore';
import { parseAtis } from '../shared/atis';

vi.mock('../src/etaStore', () => ({ recordReading: vi.fn() }));

function deferred() {
  let answer!: (r: Response | PromiseLike<Response>) => void;
  const pending = new Promise<Response>(r => { answer = r; });
  return { pending, answer };
}

const clear = (): NotamFeed => ({
  generatedAt: new Date().toISOString(), perSite: { CYUL: { ok: true } }, notams: [],
  rsc: {}, parseErrors: [], removed: { expired: [], cancelled: [], replaced: [] },
});
const closure = () => ({
  ...clear(), notams: [{ id: 'X1/26', category: 'RWY_CLOSURE', queriedFor: 'CYUL', relation: 'AD', locations: ['CYUL'],
    text: 'RWY 06R/24L CLSD', start: '2026-01-01T12:00:00Z', end: null }],
});
const ordinary = (path: string) => Response.json(path.startsWith('/api/notam') ? clear() :
  path.startsWith('/api/atis') ? { stations: { CYUL: { bulletins: [] } }, sources: [] } :
  path.startsWith('/api/wx') ? { stations: {}, sources: [] } : { configured: false });

beforeEach(() => {
  usePersist.setState({ prefs: { ...defaultPrefs, airports: ['CYUL'] }, alerts: [], manualAtis: [], lastConfig: {}, notamBaseline: {}, procBaseline: {} });
  useLive.getState().resetFeeds();
  useLive.getState().setUi({ authRequired: false });
});
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('overlapping refreshes', () => {
  it('a manual refresh supersedes an earlier poll, including its NOTAM comparisons', async () => {
    const old = deferred();
    vi.stubGlobal('fetch', async (path: string) => path.startsWith('/api/notam') && !path.includes('fresh=1') ? old.pending : ordinary(path));
    const poll = refreshAll();
    await refreshAll(true);
    old.answer(Response.json(closure()));
    await poll;
    expect(useLive.getState().feeds.notam.data.notams).toEqual([]);
    expect(usePersist.getState().notamBaseline.CYUL).toEqual({});
    expect(usePersist.getState().alerts).toEqual([]);
  });

  it('a slow weather request cannot delay a received NOTAM or restore an old baseline', async () => {
    const wx = deferred();
    vi.stubGlobal('fetch', async (path: string) => {
      if (path.includes('fresh=1')) return ordinary(path);
      if (path.startsWith('/api/wx')) return wx.pending;
      if (path.startsWith('/api/notam')) return Response.json(closure());
      return ordinary(path);
    });
    const poll = refreshAll();
    await vi.waitFor(() => expect(useLive.getState().feeds.notam.loading).toBe(false));
    const first = usePersist.getState().notamBaseline.CYUL;
    await refreshAll(true);
    wx.answer(ordinary('/api/wx'));
    await poll;
    expect(first).toHaveProperty('X1/26');
    expect(usePersist.getState().notamBaseline.CYUL).toEqual({});
    expect(usePersist.getState().alerts.map(a => a.kind)).toEqual(['notam-removed']);
  });

  it('a superseded 401 cannot relock the screen or clear a newer loading indicator', async () => {
    const old = deferred(), fresh = deferred();
    vi.stubGlobal('fetch', (path: string) => path.includes('fresh=1') ? fresh.pending : old.pending);
    const poll = refreshOutlook();
    const manual = refreshOutlook(true);
    old.answer(new Response('', { status: 401 }));
    await poll;
    const state = useLive.getState();
    fresh.answer(Response.json({ wx: {}, city: {} }));
    await manual;
    expect(state.ui.authRequired).toBe(false);
    expect(state.feeds.outlook.loading).toBe(true);
    expect(useLive.getState().feeds.outlook.error).toBeNull();
  });

  it('a 401 that arrives in demonstration mode is ignored', async () => {
    const old = deferred();
    vi.stubGlobal('fetch', () => old.pending);
    const poll = refreshOutlook();
    usePersist.getState().patchPrefs({ demo: true });
    useLive.getState().resetFeeds();
    old.answer(new Response('', { status: 401 }));
    await poll;
    expect(useLive.getState().ui.authRequired).toBe(false);
    expect(useLive.getState().feeds.outlook.lastAttempt).toBeNull();
  });

  it('allows a retry after an unresponsive request times out', async () => {
    vi.useFakeTimers();
    const blocked = deferred();
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
      init.signal?.addEventListener('abort', () => blocked.answer(Promise.reject(init.signal?.reason)));
      return blocked.pending;
    });
    const poll = refreshOutlook();
    await vi.advanceTimersByTimeAsync(60_000);
    const state = useLive.getState().feeds.outlook;
    blocked.answer(Response.json({ wx: {}, city: {} }));
    await poll;
    expect(state.loading).toBe(false);
    expect(state.error).toBeTruthy();
    vi.stubGlobal('fetch', async () => Response.json({ wx: {}, city: {} }));
    await refreshOutlook();
    expect(useLive.getState().feeds.outlook.error).toBeNull();
  });
});

describe('integrity of readings and change alerts', () => {
  it('records each fresh AADC reading once and does not replay stale or carried readings', async () => {
    const current = { ok: true, data: { buckets: [] }, fetchedAt: '2026-12-01T16:00:00Z' };
    let entry: unknown = current;
    const fetch = vi.fn(async () => Response.json({ airports: { CYUL: entry } }));
    vi.stubGlobal('fetch', fetch);
    await Promise.all([refreshDemand(), refreshDemand()]);
    expect(fetch).toHaveBeenCalledTimes(1);
    entry = { ok: false, covered: true, error: 'offline' };
    await refreshDemand();
    expect(useLive.getState().feeds.demand.data.airports.CYUL.stale).toBe(true);
    entry = { ...current, stale: true };
    await refreshDemand();
    expect(recordReading).toHaveBeenCalledTimes(1);
  });

  it('does not announce removed NOTAMs at an airport absent from the response', () => {
    usePersist.setState({ notamBaseline: { CYUL: { a: '|PERM' } }, procBaseline: { CYUL: { b: '|PERM' } } });
    const partial = { ...clear(), perSite: {} };
    detectNotamChanges(partial);
    detectProcChanges(partial);
    expect(usePersist.getState().alerts).toEqual([]);
    expect(usePersist.getState().notamBaseline.CYUL).toHaveProperty('a');
    expect(usePersist.getState().procBaseline.CYUL).toHaveProperty('b');
  });

  it('announces a partial runway closure and does not report its recategorised notice as removed', () => {
    const n = { ...closure().notams[0], id: 'X9/26', category: 'RWY_PARTIAL', text: 'RWY 06L/24R FIRST 1000FT CLSD', end: '2099-01-01T00:00:00Z' };
    const feed = { ...clear(), notams: [n] } as unknown as NotamFeed;
    usePersist.setState({ notamBaseline: { CYUL: {} }, alerts: [] });
    detectNotamChanges(feed);
    expect(usePersist.getState().alerts.map(a => a.kind)).toEqual(['notam-new']);
    usePersist.setState({ alerts: [] });
    detectNotamChanges(feed);
    expect(usePersist.getState().alerts).toEqual([]);
  });

  it('keeps the latest ATIS comparison time even when only the letter changes', () => {
    const receive = (time: string, runway: string, letter: string) => {
      const b = parseAtis(`CYUL ARR ATIS ${letter} ${time}Z. LDG RWY ${runway}.`, {
        station: 'CYUL', source: 'arinc', ref: new Date('2026-12-01T16:00:00Z'),
      });
      useLive.getState().setFeed('atis', { data: { stations: { CYUL: { bulletins: [b] } } } });
      detectConfigChanges();
    };
    receive('1400', '24R', 'A');
    receive('1500', '24R', 'B');
    receive('1430', '06L', 'C');
    receive('1500', '24R', 'B');
    expect(usePersist.getState().alerts).toEqual([]);
    expect(usePersist.getState().lastConfig.CYUL.letter).toBe('B');
    receive('1600', '06L', 'D');
    expect(usePersist.getState().alerts.map(a => a.kind)).toEqual(['config']);
  });

  it('can retrieve chart data after a 401 instead of permanently caching it', async () => {
    vi.resetModules();
    const { loadCapIls } = await import('../src/ils');
    const fetch = vi.fn().mockResolvedValueOnce(new Response('', { status: 401 })).mockResolvedValueOnce(Response.json({ configured: true, airports: {} }));
    vi.stubGlobal('fetch', fetch);
    expect((await loadCapIls()).state).toBe('error');
    expect((await loadCapIls()).state).toBe('ok');
    await loadCapIls();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('partial or malformed responses', () => {
  it('does not replace known closures with an HTTP 200 error object', async () => {
    vi.stubGlobal('fetch', async (path: string) => path.startsWith('/api/notam') ? Response.json(closure()) : ordinary(path));
    await refreshAll();
    vi.stubGlobal('fetch', async (path: string) => path.startsWith('/api/notam') ? Response.json({ error: 'upstream offline' }) : ordinary(path));
    await refreshAll();
    const { notam } = useLive.getState().feeds;
    expect(notam.error).toBeTruthy();
    expect(notam.data.notams[0].id).toBe('X1/26');
    expect(usePersist.getState().alerts).toEqual([]);
  });

  it('keeps an airport’s closures marked as stale if its site status is missing', async () => {
    let body: unknown = closure();
    vi.stubGlobal('fetch', async (path: string) => path.startsWith('/api/notam') ? Response.json(body) : ordinary(path));
    await refreshAll();
    body = { ...clear(), perSite: {} };
    await refreshAll();
    const { notam } = useLive.getState().feeds;
    expect(notam.data.notams[0]?.id).toBe('X1/26');
    expect(notam.data.perSite.CYUL).toMatchObject({ ok: false, carried: true });
    expect(notam.error).toBeTruthy();
    expect(usePersist.getState().alerts).toEqual([]);
  });

  it('a total outage of configured ATIS sources is a failed refresh, unlike no configured source', async () => {
    const atis = {
      sources: [{ source: 'arinc', configured: true, requested: true }, { source: 'aeroview', configured: false, requested: true }],
      stations: { CYUL: { bulletins: [], errors: { arinc: 'timed out' }, notes: {} } },
    };
    vi.stubGlobal('fetch', async (path: string) => path.startsWith('/api/atis') ? Response.json(atis) : ordinary(path));
    await refreshAll();
    expect(useLive.getState().feeds.atis.error).toBeTruthy();
    atis.sources[0].requested = false;
    await refreshAll();
    expect(useLive.getState().feeds.atis.error).toBeNull();
  });
});

describe('manual ATIS', () => {
  const paste = (letter: string) => usePersist.getState().addManualAtis({
    icao: 'CYUL', text: `CYUL ARR ATIS ${letter} 2345Z. LDG RWY 24R.`, pastedAt: '2026-12-01T00:05:00Z',
  });
  it('resolves a pasted ATIS against its original date, including the previous day at midnight', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T23:50:00Z'));
    paste('A');
    expect(bulletinsFor('CYUL', null)[0].broadcastTime).toBe('2026-11-30T23:45:00.000Z');
  });
  it('never selects a legacy paste with unknown origin, even when restored into the live workspace', () => {
    usePersist.setState({ manualAtis: [{ icao: 'CYUL', text: 'CYUL ARR ATIS X 2345Z. LDG RWY 06L.',
      pastedAt: '2026-12-01T00:05:00Z', demo: false, unverified: true }] });
    expect(bulletinsFor('CYUL', null)).toEqual([]);
    paste('B');
    expect(bulletinsFor('CYUL', null).map(b => b.letter)).toEqual(['B']);
  });
  it('keeps live and demonstration entries apart when saving and clearing', () => {
    paste('A');
    const { patchPrefs, removeManualAtis } = usePersist.getState();
    patchPrefs({ demo: true });
    expect(bulletinsFor('CYUL', null)).toEqual([]);
    paste('B');
    expect(bulletinsFor('CYUL', null)[0].letter).toBe('B');
    patchPrefs({ demo: false });
    expect(bulletinsFor('CYUL', null)[0].letter).toBe('A');
    removeManualAtis('CYUL');
    expect(bulletinsFor('CYUL', null)).toEqual([]);
    patchPrefs({ demo: true });
    expect(bulletinsFor('CYUL', null)[0].letter).toBe('B');
  });
});
