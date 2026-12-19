import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useT } from '../i18n';
import { useLive, usePersist } from '../store';
import { AuthGate } from '../components/Modals';
import { distNm } from '../../shared/navdata';
import type { TrafficAc } from '../../shared/traffic';
import { aviationBase } from './MapBase';
import { createTrafficLayer, startTrafficPolling, type TrafficState } from './MapTraffic';
import { watchTrafficLabels } from './trafficLabels';
import { aircraftLink } from './aircraftLink';
import './adsbTrial.css';

const endpoint = '/api/tracks?what=adsbx-trial';
const centre: L.LatLngTuple = [45.47, -73.74];
type Snapshot = { ac: TrafficAc[]; at: number; remaining: number | null; retryAt: number };
const usageKey = 'vigie.adsbx.session';
const within = (x: TrafficAc) => distNm(centre[0], centre[1], x.lat, x.lon) <= 50;

export default function AdsbTrial() {
  const t = useT();
  const lang = usePersist(s => s.prefs.lang);
  const text = (en:string, fr:string) => lang === 'fr' ? fr : en;
  const locked = useLive(s => s.ui.authRequired);
  const [status, setStatus] = useState('checking');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [retry, setRetry] = useState(0);
  const [used, setUsed] = useState(() => Number(sessionStorage.getItem(usageKey) || 0));
  const [cap, setCap] = useState(5);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [remaining, setRemaining] = useState<number | null>(null);
  const [exchange, setExchange] = useState(false);
  const [error, setError] = useState('');
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<ReturnType<typeof createTrafficLayer> | null>(null);
  const ready = status === 'ready' && !locked;
  const [community, setCommunity] = useState<TrafficState>({ state:'idle', ac:[] });
  useEffect(() => {
    if (!ready) return;
    const poll = startTrafficPolling({
      area: () => ({ lat:centre[0], lon:centre[1], r:50, capped:false }),
      visible: () => !document.hidden, everySec:30, demo:false, onState:setCommunity,
    });
    document.addEventListener('visibilitychange', poll.visibility);
    return () => { document.removeEventListener('visibilitychange', poll.visibility); poll.stop(); };
  }, [ready]);
  const active = snapshot && now < snapshot.at + 60000 ? snapshot : undefined;
  const selected = exchange ? active : undefined;
  const source = selected ? 'ADS-B Exchange' : 'adsb.lol';
  const list = selected ? selected.ac : community.ac;
  const at = selected ? selected.at : community.fetchedAt;
  const wait = Math.max(0, Math.ceil((retry - now) / 1000));

  useEffect(() => {
    if (locked) return;
    const controller = new AbortController();
    fetch(endpoint, { signal: controller.signal }).then(async res => {
      if (res.status === 401) { useLive.getState().setUi({ authRequired:true }); return; }
      const data = await res.json();
      setStatus(res.ok && data.ready ? 'ready' : data.error || 'preview');
    }).catch(() => { if (!controller.signal.aborted) setStatus('network'); });
    return () => controller.abort();
  }, [locked]);
  useEffect(() => {
    if (!ready || !host.current) return;
    const m = map.current = L.map(host.current, { minZoom:8, maxZoom:14 }).setView(centre, 8);
    const base = aviationBase(m);
    base.layer.addTo(m);
    base.ready.catch(() => setError('Base map unavailable'));
    L.circle(centre, { radius:50 * 1852, color:'#7dd3fc', weight:1, dashArray:'6 5', fill:false, interactive:false }).addTo(m);
    L.circleMarker(centre, { radius:4, color:'#fff' }).bindTooltip('CYUL').addTo(m);
    const view = layer.current = createTrafficLayer(m);
    view.group.addTo(m);
    const stop = watchTrafficLabels(m);
    const resize = new ResizeObserver(() => m.invalidateSize());
    resize.observe(host.current);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(tick); resize.disconnect(); stop(); view.clear(); m.remove();
      map.current = null; layer.current = null;
    };
  }, [ready]);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const label = selected ? 'ADS-B Exchange' : 'adsb.lol (ODbL)';
    m.attributionControl.addAttribution(label);
    m.closePopup();
    return () => { m.attributionControl.removeAttribution(label); };
  }, [ready, selected]);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    layer.current?.update(list.filter(within), {alt:'all', ground:true, stale:!selected && community.stale}, t, lang, (x, tooltip) => {
      const el = document.createElement('div');
      el.innerHTML = tooltip;
      el.append(document.createElement('br'), aircraftLink(x, m.getZoom(), t));
      L.popup().setLatLng([x.lat,x.lon]).setContent(el).openOn(m);
    });
  }, [ready, list, selected, community.stale, lang]);

  async function test() {
    if (busy || wait || used >= cap || remaining === 0) return;
    setBusy(true); setError('');
    try {
      sessionStorage.setItem(usageKey, String(used + 1));
      setUsed(used + 1);
      setRetry(Date.now()+15000);
      const res = await fetch(endpoint, { method:'POST', headers:{'x-vigie-trial':'CYUL'}, signal:AbortSignal.timeout(27000) });
      if (res.status === 401) { useLive.getState().setUi({authRequired:true}); return; }
      const data = res.ok ? await res.json() : await res.json().catch(() => ({}));
      if (data?.retryAt) setRetry(data.retryAt);
      if (!res.ok) {
        const fallback = data?.error === 'provider' && data.status ? 'RapidAPI · HTTP ' + data.status :
          'Vigie · HTTP ' + res.status;
        setError(messages[data?.error] ?? fallback);
        setExchange(false);
        return;
      }
      setRemaining(data.remaining); setSnapshot(data); setExchange(true); setNow(Date.now());
    } catch (err) {
      setExchange(false);
      setError(err instanceof Error && err.name === 'TimeoutError' ? messages.timeout : text('Request failed','Échec de la requête'));
    }
    finally { setBusy(false); }
  }

  if (locked) return <AuthGate />;
  const testLabel = text('Test ADS-B Exchange','Tester ADS-B Exchange');
  const messages: Record<string,string> = {
    limit: text('Request limit reached','Limite atteinte'),
    timestamp: text('Outdated report','Rapport périmé'),
    timeout: text('Request timed out','Délai de réponse dépassé'),
    request: text('Vigie blocked the request. Open the preview directly in Safari.','Vigie a bloqué la requête. Ouvrez l’aperçu directement dans Safari.'),
    invalidKey: text('RapidAPI rejected the preview API key.','RapidAPI a refusé la clé API de l’aperçu.'),
    subscription: text('RapidAPI found no subscription for the preview key.','RapidAPI ne trouve aucun abonnement pour la clé de l’aperçu.'),
    checking: text('Checking setup…','Vérification…'),
    protection: text('Set VIGIE_PASSCODE for this preview and redeploy.','Configurez VIGIE_PASSCODE pour cet aperçu et redéployez.'),
    key: text('Set VIGIE_ADSBX_RAPIDAPI_KEY for this preview and redeploy.','Configurez VIGIE_ADSBX_RAPIDAPI_KEY pour cet aperçu et redéployez.'),
    network: text('Unable to check settings. Reload to retry.','Vérification impossible. Rechargez la page.'),
  };
  return <main className="adsbx-trial">
    <header><strong>VIGIE · ADS-B Exchange</strong><span>Montréal (CYUL) · 50 NM · {text('Personal test','Essai personnel')}</span><a href="/?view=dashboard">{text('Vigie dashboard','Tableau de bord Vigie')}</a></header>
    {!ready ? <>
      <section>
        <button className="btn mail-pri" disabled>{testLabel}</button>
        {status !== 'checking' && <button className="btn" onClick={() => location.reload()}>{text('Check again','Vérifier à nouveau')}</button>}
      </section>
      <p role="status">{messages[status] ?? text('Available only in the adsbx-trial preview.','Disponible uniquement dans l’aperçu adsbx-trial.')}</p>
    </> : <>
      <section>
        <button className="btn" aria-pressed={!selected} onClick={() => setExchange(false)}>adsb.lol</button>
        {active && <button className="btn" aria-pressed={!!selected} onClick={() => setExchange(true)}>ADS-B Exchange</button>}
        <button className="btn mail-pri" disabled={busy || !!wait || used >= cap || remaining === 0} onClick={test}>
          {busy ? '…' : testLabel} · {wait ? wait+' s' : text('1 request','1 requête')}
        </button>
        <label>{text('This tab','Cet onglet')} · {used} / <select value={cap} onChange={e => setCap(Number(e.target.value))}>
          {[1,5,10,20].map(n => <option key={n}>{n}</option>)}</select></label>
        {remaining != null && <span>RapidAPI · {remaining} {text('left','restantes')}</span>}
      </section>
      <p>{text('Manual snapshot only. After 60 seconds the map returns to adsb.lol.','Instantané manuel. Retour à adsb.lol après 60 secondes.')}</p>
      <p role="status"><b>{source}</b> · {list.filter(within).length} {text('aircraft','aéronefs')} · {at ? new Date(at).toISOString().slice(11,19)+'Z' : '—'}
        {!selected && (community.stale || community.state === 'error' || community.state === 'quota') && ' · '+text('Delayed or unavailable','Retardé ou indisponible')}
        {error && <span className="src-warn"> · {error}</span>}
      </p>
      <div className="mapwrap"><div className="mapbox map-aviation" ref={host}/></div>
    </>}
  </main>;
}
