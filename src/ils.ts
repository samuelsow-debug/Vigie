// ILS equipment per runway end (1.44): the Canada Air Pilot approach titles read by the NOC (sealed procedure data,
// served behind the passcode) where we have them, otherwise what the user entered. Never guessed.
import { useEffect, useState } from 'react';
import { capIlsOf, capValidTo, type CapIls, type IlsLevel } from '../shared/ils';
import { useLive, usePersist } from './store';

export type CapIlsFeed = {
  state: 'loading' | 'ok' | 'none' | 'error'; airports: Record<string, CapIls>; error?: string;
  /** end of the chart cycle of every airport with chart data (SIDs, STARs, approaches), for the cycle alerts (1.45) */
  cycles?: Record<string, number | null>;
};

let feed: Promise<CapIlsFeed> | null = null;
export function loadCapIls(): Promise<CapIlsFeed> {
  if (feed) return feed;
  const request = fetch('/api/tiers?what=procedures')
    .then(async r => {
      if (!r.ok) return { state: 'error', airports: {}, error: `HTTP ${r.status}` } as CapIlsFeed;
      const j = await r.json();
      return j.configured ? { state: 'ok', airports: capIlsOf(j.airports ?? {}), cycles: Object.fromEntries(Object.entries((j.airports ?? {}) as Record<string, { source?: string }>).map(([k, a]) => [k, capValidTo(a.source ?? '')])) } as CapIlsFeed : { state: j.error ? 'error' : 'none', airports: {}, error: j.error } as CapIlsFeed;
    })
    .catch(e => ({ state: 'error', airports: {}, error: e instanceof Error ? e.message : String(e) }) as CapIlsFeed)
    .then(result => {
      // Share successful chart reads. A 401 or a temporary outage is retryable.
      if (result.state === 'error' && feed === request) feed = null;
      return result;
    });
  feed = request;
  return request;
}

export function useCapIls(): CapIlsFeed {
  const [f, setF] = useState<CapIlsFeed>({ state: 'loading', airports: {} });
  const locked = useLive(s => s.ui.authRequired);
  useEffect(() => {
    if (locked) { feed = null; setF({ state: 'loading', airports: {} }); return; }
    let on = true;
    loadCapIls().then(x => on && setF(x));
    return () => { on = false; };
  }, [locked]);
  return f;
}

export interface IlsEquipRow { rwy: string; level: IlsLevel; src: 'cap' | 'manual'; procs?: string[] }
/** Equipment of one airport: the charts when we have them for it, otherwise the user's entries. */
export function useIlsEquip(icao: string): { rows: IlsEquipRow[]; src: 'cap' | 'manual' | null; cap: CapIls | null; state: CapIlsFeed['state'] } {
  const f = useCapIls();
  const manual = usePersist(s => s.prefs.ilsEquip?.[icao]);
  const cap = f.airports[icao] ?? null;
  if (cap) return { rows: Object.entries(cap.rwys).map(([rwy, x]) => ({ rwy, level: x.level, src: 'cap', procs: x.procs })), src: 'cap', cap, state: f.state };
  const rows = Object.entries(manual ?? {}).map(([rwy, level]) => ({ rwy, level, src: 'manual' as const }));
  return { rows, src: rows.length ? 'manual' : null, cap: null, state: f.state };
}
