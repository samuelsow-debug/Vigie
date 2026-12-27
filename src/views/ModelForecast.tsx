import { accumulation, snowBand, snowfall, winterImpacts } from '../../shared/snow';
import { lazy, Suspense, useEffect, useState } from 'react';
import { isHourlyFeed, models, pivotal, type Model, type Forecast, type Sample } from '../../shared/modelForecast';
import { Icon } from '../ui';
import { usePersist } from '../store';
import './modelForecast.css';

const ForecastMap = lazy(() => import('./ForecastMap'));

const kinds = [
  ['Unknown','Indéterminé'], ['Rain','Pluie'], ['Thunderstorm','Orage'], ['Freezing rain','Pluie verglaçante'],
  ['Mixed / ice','Mixte / glace'], ['Snow','Neige'], ['Wet snow','Neige mouillée'], ['Rain and snow','Pluie et neige'],
  ['Ice pellets','Grésil'], ['Graupel','Neige roulée'], ['Hail','Grêle'], ['Drizzle','Bruine'],
  ['Freezing drizzle','Bruine verglaçante'], ['Small hail','Petite grêle'], ['Hail','Grêle'],
];
function colour(s: Sample) {
  if (!s.rate && !s.snowCm) return 'var(--muted)';
  if (s.types.some(x=>[3,8,12].includes(x))) return 'var(--warn)';
  return s.types.some(x=>[5,6,7].includes(x)) ? 'var(--info)' : 'var(--accent)';
}

export function ModelForecast({icao,tz,now}: {icao:string;tz:string;now:number}) {
  const {lang,timeMode,demo} = usePersist(s=>s.prefs);
  const fr = lang==='fr', l = (en:string, french:string) => fr?french:en;
  const [model,setModel] = useState<Model>('gfs');
  const [retry,setRetry] = useState(0);
  const [showMap,setShowMap] = useState(false);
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
  const label = (s: Sample) => !s.rate && !s.snowCm ? l('Dry','Sec') : s.types.length
    ? s.types.map(x=>(kinds[x]??kinds[0])[fr?1:0]).join(' + ') : l('Precipitation','Précipitations');
  useEffect(()=>{ setDay(''); setStartAt(undefined); setAnswer(null); },[icao,model,demo]);
  useEffect(()=>{
    if (demo) return;
    const ctl = new AbortController();
    setError(false); setLoading(true);
    let timer: number;
    const load = (retryOnce:boolean) => fetch('/api/wx?what=model&icao='+encodeURIComponent(icao)+'&model='+model,{signal:ctl.signal})
      .then(async res=>{
        if (!res.ok) throw Error();
        const d:Forecast = await res.json();
        if (d.model!==model || d.icao!==icao || !Array.isArray(d.samples) || !d.samples.some(s=>s.at>=Date.now())
          || !(d.run===null ? Number.isFinite(d.retrieved) : !isHourlyFeed(model) && Number.isFinite(d.run))) throw Error();
        if (!ctl.signal.aborted) {
          setAnswer(d);
          setLoading(false);
          timer=window.setTimeout(()=>setRetry(x=>x+1),d.stale ? 60000 : 30*60000);
        }
      }).catch(()=>{
        if (ctl.signal.aborted) return;
        if (retryOnce) {
          timer=window.setTimeout(()=>load(false),5000);
          return;
        }
        setError(true); setLoading(false);
        timer=window.setTimeout(()=>setRetry(x=>x+1),5*60000);
      });
    load(true);
    return ()=>{ ctl.abort(); window.clearTimeout(timer); };
  },[icao,model,retry,demo]);
  const data = answer?.icao===icao && answer.model===model ? answer : null;
  const future = data?.samples.filter(s=>s.at>=now) ?? [];
  const days = new Map<string,Sample[]>();
  for (const s of future) {
    const k = date.format(s.at);
    if (!days.has(k)) days.set(k,[]);
    days.get(k)!.push(s);
  }
  const selected = days.has(day)?day:date.format(future[0]?.at ?? now);
  const rows = days.get(selected)??[];
  const hourly = data?.run===null;
  const subtitle = {
    gfs:l('Global · ≤16 days','Mondial · ≤16 jours'),rdps:'Canada · 84 h',rap:l('Rapid · 13 km','Rapide · 13 km'),
    hrrr:'NWS · 3 km',ecmwf:'IFS · 0.25°',gdps:'GEM · Canada',nbm:l('US blend','Synthèse US'),
  };
  const max = Math.max(1,...future.map(s=>s.rate));
  const [startAt,setStartAt] = useState<number>();
  const start = rows.find(s=>s.at===startAt)?.at ?? rows[0]?.at;
  const impact = winterImpacts(rows);
  const last = future.at(-1);
  const heading = l('Precipitation forecast','Prévisions de précipitations');
  return <section className="model-fc" aria-label={heading}>
    <div className="mf-top"><strong>{heading} · {icao}</strong>
      <button className="btn btn-sm" disabled={demo||loading} onClick={()=>setRetry(x=>x+1)}>{l('Refresh','Actualiser')}</button>
    </div>
    <div className="mf-options" role="group" aria-label={l('Forecast model','Modèle de prévision')}>
      {models.map(m=><button key={m} aria-pressed={m===model} onClick={()=>setModel(m)}>
        <b>{m.toUpperCase()}</b>
        <small>{subtitle[m]}</small>
      </button>)}
    </div>
    {demo ? <p>{l('Switch off demo mode for model forecasts.','Désactivez le mode démo pour voir les prévisions des modèles.')}</p> : <>
      {loading && <p role="status">{l('Loading model…','Chargement du modèle…')}</p>}
      {!loading && (error || !last || data?.stale) && <p className="src-warn" role="status">{last
        ? l('Refresh failed. Previous run shown.','Actualisation impossible. Cycle précédent affiché.')
        : model==='nbm' ? l('NBM unavailable here. Coverage is limited in Canada. Try GDPS or ECMWF.','NBM indisponible ici. Couverture limitée au Canada. Essayez GDPS ou ECMWF.')
        : l('No forecast available. Retry or choose another model.','Prévisions indisponibles. Réessayez ou changez de modèle.')}</p>}
      {data && last && <>
        <div className="small muted">{hourly
          ? <>{model.toUpperCase()} · <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a> · {l('Retrieved','Consulté le')} {new Date(data.retrieved!).toISOString().slice(0,16).replace('T',' ')}Z</>
          : <>{model==='rdps'?'ECCC':'NOAA'} · {model.toUpperCase()} · {l('Run','Cycle')} {new Date(data.run!).toISOString().slice(0,13).replace('T',' ')}Z</>}
          <br/>{l('Through','Jusqu’au')} {date.format(last.at)} · {time.format(last.at)}</div>
        <button className="btn" aria-expanded={showMap} onClick={()=>setShowMap(!showMap)}>
          {showMap ? l('Hide weather map','Masquer la carte météo') : l('Weather map & timeline','Carte météo et chronologie')}
        </button>
        {showMap && <Suspense fallback={<p>{l('Loading map…','Chargement de la carte…')}</p>}>
          <ForecastMap key={icao+model} data={data} future={future} date={date} time={time}
            label={label} fmt={fmt} l={l}/>
        </Suspense>}
        {!hourly && model==='hrrr' && <p className="small muted">{l(
          'Hourly average for the hour ending at the time shown. Precipitation type at the end of that hour. HRRR via Unidata on a 2.5 km grid.',
          'Intensité moyenne sur l’heure qui se termine à l’heure affichée. Le type de précipitation est celui de fin d’heure. HRRR via Unidata sur une grille de 2,5 km.')}</p>}
        <div className="mf-days">{[...days].map(([k,list])=>{
          const peak = list.reduce((p,x)=>x.rate>p.rate || (x.rate===p.rate && (x.snowCm??0)>(p.snowCm??0)) ? x : p);
          return <button key={k} aria-pressed={selected===k} onClick={()=>{setDay(k);setStartAt(undefined)}}>
            <b>{k}</b><span className="mf-spark" aria-hidden="true">{list.map(s=><i key={s.at} style={{height:(s.rate?Math.max(12,s.rate/max*100):s.snowCm?12:4)+'%',background:colour(s)}}/>)}</span>
            <small>{label(peak)}</small><small>{l('Peak','Max.')} {fmt(peak.rate)} mm/h</small>
          </button>;
        })}</div>
        <section className="mf-snow">
          <div className="mf-top">
            <strong>{l('Estimated fresh snow','Neige fraîche estimée')}</strong>
            <label>{l('From','À partir de')} <select value={start} onChange={e=>setStartAt(Number(e.target.value))}>
              {rows.map(s=><option key={s.at} value={s.at}>{time.format(s.at)}</option>)}
            </select></label>
          </div>
          <small>{selected} · {l('Windows can extend into the next day. A dash means incomplete coverage or uncertain precipitation type.',
            'Les cumuls peuvent inclure le lendemain. Un tiret indique des données incomplètes ou un type incertain.')}</small>
          <div className="mf-totals">{[3,6,12,24].map(h=>{
            const total = accumulation(future,model,start,h);
            return <div key={h}><small>{h} h</small><b>{total==null?'—':fmt(total)+' cm'}</b></div>;
          })}</div>
          {(impact.snow || impact.ice) && <div className="mf-impact">
            <strong>{l('Possible airport impacts','Effets possibles à l’aéroport')} · {selected}</strong>
            {impact.snow && <p>{l('Aircraft deicing and runway clearing may be needed. Visibility may drop.',
              'Dégivrage des avions et déneigement des pistes possibles. La visibilité pourrait baisser.')}</p>}
            {impact.peak>=2 && <p>{l('Faster buildup could require repeated clearing and delay departures.',
              'Une accumulation rapide pourrait nécessiter plusieurs passages et retarder les départs.')}</p>}
            {impact.wet && <p>{l('Wet snow may leave slush on paved surfaces.','La neige mouillée peut former de la neige fondante sur les surfaces revêtues.')}</p>}
            {impact.ice && <p>{l('Freezing precipitation or ice pellets may affect aircraft surfaces and runway braking.',
              'Les précipitations verglaçantes ou le grésil pourraient affecter les avions et le freinage sur piste.')}</p>}
            <small>{l('Planning only. Check METAR, TAF and runway reports.','Planification seulement. Vérifiez les METAR, TAF et comptes rendus de piste.')}</small>
          </div>}
          <details><summary>{hourly?l('Snow estimates and rate colours','Estimations et couleurs des intensités'):l('Snow ratios and rate colours','Ratios et couleurs des intensités')}</summary>
            {hourly ? <p>{l('Hourly snowfall from Open-Meteo, summed over complete windows. Values may be interpolated. Liquid and snow estimates can differ.',
              'Neige horaire fournie par Open-Meteo, cumulée sur les périodes complètes. Valeurs parfois interpolées. Les estimations de neige et d’eau peuvent différer.')}</p> : <>
            <p>{l('Approximate snow-to-water ratios use 2 m air temperature. Wet snow or ≥ 0 °C uses 5:1, ≤ −10 °C uses 15:1. Otherwise 10:1, including missing temperature.',
              'Ratios neige/eau approximatifs selon la température à 2 m. Neige mouillée ou ≥ 0 °C à 5:1, ≤ −10 °C à 15:1. Sinon 10:1, y compris sans température.')}</p>
            <p>{model==='hrrr'?l('Hourly water totals use the precipitation type at hour end.','Les cumuls horaires utilisent le type en fin d’heure.'):
              l('Estimated by interpolating between forecast rates. Short bursts may be missed.','Interpolation des intensités prévues. Les brèves averses peuvent passer inaperçues.')}</p></>}
            <p>{l('Before melting or settling. Rate colours are planning aids. Aviation intensity depends on visibility.',
              'Avant fonte ou tassement. Couleurs indicatives. En aviation, l’intensité dépend de la visibilité.')}</p>
            <span className="mf-low">&lt; 1</span> · <span className="mf-medium">1 – &lt; 2</span> · <span className="mf-high">≥ 2 cm/h</span>
          </details>
        </section>
        <div className="mf-top"><strong>{selected}</strong><span className="small">{l('Liquid equivalent','Équivalent en eau')} · mm/h</span></div>
        {rows.map(s=>{
          const snow = snowfall(s);
          const band = snowBand(snow?.cm??0);
          const Row = hourly ? 'div' : 'a';
          const link = !isHourlyFeed(model) && data.run!=null ? {
            href:pivotal(model,data.run,s.at),target:'_blank',rel:'noopener noreferrer',
            title:l('Open Pivotal Weather map','Ouvrir la carte Pivotal Weather'),
          } : {};
          return <Row key={s.at} className="mf-row" {...link}>

          <span className="mono">{time.format(s.at)}</span>
          <span><span style={{color:colour(s)}}>{label(s)}</span>
            {snow && snow.cm>0 ? <span className={'mf-rate mf-'+band}>
              <b>{fmt(snow.cm)} cm/h</b> · {band==='high'?l('High','Élevée'):band==='medium'?l('Medium','Moyenne'):l('Low','Faible')}
              <small>{snow.ratio>0 && snow.ratio+':1 · '}{s.tempC==null?l('No temperature','Temp. absente'):fmt(s.tempC)+' °C'}</small>
            </span> : null}
            <span className="mf-track"><i style={{width:(s.rate?Math.max(1,s.rate/max*100):0)+'%',background:colour(s)}}/></span>
          </span><b className="mono">{fmt(s.rate)}</b>{!hourly && <Icon.ext/>}
        </Row>})}
        {hourly ? <p className="small muted">{l(
          'Hourly amounts end at the displayed time. Check official forecasts and the TAF.',
          'Chaque cumul horaire se termine à l’heure affichée. Consultez les prévisions officielles et le TAF.')}</p> : <>
        <p className="small muted">{l('Tap a time for the Pivotal Weather map','Touchez une heure pour ouvrir la carte Pivotal Weather')}
          {model==='rap'||model==='hrrr'?l(' (simulated radar).',' (radar simulé).'):'.'} {model!=='gfs'&&l('The US map may omit parts of Canada.','La carte américaine peut exclure certaines régions du Canada.')}</p>
        <p className="small muted">{l('Nearest model grid point via Unidata. Peaks are sampled rates, not totals or snow depth. Check the TAF and official forecasts.',
          'Point de grille le plus proche via Unidata. Les maximums indiquent les intensités prévues aux heures affichées. Ils ne mesurent ni le cumul ni la hauteur de neige. Consultez le TAF et les prévisions officielles.')}</p></>}
      </>}
    </>}
  </section>;
}
