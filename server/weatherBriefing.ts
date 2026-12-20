import { BRIEFING_HUBS, buildWeatherBriefing, type BriefingLanguage, type BriefingObservation, type WeatherBriefing } from '../shared/weatherBriefing';
import { buildWx } from './handlers';
import { cached, fetchUpstream } from './http';

/** Fetch enough official observation history to retain each local startup even
 * when an afternoon brief is requested. A failed history feed does not suppress
 * the latest independently retrieved official observations and forecast. */
async function startupHistory() {
  return cached('briefing:metar-history:v1', 60_000, async () => {
    const url = `https://aviationweather.gov/api/data/metar?ids=${BRIEFING_HUBS.join(',')}&format=json&hours=24`;
    const result = await fetchUpstream(url, { accept: 'application/json', timeoutMs: 10000 });
    const data: unknown = result.text.trim() ? JSON.parse(result.text) : [];
    if (!Array.isArray(data)) throw Error('Invalid official observation history');
    const records: Record<string, BriefingObservation[]> = {};
    for (const row of data.slice(0, 2000)) {
      if (!row || typeof row !== 'object' || !BRIEFING_HUBS.includes(row.icaoId) || typeof row.rawOb !== 'string' || row.rawOb.length > 5000) continue;
      (records[row.icaoId] ??= []).push({ raw: row.rawOb, time: typeof row.reportTime === 'string' ? row.reportTime : '', source: 'awc' });
    }
    return records;
  }, { force: true, staleMaxMs: 0 });
}

export async function generateWeatherBriefing(language: BriefingLanguage, scheduledFor?: number, now?: number): Promise<WeatherBriefing> {
  const [wx, history] = await Promise.allSettled([buildWx([...BRIEFING_HUBS], true), startupHistory()]);
  // Failure is represented in the brief, never by a fabricated all-VFR result.
  return buildWeatherBriefing({ now: now ?? Date.now(), scheduledFor, language,
    stations: wx.status === 'fulfilled' ? wx.value.stations : {},
    sources: wx.status === 'fulfilled' ? wx.value.sources : [],
    history: history.status === 'fulfilled' ? history.value.value : undefined,
    historyFetchedAt: history.status === 'fulfilled' ? new Date(history.value.fetchedAt).toISOString() : undefined,
    historyFailed: history.status === 'rejected',
  });
}
