import { useEffect, useRef, useState } from 'react';
import { refreshMs, usableForecast, type ForecastSnapshot, type Model, type ForecastIssue } from '../shared/modelForecast';

const results = new Map<string, ForecastSnapshot>();
const pending = new Map<string, Promise<ForecastSnapshot>>();
const key = (icao: string, model: Model) => icao + ':' + model;

export function savedModel(icao: string, model: Model, now = Date.now()) {
  const data = results.get(key(icao, model));
  return usableForecast(data, icao, model, now) ? data : undefined;
}

export function loadModel(icao: string, model: Model, force = false) {
  const id = key(icao, model);
  const active = pending.get(id);
  if (active) return active;
  const saved = savedModel(icao, model);
  if (!force && saved && !saved.stale && Date.now() - saved.fetchedAt < refreshMs) return Promise.resolve(saved);
  const request = (async () => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 85_000);
    try {
      const res = await fetch('/api/wx?' + new URLSearchParams({what:'model', icao, model}), {signal:ctl.signal});
      if (res.status === 401 || res.status === 403) throw 'auth';
      if (res.status === 429) throw 'limited';
      if (res.status === 504) throw 'timeout';
      const data: ForecastSnapshot = await res.json();
      if (!res.ok) throw data?.issue || 'unavailable';
      if (!usableForecast(data, icao, model, Date.now())) throw 'incomplete';
      const current = savedModel(icao, model);
      if (current && current.fetchedAt > data.fetchedAt) throw 'unavailable';
      if (results.size >= 128) results.delete(results.keys().next().value!);
      results.set(id, data);
      return data;
    } catch (e) {
      if (ctl.signal.aborted) throw 'timeout';
      throw typeof e === 'string' ? e : 'network';
    } finally { clearTimeout(timer); }
  })().finally(() => pending.delete(id));
  pending.set(id, request);
  return request;
}

// One background request at a time. An opened tab shares the same in-flight work.
export function useModelPreload(airports: string) {
  useEffect(() => {
    if (!airports) return;
    let stopped = false, busy = false;
    async function warm() {
      if (busy || document.hidden || !navigator.onLine) return;
      busy = true;
      try {
        for (const icao of airports.split(',')) {
          if (stopped || document.hidden || !navigator.onLine) break;
          try { await loadModel(icao, 'gfs'); }
          catch (issue) { if (issue === 'auth' || issue === 'limited' || issue === 'network') break; }
        }
      } finally { busy = false; }
    }
    const first = setTimeout(warm, 3000);
    const timer = setInterval(warm, refreshMs);
    document.addEventListener('visibilitychange', warm);
    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', warm);
    };
  }, [airports]);
}

export function useModelData(icao: string, model: Model, demo: boolean, now: number) {
  const [retry, refresh] = useState(0);
  const lastRetry = useRef(0);
  const [state, setState] = useState<{id:string; loading:boolean; issue?:ForecastIssue}>({id:'',loading:true});
  const id = key(icao, model);
  useEffect(() => {
    if (demo) return;
    let stopped = false, attempts = 0, timer: ReturnType<typeof setTimeout>;
    async function update(force: boolean) {
      clearTimeout(timer);
      setState(old => ({id, loading:true, issue: old.id === id ? old.issue : undefined}));
      let issue: ForecastIssue | undefined;
      let delay = refreshMs;
      try {
        const data = await loadModel(icao, model, force);
        if (data.stale) issue = data.issue || 'unavailable';
        else delay = Math.max(10_000, data.fetchedAt + refreshMs - Date.now());
      } catch (e) { issue = e as ForecastIssue; }
      if (stopped) return;
      setState({id, loading:false, issue});
      if (issue) delay = issue === 'auth' ? refreshMs : Math.min(300_000, (issue === 'limited' ? 60_000 : 15_000) * 2 ** attempts++);
      else attempts = 0;
      timer = setTimeout(() => void update(true), delay);
    }
    void update(retry !== lastRetry.current);
    lastRetry.current = retry;
    return () => { stopped = true; clearTimeout(timer); };
  }, [icao, model, demo, retry, id]);
  return { data: demo ? undefined : savedModel(icao, model, now),
    loading: state.id !== id || state.loading, issue: state.id === id ? state.issue : undefined,
    refresh: () => refresh(x => x + 1) };
}
