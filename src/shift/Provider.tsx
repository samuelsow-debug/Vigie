import { modeAt } from '../yyzMode';
import type { Sheet } from '../cpt';
import { createContext, useContext, useState, useEffect, useRef, useMemo, type ReactNode } from 'react';
import { useNationalTmi } from '../components/Tmi';
import { tmiContext } from '../../shared/canadianTmi';
import { useLive, usePersist, demandAirports, aarSpecOf, HUBS } from '../store';
import type { AirportView } from '../derive';
import { summarize, HOUR } from '../overview';
import {
  type Book,
  type Note,
  type L,
  type Code,
  book,
  callWindow,
  sample,
  mergeNotes,
  blank,
  when,
  z,
  outstanding,
  isFirNote,
  isNote,
} from './model';
import { planningDay, type Morning } from './schedule';
import { exchange, type Pair } from './pair';
import './shift.css';
import { WebinarProvider } from '../webinar/session';
import { hubData, type Study } from './impact';
import { useImpactHistory } from './impactHistory';
import { useArchive } from './useArchive';

export const tabs = ['now', 'impact', 'planning', 'brief', 'fir', 'alerts', 'post'] as const;
export type Tab = (typeof tabs)[number];
function read(storage: string): Book {
  try {
    const data = JSON.parse(localStorage.getItem(storage) || 'null');
    if (
      data &&
      Array.isArray(data.notes) &&
      data.notes.every(isNote) &&
      data.rules &&
      Array.isArray(data.rules.off) &&
      Array.isArray(data.signals) &&
      Array.isArray(data.bins) &&
      data.last &&
      data.reviews
    )
      return data;
  } catch {
    /* Storage may be denied on a managed device. */
  }
  return book();
}

function useDesk(views: AirportView[]) {
  const { now, feed, demo } = useNationalTmi();
  const prefs = usePersist((s) => s.prefs),
    feeds = useLive((s) => s.feeds),
    locked = useLive((s) => s.ui.authRequired);
  const ready = !locked && (demo || Boolean(feeds.health.data?.auth));
  const l: L = (en, fr) => (prefs.lang === 'fr' ? fr : en);
  const labels: Record<Code, string> = {
    rate: l('AAR drop', 'Baisse d’AAR'),
    review: l('Review due', 'Suivi à faire'),
    program: 'GDP / GS',
    closure: l('Closure extended', 'Fermeture prolongée'),
    visibility: l('Visibility drop', 'Baisse de visibilité'),
    over: l('Demand above capacity', 'Demande supérieure à la capacité'),
  };
  const storage = 'vigie.shift.v3.' + (demo ? 'demo' : 'live');
  const [b, set] = useState(() => read(storage)),
    [volatile, warn] = useState(false);
  // CPT plans live in this tab only. Do not put them in the shared log or settings.
  const [cptSheets, setCptSheets] = useState<Record<string,Sheet>>({});
  const yyz = views.find(v=>v.icao==='CYYZ');
  const runways = [yyz?.arr, yyz?.dep].map(ids=>[...(ids ?? [])].sort().join('/')).join('>');
  const [report, setReport] = useState<{mode:string; expires:number; runways:string}|null>(null);
  const activeReport = report && report.expires>now && report.runways===runways ? report : null;
  useEffect(()=>{ if (report && !activeReport) setReport(null); },[report,activeReport]);
  const yyzMode = useMemo(()=>modeAt(now,cptSheets.CYYZ,activeReport?.mode ?? null),[now,cptSheets,activeReport]);
  const setYyzMode = (mode:string)=>setReport(mode ? {mode,expires:Date.now()+HOUR,runways} : null);
  const [cptAirport, setCptAirport] = useState(() => {
    const p = new URLSearchParams(window.location.search), id = p.get('cpt') ?? '';
    return p.get('view') === 'demand' && HUBS.includes(id) ? id : '';
  });
  const [callDrafts, setCallDrafts] = useState<Record<string, { text: string; at: number }>>({});
  const [studies, setStudies] = useState<Record<string, Study>>({});
  useEffect(() => { if (locked) { setCallDrafts({}); setCptSheets({}); setReport(null); setStudies({}); } }, [locked]);
  const [callScope, selectCall] = useState<Morning | 'general' | 'webinar' | null>(() => {
    const requested = new URLSearchParams(window.location.search).get('brief');
    return requested === 'east' || requested === 'national' || requested === 'webinar' ? requested : null;
  });
  const [tab, open] = useState<Tab>(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('view') === 'shift' && params.get('tab') === 'impact') return 'impact';
    if (params.get('view') === 'shift' && params.get('tab') === 'planning') return 'planning';
    return params.get('view') === 'shift' && ['east','national','webinar'].includes(params.get('brief') ?? '') ? 'brief' : 'now';
  }),
    [draft, edit] = useState<Note>(blank);
  const [hub] = useState(HUBS.includes(prefs.selected) ? prefs.selected : HUBS[0]);
  const [impactHub, setImpactHub] = useState(hub);
  const [watchStart, setWatchStart] = useState<{id:string; at:number}|null>(null);
  const focusImpact = (id:string) => { setWatchStart(null); setImpactHub(id); };
  const [pair, connect] = useState<Pair | null>(null),
    [sync, status] = useState(0);
  const sites = useMemo(
    () =>
      views.map((v) => {
        const row = summarize(v, feeds, aarSpecOf(prefs, v.icao), now, demandAirports(prefs).includes(v.icao));
        const issues = row.issues.filter((a) => {
          const sources = ['CLSD', 'ILS'].includes(a.code)
            ? ['NOTAM']
            : ['CAT23', 'DATA'].includes(a.code)
              ? ['ATIS']
              : ['XW', 'TW'].includes(a.code)
                ? ['METAR', 'ATIS']
                : ['METAR'];
          return !sources.some((key) => row.old.includes(key) || row.missing.includes(key));
        });
        return {
          ...row,
          issues,
          critical: row.critical && issues.some((a) => a.level === 'crit'),
          tmi: tmiContext(feed, v.icao, now, feeds.demand.data?.airports?.[v.icao]?.data?.control ?? null, demo),
        };
      }),
    [views, prefs, feeds, now, feed, demo],
  );
  // Observe the scheduled minute even when another section is on screen.
  const mode = usePersist(s => s.trackMode);
  const observing = ready && mode === (demo ? 'demo' : 'live');
  const due = now - callWindow(now).last < 60_000;
  const settled = [feeds.demand, feeds.wx, feeds.atis].every(f => f.data || f.error);
  const needed = observing && (due || prefs.view === 'overview' || (prefs.view === 'shift' && (tab === 'impact' || tab === 'now')));
  const impact = useMemo(() => needed ? HUBS.map(id => {
    const e = feeds.demand.data?.airports?.[id];
    return hubData(id, sites.find(s => s.v.icao === id), e?.ok ? e.data : undefined,
      aarSpecOf(prefs,id), cptSheets[id], now);
  }) : [], [needed, sites, feeds.demand, prefs, cptSheets, now]);
  const snapshots = useMemo(() => impact.map(h => h.snapshot), [impact]);
  const localHistory = useImpactHistory(snapshots, now, observing && (!due || settled), demo);
  const archive = useArchive(sites, feeds, observing, demo, now, settled,
    prefs.view==='wx'||(prefs.view==='shift' && (tab==='impact'||tab==='post')));
  const impactHistory = { ...localHistory, baseline:localHistory.baseline ?? archive.call,
    fromServer:!localHistory.baseline && !!archive.call };
  useEffect(() => {
    if (!ready || useLive.getState().feeds !== feeds || usePersist.getState().trackMode !== (demo ? 'demo' : 'live'))
      return;
    set((prev) => sample(prev, sites, now, feeds.demand.data?.airports ?? {}));
  }, [ready, feeds, now, sites, demo, b.rules, b.notes]);
  useEffect(() => {
    const reset = () => {
      connect(null);
      edit(blank());
      set(book());
      setCallDrafts({}); setCptSheets({}); setReport(null);
      setStudies({});
      setWatchStart(null);
      open('now');
      try {
        for (const mode of ['demo', 'live']) localStorage.removeItem('vigie.shift.v3.' + mode);
        for (const mode of ['demo', 'live']) localStorage.removeItem('vigie.shift.nom.v1.' + mode);
      } catch {
        warn(true);
      }
    };
    window.addEventListener('vigie:reset-shift', reset);
    return () => window.removeEventListener('vigie:reset-shift', reset);
  }, []);
  const sent = useRef(new Set(b.signals.map((s) => s.id)));
  useEffect(() => {
    if (!ready) return;
    try {
      const current = read(storage);
      const merged = mergeNotes(b.notes, current.notes);
      if (JSON.stringify(merged) !== JSON.stringify(b.notes)) {
        set((p) => ({ ...p, notes: mergeNotes(p.notes, merged) }));
        return;
      }
      const saved = JSON.stringify(b);
      if (localStorage.getItem(storage) !== saved) localStorage.setItem(storage, saved);
      warn(false);
    } catch {
      warn(true);
    }
    for (const s of outstanding(b)) {
      if (sent.current.has(s.id)) continue;
      sent.current.add(s.id);
      if (!demo && b.rules.desktop && 'Notification' in window && Notification.permission === 'granted') {
        try {
          new Notification('Vigie · ' + s.site, { body: labels[s.code], tag: s.id });
        } catch {
          /* in-app signal remains */
        }
      }
    }
  }, [b, ready, storage, demo]);
  useEffect(() => {
    const update = (e: StorageEvent) => {
      if (e.key !== storage) return;
      if (!e.newValue) {
        connect(null);
        edit(blank());
        set(book());
        setCallDrafts({}); setCptSheets({}); setReport(null);
        open('now');
        return;
      }
      const current = read(storage);
      set((p) => {
        const notes = mergeNotes(p.notes, current.notes);
        if (JSON.stringify(notes) === JSON.stringify(p.notes)) return p;
        return { ...p, notes };
      });
    };
    window.addEventListener('storage', update);
    return () => window.removeEventListener('storage', update);
  }, [storage]);
  useEffect(() => {
    if (locked) {
      connect(null);
      edit(blank());
    }
  }, [locked]);
  useEffect(() => {
    status(0);
    if (!ready || !pair || demo) return;
    const controller = new AbortController();
    let pending = false;
    const tick = async () => {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const remote = await exchange(
          pair,
          b.notes.filter(isFirNote).filter((n) => !n.done || n.updated > Date.now() - 24 * HOUR),
          AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        );
        if (controller.signal.aborted) return;
        if (!remote) {
          status(0);
          return;
        }
        set((p) => {
          const notes = mergeNotes(p.notes, remote);
          return JSON.stringify(notes) === JSON.stringify(p.notes) ? p : { ...p, notes };
        });
        status(Date.now());
      } catch (err) {
        if (!controller.signal.aborted) status(err instanceof Error && err.message === 'Size' ? -2 : -1);
      } finally {
        pending = false;
      }
    };
    void tick();
    const id = setInterval(tick, 30000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      controller.abort();
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [ready, pair, demo, b.notes]);
  const write = (note: Note) => {
    const ms = Date.now();
    const row = { ...note, id: note.id || crypto.randomUUID(), created: note.created || ms, updated: ms };
    set((p) => ({ ...p, notes: mergeNotes(p.notes, [row]) }));
  };
  return {
    l,
    callDrafts, setCallDrafts, callScope, selectCall,
    cptSheets, setCptSheets, cptAirport, setCptAirport, yyzMode, setYyzMode,
    impact, impactHistory, studies, setStudies, impactHub, focusImpact,
    archive, watchStart, setWatchStart,
    openNextCall: () => {
      const { today } = planningDay(now);
      selectCall(now < today[0].at ? 'east' : now < today[1].at ? 'national' : 'general');
      open('planning');
    },
    now,
    sites,
    demo,
    ready,
    b,
    set,
    tab,
    open,
    draft,
    edit,
    write,
    labels,
    volatile,
    hub,
    pair,
    connect,
    sync,
  };
}
export type Desk = ReturnType<typeof useDesk>;
const Context = createContext<Desk | null>(null);
export function useShift() {
  return useContext(Context)!;
}
export function ShiftProvider({ views, children }: { views: AirportView[]; children: ReactNode }) {
  const value = useDesk(views);
  return <Context.Provider value={value}><WebinarProvider active={value.ready}>{children}</WebinarProvider></Context.Provider>;
}
export function ShiftPulse() {
  const { l, now, open, openNextCall, b, ready } = useShift();
  const view = usePersist((s) => s.prefs.view);
  const hidden = usePersist(s => s.prefs.hiddenSections.includes('shift'));
  const alerts = outstanding(b);
  if (!ready || view === 'shift' || ((hidden || view !== 'overview') && !alerts.length)) return null;
  const next = b.notes.filter((n) => isFirNote(n) && !n.done && n.due).sort((a, b) => a.due - b.due)[0];
  const go = (tab: Tab) => {
    open(tab);
    usePersist.getState().patchPrefs({ view: 'shift' });
  };
  return (
    <div className="sd-pulse">
      {!hidden && <div className="sd-call-links">
        <button onClick={() => go('now')}><strong>{l('Shift desk', 'Quart NOC')}</strong></button>
        <button className="sd-next-call" onClick={() => { openNextCall(); usePersist.getState().patchPrefs({view:'shift'}); }}>
          {l('Next call', 'Prochain appel')} <time>{z(callWindow(now).next)}</time> →
        </button>
      </div>}
      {next && next.due < now + 6 * HOUR && (
        <button onClick={() => go('fir')}>
          {l('Follow-up', 'Suivi')} {next.site || next.fir} · {when(next.due)}
        </button>
      )}
      {!!alerts.length && (
        <button className="sd-attn" onClick={() => go('alerts')}>
          {alerts.length} {l('to review', 'à examiner')} →
        </button>
      )}
    </div>
  );
}
