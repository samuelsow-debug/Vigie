import { useMemo, useState } from 'react';
import { utcDay as day } from '../../shared/archive';
import { HUBS } from '../store';
import { useShift } from './Provider';
import { z } from './model';
import { archiveSeries, reviewArchive, suggestedPoint } from './archiveReview';
import './archiveReview.css';

const keyOf = (p:{at:number;source:string}) => p.at+'-'+p.source;
const delta = (n:number|null) => n == null ? '—' : (n>0?'+':'')+n;

export function ArchiveReview({site,onSiteChange}:{site?:string;onSiteChange?:(id:string)=>void} = {}) {
  const { archive,l,now,hub,demo } = useShift();
  const [selected,select] = useState(hub);
  const [chosen,choose] = useState('');
  const [query,setQuery] = useState(archive.selectedDay);
  const id = site ?? selected;
  const history = useMemo(()=>archiveSeries(archive.points,id,now),[archive.points,id,now]);
  const dateFilter = archive.selectedDay;
  const filtered = dateFilter ? history.filter(e=>day(e.at)===dateFilter) : history;
  const base = history.find(e=>keyOf(e)===chosen) ?? suggestedPoint(filtered,now);
  const result = useMemo(()=>base ? reviewArchive(history,base) : null,[base,history]);
  const days = [...new Set(history.map(e=>day(e.at)).concat(dateFilter?[dateFilter]:[]))].sort().reverse();
  const captures = base ? history.filter(e=>day(e.at)===day(base.at)) : [];
  const earliest = archive.mode==='cache'? day(now-6*86400000) : '2026-12-18';
  const request = (d:string) => { setQuery(d); choose(''); archive.selectDay(d); };
  const latest = result?.wx.reports.at(-1);
  const stamp = (at:number) => base && day(at)!==day(base.at) ? day(at).slice(5)+' '+z(at) : z(at);
  const source = (s:string)=>s==='server' ? l('Server','Serveur') : l('Device','Appareil');
  const mode = demo ? l('Demo','Démo') : archive.mode==='private' ? l('Private archive','Archive privée') :
    archive.mode==='cache' ? l('Temporary cache','Cache temporaire') : l('This device','Cet appareil');

  return <section className="sd-box arc-review">
    <div className="sd-row">
      <h2>{l('Operational history','Mémoire opérationnelle')}</h2>
      <small>{mode}</small>
    </div>
    <div className="arc-select">
      <label>{l('Airport','Aéroport')}
        <select value={id} onChange={e=>{ (onSiteChange ?? select)(e.target.value); choose(''); }}>
          {HUBS.map(code=><option key={code}>{code}</option>)}
        </select>
      </label>
      {!!days.length && <label>{l('Loaded dates · UTC','Dates chargées · UTC')}
          <select value={base?day(base.at):dateFilter} onChange={e=>{
            const group = history.filter(p=>day(p.at)===e.target.value);
            const candidate = suggestedPoint(group,now);
            choose(candidate ? keyOf(candidate) : '');
          }}>
            {days.map(d=><option key={d}>{d}</option>)}
          </select>
        </label>}
      {base && <>
        <label>{l('Snapshot','Capture')}
          <select value={keyOf(base)} onChange={e=>choose(e.target.value)}>
            {captures.map(p=><option key={keyOf(p)} value={keyOf(p)}>
              {z(p.at)} · {source(p.source)}
            </option>)}
          </select>
        </label>
        <small>{id} · {result && stamp(result.from)+'–'+stamp(result.until)}</small>
      </>}
    </div>
    {!demo && (archive.mode!=='local' || dateFilter) && <div className="arc-search">
      <details open={dateFilter ? true : undefined}>
        <summary>{l('Search server by date','Recherche par date sur le serveur')}</summary>
        <form className="arc-select" onSubmit={e=>{e.preventDefault(); request(query);}}>
          <label>{l('UTC date','Date UTC')}
            <input type="date" value={query} min={earliest} max={day(now)} required onChange={e=>setQuery(e.target.value)}/>
          </label>
          <button className="btn btn-sm" type="submit" disabled={archive.loading || !query || query<earliest || query>day(now)}>
            {l('Load date','Charger la date')}
          </button>
          {dateFilter && <button className="btn btn-sm" type="button" onClick={()=>request('')}>
            {l('Back to recent','Retour aux captures récentes')}
          </button>}
        </form>
      </details>
    </div>}
    {archive.limited && <small className="sd-attn">{l('Local storage unavailable. New device captures may be lost on reload.',
      'Stockage local indisponible. Les nouvelles captures de l’appareil peuvent être perdues au rechargement.')}</small>}
    {archive.unavailable && !demo && <p className="sd-attn" role="status">
      {l('The server archive is unavailable. Only previously retrieved or local snapshots can be shown.',
        'Archive serveur indisponible. Seules les captures déjà reçues ou locales sont affichées.')}
    </p>}
    {archive.loading && <small role="status">{l('Loading history…','Chargement de l’historique…')}</small>}
    {!base || !result ? !archive.loading && <p role="status">{l('No snapshots available for ','Aucune capture disponible pour ')+id+(dateFilter?' · '+dateFilter+' UTC':'')+'.'}</p> : <>
      <div className="arc-metrics">
        <div><small>{l('Forecast demand','Demande prévue')}</small><strong>{result.demand??'—'}</strong></div>
        <div><small>{l('Arrivals','Arrivées')}</small><strong>{result.arrived??'—'}</strong></div>
        <div><small>{l('Arrivals − demand','Arrivées − demande')}</small><strong>{delta(result.delta)}</strong></div>
        <div><small>{l('Complete intervals','Tranches complètes')}</small><strong>{result.covered} / 8</strong></div>
      </div>
      <small>{l('Two hours from the next full quarter. AADC arrival totals require all eight intervals and may be revised.',
        'Deux heures à partir du prochain quart d’heure complet. Les totaux d’arrivées AADC exigent huit tranches complètes et peuvent être révisés.')}</small>
      <div className="arc-readout">
        <div><b>ATIS</b>
          {result.configs.length ? result.configs.map(c=>
            <span key={c.at}>{stamp(c.at)} · {c.config}</span>) :
            <span>{l('No confirmed configuration','Aucune configuration confirmée')}</span>}
        </div>
        <div><b>{l('Weather','Météo')}</b>
          <span>{latest ? `${stamp(latest.at)} · ${latest.report} ${latest.observed??'—'} · TAF ${latest.transition?'BECMG':latest.forecast??'—'}`
            : l('No later report in this window','Aucun bulletin ultérieur sur cette période')}</span>
          {latest && latest.overlays.length>0 && <span>{latest.overlays.join(' · ')}</span>}
        </div>
      </div>
      <details>
        <summary>{l('Compare intervals and weather reports','Comparer les tranches et les bulletins météo')}</summary>
        <div className="arc-detail">
          <div>
            <h3>{l('Arrival demand','Demande à l’arrivée')} · AADC {base.row.updated ? stamp(base.row.updated) : '—'}</h3>
            <div className="sd-table" tabIndex={0} role="region" aria-label={l('Archived arrival intervals','Tranches d’arrivée archivées')}>
              <table>
                <thead><tr>
                  <th scope="col">UTC</th>
                  <th scope="col">{l('Demand','Demande')}</th>
                  <th scope="col">AAR FSM</th>
                  <th scope="col">{l('Later AAR','AAR ultérieur')}</th>
                  <th scope="col">{l('Arrivals','Arrivées')}</th>
                </tr></thead>
                <tbody>{result.slots.map(s=><tr key={s.at}>
                  <th scope="row">{stamp(s.at)}</th>
                  <td>{s.demand??'—'}</td>
                  <td>{s.fsm??'—'}</td>
                  <td>{s.revised??'—'}{s.revised!=null && s.revisedAt && <small>{stamp(s.revisedAt)}</small>}</td>
                  <td>{s.arrived??'—'}{s.arrived!=null && s.reported && <small>{stamp(s.reported)}</small>}</td>
                </tr>)}</tbody>
              </table>
            </div>
            <small>{l('Later AAR uses the last newer FSM publication captured by each interval start. Times below values are AADC issue times. Gaps do not measure delay or TMI effectiveness.',
              'L’AAR ultérieur provient du dernier relevé FSM plus récent capté au début de chaque tranche ou avant. Les heures sous les valeurs indiquent l’émission AADC. Les écarts ne mesurent ni le retard ni l’efficacité des TMI.')}</small>
          </div>
          <div>
            <h3>TAF {result.wx.issued ? stamp(result.wx.issued):'—'} · METAR / SPECI</h3>
            {result.wx.taf && <p><code>{result.wx.taf}</code></p>}
            {result.wx.reports.map(m=><div className="arc-observation" key={m.at}>
              <b>{stamp(m.at)} · TAF {m.transition?'BECMG':m.forecast??'—'} · {m.report} {m.observed??'—'}</b>
              {!!m.overlays.length && <small>{m.overlays.join(' · ')}</small>}
              <code>{m.raw}</code>
            </div>)}
            <small>{l('The TAF in the selected snapshot is read at each subsequent observation time. TEMPO and PROB stay conditional.',
              'Le TAF de la capture sélectionnée est lu à l’heure de chaque observation ultérieure. TEMPO et PROB restent conditionnels.')}</small>
          </div>
        </div>
      </details>
    </>}
  </section>;
}
