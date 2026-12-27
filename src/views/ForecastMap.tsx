import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ForecastFronts } from './ForecastFronts';
import { rateColors } from '../../shared/forecastOverlay';
import { useForecastOverlay } from './useForecastOverlay';
import { isHourlyFeed, type Forecast, type Sample } from '../../shared/modelForecast';
import { getAirport, type Airport } from '../airports';
import { activeAirports, usePersist } from '../store';
import { aviationBase, AVIATION_COLORS } from './MapBase';
import { expandTimes, type WmsInfo } from './wmsTimes';

interface Props {
  data: Forecast;
  future: Sample[];
  date: Intl.DateTimeFormat;
  time: Intl.DateTimeFormat;
  label: (s: Sample) => string;
  fmt: (n: number) => string;
  l: (en: string, fr: string) => string;
}

const radar = 'RADAR_1KM_RRAI';
const colors = ['#aabacc','#49e2ae','#80ccff','#ffb351','#485969'];
function category(s?: Sample) {
  if (!s) return 4;
  if (!s.rate && !s.snowCm) return 0;
  if (s.types.some(t=>[3,8,12].includes(t))) return 3;
  return s.types.some(t=>[5,6,7].includes(t)) ? 2 : 1;
}

export default function ForecastMap(props:Props) {
  const {data,l} = props;
  const [hd,setHd] = useState(false);
  const [regional,setRegional] = useState<Forecast|null>();
  useEffect(()=>{
    if (!hd) return;
    const ctl = new AbortController();
    setRegional(undefined);
    fetch('/api/wx?what=model&model=hrrr&grid=1&icao='+data.icao,{signal:ctl.signal})
      .then(async r=>{
        if (!r.ok) throw Error();
        const d:Forecast = await r.json();
        if (d.icao!==data.icao || d.model!=='hrrr' || !Number.isFinite(d.run) || d.stale ||
          !d.samples.some(s=>s.at>=Date.now())) throw Error();
        if (!ctl.signal.aborted) setRegional(d);
      }).catch(()=>{if (!ctl.signal.aborted) {setRegional(null); setHd(false);}});
    return ()=>ctl.abort();
  },[hd,data]);
  const future = regional?.samples.filter(s=>s.at>=Date.now());
  const active = hd && regional && future?.length ? regional : undefined;
  return <>
    {(data.model!=='hrrr' || data.run===null) && <div className="mf-top mf-detail">
      <button className="btn btn-sm" aria-pressed={!!active} onClick={()=>setHd(!hd)}>
        {active ? l('Back to ','Retour à ')+data.model.toUpperCase() : hd && regional===undefined
          ? l('Cancel loading HRRR','Annuler le chargement HRRR') : l('High resolution · HRRR','Haute résolution · HRRR')}
      </button>
      <small>{regional===null ? l('HRRR unavailable here. Original forecast shown.','HRRR indisponible ici. Prévision initiale affichée.')
        : l('Map only · 2.5 km grid · limited regional coverage','Carte seulement · grille de 2,5 km · couverture régionale limitée')}</small>
    </div>}
    <MapTimeline key={active?'regional':'original'} {...props} data={active??data} future={active?future!:props.future}/>
  </>;
}

function MapTimeline({data,future,date,time,label,fmt,l}:Props) {
  const prefs = usePersist(s=>s.prefs);
  const codes = [...new Set([data.icao,...activeAirports(prefs)])].join(',');
  const airports = useMemo(()=>codes.split(',').map(getAirport).filter((a):a is Airport=>!!a),[codes]);
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const [smooth,setSmooth] = useState(true);
  const [baseError,setBaseError] = useState(false);
  const [radarError,setRadarError] = useState(false);
  const [history,setHistory] = useState<number[]>();
  const [points,setPoints] = useState<Record<string,Sample[] | null>>({});
  const [selected,setSelected] = useState<number>();
  const [playing,setPlaying] = useState(false);
  const [focus,setFocus] = useState(data.icao);

  useEffect(()=>{
    const el = host.current!;
    const m = L.map(el,{scrollWheelZoom:false,maxZoom:11,minZoom:2});
    map.current = m;
    const base = aviationBase(m);
    base.layer.addTo(m);
    base.ready.catch(()=>{ if (map.current===m) setBaseError(true); });
    const observer = new ResizeObserver(()=>m.invalidateSize());
    observer.observe(el);
    return ()=>{ observer.disconnect(); base.layer.remove(); m.remove(); map.current=null; };
  },[]);
  function showAll() {
    map.current!.fitBounds(airports.map(a=>[a.lat,a.lon] as L.LatLngTuple),{padding:[42,45],maxZoom:7,animate:false});
  }
  function center(a:Airport) {
    map.current!.setView([a.lat,a.lon],6,{animate:false});
  }
  useEffect(()=>{ center(airports[0]); },[airports]);

  useEffect(()=>{
    const ctl = new AbortController();
    const signal = ctl.signal;
    setPoints({});
    setSelected(undefined);
    setPlaying(false);
    setHistory(undefined);
    fetch('/api/wms-times?layers='+radar,{signal}).then(r=>r.json())
      .then(({layers}:{layers:WmsInfo[]})=>{
        if (!signal.aborted) setHistory(expandTimes(layers.find(x=>x.layer===radar)?.time).filter(at=>at<=Date.now()));
      }).catch(()=>{ if (!signal.aborted) setHistory([]); });

    // Bound simultaneous point requests. Never combine runs or carry values across gaps.
    const queue = airports.slice(1);
    async function worker() {
      while (!signal.aborted && queue.length) {
        const {icao} = queue.shift()!;
        let samples: Sample[] | null = null;
        try {
          const r = await fetch('/api/wx?what=model&icao='+icao+'&model='+data.model+(data.model==='hrrr' && data.run!=null?'&grid=1':''),{signal});
          if (r.ok) {
            const d:Forecast = await r.json();
            if (d.icao===icao && d.model===data.model && d.run===data.run && !d.stale && Array.isArray(d.samples))
              samples=d.samples;
          }
        } catch { /* Missing coverage is displayed explicitly. */ }
        if (!signal.aborted) setPoints(prev=>({...prev,[icao]:samples}));
      }
    }
    for (let i=0;i<3;i++) void worker();
    return ()=>ctl.abort();
  },[airports,data]);

  const past = history ?? [];
  const frames = [...past,...future.map(s=>s.at)];
  const index = selected==null ? past.length : frames.indexOf(selected);
  const pos = index<0 ? past.length : index;
  const at = frames[pos];
  const observed = pos<past.length;
  const next = frames[pos+1];
  const grid = !observed && !isHourlyFeed(data.model) && data.run!=null;
  const overlay = useForecastOverlay(map,data,grid?at:undefined,grid && playing?next:undefined);
  useEffect(()=>{
    if (!playing) return;
    if (grid && overlay.status==='loading') return;
    if (!next || (grid && overlay.status==='error')) { setPlaying(false); return; }
    const timer = window.setTimeout(()=>setSelected(next),observed?1400:600);
    return ()=>window.clearTimeout(timer);
  },[playing,next,observed,grid,overlay.status]);

  useEffect(()=>{
    setRadarError(false);
    if (!observed) return;
    const layer = L.tileLayer.wms('https://geo.weather.gc.ca/geomet',{
      layers:radar,format:'image/png',transparent:true,version:'1.3.0',opacity:0.8,
      time:new Date(at).toISOString().replace('.000Z','Z'),attribution:'ECCC MSC GeoMet',
    } as L.WMSOptions);
    const fail = ()=>setRadarError(true);
    layer.on('tileerror',fail).addTo(map.current!);
    return ()=>{ layer.off('tileerror',fail).remove(); };
  },[observed,at]);

  const sample = (icao:string)=>icao===data.icao ? future[pos-past.length] : points[icao]?.find(s=>s.at===at);
  const current = airports.find(a=>a.icao===focus) ?? airports[0];
  const reading = sample(current.icao);
  useEffect(()=>{
    const group = L.layerGroup().addTo(map.current!);
    for (const a of airports) {
      const s = sample(a.icao);
      const active = current.icao===a.icao;
      const node = document.createElement('span');
      node.className='mf-pin'+(active?' active':'');
      node.style.backgroundColor=observed?'white':colors[category(s)];
      node.textContent=a.icao;
      if (!observed && !s) node.classList.add('missing');
      const icon = L.divIcon({html:node,className:'mf-icon',iconSize:[44,24]});
      L.marker([a.lat,a.lon],{icon,title:a.name,zIndexOffset:active?1000:0})
        .on('click',()=>setFocus(a.icao)).addTo(group);
    }
    return ()=>{ group.remove(); };
  },[airports,at,current,points,observed,data]);

  const stamp = (t:number)=>date.format(t)+' · '+time.format(t);
  function seek(i:number) { setPlaying(false); setSelected(frames[i]); }
  const missing = l('No data','Aucune donnée');
  const loading = Object.keys(points).length<airports.length-1;
  return <section className="mf-snow mf-map">
    <div className="mf-top">
      <strong>{observed ? l('Observed · Rain radar','Observations · Radar de pluie')
        : data.model.toUpperCase()+(grid?l(' · Precipitation',' · Précipitations'):l(' · Airport forecast',' · Prévisions aux aéroports'))}</strong>
      <b className="mono">{stamp(at)}</b>
    </div>
    {grid && <small>{data.model==='gfs'?'0.25°':data.model==='hrrr'?'2.5 km':data.model==='rdps'?'10 km':'13 km'}
      {' · '}{l('Run','Cycle')} {stamp(data.run!)}</small>}
    <div className="mf-canvas" ref={host} data-smooth={smooth} style={{background:AVIATION_COLORS.water}}/>
    {!observed && <ForecastFronts map={map} times={frames} at={at} seek={seek} stamp={stamp} l={l}/>}
    {grid && <div className="mf-scale">
      <div className="mf-top">
        <label><input type="checkbox" checked={smooth} onChange={e=>setSmooth(e.target.checked)}/> {l('Smooth shading','Lissage')}</label>
        <span>{l('Liquid equivalent','Équivalent en eau')} · mm/h</span>
        {overlay.status==='loading' && <small role="status">{l('Loading overlay…','Chargement de la couche…')}</small>}
        {overlay.status==='error' && <span role="alert">{l('Overlay unavailable','Couche indisponible')}{' '}
          <button className="btn btn-sm" onClick={overlay.reload}>{l('Retry','Réessayer')}</button></span>}
        {overlay.status==='ready' && <small>{data.model==='rdps'?'ECCC':'NOAA'} · Unidata</small>}
      </div>
      <div className="mf-bands" style={{backgroundImage:'linear-gradient(to right,'+rateColors.join(',')+')'}}>{Array.from({length:9},(_,i)=><span key={i}>
        {i===8?'≥':''}{fmt(2**(i-4))}
      </span>)}</div>
    </div>}
    {!observed && !grid && <small>{l('Airport data only. Continuous precipitation maps require a model grid.',
      'Données ponctuelles. La carte continue nécessite une grille du modèle.')}</small>}
    {baseError && <span role="status">{l('Base map unavailable','Fond de carte indisponible')}</span>}
    {observed ? <span>{radarError ? l('Radar tiles unavailable','Tuiles radar indisponibles') : 'ECCC MSC GeoMet · mm/h'}</span>
      : <div className="mf-key"><b>{l('Airports','Aéroports')}</b>{[l('Dry','Sec'),l('Rain / other','Pluie / autre'),l('Snow','Neige'),l('Freezing / ice','Verglas / glace'),missing]
        .map((name,i)=><span key={name}><i style={{background:colors[i]}}/>{name}</span>)}</div>}
    <div className="mf-top">
      <select aria-label={l('Inspect airport','Examiner un aéroport')} value={current.icao} onChange={e=>{setFocus(e.target.value);center(airports[e.target.selectedIndex]);}}>
        {airports.map(a=><option key={a.icao}>{a.icao}</option>)}
      </select>
      <button className="btn btn-sm" onClick={()=>center(current)}>{l('Center','Centrer')}</button>
      <button className="btn btn-sm" onClick={showAll}>{l('All airports','Tous les aéroports')}</button>
      {observed ? current.name : reading ? <strong>{label(reading)} · {fmt(reading.rate)} mm/h
        {reading.tempC!=null && ' · '+fmt(reading.tempC)+' °C'}</strong>
        : points[current.icao]===undefined ? l('Loading…','Chargement…') : missing}
    </div>
    <input type="range" min={0} max={frames.length-1} value={pos} aria-label={l('Weather time','Heure météo')}
      aria-valuetext={stamp(at)} onChange={e=>seek(Number(e.target.value))}/>
    <div className="mf-top">
      <button className="btn btn-sm" disabled={!past.length} onClick={()=>seek(0)}>{l('Radar','Radar')}</button>
      <button className="btn btn-sm" disabled={pos===0} aria-label={l('Previous','Précédent')} onClick={()=>seek(pos-1)}>◀</button>
      <button className="btn btn-sm" onClick={()=>{if (!next) setSelected(frames[0]); setPlaying(!playing);}}>
        {playing?'Pause':l('Play','Lecture')}</button>
      <button className="btn btn-sm" disabled={!next} aria-label={l('Next','Suivant')} onClick={()=>seek(pos+1)}>▶</button>
      <button className="btn btn-sm" onClick={()=>seek(past.length)}>{l('Forecast start','Début des prévisions')}</button>
    </div>
    <div className="mf-top"><small>{stamp(frames[0])}</small><small>{stamp(frames.at(-1)!)}</small></div>
    <small>{history && !past.length && l('Radar unavailable. ','Radar indisponible. ')}
      {loading && l('Loading airports… ','Chargement des aéroports… ')}
      {l('One step per available time. Forecast uncertainty increases with lead time.',
         'Un pas par heure disponible. L’incertitude augmente avec l’échéance.')}</small>
  </section>;
}
