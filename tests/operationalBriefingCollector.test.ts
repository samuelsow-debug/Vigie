import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWeatherBriefing } from '../shared/weatherBriefing';
import { emptyReviewedOperationalInputs } from '../shared/briefingInputs';

const upstream = vi.hoisted(() => ({ weather: vi.fn(), atis: vi.fn(), notam: vi.fn(), demand: vi.fn(), aero: vi.fn() }));
vi.mock('../server/weatherBriefing', () => ({ generateWeatherBriefing: upstream.weather }));
vi.mock('../server/handlers', () => ({ collectAtis: upstream.atis }));
vi.mock('../server/aeroAtis', () => ({ readAeroAtis: upstream.aero }));
vi.mock('../server/sources', () => ({ cfpsNotam: upstream.notam, aadcAirport: upstream.demand }));
vi.mock('../server/http', () => ({ env: (name: string) => name === 'VERCEL_PROJECT_PRODUCTION_URL' ? 'vigieaero.ca' : undefined }));
import { generateOperationalBriefing } from '../server/operationalBriefing';

const NOW = Date.parse('2026-12-24T00:25:00Z'); // 19:25 Ottawa on Dec 23
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW); vi.clearAllMocks();
  upstream.weather.mockImplementation(async (language: 'en' | 'fr', scheduledFor: number) => buildWeatherBriefing({ now: NOW, scheduledFor, language, stations: {} }));
  upstream.atis.mockResolvedValue({ stations: {} });
  upstream.notam.mockResolvedValue({ value: { items: [] }, fetchedAt: NOW, stale: false });
  upstream.demand.mockRejectedValue(Error('Feed unavailable'));
});
afterEach(() => vi.useRealTimers());

describe('operational briefing collection', () => {
  it('prepares the next Ottawa day even when the UTC date has already rolled over', async () => {
    const b = await generateOperationalBriefing('en', NOW, 'tomorrow');
    expect(b.forecastDate).toBe('2026-12-24');
    expect(b.title).toBe('NOC planning briefing');
    expect(b.text).toContain('(next day)');
    expect(b.airports.every(a => a.startup.kind === 'missing')).toBe(true);
    expect(upstream.atis.mock.calls[0][1].origin).toBe('https://vigieaero.ca');
    expect(upstream.atis.mock.calls[0][1].searchParams.get('fresh')).toBe('1');
    expect(upstream.notam.mock.calls).toHaveLength(4);
    expect(upstream.demand.mock.calls).toHaveLength(4);
  });

  it('returns an explicitly incomplete report when operational feeds fail', async () => {
    upstream.atis.mockRejectedValue(Error('Unavailable'));
    upstream.notam.mockRejectedValue(Error('Unavailable'));
    const b = await generateOperationalBriefing('fr', NOW, 'tomorrow');
    expect(b.airports).toHaveLength(4);
    expect(b.text).toContain('AAR prévu: Non confirmé pour cette période');
    expect(b.warnings.filter(w => w.includes('NOTAM manquants'))).toHaveLength(4);
    expect(b.operationalSources).toEqual([]);
  });

  it('decodes wrapped official NOTAMs and stores aggregate demand without flight identities', async () => {
    const raw = '(A1234/26 NOTAMN\nQ) CZYZ/QMRLC/IV/NBO/A/000/999/4340N07938W005\nA) CYYZ B) 2612241000 C) 2612242200\nE) RWY 06L/24R CLSD.)';
    upstream.notam.mockImplementation(async (icao: string) => ({ fetchedAt: NOW, stale: false,
      value: { items: icao === 'CYYZ' ? [{ text: JSON.stringify({ raw }), startValidity: '2026-12-24T10:00:00Z' }] : [] } }));
    upstream.demand.mockImplementation(async (icao: string) => ({ fetchedAt: NOW, stale: false, value: {
      icao, updated: new Date(NOW).toISOString(), control: null,
      rates: [{ start: '2026-12-24T13:00:00Z', aar: 40 }],
      buckets: [{ start: '2026-12-24T13:00:00Z', total: 14, flights: [{ acid: 'DO-NOT-PERSIST' }] }],
    } }));
    const inputs = emptyReviewedOperationalInputs();
    inputs.staffing.push({ id: 'tower1', icao: 'CYYZ', unit: 'tower', from: '2026-12-24T10:00:00Z', to: '2026-12-24T23:00:00Z',
      available: 3, required: 4, status: 'limited', aarLimit: 30, notes: 'Reported limit', source: 'Reviewed staffing screenshot', reviewedAt: NOW });
    const b = await generateOperationalBriefing('en', NOW, 'tomorrow', inputs);
    expect(b.text).not.toContain('A1234/26');
    expect(b.text).toContain('Up to 30 arrivals per hour');
    expect(b.text).toContain('tower staffing limit');
    expect(b.backgroundText).toContain('A1234/26');
    expect(b.operationalSources?.find(s => s.icao === 'CYYZ' && s.kind === 'NOTAM')?.raw).toContain('A1234/26');
    expect(b.operationalSources?.find(s => s.icao === 'CYYZ' && s.kind === 'STAFFING')?.provider).toBe('Reviewed staffing screenshot');
    expect(JSON.stringify(b)).not.toContain('DO-NOT-PERSIST');
    expect(Buffer.byteLength(JSON.stringify(b))).toBeLessThan(100_000);
  });
});
