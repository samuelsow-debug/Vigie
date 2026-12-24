import { maxCross, runwayWind } from '../../shared/wind';
import { findEnd } from '../airports';
import { windShort } from '../decode';
import { assessWinds, type AirportView } from '../derive';
import { useT } from '../i18n';
import { usePersist } from '../store';
import { roseEnd, weatherWind, type WindAtEnd } from '../weatherWind';
import { useAeroViewReports } from './FieldData';
import { limitPills } from './Wind';
import { WindReading } from './WindReading';

export function useAirportWind(v: AirportView) {
  const reports = useAeroViewReports();
  const { atEnd } = weatherWind(v.ap, reports?.[v.icao] ?? null, Date.now(), v.metar);
  const end = roseEnd(null, v.atisStale ? [] : v.arr, v.atisStale ? [] : v.inUse,
    v.atisStale ? undefined : v.worstXw?.runway, v.ap, atEnd);
  return { atEnd, obs: atEnd(end ?? '') };
}

export function WindImpact({ v, atEnd, compact }: { v: AirportView; atEnd: WindAtEnd; compact?: boolean }) {
  const t = useT();
  if (v.atisStale || !v.inUse.length) return null;
  const winds = v.inUse.map(id => {
    const obs = atEnd(id);
    const wind = obs.source === 'METAR' && v.metarStale ? null : obs.wind;
    return runwayWind(wind, id, findEnd(v.ap, id)?.end.hdgTrue ?? null);
  });
  const assessment = assessWinds(winds, v, v.limits, null);
  const rw = maxCross(winds);
  const cross = rw?.worst?.cross ?? rw?.sustained?.cross;
  const gust = rw?.worst?.crossGust ?? rw?.gust?.cross;
  return <>
    {!compact && rw && cross != null && <span className="solo-wind">
      XW {rw.runway} · {rw.worst ? '≤' : ''}{Math.round(cross)}{gust != null && Math.round(gust) > Math.round(cross) ? 'G' + Math.round(gust) : ''} kt · {atEnd(rw.runway).source}
    </span>}
    {limitPills(assessment, t).map(p => <span key={p.key} title={p.title} className={'lim-pill st-' + p.status}>
      {p.key === 'XW' ? assessment.worstCross?.runway : assessment.worstTail?.runway} {p.text}
    </span>)}
  </>;
}

export function OverviewWind({ v }: { v: AirportView }) {
  const { obs, atEnd } = useAirportWind(v);
  const { magnetic, lang } = usePersist(s => s.prefs);
  if (!obs.wind || obs.wind.missing) return null;
  return <span className="ov-wind">
    <WindReading wind={obs.wind} text={windShort(obs.wind, v.ap, magnetic, lang)} lang={lang} /> · {obs.source}
    <WindImpact v={v} atEnd={atEnd} compact />
  </span>;
}
