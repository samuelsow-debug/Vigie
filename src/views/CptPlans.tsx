import { CYYZ_MODES } from '../../shared/mail';
import { useRef, useState } from 'react';
import type { DemandAirport } from '../../shared/aadc';
import type { HourCheck } from '../../shared/capacity';
import { blankRow, checkSheet, compare, csv, csvHeader, day, delta, fields, hh, interval, maxCsvBytes, parseSheet, type Row, type Sheet } from '../cpt';
import { useShift } from '../shift/Provider';
import { HUBS, usePersist } from '../store';
import { CptScreenshot, type ScreenshotControl } from './CptScreenshot';
import './cpt.css';

interface Props {
  icao:string; now:number; d:DemandAirport | null; hours?:HourCheck[]; fetched?:string;
  locked?: boolean;
}

export function CptPlans({icao, now, d, hours = [], fetched, locked}:Props) {
  const {l, cptSheets, setCptSheets, setCptAirport, open, selectCall, demo, ready} = useShift();
  const patch = usePersist(s=>s.patchPrefs);
  const screenshot = useRef<ScreenshotControl>(null);
  const [message, show] = useState('');
  const [text, paste] = useState('');
  const [entry, setEntry] = useState(false);
  const [clear, confirmClear] = useState(false);
  const sheet:Sheet = cptSheets[icao] ?? {date:day(now),rows:[]};
  const saved = !!sheet.reviewed;
  const {windows,error} = checkSheet(sheet,l);
  const lines = compare(windows,d,hours,now);
  const valid = windows.length>0;
  const gap = windows.filter(w=>!w.row);
  const update = (v:Sheet) => {
    setCptSheets(prev=>({...prev,[icao]:v}));
    confirmClear(false);
    show('');
  };
  const load = (input:string) => {
    try {
      if(new Blob([input]).size>maxCsvBytes) throw Error(l('CSV · Maximum 1 MB.', 'CSV · Maximum 1 Mo.'));
      const next=parseSheet(input,icao,l);
      screenshot.current?.select(null);
      update(next);
      paste('');
      setEntry(false);
    } catch(e) {show((e as Error).message);}
  };
  const edit = (i:number,key:keyof Row,value:string) => {
    update({date:sheet.date,rows:sheet.rows.map((r,j)=>i===j?{...r,[key]:value}:r)});
  };
  const file = async (f:File) => {
    if(f.type.startsWith('image/')) { screenshot.current?.select(f); show(''); return; }
    if(f.size>maxCsvBytes) { show(l('CSV · Maximum 1 MB.', 'CSV · Maximum 1 Mo.')); return; }
    try { load(await f.text()); } catch {show(l('Cannot open file.', 'Impossible de lire le fichier.'));}
  };
  const add = () => {
    const last=sheet.rows.at(-1);
    const row={...blankRow(),plan:'Plan '+String.fromCharCode(65+sheet.rows.length%26),
      fromZ:last?.untilZ || '',arrRwy:last?.arrRwy??'',depRwy:last?.depRwy??''};
    update({date:sheet.date,rows:[...sheet.rows,row]});
  };
  const saveCopy = () => {
    const url=URL.createObjectURL(new Blob([csv(icao,sheet)],{type:'text/csv;charset=utf-8'}));
    const link=document.createElement('a');
    link.href=url; link.download=icao+'-CPT-'+sheet.date+'.csv'; link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  const labels:Row={plan:l('Plan name','Nom du plan'),mode:'Mode',fromZ:l('From Z','Début Z'),untilZ:l('Until Z','Fin Z'),
    aar:'AAR',dep:'DEP',arrRwy:'ARR RWY',depRwy:'DEP RWY',wind:l('Wind','Vent'),mrs:'AMAN MRS',
    intervalSec:l('ARR interval (s)','Intervalle ARR (s)'),dpd:'RWY DPD',primary:l('Primary spacing','Espacement primaire'),
    secondary:l('Secondary spacing','Espacement secondaire')};
  function field(r:Row,i:number,k:keyof Row) {
    const time = k==='fromZ' || k==='untilZ';
    const numeric = ['aar','dep','mrs','intervalSec','primary','secondary','dpd'].includes(k);
    return <label key={k}>{labels[k]}<input list={icao==='CYYZ' && k==='mode' ? 'yyz-cpt-modes' : undefined} value={r[k]} aria-label={labels[k]+' '+(i+1)}
      inputMode={time?'numeric':numeric?'decimal':'text'} maxLength={time?4:50} placeholder={time?'HHMM':'—'}
      onChange={e=>edit(i,k,e.target.value)} /></label>;
  }
  if (!ready) return <p role="status">{l('Waiting for a protected session.', 'En attente d’une session protégée.')}</p>;
  return <section className="cpt" aria-label={l('CPT comparison','Comparaison CPT')}>
    {icao==='CYYZ' && <datalist id="yyz-cpt-modes">{CYYZ_MODES.map(m=><option key={m} value={m}/>)}</datalist>}
    <div className="cp-bar">
      <h3>{icao} · {l('Capacity plans','Plans de capacité')}</h3>
      <span className="cp-tag">{demo?'DEMO · ':''}CPT QA · {l('User input','Saisie utilisateur')}</span>
      <a href="https://app-cpt-qa-101.azurewebsites.net/" target="_blank" rel="noreferrer">{l('Open CPT','Ouvrir CPT')} ↗</a>
    </div>
    <div className="cp-bar">
      {!locked && <div className="cp-airports">
        {HUBS.map(id=><button key={id} className={'btn btn-sm'+(id===icao?' primary':'')} aria-pressed={id===icao}
          onClick={()=>{setCptAirport(id);patch({demandSel:id});}}>{id}{cptSheets[id]?.reviewed?' ✓':''}</button>)}
      </div>}
      <span className="muted">{saved ? sheet.date+' UTC' :
        <label>{l('Date','Date')} UTC <input type="date" value={sheet.date} onChange={e=>update({date:e.target.value,rows:sheet.rows})}/></label>}</span>
      {saved && <span className="cp-reviewed">{l('Reviewed','Vérifié')} · {hh(sheet.reviewed!)}Z</span>}
    </div>
    <p className="small muted">{l('Comparison only. Published rates and simulations stay unchanged. Entries stay in this tab until reload.',
      'Comparaison uniquement. Les taux publiés et les simulations restent inchangés. Les données restent dans cet onglet jusqu’au rechargement.')}</p>
    <CptScreenshot ref={screenshot} icao={icao} sheet={sheet} onUse={draft=>{
      update(draft); paste(''); setEntry(false);
    }}/>
    {!saved && <>
      <div className="cp-bar">
        <button className="btn btn-sm" disabled={sheet.rows.length>=40} onClick={add}>+ {l('Add period','Ajouter une période')}</button>
        <button className="btn btn-sm" aria-expanded={entry} onClick={()=>setEntry(!entry)}>{l('Import or paste','Importer ou coller')}</button>
        {sheet.rows.length>0 && <span className="cp-tag">{l('Awaiting review','À vérifier')}</span>}
      </div>
      {entry && <div className="cp-import">
        <b>{l('Import a Vigie CPT table','Importer un tableau CPT Vigie')}</b>
        <p>{l('Choose a CSV (up to 1 MB) or paste the header and rows below. Import replaces this airport’s draft.',
          'Choisissez un CSV (1 Mo max.) ou collez l’en-tête et les lignes. L’importation remplace le brouillon de cet aéroport.')}</p>
        <input type="file" aria-label="CSV" accept=".csv,.tsv,.txt,text/csv,image/png,image/jpeg,image/webp,image/heic,image/heif" onChange={e=>{
          const f=e.target.files?.[0];e.target.value='';if(f) void file(f);
        }}/>
        <details open>
          <summary>{l('Paste rows','Coller les lignes')}</summary>
          <code>{csvHeader}</code>
          <textarea rows={4} aria-label="CPT CSV" value={text} onChange={e=>paste(e.target.value)}/>
          <button className="btn btn-sm" disabled={!text.trim()} onClick={()=>load(text)}>{l('Load for review','Charger pour vérification')}</button>
        </details>
      </div>}
      {message && <p className="src-warn" role="alert">{message}</p>}
      {sheet.rows.map((r,i)=><div className="cp-row" key={i}>
        <div className="cp-inputs">
          {fields.slice(0,6).map(k=>field(r,i,k))}
          <button className="btn btn-sm" onClick={()=>update({date:sheet.date,rows:sheet.rows.filter((_,j)=>i!==j)})}
            aria-label={l('Remove period ','Supprimer la période ')+(i+1)}>×</button>
        </div>
        <details><summary>{l('Runways, wind and spacing','Pistes, vent et espacement')}{r.arrRwy && ' · ARR '+r.arrRwy}{r.depRwy && ' · DEP '+r.depRwy}{r.wind && ' · '+r.wind}</summary>
          <div className="cp-more">{fields.slice(6).map(k=>field(r,i,k))}</div>
        </details>
      </div>)}
      {sheet.rows.length>0 && error && <p className="src-warn" role="status">{error}</p>}
    </>}
    {valid && <>
      <div className="cp-strip" aria-label={l('Planning periods','Périodes de planification')}>
        {windows.map(w=><div key={w.from} className={w.row?'':'gap'} style={{flexGrow:(w.to-w.from)/60000}}>
          <span>{interval(w)}</span><strong>{w.row?.plan || l('No plan','Sans plan')}</strong>
          {w.row && <span>{w.row.mode} · AAR {+w.row.aar} · DEP {+w.row.dep}</span>}
        </div>)}
      </div>
      {gap.map(w=><p className="cp-warning" key={w.from}>{interval(w)} · {l('CPT gap. Confirm AAR and DEP.','Données CPT absentes. Confirmer AAR et DEP.')}</p>)}
      {windows.map(({row:r,from},i)=>{
        const prev=windows[i-1]?.row;
        if(!r || !prev || (+prev.aar===+r.aar && +prev.dep===+r.dep))return null;
        return <p className="cp-change" key={from}><b>{hh(from)}Z</b>
          {' · AAR '+ +prev.aar+(+prev.aar===+r.aar?l(' unchanged',' inchangé'):' → '+ +r.aar)}
          {' · DEP '+ +prev.dep+(+prev.dep===+r.dep?l(' unchanged',' inchangé'):' → '+ +r.dep+' ('+delta(+prev.dep,+r.dep)+'/h)')}</p>;
      })}
      <div className="cp-bar"><h4>{l('Rates per hour','Taux horaires')}</h4>
        <span className="small muted">{d && fetched?'AADC · '+hh(Date.parse(fetched))+'Z':l('AADC not current or unavailable','AADC périmé ou indisponible')}</span></div>
      <div className="cp-scroll" tabIndex={0}>
        <table><thead><tr><th>UTC</th><th>Plan</th><th>FSM AAR</th><th>CPT AAR</th><th>Vigie AAR</th><th>CPT DEP</th><th>Δ CPT−FSM</th>
          <th>{l('ARR / slots','ARR / capacité')}</th></tr></thead>
          <tbody>{lines.map(w=><tr key={w.from} className={!w.row?'cp-gap':w.from<=now && now<w.to?'cp-now':''}>
            <td>{interval(w)}</td><td>{w.row?.plan ?? l('Gap','Lacune')}</td>
            <td>{w.fsm??'—'}</td><td><b>{w.row?+w.row.aar:'—'}</b></td><td>{w.vigie??'—'}</td><td>{w.row?+w.row.dep:'—'}</td>
            <td>{w.row&&w.fsm!=null?delta(w.fsm,+w.row.aar):'—'}</td>
            <td className={w.demand!=null&&w.capacity!=null&&w.demand>w.capacity?'cp-warning':''}>
              {w.demand??'—'} / {w.capacity!=null?+w.capacity.toFixed(2):'—'}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p className="muted small">{l('FSM is the published hourly AAR. Vigie uses Capacity check. ARR / slots compares arrival demand with CPT capacity prorated for each interval. A dash means unavailable. Departure demand is not included.',
        'FSM indique l’AAR horaire publié. Vigie utilise le contrôle de capacité. ARR / capacité compare la demande d’arrivées à la capacité CPT au prorata de la période. Un tiret indique une valeur indisponible. La demande au départ est exclue.')}</p>
      {saved && <details><summary>{l('Runways, wind and spacing','Pistes, vent et espacement')}</summary>
        {sheet.rows.map(r=><p key={r.fromZ}><b>{r.plan}</b>{fields.slice(6).filter(k=>r[k]).map(k=>' · '+labels[k]+' '+r[k]).join('')}</p>)}</details>}
      <div className="cp-bar">
        {!saved ? <button className="btn primary" onClick={()=>{screenshot.current?.select(null);update({...sheet,reviewed:Date.now()});}}>{l('Mark as reviewed','Marquer comme vérifié')}</button> :
          <>
            <button className="btn" onClick={()=>update({...sheet,reviewed:undefined})}>{l('Edit plans','Modifier les plans')}</button>
            {!locked && <button className="btn" onClick={()=>{ selectCall(icao==='CYYZ'||icao==='CYUL'?'east':'national');open('brief');patch({view:'shift'}); }}>
              {l('Briefing notes','Notes du briefing')} <span aria-hidden="true">→</span></button>}
          </>}
        <button className="btn" onClick={saveCopy}>{l('Save CSV','Enregistrer CSV')}</button>
        {clear ? <><button className="btn" onClick={()=>update({date:day(now),rows:[]})}>{l('Confirm clear','Confirmer la suppression')}</button>
          <button className="btn" onClick={()=>confirmClear(false)}>{l('Cancel','Annuler')}</button></> :
          <button className="btn btn-quiet" onClick={()=>confirmClear(true)}>{l('Clear','Effacer')}</button>}
      </div>
      {saved && <p className="small muted">{l('In Briefing, choose Notes and select “Include CPT” for each relevant call. Only current or upcoming periods are offered.',
        'Dans Briefing, sélectionnez Notes et cochez « Inclure CPT » pour chaque appel. Seules les périodes en cours ou à venir sont proposées.')}</p>}
    </>}
  </section>;
}
