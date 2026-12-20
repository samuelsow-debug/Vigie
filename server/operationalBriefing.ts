import { buildOperationalBriefing, operationalReference, type OperationalStation } from '../shared/operationalBriefing';
import { emptyReviewedOperationalInputs, type ReviewedOperationalInputs } from '../shared/briefingInputs';
import { BRIEFING_HUBS, type BriefingLanguage, type WeatherBriefing } from '../shared/weatherBriefing';
import { parseNotam } from '../shared/notam';
import { parseUtcLoose } from '../shared/time';
import { readAeroAtis } from './aeroAtis';
import { collectAtis } from './handlers';
import { env } from './http';
import { aadcAirport, cfpsNotam } from './sources';
import { generateWeatherBriefing } from './weatherBriefing';

/** Read the same approved operational feeds as Vigie's live views. Scheduled
 * generation is deterministic: only a user-initiated screenshot read calls AI. */
export async function generateOperationalBriefing(
  language: BriefingLanguage, scheduledFor = Date.now(),
  planningDay: 'today' | 'tomorrow' = 'today',
  inputs: ReviewedOperationalInputs = emptyReviewedOperationalInputs(),
): Promise<WeatherBriefing> {
  const reference = operationalReference(scheduledFor, planningDay);
  const hostname = env('VERCEL_PROJECT_PRODUCTION_URL');
  const origin = new URL(hostname && ['vigieaero.ca', 'www.vigieaero.ca'].includes(hostname)
    ? `https://${hostname}/api/atis?fresh=1` : 'http://localhost/api/atis?fresh=1');
  const [weather, atis, stations] = await Promise.all([
    generateWeatherBriefing(language, reference),
    collectAtis([...BRIEFING_HUBS], origin, readAeroAtis).catch(() => null),
    Promise.all(BRIEFING_HUBS.map(async icao => {
      const entry: OperationalStation = { notams: [], notamAvailable: false, notamStale: false, notamFetchedAt: null };
      await Promise.all([
        cfpsNotam(icao, true).then(r => {
          entry.notamAvailable = true;
          entry.notamStale = r.stale;
          entry.notamFetchedAt = new Date(r.fetchedAt).toISOString();
          entry.notamParseErrors = 0;
          for (const item of r.value.items) {
            let raw = item.text;
            try { const json = JSON.parse(raw); if (typeof json?.raw === 'string') raw = json.raw; } catch { /* raw NOTAM */ }
            const n = parseNotam(raw, { queriedFor: icao, source: 'cfps', issued: parseUtcLoose(item.startValidity)?.toISOString() ?? null });
            if (n) entry.notams.push(n); else entry.notamParseErrors++;
          }
        }).catch(() => { entry.notamAvailable = false; }),
        aadcAirport(icao, true).then(r => {
          // Persist only the rates and aggregate demand needed for this brief,
          // never aircraft identities or the full flight list.
          entry.demand = { fetchedAt: new Date(r.fetchedAt).toISOString(), stale: r.stale,
            data: { icao, updated: r.value.updated, control: r.value.control,
              rates: r.value.rates, buckets: r.value.buckets.map(b => ({ start: b.start, total: b.total })) } };
        }).catch(() => { /* absent demand remains unknown */ }),
      ]);
      return [icao, entry] as const;
    })),
  ]);
  const evidence = Object.fromEntries(stations);
  for (const icao of BRIEFING_HUBS) evidence[icao].bulletins = atis?.stations[icao]?.bulletins ?? [];
  return buildOperationalBriefing({ now: Date.now(), reference, planningDay, weather, stations: evidence, inputs });
}
