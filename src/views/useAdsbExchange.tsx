import { useEffect, useRef, useState, type RefObject } from 'react';
import type L from 'leaflet';
import { useLive } from '../store';
import type { TrafficState } from './MapTraffic';

const budgetKey = 'vigie.adsbx.requests';
const cap = 5;

export function useAdsbExchange(map: RefObject<L.Map | null>, enabled: boolean, lang: string) {
  const [snapshot, setSnapshot] = useState<TrafficState | null>(null);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  const center = useRef<L.LatLng | null>(null);
  const tr = (en: string, fr: string) => lang === 'fr' ? fr : en;
  const active = enabled && snapshot;
  const wait = Math.ceil((retry - now) / 1000);

  useEffect(() => {
    if (!enabled) return;
    const m = map.current;
    function checkArea() {
      if (m && center.current && m.getCenter().distanceTo(center.current) > 50 * 1852) {
        pending.current?.abort();
        setSnapshot(null);
      }
    }
    m?.on('moveend', checkArea);
    return () => {
      m?.off('moveend', checkArea);
      pending.current?.abort();
      setSnapshot(null);
      setError('');
    };
  }, [enabled, map]);

  useEffect(() => {
    if (!enabled) return;
    if (!snapshot && retry <= Date.now()) { setNow(Date.now()); return; }
    function tick() {
      const time = Date.now();
      setNow(time);
      if (snapshot?.fetchedAt && time >= snapshot.fetchedAt + 60000) setSnapshot(null);
    }
    tick();
    const timer = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [enabled, snapshot, retry, wait > 0]);

  async function request() {
    if (!enabled || !map.current || pending.current || retry > Date.now()) return;
    const point = map.current.getCenter().wrap();
    let count: number;
    try {
      count = Number(sessionStorage.getItem(budgetKey) || 0);
      if (!Number.isSafeInteger(count) || count < 0) throw new Error();
    } catch {
      setError(tr('Cannot track usage in this tab. No request sent.', 'Suivi des requêtes indisponible dans cet onglet. Aucune requête envoyée.'));
      return;
    }
    if (count >= cap) {
      setError(tr('5 requests used in this tab.', '5 requêtes utilisées dans cet onglet.'));
      return;
    }
    if (!window.confirm(tr(
      `ADS-B Exchange · 50 NM around the map center\nUse 1 API request (${count + 1}/${cap} in this tab)?\nPersonal use only. Back to adsb.lol after 60 seconds.`,
      `ADS-B Exchange · 50 NM autour du centre de la carte\nUtiliser 1 requête API (${count + 1}/${cap} dans cet onglet) ?\nUsage personnel. Retour à adsb.lol après 60 secondes.`
    ))) return;
    const controller = new AbortController();
    pending.current = controller;
    center.current = point;
    setBusy(true);
    setError('');
    setNow(Date.now());
    setRetry(Date.now() + 60000);
    const timer = window.setTimeout(() => controller.abort('timeout'), 27000);
    try {
      sessionStorage.setItem(budgetKey, String(count + 1));
      const res = await fetch(`/api/tracks?what=adsbx&lat=${point.lat.toFixed(3)}&lon=${point.lng.toFixed(3)}`, {
        method: 'POST', headers: { 'x-vigie-snapshot': 'adsbx' }, signal: controller.signal,
      });
      if (res.status === 401) { useLive.getState().setUi({authRequired:true}); return; }
      const data = await res.json();
      if (controller.signal.aborted) return;
      if (Number.isFinite(data.retryAt)) setRetry(prev => Math.max(prev, data.retryAt));
      if (!res.ok) {
        const messages: Record<string, string> = {
          protection: 'VIGIE_PASSCODE',
          key: 'VIGIE_ADSBX_RAPIDAPI_KEY',
          subscription: tr('Check the RapidAPI subscription for this key.', 'Vérifiez l’abonnement RapidAPI associé à cette clé.'),
          invalidKey: tr('RapidAPI rejected the key.', 'Clé refusée par RapidAPI.'),
          limit: tr('Request limit reached.', 'Limite de requêtes atteinte.'),
          timestamp: tr('Snapshot expired.', 'Instantané périmé.'),
          timeout: tr('Request timed out.', 'Délai de réponse dépassé.'),
        };
        const reason = messages[data.error] ?? 'HTTP ' + (data.status ?? res.status);
        setError(data.error === 'key' || data.error === 'protection'
          ? tr('Missing production setting ', 'Configuration manquante en production ') + reason : reason);
        return;
      }
      if (!Array.isArray(data.ac) || !Number.isFinite(data.at) || data.at > Date.now() + 10000 || data.at + 60000 <= Date.now()) throw Error();
      setNow(Date.now());
      setSnapshot({state:'ok', ac:data.ac, fetchedAt:Math.min(Date.now(), data.at), quotaLeft:data.remaining});
    } catch {
      if (!controller.signal.aborted || controller.signal.reason === 'timeout')
        setError(tr('Snapshot unavailable.', 'Instantané indisponible.'));
    } finally {
      clearTimeout(timer);
      pending.current = null;
      setBusy(false);
    }
  }

  const time = snapshot?.fetchedAt ? new Date(snapshot.fetchedAt).toISOString().slice(11,19) + 'Z' : '';
  const controls = enabled && <>
    {active ? <button className="btn btn-sm map-tool on" data-adsbx-return onClick={() => setSnapshot(null)}>
      ADS-B Exchange · {time} · 50 NM · {tr('Back to', 'Retour à')} adsb.lol
    </button> : <button className="btn btn-sm map-tool" data-adsbx-snapshot onClick={request} disabled={busy || wait > 0}>
      ADS-B Exchange · {busy ? '…' : wait > 0 ? wait + ' s' : tr('Snapshot', 'Instantané')}
    </button>}
    {error && <button className="btn btn-sm map-tool src-warn" onClick={() => setError('')}>{error} ×</button>}
  </>;
  return { snapshot: active || null, controls };
}
