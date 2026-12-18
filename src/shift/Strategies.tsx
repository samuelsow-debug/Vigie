import { useState } from 'react';
import { useLive } from '../store';
import { useShift } from './Provider';
import { n, recovery, sourceLabel, span, type Analysis, type Hub } from './impact';
import { z, type L } from './model';
import { centers, compareStrategies, defaults, type Assumptions, type Comparison } from './strategies';
import './strategies.css';

const scopeName = (scope:string,l:L) => scope==='ALL' ? 'Canada + CONUS' : scope==='CA' ? 'Canada' : scope;

function Table({rows, l}:{rows:Comparison[]; l:L}) {
  const duration=(value:number)=>value.toFixed(1).replace('.',l('.',','))+' min';
  const metrics:[string,(r:Comparison)=>string][]=[
    [l('Delayed flights','Vols retardés'), r=>String(r.delayed+r.remaining)],
    [l('Held on ground','Retenus au sol'), r=>r.remaining?'—':n(r.ground)],
    [l('Mean · all flights','Moy. · tous les vols'),r=>r.avg==null?'—':duration(r.avg)],
    [l('Mean · delayed flights','Moy. · vols retardés'),r=>r.remaining||!r.delayed?'—':duration((r.groundMinutes+r.residualMinutes)/r.delayed)],
    [l('Max delay','Délai max.'), r=>r.max==null?'—':n(r.max)+' min'],
    [l('Recovery','Résorption'), r=>r.remaining?l('Beyond horizon','Hors horizon'):r.clearAt?z(r.clearAt):l('No delay','Sans délai')],
  ];
  const peak=Math.max(...rows.map(r=>r.remaining?0:r.groundMinutes+r.residualMinutes));
  if (rows.some(r=>r.remaining)) metrics.push([l('Unplaced','Non placés'),r=>n(r.remaining)]);
  return <table>
    <thead><tr><th scope="col">Option</th><th scope="col">{l('No new TMI','Sans autre TMI')}</th>
      <th scope="col">APREQ</th><th scope="col">GDP</th></tr></thead>
    <tbody>
      {metrics.map(([label,metric])=><tr key={label}><th scope="row">{label}</th>
        {rows.map(r=><td key={r.option}>{metric(r)}</td>)}</tr>)}
      {peak>0 && <tr className="tmi-mix"><th scope="row">{l('Total minutes','Total en minutes')}
        <small><b>{l('Ground','Sol')}</b> + {l('residual','résiduel')}</small></th>
        {rows.map(r=><td key={r.option}>{r.remaining?'—':<>
          <b>{r.groundMinutes}</b> + {r.residualMinutes}
          <div aria-hidden="true"><i style={{width:100*r.groundMinutes/peak+'%'}}/>
            <i style={{width:100*r.residualMinutes/peak+'%'}}/></div></>}</td>)}</tr>}
    </tbody>
  </table>;
}

export function Strategies({h,a}:{h:Hub; a:Analysis}) {
  const {l,now,demo}=useShift();
  const feed=useLive(s=>s.feeds.demand);
  const entry=feed.data?.airports?.[h.id];
  const data=entry?.ok && !feed.error && !entry.stale && entry.covered!==false &&
    !!feed.data?.fixture===demo ? entry.data : undefined;
  const [settings,set]=useState<Record<string,Assumptions>>({});
  const params=settings[h.id]??defaults;
  const change=(patch:Partial<Assumptions>)=>set(prev=>({...prev,[h.id]:{...params,...patch}}));
  const {total,eligible,protectedBins,rows,reason,through}=compareStrategies(h,a,data,now,params);
  const source=sourceLabel(a.choice,l);
  const noEstimate={
    source:l('No usable AADC feed for this airport.','Aucune donnée AADC exploitable pour cet aéroport.'),
    stale:l('AADC data are stale or undated.','Données AADC périmées ou sans heure.'),
    incomplete:l('Check the trial rate and coverage of demand and AAR.','Vérifiez le taux simulé et la couverture de la demande et des AAR.'),
    flights:l('Flight records or ETAs do not match the quarter-hour totals.','La liste des vols ou les ETA ne concordent pas avec les totaux par quart d’heure.'),
    duplicate:l('Duplicate callsign and origin.','Indicatif et origine en double.'),
    status:l('Inconsistent flight statuses.','Statuts de vol incohérents.'),
    assumptions:l('Invalid simulation settings.','Paramètres de simulation invalides.'),
  };
  return <section className="sd-box im-strategies" aria-labelledby="im-strategy-heading">
    <header className="sd-row">
      <h2 id="im-strategy-heading">{l('TMI comparison','Comparaison des TMI')}</h2>
      <small>{h.id} · {span(a.from,a.until)} · {source}{a.test?' · AAR'+a.test.aar+' '+l('until ','jusqu’à ')+z(a.test.until):''}</small>
    </header>
    {reason || !total ? <>
      <p>{reason ? noEstimate[h.stale?'stale':reason] : l('No arrivals in the selected period.','Aucune arrivée sur cette période.')}
        {' '}{l('No delay estimates by option.','Aucune estimation de délai par option.')}</p>
      {total!=null && !a.invalid && !h.stale && <small>{total} ARR · {l('Aggregate peak queue','File maximale agrégée')}{' '}
        {n((a.trial??a.reference).peak)} · {l('Recovery','Résorption')} {recovery(a.trial??a.reference,l)}</small>}
    </> : <>
      <div className="tmi-context"><strong>Simulation</strong>
        <span>{total} ARR · {eligible} {l('eligible','admissibles')} · {scopeName(params.scope,l)}</span>
        <span>{l('Lead time','Préavis')} {params.lead} min · APREQ ≤{params.limit} min</span>
      </div>
      <Table rows={rows} l={l}/>
      {!eligible&&<p>{l('No departures meet these assumptions. All options keep the current demand.',
        'Aucun départ ne remplit ces conditions. Les trois options conservent la demande actuelle.')}</p>}
      {!!protectedBins && <small>{l('Intervals excluded from ground holds due to uncertain status',
        'Intervalles exclus des retenues au sol en raison de statuts incertains')} · {protectedBins}</small>}
      {rows.some(r=>r.remaining>0)&&<p className="sd-attn">{l('Some flights have no slot by ','Certains vols restent sans créneau à ')}
        {z(through)}. {l('Their option has no complete delay estimate.','Le délai de leur option reste indéterminé.')}</p>}
      <small>{l('Delays in 15 min steps. Validate with NTMU before operational use.',
        'Délais par tranches de 15 min. À valider avec la NTMU avant tout usage opérationnel.')}</small>
      <details>
        <summary>{l('Adjust assumptions and review method','Modifier les hypothèses et voir la méthode')}</summary>
        <div className="tmi-fields">
          <label>{l('Departure scope','Provenance')}
            <select value={params.scope} onChange={e=>change({scope:e.target.value})}>
              {['ALL','CA',...centers].map(s=><option key={s} value={s}>{scopeName(s,l)}</option>)}
            </select>
          </label>
          <label>{l('Min. lead time','Préavis minimal')}
            <select value={params.lead} onChange={e=>change({lead:+e.target.value})}>
              {[0,15,30,45,60].map(m=><option key={m} value={m}>{m} min</option>)}
            </select>
          </label>
          <label>{l('APREQ hold limit','Plafond APREQ')}
            <select value={params.limit} onChange={e=>change({limit:+e.target.value})}>
              {[15,30,45,60].map(m=><option key={m} value={m}>{m} min</option>)}
            </select>
          </label>
          <button type="button" className="btn btn-sm" onClick={()=>change(defaults)}>{l('Restore assumptions','Rétablir les hypothèses')}</button>
        </div>
        <p>{l('Only in-scope ground flights with a known ETD beyond the lead time and no identified CTA qualify. Current demand includes any existing measures.',
          'Seuls les vols au sol de la provenance retenue, avec une ETD connue respectant le préavis et sans CTA identifiée, sont admissibles. La demande tient compte des mesures déjà en place.')}</p>
        <ul>
          <li>{l('Without a new TMI, arrivals take capacity in ETA order. Unabsorbed demand rolls forward.',
            'Sans nouvelle TMI, les arrivées sont traitées par ordre d’ETA. L’excédent est reporté.')}</li>
          <li>{l('APREQ moves the latest eligible arrivals from overloaded intervals to the nearest available intervals within the limit.',
            'APREQ déplace les dernières arrivées admissibles des tranches saturées vers les premières places libres dans la limite fixée.')}</li>
          <li>{l('GDP reserves capacity for exempt flights first. Eligible flights take the next free places in current ETA order. No pop-ups or substitutions.',
            'GDP réserve les places des vols exemptés en priorité, puis répartit les autres vols par ordre d’ETA actuelle. Aucun ajout ni substitution.')}</li>
        </ul>
        <p>{l('Empty initial queue. Whole places from cumulative AAR, carrying only fractions. Slots beyond this period use spare capacity after later demand, through ',
          'File initiale vide. Capacité cumulée en places entières avec report des fractions. Après la période, seule la capacité libre après la demande suivante est utilisée jusqu’à ')}
          {z(through)}. {l('Recovery is the end of the last interval serving a delayed flight. Residual delay is waiting not absorbed on the ground.',
            'La résorption correspond à la fin du dernier intervalle qui absorbe un vol retardé. Le délai résiduel est l’attente non absorbée au sol.')}</p>
      </details>
    </>}
  </section>;
}
