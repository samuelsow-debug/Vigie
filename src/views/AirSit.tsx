import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import L from 'leaflet';
import { aircraftLink } from './aircraftLink';
import { AIRSIT_TTL, airSitRole, currentAirSit, type AirSitFlow, type AirSitResult, type AirSitTrack } from '../../shared/airsit';
import type { T } from '../../shared/traffic';
import { getAirport } from '../airports';
import { AIRSIT_URL } from '../extLinks';
import { Icon, Seg } from '../ui';
import type { TrafficTags } from './useTrafficTags';
import { createTrafficLayer } from './MapTraffic';
import './airsit.css';

const empty: AirSitTrack[] = [];
const zulu = (ms: number) => new Date(ms).toISOString().slice(11, 19) + 'Z';
type State = AirSitResult | { status: 'loading' };

// The demonstration uses invented tracks around the selected airport only.
function examples(airport: string, now: number): AirSitTrack[] {
  const ap = getAirport(airport);
  if (!ap) return [];
  return [38, 132, 221, 301, 84, 252].map((bearing, i) => {
    const arriving = i % 2 === 0;
    const speed = arriving ? 190 : 240;
    const progress = (now / 3600000 * speed + i * 4) % 13;
    const nm = 8 + (arriving ? 13 - progress : progress);
    const angle = bearing * Math.PI / 180;
    return {
      h: 'sample-' + i, c: 'DEMO' + (701 + i), r: null, t: ['A320','DH8D','B38M'][i%3],
      lat: ap.lat + Math.cos(angle)*nm/60, lon: ap.lon + Math.sin(angle)*nm/(60*Math.cos(ap.lat*Math.PI/180)),
      a: Math.round(nm * (arriving ? 3 : 4.5))*100, trk: (bearing + (arriving ? 180 : 0)) % 360, gs: speed,
      origin: arriving ? null : airport, destination: arriving ? airport : null,
      observed: now, vr: null, age: null, sq: null, em: null, src: 'DEMO',
    };
  });
}

export function useAirSit(on: boolean, demo: boolean, airport: string) {
  const [feed, setFeed] = useState<State>({status:'loading'});
  const [flow, setFlow] = useState<AirSitFlow>('all');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setFeed({status:'loading'});
    if (!on) return;
    let disposed = false, busy = false, off = false;
    const controller = new AbortController();
    let last = 0;
    const load = async () => {
      if (disposed || document.hidden || busy || demo || off) return;
      busy = true;
      try {
        const response = await fetch('/api/tracks?what=airsit', {
          cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8500)]),
        });
        if (!response.ok) throw Error();
        const data: AirSitResult = await response.json();
        if (disposed) return;
        if (data.status === 'off') { off = true; clearInterval(timer); setFeed(data); return; }
        if (data.status === 'expired') { setFeed(data); return; }
        if (data.status !== 'ok' || !Array.isArray(data.snapshot?.aircraft) || data.snapshot.observed < last) throw Error();
        last = data.snapshot.observed;
        setNow(Date.now());
        setFeed(currentAirSit(data.snapshot, Date.now()));
      } catch {
        if (!disposed) setFeed({status:'error'});
      } finally { busy = false; }
    };
    const visible = () => {
      if (document.hidden) return;
      setNow(Date.now());
      void load();
    };
    const timer = demo ? undefined : window.setInterval(load, 10_000);
    document.addEventListener('visibilitychange', visible);
    visible();
    return () => {
      disposed = true;
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [on, demo]);
  // Expire each observation even while a refresh is still pending.
  useEffect(() => {
    if (!on) return;
    if (demo) {
      const timer = window.setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 5000);
      return () => clearInterval(timer);
    }
    if (feed.status !== 'ok') return;
    const times = [feed.snapshot.observed, ...feed.snapshot.aircraft.map(x => x.observed)]
      .map(ms => ms + AIRSIT_TTL).filter(ms => ms > now);
    if (!times.length) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(1, Math.min(...times) - Date.now()));
    return () => clearTimeout(timer);
  }, [on, demo, feed, now]);

  const current = useMemo(() => {
    if (!on) return {status:'off' as const};
    if (demo) return {status:'sample' as const, snapshot:{observed:now, aircraft:examples(airport, now)}};
    return feed.status === 'ok' ? currentAirSit(feed.snapshot, now) : feed;
  }, [on, demo, feed, now, airport]);
  const all = 'snapshot' in current ? current.snapshot.aircraft : empty;
  const shown = useMemo(() => flow === 'all' ? all : all.filter(x => airSitRole(x,airport) === flow), [all,airport,flow]);
  return { status:current.status, airport, shown, flow, setFlow, time:'snapshot' in current ? zulu(current.snapshot.observed) : '' };
}

type Layer = ReturnType<typeof useAirSit>;
export function useAirSitMarkers(map: RefObject<L.Map | null>, ready:boolean, on:boolean, list:AirSitTrack[],
  airport:string, t:T, lang:'en'|'fr', demo:boolean, tags:TrafficTags) {
  const layer = useRef<ReturnType<typeof createTrafficLayer> | null>(null);
  useEffect(() => {
    const m = map.current;
    if (!m || !ready || !on) return;
    const view = createTrafficLayer(m);
    view.group.addTo(m);
    layer.current = view;
    return () => { view.group.remove(); view.clear(); layer.current = null; };
  }, [map, ready, on]);
  useEffect(() => {
    const index = new Map(list.map(x => [x.h, x]));
    layer.current?.update(list, {
      tags, airSit: {centerLng: map.current?.getCenter().lng ?? 0}, alt:'all', ground:true,
      role: x => airSitRole(index.get(x.h)!, airport),
      roleNote: x => {
        const row = index.get(x.h)!, role = airSitRole(row,airport);
        const label = role ? t(role === 'arr' ? 'tf.flow.roleArr' : 'as.departed', {ap: airport}) :
          [row.origin,row.destination].filter(Boolean).join(' → ');
        return [label,zulu(row.observed)].filter(Boolean).join(' · ');
      },
    }, t, lang, demo ? undefined : (x, tooltip) => {
      if (!map.current) return;
      const card = document.createElement('div');
      card.innerHTML = tooltip;
      card.append(document.createElement('br'), aircraftLink(x, map.current.getZoom(), t));
      L.popup({ maxWidth: 280 }).setLatLng([x.lat, x.lon]).setContent(card).openOn(map.current);
    });
  }, [list, airport, ready, on, lang, demo, tags]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function AirSitBadge({layer, count, t, open}:{layer: Layer; count:number; t:T; open:()=>void}) {
  return (
    <div className="as-quick">
    <button className={'btn btn-sm map-tool as-badge as-' + layer.status} data-airsit-state={layer.status}
      onClick={open} aria-label={'NC-AirSit · ' + t(`as.${layer.status}`) + ' · ' + t('map.layers')}>
      <i aria-hidden="true" />NC-AirSit · {t(`as.${layer.status}`)}{layer.time ? ' · ' + count : ''}
    </button>
    {layer.time && (['arr','dep'] as const).map(mode => (
      <button key={mode} className={'btn btn-sm map-tool as-filter as-' + mode}
        aria-pressed={layer.flow === mode} title={t(`tf.flow.${mode}`) + ' · ' + layer.airport}
        aria-label={t(`tf.flow.${mode}`) + ' · ' + layer.airport}
        onClick={() => layer.setFlow(layer.flow === mode ? 'all' : mode)}>
        <span aria-hidden="true">{mode === 'arr' ? '↓' : '↑'}</span>{t(`tf.flow.${mode}`)}
      </button>
    ))}
    </div>
  );
}

export function AirSitPanel({layer, count, t, focus, adsb, enableAdsb, openWebsite}:{
  layer: Layer; count:number; t:T; focus:()=>void; adsb:boolean; enableAdsb:()=>void; openWebsite?:()=>void;
}) {
  const {status, airport, time, flow, setFlow} = layer;
  return (
    <section className="as-panel small" aria-label="NC-AirSit">
      {time ? <>
        <div className="as-row"><button className="linkish" onClick={focus}>{airport} ◎</button>
          <span className="mono">{time}</span></div>
        <Seg small label={'NC-AirSit · ' + airport} value={flow} onChange={setFlow}
          options={(['all','arr','dep'] as const).map(v => ({v,label:t(`tf.flow.${v}`)}))} />
        <div className="as-key"><span>↓ {t('tf.flow.arr')}</span><span>↑ {t('tf.flow.dep')}</span></div>
        <span className="muted">{t('tf.dragLabel')}</span>
        <span className="muted" role="status">{t(status === 'sample' ? 'as.invented' : 'as.age')} · {t('as.count',{n:count})}</span>
      </> : <><span role="status">{t(`as.hint.${status}`)}</span>
        {status !== 'loading' && <>
          {openWebsite && <button className="btn btn-sm" onClick={openWebsite}>{t('site.heading')}</button>}
          <a className="btn btn-sm" href="?preview=airsit" target="_blank" rel="noopener noreferrer">{t('as.try')} <Icon.ext /></a>
          {adsb ? <span className="muted">{t('as.adsb')}</span> :
            <button className="linkish" onClick={enableAdsb}>{t('as.enable')}</button>}
        </>}
      </>}
      <a href={AIRSIT_URL} target="_blank" rel="noopener noreferrer">{t('as.open')} <Icon.ext /></a>
    </section>
  );
}
