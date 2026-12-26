import { useEffect, useState } from 'react';
import { hour, models, pivotal, type Model, type Forecast, type Sample } from '../../shared/modelForecast';
import { Icon } from '../ui';
import { usePersist } from '../store';
import './modelForecast.css';

const kinds = [
  ['Unknown','Indéterminé'], ['Rain','Pluie'], ['Thunderstorm','Orage'], ['Freezing rain','Pluie verglaçante'],
  ['Mixed / ice','Mixte / glace'], ['Snow','Neige'], ['Wet snow','Neige mouillée'], ['Rain and snow','Pluie et neige'],
  ['Ice pellets','Grésil'], ['Graupel','Neige roulée'], ['Hail','Grêle'], ['Drizzle','Bruine'],
  ['Freezing drizzle','Bruine verglaçante'], ['Small hail','Petite grêle'], ['Hail','Grêle'],
];
function colour(s: Sample) {
  if (!s.rate) return 'var(--muted)';
  if (s.types.some(x=>[3,8,12].includes(x))) return 'var(--warn)';
  return s.types.some(x=>[5,6,7].includes(x)) ? 'var(--info)' : 'var(--accent)';
}

export function ModelForecast({icao,tz,now}: {icao:string;tz:string;now:number}) {
  const {lang,timeMode,demo} = usePersist(s=>s.prefs);
  const fr = lang==='fr', l = (en:string, french:string) => fr?french:en;
  const [model,setModel] = useState<Model>('gfs');
  const [retry,setRetry] = useState(0);
  const [day,setDay] = useState('');
  const [answer,setAnswer] = useState<Forecast|null>(null);
  const [error,setError] = useState(false);
  const [loading,setLoading] = useState(true);
  const zone = timeMode==='utc'?'UTC':tz;
  const locale = fr?'fr-CA':'en-CA';
  const date = new Intl.DateTimeFormat(locale,{timeZone:zone,weekday:'short',day:'numeric',month:'short'});
  const time = new Intl.DateTimeFormat(locale,{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZoneName:'short'});
  const number = new Intl.NumberFormat(locale,{maximumFractionDigits:2});
  const fmt = (v:number) => v>0 && v<0.01 ? '<'+number.format(0.01) : number.format(v);
  const label = (s: Sample) => !s.rate ? l('Dry','Sec') : s.types.length
    ? s.types.map(x=>(kinds[x]??kinds[0])[fr?1:0]).join(' + ') : l('Precipitation','Précipitations');
  useEffect(()=>{ setDay(''); setAnswer(null); },[icao,model,demo]);
  useEffect(()=>{
    if (demo) return;
    const ctl = new AbortController();
    setError(false); setLoading(true);
    fetch('/api/wx?what=model&icao='+encodeURIComponent(icao)+'&model='+model,{signal:ctl.signal})
      .then(async res=>{
        if (!res.ok) throw Error();
        const d:Forecast = await res.json();
        if (d.model!==model || d.icao!==icao || !Array.isArray(d.samples) || !Number.isFinite(d.run)) throw Error();
        if (!ctl.signal.aborted) setAnswer(d);
      }).catch(()=>{ if (!ctl.signal.aborted) setError(true); })
      .finally(()=>{ if (!ctl.signal.aborted) setLoading(false); });
    const timer = window.setTimeout(()=>setRetry(x=>x+1),30*60000);
    return ()=>{ ctl.abort(); window.clearTimeout(timer); };
  },[icao,model,retry,demo]);
  const data = answer?.icao===icao && answer.model===model ? answer : null;
  const future = data?.samples.filter(s=>s.at>=now && s.at<now+168*hour) ?? [];
  const days = new Map<string,Sample[]>();
  for (const s of future) {
    const k = date.format(s.at);
    if (!days.has(k)) days.set(k,[]);
    days.get(k)!.push(s);
  }
  const selected = days.has(day)?day:date.format(future[0]?.at ?? now);
  const rows = days.get(selected)??[];
  const max = Math.max(1,...future.map(s=>s.rate));
  const last = future.at(-1);
  const heading = l('Precipitation forecast','Prévisions de précipitations');
  return <section className="model-fc" aria-label={heading}>
    <div className="mf-top"><strong>{heading} · {icao}</strong>
      <button className="btn btn-sm" disabled={demo||loading} onClick={()=>setRetry(x=>x+1)}>{l('Refresh','Actualiser')}</button>
    </div>
    <div className="mf-options" role="group" aria-label={l('Forecast model','Modèle de prévision')}>
      {models.map(m=><button key={m} aria-pressed={m===model} onClick={()=>setModel(m)}>
        <b>{m.toUpperCase()}</b>
        <small>{m==='gfs'?l('Global · 7 days','Mondial · 7 jours'):m==='rdps'?l('Canada · 84 h','Canada · 84 h'):m==='hrrr'?l('NWS · 3 km','NWS · 3 km'):l('Rapid · 13 km','Rapide · 13 km')}</small>
      </button>)}
    </div>
    {demo ? <p>{l('Switch off demo mode for model forecasts.','Désactivez le mode démo pour voir les prévisions des modèles.')}</p> : <>
      {loading && <p role="status">{l('Loading model…','Chargement du modèle…')}</p>}
      {!loading && (error || !last || data?.stale) && <p className="src-warn" role="status">{last
        ? l('Refresh failed. Previous run shown.','Actualisation impossible. Cycle précédent affiché.')
        : l('No forecast available. Retry or choose another model.','Prévisions indisponibles. Réessayez ou changez de modèle.')}</p>}
      {data && last && <>
        <div className="small muted">{model==='rdps'?'ECCC':'NOAA'} · {model.toUpperCase()} · {l('Run','Cycle')} {new Date(data.run).toISOString().slice(0,13).replace('T',' ')}Z
          <br/>{l('Through','Jusqu’au')} {date.format(last.at)} · {time.format(last.at)}</div>
        {model==='hrrr' && <p className="small muted">{l(
          'Hourly average for the hour ending at the time shown. Precipitation type at the end of that hour. HRRR via Unidata on a 2.5 km grid.',
          'Intensité moyenne sur l’heure qui se termine à l’heure affichée. Le type de précipitation est celui de fin d’heure. HRRR via Unidata sur une grille de 2,5 km.')}</p>}
        <div className="mf-days">{[...days].map(([k,list])=>{
          const peak = list.reduce((p,x)=>p.rate>=x.rate?p:x);
          return <button key={k} aria-pressed={selected===k} onClick={()=>setDay(k)}>
            <b>{k}</b><span className="mf-spark" aria-hidden="true">{list.map(s=><i key={s.at} style={{height:(s.rate?Math.max(12,s.rate/max*100):4)+'%',background:colour(s)}}/>)}</span>
            <small>{label(peak)}</small><small>{l('Peak','Max.')} {fmt(peak.rate)}</small>
          </button>;
        })}</div>
        <div className="mf-top"><strong>{selected}</strong><span className="small">{l('Liquid equivalent','Équivalent en eau')} · mm/h</span></div>
        {rows.map(s=><a key={s.at} className="mf-row" href={pivotal(model,data.run,s.at)} target="_blank" rel="noopener noreferrer"
          title={l('Open Pivotal Weather map','Ouvrir la carte Pivotal Weather')}>
          <span className="mono">{time.format(s.at)}</span>
          <span><span style={{color:colour(s)}}>{label(s)}</span>
            <span className="mf-track"><i style={{width:(s.rate?Math.max(1,s.rate/max*100):0)+'%',background:colour(s)}}/></span>
          </span><b className="mono">{fmt(s.rate)}</b><Icon.ext/>
        </a>)}
        <p className="small muted">{l('Tap a time for the Pivotal Weather map','Touchez une heure pour ouvrir la carte Pivotal Weather')}
          {model==='rap'||model==='hrrr'?l(' (simulated radar).',' (radar simulé).'):'.'} {model!=='gfs'&&l('The US map may omit parts of Canada.','La carte américaine peut exclure certaines régions du Canada.')}</p>
        <p className="small muted">{l('Nearest model grid point via Unidata. Peaks are sampled rates, not totals or snow depth. Check the TAF and official forecasts.',
          'Point de grille le plus proche via Unidata. Les maximums indiquent les intensités prévues aux heures affichées. Ils ne mesurent ni le cumul ni la hauteur de neige. Consultez le TAF et les prévisions officielles.')}</p>
      </>}
    </>}
  </section>;
}
