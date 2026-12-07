// Hub outlook summary lines (src/discussion.ts). Invented forecasts.
import { describe, expect, it } from 'vitest';
import { parseTaf } from '../shared/taf';
import { getAirport } from '../src/airports';
import { buildOutlook, type CityForecast } from '../src/discussion';

const NOW = Date.parse('2026-12-07T13:00:00Z');
const REF = new Date(NOW);
const ap = getAirport('CYUL')!;
const out = (taf: string | null, city: CityForecast | null, dayIdx = 0) => buildOutlook({
  icao: 'CYUL', ap, metar: null, taf: taf ? parseTaf(taf, REF) : null, city, dayIdx, period: 'full', lang: 'en', mode: 'utc', now: NOW,
});
const hours = (cond: string, lop: number): CityForecast['hourly'] => Array.from({ length: 12 }, (_, i) => ({
  t: new Date(NOW + (i + 1) * 3600_000).toISOString(), cond, temp: -3, lop, windSpd: 20, windDir: 'W', gust: null,
}));
const city = (cond: string, lop: number): CityForecast => ({ city: 'Testville', issued: new Date(NOW - 3600_000).toISOString(), periods: [], hourly: hours(cond, lop) } as unknown as CityForecast);

describe('precipitation line and confidence', () => {
  it('says nothing is known when no forecast covers the period', () => {
    const r = out(null, null);
    expect(r.precip).toBe('—');            // not "none expected": nothing was received
    expect(r.confidence).toBe('none');
    expect(r.tafCovers).toBe('none');
    expect(out(null, null, 2).confidence).toBe('none');
  });
  it('a TAF without precipitation and no city forecast: none in the TAF', () => {
    const r = out('TAF CYUL 071140Z 0712/0812 27010KT P6SM SCT040 FM080000 28008KT P6SM BKN050', null);
    expect(r.precip).toBe('none in the TAF');
    expect(r.confidence).not.toBe('none');
  });
  it('mist in the TAF is not precipitation', () => {
    const r = out('TAF CYUL 071140Z 0712/0812 27010KT 4SM BR SCT040 FM080000 28008KT P6SM BKN050', null);
    expect(r.precip).toBe('none in the TAF · TAF BR');
  });
  it('precipitation in the TAF is never written after "none"', () => {
    const taf = 'TAF CYUL 071140Z 0712/0812 27010KT P6SM SCT040 FM071800 28012KT 3SM -SN OVC020 FM080600 28008KT P6SM BKN050';
    expect(out(taf, null).precip).toBe('TAF -SN');
    // the city forecast shows none: both sources are named
    expect(out(taf, city('Cloudy', 10)).precip).toBe('TAF -SN (city forecast: none)');
    // blowing snow alone is not falling precipitation
    expect(out('TAF CYUL 071140Z 0712/0812 27025G35KT 2SM BLSN SCT040', city('Cloudy', 10)).precip).toBe('none expected · TAF BLSN');
  });
  it('city precipitation keeps its times, with the TAF codes after it', () => {
    const r = out('TAF CYUL 071140Z 0712/0812 27010KT 3SM -SN OVC020', city('Snow', 80));
    expect(r.precip).toMatch(/^snow \d{4}Z?.*· TAF -SN$/);
    expect(out(null, city('Cloudy', 10)).precip).toBe('none expected');
    expect(out(null, city('Cloudy', 10)).confidence).toBe('low'); // a city forecast, but no aerodrome forecast
  });
});
