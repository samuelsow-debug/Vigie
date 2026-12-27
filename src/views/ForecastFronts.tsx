import { useEffect, useState, type RefObject } from 'react';
import L from 'leaflet';
import { frontTypes, nearestChart, type Chart } from '../../shared/fronts';

const colors = {COLD:'#1263dc',WARM:'#dd263c',OCFNT:'#913cc2',STNRY:'#1263dc'};
interface Props {
  map:RefObject<L.Map|null>;
  at:number;
  times:number[];
  seek:(i:number)=>void;
  stamp:(at:number)=>string;
  l:(en:string,fr:string)=>string;
}

export function ForecastFronts({map,at,times,seek,stamp,l}:Props) {
  const [enabled,setEnabled] = useState(true);
  const [charts,setCharts] = useState<Chart[]>();
  const [retry,setRetry] = useState(0);
  useEffect(()=>{
    const ctl = new AbortController();
    setCharts(undefined);
    fetch('/api/wx?what=fronts',{signal:ctl.signal}).then(async r=>{
      if (!r.ok) throw Error();
      const d = await r.json();
      if (!ctl.signal.aborted) setCharts(Array.isArray(d.charts)?d.charts:[]);
    }).catch(()=>{if (!ctl.signal.aborted) setCharts([]);});
    return ()=>ctl.abort();
  },[retry]);
  const chart = enabled && charts ? nearestChart(charts,at) : undefined;
  useEffect(()=>{
    const m = map.current;
    if (!m || !chart) return;
    const group = L.layerGroup().addTo(m);
    for (const {type,points} of chart.fronts) {
      const options = {interactive:false,smoothFactor:0,weight:3.5};
      L.polyline(points,{...options,color:'white',weight:6,opacity:0.85}).addTo(group);
      L.polyline(points,{...options,color:colors[type]}).addTo(group);
      if (type==='STNRY') L.polyline(points,{...options,color:colors.WARM,dashArray:'13 13'}).addTo(group);
    }
    return ()=>{group.remove();};
  },[map,chart]);
  const labels = {COLD:l('Cold','Froid'),WARM:l('Warm','Chaud'),OCFNT:l('Occluded','Occlus'),STNRY:l('Stationary','Stationnaire')};
  const exact = charts?.filter(c=>times.includes(c.at));
  return <div className="mf-fronts">
    <div className="mf-top">
      <label><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> {l('Surface fronts','Fronts de surface')} · NOAA WPC</label>
      {enabled && (chart ? <strong className={chart.at===at?'':'src-warn'}>
        {chart.at===at?l('Valid','Valide'):l('Nearest chart','Carte la plus proche')} · {stamp(chart.at)}
      </strong> : !charts ? <small>{l('Loading fronts…','Chargement des fronts…')}</small>
        : charts.length ? <small>{l('No chart within 3 h or beyond coverage','Aucune carte à ±3 h ou hors couverture')}</small>
        : <button className="btn btn-sm" onClick={()=>setRetry(x=>x+1)}>{l('Retry fronts','Réessayer les fronts')}</button>)}
    </div>
    {enabled && chart && <div className="mf-key">{frontTypes.map(type=><span key={type}>
      <i style={{background:type==='STNRY'?'linear-gradient(90deg,'+colors.COLD+' 50%,'+colors.WARM+' 50%)':colors[type]}}/>{labels[type]}
    </span>)}</div>}
    {enabled && !!exact?.length && <div className="mf-progs" aria-label={l('Front chart times','Heures des cartes de fronts')}>
      {exact.map(c=><button key={c.at} className="btn btn-sm" aria-pressed={c.at===at}
        onClick={()=>seek(times.indexOf(c.at))}>{stamp(c.at)}</button>)}
    </div>}
  </div>;
}
