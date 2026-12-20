// Invented weather, testing operational meaning and clock boundaries rather
// than exact formatting of the generated paragraphs.
import { afterEach, describe, expect, it } from 'vitest';
import { parseMetar } from '../shared/metar';
import { parseTaf } from '../shared/taf';
import { __setRuntimePdstForTest } from '../shared/tz';
import {
  BRIEFING_HUBS, briefingWindow, buildWeatherBriefing, conciseAirportWeather, conditionsText,
  type BriefingHub, type BriefingObservation, type BriefingStationWx,
  type WeatherBriefingInput,
} from '../shared/weatherBriefing';

const NOW = Date.parse('2026-12-23T12:45:00Z');
const REF = new Date(NOW);
const T = (time: string) => Date.parse(`2026-12-23T${time}:00Z`);
const calmTaf = (id: string) => `TAF ${id} 230840Z 2309/2412 VRB03KT P6SM SCT050`;
const metar = (id: string, at: string, wx = '15SM FEW050') => `METAR ${id} 23${at}Z 04005KT ${wx} M02/M04 A3000`;
const station = (id: BriefingHub, raw = metar(id, '1200'), taf = calmTaf(id)): BriefingStationWx => ({
  metar: parseMetar(raw, REF), metarSource: 'awc',
  taf: parseTaf(taf, REF), tafSource: 'awc', recent: [], errors: [],
});
const obs = (raw: string, source = 'awc'): BriefingObservation => ({ raw, time: parseMetar(raw, REF)!.time, source });
function input(id: BriefingHub, data: BriefingStationWx, extra: Partial<WeatherBriefingInput> = {}): WeatherBriefingInput {
  return { now: NOW, language: 'en', stations: { [id]: data }, ...extra };
}
function airport(data: WeatherBriefingInput, id: BriefingHub = 'CYUL') {
  return buildWeatherBriefing(data).airports.find(a => a.icao === id)!;
}
afterEach(() => __setRuntimePdstForTest(null));

describe('local NOC startup windows', () => {
  it('uses 05–06 at each airport, including the 2026 western time changes on old devices', () => {
    __setRuntimePdstForTest(false);
    const expected: Record<BriefingHub, [string, string]> = {
      CYUL: ['10:00', '11:00'], CYYZ: ['10:00', '11:00'],
      CYYC: ['11:00', '12:00'], CYVR: ['12:00', '13:00'],
    };
    for (const id of BRIEFING_HUBS) {
      const w = briefingWindow(id, NOW);
      expect(w.date).toBe('2026-12-23');
      expect(w.from).toBe(T(expected[id][0]));
      expect(w.to).toBe(T(expected[id][1]));
      expect(w.end - w.to).toBe(12 * 3600_000);
    }
  });

  it('uses the NOC operating date for all hubs even before western midnight', () => {
    __setRuntimePdstForTest(false);
    const shortlyAfterEasternMidnight = Date.parse('2026-12-23T05:10:00Z');
    expect(briefingWindow('CYVR', shortlyAfterEasternMidnight).date).toBe('2026-12-23');
    expect(briefingWindow('CYVR', shortlyAfterEasternMidnight).from).toBe(T('12:00'));
  });

  it('keeps the intended operating date when a scheduled job executes late', () => {
    const b = buildWeatherBriefing({ now: Date.parse('2026-12-24T05:05:00Z'), scheduledFor: NOW, language: 'en', stations: {} });
    expect(b.forecastDate).toBe('2026-12-23');
    expect(b.airports.every(a => a.localDate === '2026-12-23')).toBe(true);
  });

  it('adjusts eastern startup after spring DST while keeping the local baseline', () => {
    const w = briefingWindow('CYUL', Date.parse('2027-07-15T11:45:00Z'));
    expect(new Date(w.from).toISOString()).toBe('2027-07-15T09:00:00.000Z');
    expect(new Date(w.to).toISOString()).toBe('2027-07-15T10:00:00.000Z');
  });
});

describe('observed versus forecast startup', () => {
  it('describes completed eastern startup from its actual reports', () => {
    const history = { CYUL: [obs(metar('CYUL', '1000', '15SM -SN OVC030')), obs(metar('CYUL', '1100', '15SM -SN BKN032'))] };
    const a = airport(input('CYUL', station('CYUL'), { history }));
    expect(a.startup.kind).toBe('observed');
    expect(a.startup.text).toContain('05:00 observed');
    expect(a.startup.text).toContain('06:00 observed');
    expect(a.startup.text).toContain('MVFR');
    expect(a.startup.text).toContain('VFR');
    expect(a.sources.filter(s => s.kind === 'METAR').map(s => s.time)).toEqual(expect.arrayContaining([
      '2026-12-23T10:00:00.000Z', '2026-12-23T11:00:00.000Z', '2026-12-23T12:00:00.000Z',
    ]));
  });

  it('keeps a material SPECI between the hourly endpoints in the startup briefing', () => {
    const history = { CYUL: [
      obs(metar('CYUL', '1000')),
      obs('SPECI CYUL 231030Z 04005KT 1/2SM FZFG VV002 M02/M02 A3000'),
      obs(metar('CYUL', '1100')),
    ] };
    const a = airport(input('CYUL', station('CYUL'), { history }));
    expect(a.startup.text).toContain('05:30');
    expect(a.startup.text).toContain('LIFR');
    expect(a.sources.some(s => s.raw.includes('SPECI CYUL 231030Z'))).toBe(true);
  });

  it('marks Vancouver startup as mixed at a 07:45 Eastern briefing', () => {
    __setRuntimePdstForTest(false);
    const a = airport(input('CYVR', station('CYVR')), 'CYVR');
    expect(a.startup.kind).toBe('mixed');
    expect(a.startup.text).toContain('05:00 observed');
    expect(a.startup.text).toContain('Forecast');
    expect(a.startup.text).toContain('05:45');
    expect(a.warnings.join(' ')).toMatch(/not yet due/);
  });

  it('does not use a pre-startup METAR as an observed future startup', () => {
    __setRuntimePdstForTest(false);
    const a = airport(input('CYVR', station('CYVR', metar('CYVR', '1000')), { now: T('10:10') }), 'CYVR');
    expect(a.startup.kind).toBe('forecast');
    expect(a.startup.text).not.toContain('observed');
    expect(a.current).toContain('1000Z');
  });

  it('does not reconstruct a past startup from a later TAF when history is missing', () => {
    const a = airport(input('CYUL', station('CYUL', metar('CYUL', '1200'), 'TAF CYUL 231140Z 2312/2418 08010KT P6SM BKN030')));
    expect(a.startup.kind).toBe('missing');
    expect(a.startup.text).toMatch(/unavailable/);
    expect(a.startup.text).not.toContain('Forecast');
    expect(a.warnings.join(' ')).toMatch(/Startup observation coverage is incomplete/);
  });
});

describe('daytime scope and forecast uncertainty', () => {
  it('excludes deterioration that clears before local startup', () => {
    const taf = 'TAF CYUL 230540Z 2306/2412 06020G30KT 1/2SM FZFG VV002 FM230900 VRB03KT P6SM SCT050';
    const history = { CYUL: [obs(metar('CYUL', '1000')), obs(metar('CYUL', '1100'))] };
    const a = airport(input('CYUL', station('CYUL', metar('CYUL', '1200'), taf), { history }));
    expect(a.phenomenon).toBe('quiet');
    expect(a.startup.text + a.daytime.join(' ')).not.toMatch(/FZFG|LIFR|G30/);
  });

  it('does not promote Calgary overnight snow into the daytime outlook', () => {
    __setRuntimePdstForTest(false);
    const taf = 'TAF CYYC 230840Z 2309/2412 27010KT P6SM SCT050 FM240300 13008KT 1SM -SN VV006';
    const a = airport(input('CYYC', station('CYYC', metar('CYYC', '1200'), taf)), 'CYYC');
    expect(a.phenomenon).toBe('quiet');
    expect(a.daytime.join(' ')).not.toContain('-SN');
    expect(a.impact).toBeNull();
  });

  it('retains TEMPO, PROB probability and a BECMG transition window separately from prevailing conditions', () => {
    const taf = 'TAF CYUL 231140Z 2312/2418 08010KT P6SM BKN050 TEMPO 2313/2316 2SM -SN BKN008 PROB30 2317/2319 1/2SM FZFG VV002 BECMG 2319/2321 27020G30KT';
    const a = airport(input('CYUL', station('CYUL', metar('CYUL', '1200'), taf)));
    expect(a.daytime.some(s => s.includes('TEMPO') && s.includes('intermittent') && s.includes('IFR'))).toBe(true);
    expect(a.daytime.some(s => s.includes('PROB30') && s.includes('30%') && s.includes('LIFR'))).toBe(true);
    expect(a.daytime.some(s => s.includes('BECMG') && s.includes('1900Z–2100Z') && s.includes('G30'))).toBe(true);
    expect(a.daytime.filter(s => s.includes('Prevailing')).join(' ')).not.toContain('FZFG');
  });

  it('does not carry an old wind through an overlay spanning a later prevailing wind change', () => {
    const taf = 'TAF CYUL 231140Z 2312/2418 06005KT P6SM BKN050 TEMPO 2313/2318 2SM BR BKN008 FM231500 27020G30KT P6SM BKN050';
    const a = airport(input('CYUL', station('CYUL', metar('CYUL', '1200'), taf)));
    const overlayEnd = a.daytime.filter(s => s.includes('TEMPO') && s.includes('1800Z'));
    expect(overlayEnd.length).toBeGreaterThan(0);
    expect(overlayEnd.join(' ')).not.toContain('060°T/5kt');
  });

  it('flags a TAF ending before the end of the requested daytime window', () => {
    const a = airport(input('CYUL', station('CYUL', metar('CYUL', '1200'), 'TAF CYUL 230840Z 2309/2320 VRB03KT P6SM SCT050')));
    expect(a.warnings.join(' ')).toMatch(/coverage ends.*before 18:00/);
    expect(a.daytime.join(' ')).not.toContain('2300Z');
  });
});

describe('missing, stale and conflicting official data', () => {
  it('keeps all four airports visible when every feed fails without inventing VFR', () => {
    const b = buildWeatherBriefing({ now: NOW, language: 'en', stations: {}, historyFailed: true });
    expect(b.airports.map(a => a.icao)).toEqual([...BRIEFING_HUBS]);
    expect(b.airports.every(a => a.phenomenon === 'missing')).toBe(true);
    expect(b.text).not.toMatch(/\bVFR\b/);
    expect(b.warnings.some(w => w.includes('history retrieval failed'))).toBe(true);
  });

  it('rejects a future observation and retains the newest verified report', () => {
    const s = station('CYUL', metar('CYUL', '1300', '1/2SM FZFG VV002'));
    s.recent = [obs(metar('CYUL', '1200'))];
    const a = airport(input('CYUL', s));
    expect(a.current).toContain('1200Z');
    expect(a.current).not.toContain('FZFG');
    expect(a.sources.filter(s => s.kind === 'METAR').every(s => s.time !== '2026-12-23T13:00:00.000Z')).toBe(true);
  });

  it('rejects a report belonging to a different airport', () => {
    const s = station('CYUL', metar('CYYZ', '1200', '1/2SM FZFG VV002'));
    const a = airport(input('CYUL', s));
    expect(a.current).toMatch(/unavailable/);
    expect(a.sources.some(s => s.kind === 'METAR')).toBe(false);
  });

  it.each([
    ['expired', 'TAF CYUL 230540Z 2306/2312 VRB03KT P6SM SCT050'],
    ['future-issued', 'TAF CYUL 231300Z 2312/2418 VRB03KT P6SM SCT050'],
    ['wrong station', 'TAF CYYZ 231140Z 2312/2418 VRB03KT P6SM SCT050'],
  ])('does not use a %s TAF', (_label, taf) => {
    const a = airport(input('CYUL', station('CYUL', metar('CYUL', '1200'), taf)));
    expect(a.phenomenon).toBe('missing');
    expect(a.daytime.join(' ')).toMatch(/unavailable/);
    expect(a.sources.some(s => s.kind === 'TAF')).toBe(false);
  });

  it('preserves observation age and marks old data instead of giving it the retrieval time', () => {
    const fetchedAt = '2026-12-23T12:44:00.000Z';
    const a = airport(input('CYUL', station('CYUL', metar('CYUL', '0900')), {
      sources: [{ source: 'awc-metar', ok: true, fetchedAt }],
    }));
    expect(a.current).toContain('0900Z STALE');
    expect(a.sources.find(s => s.kind === 'METAR')).toMatchObject({ time: '2026-12-23T09:00:00.000Z', fetchedAt, stale: true });
  });

  it('flags an upstream refresh failure even when the cached observation is under 90 minutes old', () => {
    const a = airport(input('CYUL', station('CYUL'), {
      sources: [{ source: 'awc-metar', ok: false, fetchedAt: '2026-12-23T12:05:00.000Z', error: 'upstream failed; showing last good copy' }],
    }));
    expect(a.sources.find(s => s.kind === 'METAR')?.stale).toBe(true);
    expect(a.warnings.join(' ')).toMatch(/refresh|retriev|stale|last good/i);
  });

  it('uses the selected corrected latest report instead of an older same-time history copy', () => {
    const raw = 'METAR CYUL 231200Z COR 04005KT 1/2SM FZFG VV002 M02/M02 A3000';
    const s = station('CYUL', raw);
    s.metarSource = 'cfps';
    const a = airport(input('CYUL', s, { history: { CYUL: [obs(metar('CYUL', '1200'))] } }));
    expect(a.current).toContain('LIFR');
    expect(a.sources.find(s => s.kind === 'METAR')?.provider).toBe('NAV CANADA CFPS');
  });

  it('does not call an unknown ceiling absent or favourable', () => {
    const parsed = parseMetar(metar('CYUL', '1200', '15SM OVC///'), REF)!;
    expect(conditionsText(parsed, 'en')).not.toMatch(/no ceiling reported/i);
    const a = airport(input('CYUL', station('CYUL', metar('CYUL', '1200'), 'TAF CYUL 230840Z 2309/2412 VRB03KT P6SM OVC///')));
    expect(a.phenomenon).not.toBe('quiet');
    expect(a.warnings.join(' ')).toMatch(/incomplete|unknown|missing/i);
  });
});

describe('call-ready output', () => {
  it('groups airports with shared phenomena and does not invent runway or traffic measures', () => {
    const stations = Object.fromEntries(BRIEFING_HUBS.map(id => [id, station(id, metar(id, '1200'),
      `TAF ${id} 230840Z 2309/2412 27018G28KT P6SM SCT050`)]));
    const b = buildWeatherBriefing({ now: NOW, language: 'en', stations });
    expect(b.airports.every(a => a.phenomenon === 'wind')).toBe(true);
    expect(b.text.match(/Stronger winds \/ gusts/g)).toHaveLength(1);
    expect(b.text).not.toMatch(/\bRWY\b|\bAAR\b|\bGDP\b/);
    expect(b.sources.every(s => /^https:\/\/(aviationweather\.gov|plan\.navcanada\.ca)\//.test(s.url))).toBe(true);
  });

  it('renders French explanations and preserves original source timestamps', () => {
    const b = buildWeatherBriefing(input('CYUL', station('CYUL'), { language: 'fr' }));
    expect(b.title).toBe('Briefing météo NOC');
    expect(b.text).toContain('Démarrage');
    expect(b.text).toContain('Données / incertitudes');
    expect(b.text).not.toMatch(/Startup|Prevailing|Favourable daytime|Latest METAR unavailable/);
    expect(b.generatedAt).toBe('2026-12-23T12:45:00.000Z');
    expect(b.sources.find(s => s.kind === 'TAF')?.time).toBe('2026-12-23T08:40:00.000Z');
  });
});

describe('concise NOM weather line', () => {
  it('keeps startup SPECI deterioration and recovery while omitting raw weather detail', () => {
    const history = { CYUL: [obs(metar('CYUL', '1000')),
      obs('SPECI CYUL 231030Z 04005KT 1/2SM FZFG VV002 M02/M02 A3000'), obs(metar('CYUL', '1100'))] };
    const a = airport(input('CYUL', station('CYUL'), { history }));
    const text = conciseAirportWeather(a, NOW, 'en');
    expect(text).toContain('Reports showed visual flying conditions at 05:00, then very low ceilings or visibility with freezing fog at 05:30, then visual flying conditions at 06:00');
    expect(text).toContain('Daytime forecast — Expect visual flying conditions');
    expect(text).not.toMatch(/A3000|15SM|CIG|040°T/);
    expect(text.split(/\s+/).length).toBeLessThan(65);
  });

  it('preserves conditional hazards and change timing instead of making them prevailing', () => {
    const taf = 'TAF CYUL 231140Z 2312/2418 08010KT P6SM BKN050 TEMPO 2313/2316 2SM -SN BKN008 PROB30 2317/2319 1/2SM FZFG VV002 BECMG 2319/2321 27020G30KT';
    const a = airport(input('CYUL', station('CYUL', metar('CYUL', '1200'), taf)));
    const text = conciseAirportWeather(a, NOW, 'en');
    expect(text).toContain('No weather information for 05:00–06:00');
    expect(text).toContain('Expect visual flying conditions. Expect temporary changes to instrument conditions with light snow between 08:00 and 11:00');
    expect(text).toContain('30% chance of very low ceilings or visibility with freezing fog between 12:00 and 14:00');
    expect(text).toContain('Expect a change to visual flying conditions, winds from 270° true at 20 knots, gusting to 30 knots between 14:00 and 16:00');
  });

  it('keeps Vancouver mixed startup and ignores deterioration beyond daytime', () => {
    __setRuntimePdstForTest(false);
    const taf = 'TAF CYVR 231140Z 2312/2418 08010KT P6SM BKN050 FM240300 13008KT 1SM -SN VV006';
    const a = airport(input('CYVR', station('CYVR', metar('CYVR', '1200'), taf)), 'CYVR');
    const text = conciseAirportWeather(a, NOW, 'en');
    expect(text).toContain('Reports showed visual flying conditions at 05:00. 05:00–06:00 forecast — Expect visual flying conditions');
    expect(text).not.toMatch(/light snow|instrument conditions/);
  });

  it('exposes partial category, stale forecast and early coverage end without inventing VFR', () => {
    const a = airport(input('CYUL', station('CYUL', metar('CYUL', '1200'), 'TAF CYUL 230540Z 2306/2320 VRB03KT P6SM OVC///')));
    const text = conciseAirportWeather(a, NOW, 'en');
    expect(text).toContain('unknown flying conditions');
    expect(text).not.toContain('Daytime forecast — Expect visual flying conditions');
    expect(text).toContain('The forecast ends at 15:00');
    expect(text).toContain('The forecast is out of date');
  });

  it('does not repeat cosmetic cloud changes or conditions that resolved before the briefing', () => {
    const taf = 'TAF CYUL 230840Z 2309/2412 27010KT 1SM -SN BKN008 FM231100 27010KT P6SM SCT040 FM231400 27010KT P6SM SCT050 FM231800 27010KT P6SM SCT060';
    const a = airport(input('CYUL', station('CYUL', metar('CYUL', '1200'), taf)));
    const text = conciseAirportWeather(a, NOW, 'en');
    expect(text).toContain('Daytime forecast — Expect visual flying conditions.');
    expect(text).not.toMatch(/light snow|instrument conditions|SCT|from/);
  });

  it('reports absent data in French without falling back to favourable weather', () => {
    const a = airport({ now: NOW, language: 'fr', stations: {} });
    const text = conciseAirportWeather(a, NOW, 'fr');
    expect(text).toContain('05–06 situation indisponible');
    expect(text).toContain('Prévisions de jour indisponibles');
    expect(text).not.toMatch(/VFR|Daytime|baseline|Current/);
  });

  it('keeps a fresh deteriorated observation visible when the TAF expects better conditions', () => {
    const a = airport(input('CYUL', station('CYUL', metar('CYUL', '1200', '1SM -SN OVC008'))));
    const text = conciseAirportWeather(a, NOW, 'en');
    expect(text).toContain('At 07:00, the airport reported instrument conditions with light snow');
    expect(text).toContain('Daytime forecast — Expect visual flying conditions');
  });
});
