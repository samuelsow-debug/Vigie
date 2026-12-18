import { fieldRows, trueWind, type FieldReport, type FieldWind } from '../shared/airfield';
import type { Wind } from '../shared/types';
import { allEnds, findEnd, type Airport } from './airports';

export interface WindObservation {
  wind: Wind | null;
  source: 'AeroView' | 'METAR';
  at: string | null;
  station?: string;
}
export type WindAtEnd = (id: string) => WindObservation;

// fieldRows applies the measurement-time expiry independently for every sensor.
// Keep each station on its assigned ends. Never alter the underlying METAR.
export function weatherWind(ap: Airport | null, report: FieldReport | null, now: number,
  metar: { wind: Wind | null; time: string } | null) {
  const fallback: WindObservation = { wind: metar?.wind ?? null, at: metar?.time ?? null, source: 'METAR' };
  const byEnd = new Map<string, WindObservation>();
  if (ap && report?.icao === ap.icao) {
    const stations = new Map<FieldWind, WindObservation>();
    const ids = allEnds(ap).map(r => r.end.id);
    for (const row of fieldRows(report, [], [], ids, now)) {
      const sensor = row.wind;
      if (!sensor) continue;
      const wind = trueWind(sensor, ap.magVar);
      if (!wind) continue;
      if (!stations.has(sensor)) stations.set(sensor, {
        wind, source: 'AeroView', station: sensor.station, at: sensor.observedAt,
      });
      byEnd.set(row.runway, stations.get(sensor)!);
    }
  }
  const atEnd: WindAtEnd = id => byEnd.get(findEnd(ap,id)?.end.id ?? id) ?? fallback;
  return { atEnd, hasSensors: byEnd.size > 0 };
}

// The rose follows an explicit runway selection. Otherwise favour an arrival
// with a usable sensor, then a covered active end. Ignore stale ATIS assignments.
export function roseEnd(selected: string | null | undefined, arrivals: string[], active: string[],
  worst: string | undefined, ap: Airport | null, atEnd: WindAtEnd) {
  if (selected && findEnd(ap, selected)) return selected;
  const covered = (id: string) => atEnd(id).source === 'AeroView';
  const candidates = active.length ? active : allEnds(ap).map(r => r.end.id);
  return (worst && arrivals.includes(worst) && covered(worst) ? worst : arrivals.find(covered))
    ?? (worst && covered(worst) ? worst : candidates.find(covered)) ?? worst ?? active[0] ?? null;
}
