import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('react', () => ({ useEffect: vi.fn(), useRef: vi.fn(), useState: vi.fn() }));
import type L from 'leaflet';
import { TrailStore, type TrafficAc, type TrafficResult } from '../shared/traffic';

// The controller has no browser dependency. Leaflet's model is mocked only for renderer identity assertions;
// e2e/traffic_stability.py covers the real DOM, open tooltips and canvas lifecycle.
const drawn = vi.hoisted(() => ({ markers: [] as any[], paths: [] as any[], canvases: [] as any[] }));
vi.mock('leaflet', () => {
  const attach = (layer: any) => Object.assign(layer, { addTo(group: any) { group.addLayer(this); return this; } });
  return { default: {
    layerGroup: () => ({ layers: new Set(), addLayer(layer: unknown) { this.layers.add(layer); return this; },
      removeLayer(layer: unknown) { this.layers.delete(layer); return this; }, clearLayers() { this.layers.clear(); return this; }, getLayers() { return [...this.layers]; } }),
    canvas: (options: unknown) => { const canvas = { options }; drawn.canvases.push(canvas); return canvas; },
    divIcon: (options: unknown) => ({ options }),
    marker: (latlng: number[], options: any) => {
      const marker = attach({ latlng, options, tooltip: '', events: {} as Record<string, () => void>,
        setLatLng(next: number[]) { this.latlng = next; return this; },
        setIcon(icon: unknown) { this.options.icon = icon; return this; },
        setZIndexOffset(z: number) { this.options.zIndexOffset = z; return this; },
        closeTooltip: vi.fn(),
        bindTooltip(value: string) { this.tooltip = value; return this; },
        setTooltipContent(value: string) { this.tooltip = value; return this; },
        on(name: string, callback: () => void) { this.events[name] = callback; return this; },
        off() { this.events = {}; return this; },
      });
      drawn.markers.push(marker); return marker;
    },
    polyline: (latlngs: number[][], options: unknown) => {
      const line = attach({ latlngs, options,
        setLatLngs(next: number[][]) { this.latlngs = next; return this; },
        setStyle(next: unknown) { this.options = { ...this.options as object, ...next as object }; return this; },
      });
      drawn.paths.push(line); return line;
    },
  } };
});

import { createTrafficLayer, startTrafficPolling, TRAFFIC_MAX_AGE_MS, TRAFFIC_REQUEST_TIMEOUT_MS, viewArea, type TrafficArea, type TrafficState } from '../src/views/MapTraffic';

const NOW = Date.UTC(2026, 11, 17, 3);
const area: TrafficArea = { lat: 44, lon: -79, r: 50, capped: false };
const ac = (extra: Partial<TrafficAc> = {}): TrafficAc => ({ h: 'abc123', c: 'TEST1', r: null, t: null, a: 30000, gs: 450, trk: 90, vr: 0, sq: '2345', em: null, lat: 44, lon: -79, age: 1, src: 'adsb_icao', ...extra });
const answer = (extra: Partial<TrafficResult> = {}): TrafficResult => ({ configured: false, fetchedAt: new Date(Date.now()).toISOString(), area, ac: [ac()], total: 1, source: 'adsb.fi', ...extra });
const deferred = <T>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('traffic polling reliability', () => {
  let states: TrafficState[], currentArea: TrafficArea, visible: boolean;
  let poll: ReturnType<typeof startTrafficPolling> | undefined;
  let fetcher: ReturnType<typeof vi.fn>;
  const latest = () => states[states.length - 1];
  const start = (extra: Partial<Parameters<typeof startTrafficPolling>[0]> = {}) => poll = startTrafficPolling({ area: () => currentArea, visible: () => visible, everySec: 30, demo: false, onState: state => states.push(state), ...extra });
  beforeEach(() => {
    vi.useFakeTimers(); vi.setSystemTime(NOW);
    states = []; currentArea = { ...area }; visible = true;
    fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  });
  afterEach(() => { poll?.stop(); poll = undefined; vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('aborts the previous viewport and ignores its late response, including fetches that ignore abort', async () => {
    const first = deferred<Response>(), second = deferred<Response>();
    fetcher.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    start();
    const signal = fetcher.mock.calls[0][1].signal as AbortSignal;
    currentArea = { ...area, lon: -120 };
    poll!.refresh();
    expect(signal.aborted).toBe(true);
    second.resolve(Response.json(answer({ area: currentArea, ac: [ac({ h: 'new222', lon: -120 })] })));
    await settle();
    first.resolve(Response.json(answer()));
    await settle();
    expect(latest().ac.map(x => x.h)).toEqual(['new222']);
    expect(latest().area?.lon).toBe(-120);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('discards a late response during the pan debounce, before starting the replacement request', async () => {
    const previous = deferred<Response>();
    fetcher.mockResolvedValueOnce(Response.json(answer())).mockReturnValueOnce(previous.promise);
    start(); await settle();
    poll!.refresh();
    currentArea = { ...area, lon: -120 };
    poll!.move();
    expect(fetcher.mock.calls[1][1].signal.aborted).toBe(true);
    previous.resolve(Response.json(answer({ ac: [] })));
    await vi.advanceTimersByTimeAsync(1199);
    expect(latest().ac).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockResolvedValueOnce(Response.json(answer({ area: currentArea, ac: [ac({ h: 'west22', lon: -120 })] })));
    await vi.advanceTimersByTimeAsync(1);
    expect(latest().ac[0].h).toBe('west22');
  });

  it('keeps polling when a pan returns to the last area before the debounce ends', async () => {
    fetcher.mockResolvedValueOnce(Response.json(answer())).mockReturnValueOnce(new Promise(() => {}));
    start(); await settle();
    poll!.refresh();
    currentArea = { ...area, lon: -120 }; poll!.move();
    currentArea = { ...area }; poll!.move();
    fetcher.mockResolvedValueOnce(Response.json(answer({ ac: [] })));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(latest().ac).toHaveLength(0);
  });

  it('does not roll back a 250 NM snapshot when the returned snapped area is the same', async () => {
    currentArea = { ...area, lat: 44.1, r: 250, capped: true };
    const snapped = { lat: 44, lon: -79, r: 250 };
    fetcher.mockResolvedValueOnce(Response.json(answer({ area: snapped })));
    start(); await settle();
    fetcher.mockResolvedValueOnce(Response.json(answer({ fetchedAt: new Date(NOW - 10_000).toISOString(), area: snapped, ac: [] })));
    poll!.refresh(); await settle();
    expect(latest().fetchedAt).toBe(NOW);
    expect(latest().ac).toHaveLength(1);
  });

  it('does not duplicate an in-flight request from timer, refresh or visibility events', async () => {
    const pending = deferred<Response>(); fetcher.mockReturnValue(pending.promise);
    start(); poll!.refresh(); poll!.visibility();
    expect(fetcher).toHaveBeenCalledTimes(1);
    pending.resolve(Response.json(answer())); await settle();
    expect(latest().state).toBe('ok');
  });

  it('cannot publish or schedule after cleanup during slow response-body parsing', async () => {
    const body = deferred<TrafficResult>();
    fetcher.mockResolvedValue({ ok: true, json: () => body.promise });
    start(); await settle();
    const count = states.length;
    poll!.stop(); body.resolve(answer()); await settle();
    expect(states).toHaveLength(count);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a last-good snapshot through JSON errors, network errors and malformed responses without changing its time', async () => {
    fetcher.mockResolvedValueOnce(Response.json(answer()));
    start(); await settle();
    for (const response of [Response.json(answer({ ac: [], fetchedAt: null, error: 'Source unavailable' })), new Error('Offline'), Response.json({ unexpected: true })]) {
      await vi.advanceTimersByTimeAsync(5_000);
      if (response instanceof Error) fetcher.mockRejectedValueOnce(response);
      else fetcher.mockResolvedValueOnce(response);
      poll!.refresh(); await settle();
      expect(latest()).toMatchObject({ state: 'error', stale: true, fetchedAt: NOW });
      expect(latest().ac).toHaveLength(1);
    }
  });

  it('honours quota backoff across movement/visibility and expires positions independently at 120 seconds', async () => {
    fetcher.mockResolvedValueOnce(Response.json(answer()));
    start(); await settle();
    await vi.advanceTimersByTimeAsync(10_000);
    fetcher.mockResolvedValueOnce(Response.json(answer({ ac: [], fetchedAt: null, retryAt: new Date(NOW + 600_000).toISOString() })));
    poll!.refresh(); await settle();
    expect(latest()).toMatchObject({ state: 'quota', stale: true, fetchedAt: NOW });
    expect(latest().ac).toHaveLength(1);
    currentArea = { ...area, lon: -120 }; poll!.move();
    visible = false; poll!.visibility(); visible = true; poll!.visibility(); poll!.refresh();
    await vi.advanceTimersByTimeAsync(TRAFFIC_MAX_AGE_MS - 10_000 - 1);
    expect(latest().ac).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(latest()).toMatchObject({ state: 'quota', stale: true, fetchedAt: NOW, ac: [] });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('a successful empty snapshot immediately clears aircraft and resets a stale warning', async () => {
    fetcher.mockResolvedValueOnce(Response.json(answer())); start(); await settle();
    await vi.advanceTimersByTimeAsync(5_000);
    fetcher.mockRejectedValueOnce(new Error('Offline')); poll!.refresh(); await settle();
    expect(latest().stale).toBe(true);
    fetcher.mockResolvedValueOnce(Response.json(answer({ ac: [], total: 0 }))); poll!.refresh(); await settle();
    expect(latest()).toMatchObject({ state: 'ok', stale: false, ac: [], fetchedAt: NOW + 5_000 });
  });

  it('rejects empty successes without a valid snapshot time, even with an invalid or expired retry value', async () => {
    fetcher.mockResolvedValueOnce(Response.json(answer())); start(); await settle();
    for (const extra of [{ fetchedAt: null }, { fetchedAt: 'invalid' }, { fetchedAt: null, retryAt: 'invalid' }, { fetchedAt: null, retryAt: new Date(NOW - 1).toISOString() }]) {
      fetcher.mockResolvedValueOnce(Response.json(answer({ ac: [], ...extra })));
      poll!.refresh(); await settle();
      expect(latest()).toMatchObject({ state: 'error', stale: true, fetchedAt: NOW, error: 'Traffic response has no snapshot time' });
      expect(latest().ac).toHaveLength(1);
    }
  });

  it('rejects future snapshots without extending the previous lifetime', async () => {
    fetcher.mockResolvedValueOnce(Response.json(answer()));
    start(); await settle();
    fetcher.mockResolvedValueOnce(Response.json(answer({ ac: [], fetchedAt: new Date(NOW + 3600000).toISOString() })));
    poll!.refresh(); await settle();
    expect(latest()).toMatchObject({ state: 'error', stale: true, fetchedAt: NOW });
    expect(latest().ac).toHaveLength(1);
  });

  it('accepts a newer timestamped empty last-good cache during a source failure', async () => {
    fetcher.mockResolvedValueOnce(Response.json(answer())); start(); await settle();
    await vi.advanceTimersByTimeAsync(5_000);
    fetcher.mockResolvedValueOnce(Response.json(answer({ ac: [], total: 0, stale: true, error: 'HTTP 503' })));
    poll!.refresh(); await settle();
    expect(latest()).toMatchObject({ state: 'error', stale: true, ac: [], fetchedAt: NOW + 5_000 });
  });

  it('keeps a newer covered snapshot when another server instance returns older success or stale data', async () => {
    fetcher.mockResolvedValueOnce(Response.json(answer())); start(); await settle();
    await vi.advanceTimersByTimeAsync(5_000);
    for (const error of [undefined, 'HTTP 503']) {
      fetcher.mockResolvedValueOnce(Response.json(answer({ fetchedAt: new Date(NOW - 10_000).toISOString(), ac: [], error, stale: Boolean(error) })));
      poll!.refresh(); await settle();
      expect(latest().ac).toHaveLength(1);
      expect(latest().fetchedAt).toBe(NOW);
    }
  });

  it('accepts an older but usable snapshot for a newly requested area outside the previous coverage', async () => {
    fetcher.mockResolvedValueOnce(Response.json(answer())); start(); await settle();
    currentArea = { ...area, lon: -120 };
    fetcher.mockResolvedValueOnce(Response.json(answer({ fetchedAt: new Date(NOW - 10_000).toISOString(), area: currentArea, ac: [ac({ h: 'west22', lon: -120 })] })));
    poll!.refresh(); await settle();
    expect(latest().ac.map(x => x.h)).toEqual(['west22']);
  });

  it('times out a hung request, cancels it, and resumes polling successfully', async () => {
    fetcher.mockReturnValueOnce(new Promise(() => {}));
    start({ everySec: 5 });
    const signal = fetcher.mock.calls[0][1].signal as AbortSignal;
    await vi.advanceTimersByTimeAsync(TRAFFIC_REQUEST_TIMEOUT_MS);
    expect(signal.aborted).toBe(true);
    expect(latest()).toMatchObject({ state: 'error', error: 'Traffic request timed out' });
    fetcher.mockResolvedValueOnce(Response.json(answer()));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(latest().state).toBe('ok');
    expect(latest().ac).toHaveLength(1);
  });

  it('pauses while hidden and resumes only after visibility returns', async () => {
    visible = false; start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(Response.json(answer())); visible = true; poll!.visibility(); await settle();
    expect(latest().state).toBe('ok');
    visible = false; poll!.visibility(); await vi.advanceTimersByTimeAsync(60_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('retains original expiry and rate-limit deadlines when the polling interval changes', async () => {
    const initial: TrafficState = { state: 'quota', ac: [ac()], fetchedAt: NOW - 110_000, stale: true, retryAt: NOW + 600_000, area };
    start({ initial, everySec: 15 });
    expect(fetcher).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(latest().ac).toEqual([]);
    expect(latest().fetchedAt).toBe(NOW - 110_000);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('traffic viewport and stable Leaflet layer', () => {
  beforeEach(() => { drawn.markers.length = drawn.paths.length = drawn.canvases.length = 0; });
  const t = (key: string) => key;

  it('covers the furthest of all four viewport corners and still caps the provider radius', () => {
    const map = { getCenter: () => ({ lat: 50, lng: 0 }), getBounds: () => ({
      getNorthEast: () => ({ lat: 50.1, lng: 0.1 }), getNorthWest: () => ({ lat: 50.1, lng: -0.1 }),
      getSouthEast: () => ({ lat: 48.5, lng: 0.1 }), getSouthWest: () => ({ lat: 48.5, lng: -0.1 }),
    }) } as unknown as L.Map;
    expect(viewArea(map)).toMatchObject({ capped: false });
    expect(viewArea(map).r).toBeGreaterThan(89);
    map.getCenter = () => ({ lat: 60, lng: 0 }) as L.LatLng;
    expect(viewArea(map)).toMatchObject({ r: 250, capped: true });
  });

  it('keeps marker identity while coordinates, heading, tooltip, stale styling and click data change', () => {
    const layer = createTrafficLayer(), firstPick = vi.fn(), nextPick = vi.fn();
    layer.update([ac()], { alt: 'all', ground: false }, t, 'en', firstPick);
    const marker = drawn.markers[0], firstIcon = marker.options.icon;
    const next = ac({ lat: 44.1, lon: -79.1, a: 32000, trk: 120 });
    layer.update([next], { alt: 'all', ground: false, stale: true }, t, 'en', nextPick);
    expect(drawn.markers).toHaveLength(1);
    expect(layer.group.getLayers()).toContain(marker);
    expect(marker.latlng).toEqual([44.1, -79.1]);
    expect(marker.options.icon).not.toBe(firstIcon);
    expect(marker.options.icon.options.className).toContain('ac-stale');
    expect(marker.tooltip).toContain('FL320');
    expect(marker.tooltip).toContain('tf.staleTip');
    marker.events.click();
    expect(firstPick).not.toHaveBeenCalled();
    expect(marker.closeTooltip).toHaveBeenCalledOnce();
    expect(nextPick).toHaveBeenCalledWith(next, marker.tooltip);
  });

  it('reuses one owned canvas and trail paths, and clears their lifecycle with the layer', () => {
    const layer = createTrafficLayer(), store = new TrailStore();
    const x = ac();
    store.seed(x.h, [{ t: NOW - 60_000, lat: 43.98, lon: -79 }, { t: NOW - 30_000, lat: 43.99, lon: -79 }], NOW);
    const opts = { alt: 'all' as const, ground: false, trail: { store, now: NOW, windowMs: 300_000 } };
    layer.update([x], opts, t, 'en');
    expect(drawn.paths.length).toBeGreaterThan(0);
    const paths = [...drawn.paths];
    layer.update([x], opts, t, 'en');
    expect(drawn.paths).toEqual(paths);
    expect(drawn.canvases).toHaveLength(1);
    expect(layer.group.getLayers()).toContain(drawn.canvases[0]);
    layer.update([x], { ...opts, trail: null }, t, 'en');
    for (const path of paths) expect(layer.group.getLayers()).not.toContain(path);
    expect(drawn.markers).toHaveLength(1);
    layer.clear();
    expect(layer.group.getLayers()).toHaveLength(0);
    expect(drawn.markers[0].events).toEqual({});
  });

  it('only adds/removes changed aircraft and honours ground/altitude filters and an empty snapshot', () => {
    const layer = createTrafficLayer(), hi = ac(), low = ac({ h: 'low123', a: 6000 }), ground = ac({ h: 'gnd123', a: 'gnd' });
    layer.update([hi, low, ground], { alt: 'all', ground: false }, t, 'en');
    const highMarker = drawn.markers[0], lowMarker = drawn.markers[1];
    expect(drawn.markers).toHaveLength(2);
    layer.update([hi, low, ground], { alt: 'high', ground: false }, t, 'en');
    expect(layer.group.getLayers()).toContain(highMarker);
    expect(layer.group.getLayers()).not.toContain(lowMarker);
    layer.update([hi, low, ground], { alt: 'all', ground: true }, t, 'en');
    expect(layer.group.getLayers()).toContain(highMarker);
    expect(layer.group.getLayers()).toHaveLength(4); // three markers plus their canvas
    layer.update([], { alt: 'all', ground: true }, t, 'en');
    expect(layer.group.getLayers()).toEqual([drawn.canvases[0]]);
  });
});
