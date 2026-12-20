import { useState } from 'react';
import { usePersist } from '../store';
import { Icon } from '../ui';
import { useShift } from './Provider';
import { ImpactBrief } from './ImpactBrief';
import { Confidence } from './Confidence';
import { Strategies } from './Strategies';
import { type L, when, z } from './model';
import { Q, type Choice, type Flow } from './impactCapacity';
import { changes } from './impactHistory';
import {
  analyse, blankStudy, blocks, combined, guide, horizon, n, recovery, sourceLabel, span, width, wxBlocks,
  type Analysis, type Hub, type Point, type Study, type WindowKind,
} from './impact';
import './impact.css';

function kind(k:WindowKind,l:L) {
  return {main:l('TAF + excess','TAF + excédent'), conditional:l('TEMPO/PROB + excess','TEMPO/PROB + excédent'),
    demand:l('Demand > capacity','Demande > capacité'),unknown:l('Excess · TAF unavailable','Excédent · TAF indisponible')}[k];
}

function HubCard({h,selected,pick,l}:{h:Hub;selected:boolean;pick:()=>void;l:L}) {
  const hour=h.points.slice(0,4);
  const sum=(key:'demand'|'fsm')=>hour.every(p=>p[key]!=null) ?
    n(hour.reduce((s,p)=>s+p[key]!,0)/(key==='fsm'?4:1)) : '—';
  const p=h.first;
  const event=p && h.points.find(point=>point.at===p.at);
  const cue=p?.kind==='conditional' ? event?.conditional.match(/TEMPO|PROB\d+/)?.[0] || 'TEMPO/PROB' :
    p?.kind==='main' ? event?.main.match(/LIFR|IFR|MVFR|BECMG/)?.[0] || 'TAF' :
    p?.kind==='unknown' ? 'TAF —' : l('Peak','Pointe');
  const wx=h.points.slice(0,horizon).find(p=>p.hazard||p.possible);
  const title=!h.available ? l('Outside watchlist','Hors sélection') : !h.monitored ? l('Demand disabled','Demande désactivée') :
    h.stale ? l('Stale AADC','AADC périmé') : p ? cue+' · +'+n(p.peak)+' / 15 min' : wx ?
    wx.hazard ? l('TAF watch','TAF à surveiller') : 'TEMPO / PROB' :
    h.partial ? l('Partial coverage','Couverture partielle') : l('No excess','Aucun excédent');
  return <button className="im-site" data-im-site={h.id} aria-pressed={selected} onClick={pick}>
    <span><strong>{h.id}</strong><time>{p ? z(p.at) : wx && h.monitored && !h.stale ? z(wx.at) : ''}</time></span>
    <b className={p && combined(p) ? 'sd-attn' : ''}>{title}</b>
    <small>{sum('demand')} ARR / {sum('fsm')} {l('slots','places')} · 1 h</small>
  </button>;
}

function Timeline({h,a,l,focus}:{h:Hub;a:Analysis;l:L;focus:(at:number)=>void}) {
  return <div className="im-windows">
    <div className="sd-row"><h3>{l('Critical windows','Fenêtres critiques')} · 6 h</h3>
      <small>{l('15 min demand > FSM AAR / 4','Demande sur 15 min > AAR FSM / 4')}</small></div>
    {!h.windows.length && <small>{h.partial ? l('Incomplete coverage. No excess identified in comparable intervals.',
      'Couverture partielle. Aucun excédent détecté sur les intervalles comparables.') :
      l('No quarter-hour above published capacity.','Aucun quart d’heure au-dessus de la capacité publiée.')}</small>}
    <div className="im-ranges">
      {h.windows.map(w=><button key={w.from} className={combined(w)?'im-combined':''}
        aria-pressed={a.from===w.from} onClick={()=>focus(w.from)}>
        <strong>{span(w.from,w.until)}</strong> · {kind(w.kind,l)} · +{n(w.peak)} / 15 min
      </button>)}
    </div>
    {h.partial && h.windows.length>0 && <small>{l('Partial coverage over 6 h','Couverture partielle sur 6 h')}</small>}
    <details><summary>{l('How windows are identified','Critères de détection')}</summary><small>
      {l('The time marks the beginning of each interval. + shows its largest 15 min excess, before carryover. TAF cues include visibility ≤3 SM, ceiling ≤1,000 ft, wind or gusts ≥25 kt, winter weather, convection and wind shear. TEMPO and PROB remain conditional. A weather cue never changes a rate.',
        'Les heures indiquent le début des intervalles. Le signe + indique le plus grand excédent sur 15 min, avant report. Les signaux TAF incluent visibilité ≤3 SM, plafond ≤1 000 pi, vent ou rafales ≥25 kt, phénomènes hivernaux, convection et cisaillement. TEMPO et PROB restent conditionnels. La météo ne modifie aucun taux.')}
    </small></details>
  </div>;
}

function Results({a,l}:{a:Analysis;l:L}) {
  const {reference:r,trial:s,from}=a;
  const current=s||r;
  const metrics:[string,(f:Flow)=>string][]=[
    [l('Peak queue','File maximale'),f=>n(f.peak)+(f.peakAt ? ' · '+z(f.peakAt) : '')],
    [l('Queue at ','File à ')+z(from+4*Q),f=>n(f.rows[3].queue)],
    [l('Queue cleared','Résorption'),f=>recovery(f,l)],
  ];
  return <div className="im-results" aria-live="polite">
    {metrics.map(([label,value])=><div key={label}><small>{label}</small>
      <strong>{value(current)}</strong>
      {s&&<small>FSM · {value(r)}</small>}
    </div>)}
    {(!r.complete || (s&&!s.complete)) && <p className="sd-attn">
      {[!r.complete && 'FSM',s&&!s.complete && l('Simulation','Simulation')].filter(Boolean).join(' / ')}
      {' · '}{l('Incomplete demand or rates. Queue unknown from the first gap.',
        'Demande ou taux incomplets. File inconnue dès la première lacune.')}</p>}
  </div>;
}

function Chart({a,l}:{a:Analysis;l:L}) {
  const {points,reference,trial}=a;
  const flow=trial||reference;
  const [at,inspect]=useState<number>();
  const max=Math.max(1,...points.map((s,i)=>Math.max(s.demand??0,flow.rows[i].cap??0)));
  const scale=(v:number)=>100*v/max+'%';
  const index=points.findIndex(p=>p.at===at);
  const detail=(p:Point,i:number)=>[span(p.at,p.at+Q),n(p.demand)+' ARR',
    p.active!=null&&n(p.active)+l(' active',' en vol'), 'FSM AAR'+n(p.fsm),
    trial&&l('Simulation AAR','Simulation AAR')+n(flow.rows[i].rate),p.main,p.conditional].filter(Boolean).join(' · ');
  return <>
    <div className="im-legend">
      <span>{l('Arrivals','Arrivées')}</span><span>{l('Excess','Excédent')}</span>
      <span>{trial ? l('Simulated capacity','Capacité simulée') : l('Published capacity','Capacité publiée')}</span>
      <span>{l('Unknown','Inconnu')}</span>
    </div>
    <div className="im-grid">
      {[0,4].map(offset=><div className="im-slice" key={offset}>
        <div className="im-keys">
          <time>UTC</time><b>ARR</b><div className="im-plot">15 min</div>
          <span>{l('Cap.','Cap.')} / 15</span><span>{l('Queue','File')} FSM</span>{trial&&<span>{l('Queue sim.','File sim.')}</span>}
        </div>
        {points.slice(offset,offset+4).map((p,j)=>{
          const i=j+offset, row=flow.rows[i];
          return <button key={p.at} data-im-cell={p.at} className="im-cell" aria-pressed={at===p.at}
            title={detail(p,i)} aria-label={detail(p,i)+' · '+l('end queue ','file en fin de période ')+n(row.queue)}
            onClick={()=>inspect(at===p.at?undefined:p.at)}>
            <time className={p.hazard||p.possible?'im-watch':''}>{z(p.at).slice(0,4)}</time>
            <b>{n(p.demand)}</b>
            <div className="im-plot">
              {p.demand!=null && <i className={row.cap==null?'im-unknown':''} style={{height:scale(p.demand)}}/>}
              {!!row.excess&&<i className="im-excess" style={{bottom:scale(row.cap!),height:scale(row.excess)}}/>}
              {row.cap!=null&&<em style={{bottom:scale(row.cap)}}/>}
            </div>
            <span className={trial&&row.rate!==p.fsm?'im-changed':''}>{n(row.cap)}</span>
            <span className={!trial&&reference.rows[i].queue?'im-queue':''}>{n(reference.rows[i].queue)}</span>
            {trial&&<span className={row.queue?'im-queue':''}>{n(row.queue)}</span>}
          </button>;
        })}
      </div>)}
    </div>
    {index>=0 && <p className="im-detail">{detail(points[index],index)}</p>}
    <Results a={a} l={l}/>
    <small className="im-caption">{l('Theoretical queue at each interval end, starting empty. AAR evenly distributed. Unserved arrivals carry over. This does not estimate delay per flight.',
      'File théorique en fin de tranche, initialement vide. AAR réparti uniformément. Les arrivées non absorbées sont reportées. Le délai par vol n’est pas estimé.')}</small>
  </>;
}

export function Impact() {
  const {impact,impactHub,focusImpact,l,studies,setStudies,impactHistory,cptSheets,setCptAirport,demo}=useShift();
  const {baseline,mark,volatile,fromServer}=impactHistory;
  const {archive,watchStart,setWatchStart,open}=useShift();
  const demandVisible=usePersist(s=>!s.prefs.hiddenSections.includes('demand'));
  const h=impact.find(v=>v.id===impactHub)??impact[0];
  if (!h) return <p role="status">{l('Loading…','Chargement…')}</p>;
  const {id}=h;
  const preview=watchStart?.id===id && h.points.slice(0,horizon).some(p=>p.at===watchStart.at) ? watchStart.at : 0;
  const a=analyse(h,preview ? {...blankStudy(),from:preview} : studies[id]||blankStudy());
  const {points,choice,from,until,raw,duration,expired,invalid,test}=a;
  const update=(patch:Partial<Study>)=>{
    setWatchStart(null);
    setStudies(old=>({...old,[id]:{choice,from,raw,duration,...patch}}));
  };
  const reset=()=>update(blankStudy());
  const rates=blocks(points,p=>'AAR'+n(p.fsm));
  const deltas=baseline ? changes(baseline.rows.find(r=>r.id===id),h.snapshot,from,until,l) : [];
  const briefing=guide(h,a,l);
  if (baseline) for (const delta of deltas.filter(line=>line.includes('→'))) {
    briefing.facts.push(l('Since ','Depuis ')+when(baseline.at)+' · '+delta);
  }
  const sheet=cptSheets[id];
  const toDemand=(cpt=false)=>{
    setCptAirport(cpt?id:'');
    usePersist.getState().patchPrefs({view:'demand',demandSel:id,demandMode:'demand'});
  };
  const published=h.updated || h.fetched;
  const options:Choice[]=['fsm','manual','cpt'];
  const canMark=impact.some(s=>s.config||s.points.some(p=>p.main||p.demand!=null||p.fsm!=null));
  return <div className="im-board sd-stack">
    <div className="sd-row im-top">
      <h2>{l('Weather & arrival capacity','Météo et capacité d’arrivée')}</h2>
      <small>{demo&&l('DEMO · ','DÉMO · ')}{l('Watch · 6 h     /     Arrivals','Veille · 6 h     /     Arrivées')} · {span(h.points[0].at,h.points[4].at)}</small>
    </div>
    <div className="im-sites">
      {impact.map(site=><HubCard key={site.id} h={site} l={l} selected={id===site.id} pick={()=>focusImpact(site.id)}/>)}
    </div>
    <section className="sd-box im-panel">
      <div className="im-head">
        <div><h2>{id} · {span(from,until)}</h2>
          <small>{l('Published FSM','FSM publié')} · {rates.map(b=>(rates.length>1?z(b.from)+' ':'')+b.text).join(' → ')}</small>
        </div>
        <div className="im-controls">
          <label>{l('Start','Début')} UTC
            <select value={from} onChange={e=>update({from:Number(e.target.value)})}>
              {h.points.slice(0,horizon).map(p=><option key={p.at} value={p.at}>{z(p.at)}</option>)}
            </select>
          </label>
          <label>{l('Compare with','Comparer avec')}
            <select data-im-source value={choice} onChange={e=>update({choice:e.target.value as Choice})}>
              {options.map(key=><option key={key} value={key} disabled={key!=='fsm'&&key!==choice&&!h.points.some(p=>p[key]!=null)}>
                {sourceLabel(key,l)}</option>)}
            </select>
          </label>
          <label>{l('Trial AAR','AAR simulé')}
            <input data-im-aar type="number" inputMode="decimal" min="0" max="500" step="0.01" placeholder="—" value={raw}
              aria-invalid={invalid} onChange={e=>update({raw:e.target.value})}/>
          </label>
          <label>{l('Until','Jusqu’à')}
            <select data-im-duration value={duration} onChange={e=>update({duration:Number(e.target.value)})}>
              {Array.from({length:width},(_,i)=><option key={i+1} value={i+1}>{z(from+(i+1)*Q)}</option>)}
            </select>
          </label>
        </div>
      </div>
      <div className="sd-row im-status">
        <small className={!h.monitored||h.stale||!published?'sd-attn':''}>{!h.monitored ? l('AADC not monitored','AADC hors suivi') :
          h.stale ? l('Stale AADC · excluded','AADC périmé · exclu') :
          published ? 'AADC '+(h.updated?'':l('retrieved ','reçu à '))+published : l('AADC unavailable','AADC indisponible')}</small>
        <small>{h.config ? h.atisStamp+' · '+h.config : l('ATIS runways unavailable','Pistes ATIS indisponibles')}</small>
        {demandVisible && <button onClick={()=>toDemand()}>{l('Demand','Demande')}<Icon.chevron/></button>}
        {demandVisible && <button onClick={()=>toDemand(true)}>{l('CPT plans','Plans CPT')}<Icon.chevron/></button>}
        {!!preview && studies[id]?.from>0 && <button onClick={()=>setWatchStart(null)}>{l('Back to my scenario','Revenir à mon scénario')}</button>}
        {(studies[id]?.from||0)>0 && <button onClick={reset}>{l('Reset','Réinitialiser')}</button>}
      </div>
      {expired&&<p className="sd-attn">{l('Start passed. Previous scenario removed.','Début dépassé. Scénario précédent écarté.')}</p>}
      {invalid&&<p className="sd-attn">{l('Enter an AAR from 0 to 500 with up to two decimal places.','Saisir un AAR de 0 à 500 avec deux décimales au maximum.')}</p>}
      {test && <p className="im-trial">{l('Simulation only','Simulation uniquement')} · AAR{test.aar} {span(from,test.until)}
        {test.until<until && ' · '+l('then ','puis ')+sourceLabel(choice,l)}</p>}
      {choice!=='fsm'&&<div className="im-plans">
        <strong>{sourceLabel(choice,l)}{choice==='cpt'&&sheet?.reviewed?' · '+when(sheet.reviewed):''}</strong>
        {blocks(points,p=>p[choice]==null?l('Uncovered','Non couvert'):
          (choice==='cpt'?p.plan+' · ':'')+'AAR'+n(p[choice])+(choice==='cpt'?' · DEP'+n(p.dep):'')).map(b=>
          <span key={b.from}>{span(b.from,b.until)} · {b.text}</span>)}
      </div>}
      <div className="im-wx">
        <div>{h.observed||l('METAR unavailable','METAR indisponible')}</div>
        {wxBlocks(points).map(({from,until,point:p})=><div key={from}>
          <strong className={p.hazard?'sd-attn':''}>TAF {h.taf} · {span(from,until)}</strong> {p.main||l('Unavailable','Indisponible')}
          {p.conditional&&<div className="im-cond">{p.conditional} · {l('conditional','conditionnel')}</div>}
        </div>)}
      </div>
      <Confidence id={id} history={archive.weather}/>
      <Chart a={a} l={l}/>
    </section>
    <div className="im-pair">
      <section className="sd-box"><Timeline h={h} l={l} a={a} focus={at=>update({from:at})}/></section>
      <section className="im-changes sd-box">
        <div className="sd-row"><h3>{baseline?.call===null ? l('Since your snapshot','Depuis votre capture') :
          fromServer ? l('Pre-call comparison','Comparaison avant l’appel') : l('Since the last webinar','Depuis le dernier webinaire')}</h3>
          <button data-im-mark className="btn btn-sm" disabled={!canMark} onClick={()=>{
            if (!baseline||window.confirm(l('Replace the snapshot for all four airports?','Remplacer la capture des quatre aéroports ?'))) mark();
          }}>{baseline ? l('Replace snapshot','Remplacer la capture') : l('Capture now','Capturer maintenant')}</button></div>
        {baseline?<><small>{fromServer && baseline.call ? l('Server snapshot before ','Capture serveur avant ')+z(baseline.call)+' · ' : ''}{when(baseline.at)} · {id} · {span(from,until)}</small>
          {deltas.length ? <ul>{deltas.map((line,i)=><li key={i}>{line}</li>)}</ul> :
            <p>{l('No changes in the compared data.','Aucun changement dans les données comparées.')}</p>}</> :
          <p>{l('No snapshot available. Capture the four hubs now or leave VIGIE open for the next call.',
            'Aucune capture disponible. Capturez les quatre aéroports maintenant ou laissez VIGIE ouvert pour le prochain appel.')}</p>}
        <small>{volatile?l('Storage unavailable. This tab only.','Stockage indisponible. Cet onglet uniquement.') :
          l('Local snapshots · 0745, 1045, 1500, 1745 and 1945 ET while open.','Captures locales · 0745, 1045, 1500, 1745 et 1945 ET si VIGIE est ouvert.')}</small>
        <div className="sd-actions"><button onClick={()=>open('post')}>{l('Review saved data','Voir les captures et le bilan')}<Icon.chevron/></button></div>
      </section>
    </div>
    <Strategies h={h} a={a}/>
    <ImpactBrief {...briefing}/>
  </div>;
}
