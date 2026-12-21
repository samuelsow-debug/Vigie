import { useId, useState } from 'react';
import { usePersist } from '../store';
import { Icon } from '../ui';
import { horizon, nearSpan, span } from './impact';
import { Q } from './impactCapacity';
import { z, type L } from './model';
import { nationalWatch, type Watch } from './nationalWatch';
import { useShift } from './Provider';
import './nationalWatch.css';

function period(item: Watch, now: number, l: L) {
  if (item.kind==='none') return '';
  if (item.from===now && (item.kind==='current' || item.kind==='tmi'))
    return item.until ? l('Until ','Fin ')+z(item.until) : l('Now','En cours');
  return item.until ? nearSpan(item.from,item.until,now) : l('From ','Dès ')+z(item.from);
}

export function NationalWatch() {
  const { impact, sites, now, ready, l, focusImpact, open, setWatchStart } = useShift();
  const hidden=usePersist(s=>s.prefs.hiddenSections.includes('shift'));
  const [more,show]=useState(false);
  const id=useId();
  if (!ready || !impact.length) return null;
  const list=nationalWatch(impact,sites,now,l);
  const start=Math.ceil(now/Q)*Q;
  const labels={
    high:l('High','Élevé'), watch:l('Watch','Veille'), low:l('Low','Faible'),
    off:l('Off','Hors suivi'), gap:l('Unknown','Inconnu'),
  };
  const jump=(item: Watch)=>{
    const at=Math.max(start,Math.floor(item.from/Q)*Q);
    focusImpact(item.id);
    setWatchStart({id:item.id,at});
    open('impact');
    usePersist.getState().patchPrefs({view:'shift'});
  };
  return <section className="nw" aria-labelledby={id}>
    <div className="nw-title">
      <h2 id={id}>{l('National watch','Veille nationale')} · 6 h</h2>
      <span title={span(start,start+horizon*Q)}>{nearSpan(start,start+horizon*Q,now)}</span>
      <button type="button" aria-expanded={more} onClick={()=>show(!more)}>
        {l('Criteria & sources','Critères et sources')}<Icon.chevron/>
      </button>
    </div>
    <div className="nw-sites">
      {list.map(item=>{
        const enabled=item.level!=='off' && !hidden;
        const time=period(item,now,l);
        const label=[item.id,labels[item.level],time,item.reason,item.gap,item.source,
          enabled && l('Open weather and capacity','Ouvrir météo et capacité')].filter(Boolean).join(' · ');
        return <button type="button" className="nw-hub" data-nw-id={item.id} data-priority={item.level}
          key={item.id} title={label} aria-label={label} disabled={!enabled} onClick={()=>jump(item)}>
          <span className="nw-code"><b>{item.id}</b><span>{labels[item.level]}</span></span>
          <span className="nw-time">{time}</span>
          <span className="nw-reason">{item.reason}</span>
          {item.gap && <span className="nw-gap">{item.gap}</span>}
        </button>;
      })}
    </div>
    {more && <div className="nw-method">
      <p>{l('Screening priority, one signal per hub. High for an active GS or GDP, a critical observation or a quarter above FSM AAR/4 with a prevailing TAF alert. Conditional weather and other signals are on watch. Missing data prevent a low rating.',
        'Un signal prioritaire par aéroport. Niveau élevé en cas de GS ou GDP actif, d’alerte critique en cours ou d’excédent sur 15 min (demande > AAR FSM/4) avec un signal TAF dominant. Les conditions éventuelles et les autres signaux restent en veille. Une lacune exclut le niveau faible.')}</p>
      <p>{l('The excess is the largest 15 min difference in the indicated window. Source times are in UTC. Select a hub to review its published scenario.',
        'L’excédent est le plus grand écart sur 15 min de la plage indiquée. Les heures sont en UTC. Sélectionnez un aéroport pour consulter les taux publiés.')}</p>
      <div>{list.map(item=><span key={item.id}><b>{item.id}</b> {[item.source,item.gap].filter(Boolean).join(' · ')||'—'}</span>)}</div>
    </div>}
  </section>;
}
