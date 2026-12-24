import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { fieldRows, parseFieldReport, type FieldReport, type FieldResponse } from '../../shared/airfield';
import { allEnds, getAirport } from '../airports';
import { useNow } from '../derive';
import { fieldAirports } from '../../shared/aeroStations';
import { activeAirports, demandAirports, useLive, usePersist } from '../store';

type State = {
  source: FieldResponse | 'failed' | null;
  local: Record<string, FieldReport | null>;
  setLocal: (icao:string, report:FieldReport | null) => void;
  now: number;
};
const Context = createContext<State | null>(null);
const isCanadian = (s: string) => /^C[A-Z]{3}$/.test(s);

// One scoped poll for all displayed airports. Session input never enters persisted settings,
// generated briefings or operational models. Old responses cannot cross a lock or demo change.
export function FieldProvider({ children }: { children: ReactNode }) {
  const locked = useLive(s => s.ui.authRequired);
  const demo = usePersist(s => s.prefs.demo);
  const solo = useLive(s => s.ui.airportFocus);
  const regular = usePersist(s => ['ops','demand','wx','overview'].includes(s.prefs.view));
  const active = regular || !!solo;
  const auto = usePersist(s => Boolean(s.prefs.refreshSec));
  const ids = usePersist(s => {
    const p = s.prefs;
    if (solo && !regular) return isCanadian(solo) ? solo : '';
    const focus = p.view === 'demand' ? p.demandSel : p.selected;
    const visible = p.view === 'demand' ? demandAirports(p) : activeAirports(p);
    return [...new Set([...(solo ? [solo] : []), ...(visible.includes(focus) || (p.view === 'demand' && p.demandContext === focus) ? [focus] : []),
      ...fieldAirports.filter(id => visible.includes(id)), ...visible])].filter(isCanadian).slice(0,16).sort().join(',');
  });
  const [source,setSource] = useState<State['source']>(null);
  const [local,setReports] = useState<State['local']>({});
  const now = useNow(10_000);
  useEffect(() => { if (demo || locked) setReports({}); }, [demo, locked]);
  useEffect(() => {
    setSource(null);
    if (!active || locked || demo || !ids) return;
    let disposed = false, busy = false, last = 0, disabled = false;
    const ac = new AbortController();
    const load = async (force = false) => {
      if (busy || disposed || (!force && (document.hidden || disabled))) return;
      busy = true;
      last = Date.now();
      try {
        const res = await fetch('/api/wx?what=airfield&ids=' + ids + (force ? '&fresh=1' : ''), {
          signal:AbortSignal.any([ac.signal, AbortSignal.timeout(28000)]), cache:'no-store',
        });
        if (!res.ok) throw Error();
        const raw: FieldResponse = await res.json();
        if (typeof raw.configured !== 'boolean' || !raw.airports) throw Error();
        disabled = !raw.configured;
        const airports: FieldResponse['airports'] = {};
        if (!disabled) for (const id of ids.split(',')) {
          try { airports[id] = raw.airports[id] ? parseFieldReport(raw.airports[id],id) : null; }
          catch { airports[id] = null; }
        }
        if (!disposed) setSource({ configured:raw.configured, aeroView:raw.aeroView===true, airports });
      } catch { if (!disposed) setSource('failed'); }
      finally { busy = false; }
    };
    const force = () => void load(true);
    const onReturn = () => { if (!document.hidden && (!last || (auto && Date.now()-last > 45_000))) void load(); };
    void load();
    const timer = auto ? window.setInterval(() => void load(), 60_000) : null;
    document.addEventListener('visibilitychange',onReturn);
    window.addEventListener('vigie-refresh-field',force);
    return () => {
      disposed = true;
      ac.abort();
      if (timer != null) clearInterval(timer);
      document.removeEventListener('visibilitychange',onReturn);
      window.removeEventListener('vigie-refresh-field',force);
    };
  }, [active, locked, demo, auto, ids]);
  return <Context.Provider value={demo || locked ? null : { source, now, local,
    setLocal:(icao, report) => setReports(old=>({ ...old, [icao]:report })) }}>{children}</Context.Provider>;
}

// Weather calculations can consume only the verified automatic AeroView response.
export function useAeroViewReports() {
  const source = useContext(Context)?.source;
  return source && source !== 'failed' && source.configured && source.aeroView ? source.airports : null;
}

export function useField(icao:string, arrivals:string[], departures:string[], example:FieldReport | null = null, automaticOnly = false) {
  const state = useContext(Context);
  if (!state || !isCanadian(icao)) return null;
  const {source,now} = state;
  const local = automaticOnly ? null : state.local[icao];
  const aeroView = !!source && source !== 'failed' && source.aeroView === true;
  const supported = !aeroView || fieldAirports.includes(icao);
  const remote = source && source !== 'failed' ? source.airports[icao] : null;
  const report = example || local || remote || null;
  const mode = example ? 'example' : local ? 'local' : remote ? 'feed' : !source ? 'loading'
    : source === 'failed' || (supported && source.configured) ? 'failed' : 'offline';
  const runways = allEnds(getAirport(icao)).map(e=>e.end.id);
  const rows = fieldRows(report, arrivals, departures, runways, Math.max(now,Date.now()));
  return { report, mode, remote, local, aeroView, setLocal:state.setLocal, rows, runways };
}
