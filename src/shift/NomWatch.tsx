import { useEffect, useId, useRef, useState } from 'react';
import { useLive } from '../store';
import { useShift } from './Provider';
import { currentPoint } from './impactHistory';
import { type Hub, nearSpan, span, width } from './impact';
import { Q } from './impactCapacity';
import { type L, type Site, when, z } from './model';
import { nationalWatch, type Watch } from './nationalWatch';
import { coordination, evidence, restoreVisit, visitChanges, visitSnapshot } from './nomWatch';
import './nomWatch.css';

const keyFor = (demo: boolean) => 'vigie.shift.nom.v1.' + (demo ? 'demo' : 'live');
function read(key: string) {
  try { return restoreVisit(localStorage.getItem(key), Date.now()); } catch { return null; }
}

// Freeze the previous visit on entry. While this panel is visible, refresh
// the next visit's baseline, independently of call and handover records.
function useLastVisit(hubs: Hub[], sites:Site[], demo: boolean, now: number, settled: boolean) {
  const key = keyFor(demo);
  const [prior, setPrior] = useState(() => read(key));
  const [blocked, setBlocked] = useState(false);
  const lastSaved = useRef('');
  const reset = useRef(false);
  useEffect(() => {
    function clear() {
      reset.current = true;
      setPrior(null);
    }
    function erase() {
      clear();
      try {
        for (const mode of [false,true]) localStorage.removeItem(keyFor(mode));
      } catch { setBlocked(true); }
    }
    function sync(event: StorageEvent) {
      if ((event.key === key || event.key === null) && !event.newValue) clear();
    }
    function resume() {
      if (document.visibilityState === 'visible') setPrior(read(key));
    }
    window.addEventListener('vigie:reset-shift', erase);
    window.addEventListener('storage', sync);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('vigie:reset-shift', erase);
      window.removeEventListener('storage', sync);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [key]);
  useEffect(() => {
    if (reset.current || !settled || !hubs.length || document.visibilityState !== 'visible') return;
    const point = visitSnapshot(hubs, now, sites);
    if (!point) return;
    const raw = JSON.stringify(point);
    if (lastSaved.current === raw) return;
    try {
      localStorage.setItem(key, raw);
      lastSaved.current = raw;
      setBlocked(false);
    } catch { setBlocked(true); }
  }, [key, hubs, sites, now, settled]);
  return { previous: currentPoint(prior, now), blocked };
}

function WatchItem({ item, l, now, show }: { item: Watch; l: L; now: number; show: () => void }) {
  const prompts = coordination(item, l);
  const windowLabel = item.from && item.until > item.from ? nearSpan(item.from, item.until, now) :
    item.from ? z(item.from) : '';
  return <div className="nom-item">
    <div>
      <button className="nom-focus" onClick={show} type="button"
        aria-label={l('Open weather and capacity for ', 'Ouvrir météo et capacité pour ') + item.id}>
        {item.id}{windowLabel && ' · ' + windowLabel}
      </button>
      <p>{item.reason}</p>
      <small>{[item.source, evidence(item,l)].filter(Boolean).join(' · ')}</small>
      {item.gap && <small className="sd-attn">{item.gap}</small>}
    </div>
    <div>
      <h3>{l('Coordination', 'Coordination')}</h3>
      {prompts.map(p => <p key={p.unit}><b>{p.unit}</b> {p.question}</p>)}
    </div>
  </div>;
}

export function NomWatch() {
  const { ready, demo, impact, sites, now, l, focusImpact, setWatchStart, open } = useShift();
  const title = useId();
  const settled = useLive(s => [s.feeds.atis, s.feeds.wx, s.feeds.demand].every(f => f.data || f.error));
  const { previous, blocked } = useLastVisit(impact, sites, demo, now, ready && settled);
  if (!ready || !impact.length) return null;

  const watch = nationalWatch(impact, sites, now, l, width);
  const cues = watch.filter(w => ['high','watch','gap'].includes(w.level));
  const ordered = watch.flatMap(w => impact.filter(h => h.id === w.id));
  const { items, partial } = visitChanges(previous, ordered, sites, l);
  const start = impact[0].points[0].at;
  const show = (id:string) => { focusImpact(id); setWatchStart({id,at:start}); open('impact'); };
  const noChanges = !settled ? l('Retrieving sources…','Chargement des sources…') :
    blocked ? l('Local comparison unavailable.','Comparaison locale indisponible.') :
    !previous ? l('A local comparison will be available on your next visit within 12 h.',
      'Comparaison locale à la prochaine consultation dans les 12 h.') :
      l('No change in comparable periods.','Aucun changement sur les périodes comparables.');
  return <section className="sd-box nom-watch" aria-labelledby={title}>
    <div className="sd-row">
      <h2 id={title}>{l('NOM watch', 'Points d’attention du NOM')}</h2>
      <small>{demo && l('DEMO · ', 'DÉMO · ')}{l('Next 2 h', 'Prochaines 2 h')} · {span(start,start+width*Q)}</small>
    </div>
    <div className="nom-layout">
      <div>
        <h3>{l('Since last visit','Depuis la dernière consultation')}</h3>
        {previous && <small>{when(previous.at)} · {l('This browser','Ce navigateur')}</small>}
        {items.length ? <><p><b>{items[0].id}</b> {items[0].text}</p>
          <small>{items[0].source}</small></> : <p>{noChanges}</p>}
        {partial && settled && <small>{l('Partial comparison','Comparaison partielle')}</small>}
      </div>
      {cues.length ? <WatchItem now={now} item={cues[0]} l={l} show={()=>show(cues[0].id)}/> :
        <div className="nom-quiet"><p>{watch.some(w=>w.level==='low') ?
          l('No priority signal in the monitored data.', 'Aucun signal prioritaire dans les données suivies.') :
          l('No monitored hub available.', 'Aucun aéroport principal suivi disponible.')}</p></div>}
    </div>
    {(items.length>1 || cues.length>1) && <details>
      <summary>{[items.length>1 && l('Other changes','Autres changements')+' · '+(items.length-1),
        cues.length>1 && l('Other hubs','Autres aéroports')+' · '+(cues.length-1)].filter(Boolean).join('   /   ')}</summary>
      {items.length>1 && <ul>{items.slice(1).map((change,index)=><li key={index}>
        <b>{change.id}</b> {change.text} <small>· {change.source}</small>
      </li>)}</ul>}
      {cues.slice(1).map(w=><WatchItem now={now} key={w.id} item={w} l={l} show={()=>show(w.id)}/>)}
    </details>}
  </section>;
}
