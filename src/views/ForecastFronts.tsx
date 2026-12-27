import { useEffect, useState, type RefObject } from 'react';
import L from 'leaflet';
import { colors, frontSymbols } from './frontSymbols';
import { frontTypes, nearestChart, type Chart, type FrontType } from '../../shared/fronts';

function FrontKey({type}:{type:FrontType}) {
  const {marks}=frontSymbols(type,[{x:0,y:0},{x:56,y:0}],56,24);
  return <svg aria-hidden="true" width="44" height="22" viewBox="0 -13 56 26">
    <path d="M0 0H56" stroke={colors[type]} strokeWidth="4"/>
    {type==='STNRY' && <path d="M28 0H56" stroke={colors.WARM} strokeWidth="4"/>}
    {marks.map(m=><path key={m.x} transform={`translate(${m.x} 0) rotate(${m.angle})`} fill={m.color} d={m.path}/>)}
  </svg>;
}

function drawFronts(map:L.Map,chart:Chart) {
  const {x:width,y:height}=map.getSize();
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox',`0 0 ${width} ${height}`);
  function path(d:string,attrs:Record<string,string>) {
    const el=document.createElementNS(svg.namespaceURI,'path');
    el.setAttribute('d',d);
    for (const [name,value] of Object.entries(attrs)) el.setAttribute(name,value);
    svg.appendChild(el);
  }
  for (const front of chart.fronts) {
    const points=front.points.map(p=>map.latLngToContainerPoint(p));
    const {marks,step}=frontSymbols(front.type,points,width,height);
    if (!step) continue;
    const d='M'+points.map(p=>p.x+' '+p.y).join('L');
    const line={fill:'none','stroke-linejoin':'round'};
    path(d,{...line,stroke:'white','stroke-width':'5','stroke-opacity':'0.85'});
    path(d,{...line,stroke:colors[front.type],'stroke-width':'3'});
    if (front.type==='STNRY') path(d,{...line,stroke:colors.WARM,'stroke-width':'3','stroke-dasharray':`0 ${step} ${step} 0`});
    for (const m of marks) {
      path(m.path,{transform:`translate(${m.x} ${m.y}) rotate(${m.angle})`,fill:m.color,
        stroke:'white','stroke-width':'1.8','paint-order':'stroke','stroke-linejoin':'round'});
    }
  }
  return L.svgOverlay(svg,map.getBounds(),{className:'mf-front-layer',interactive:false,zIndex:3}).addTo(map);
}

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
    let layer=drawFronts(m,chart);
    const redraw=()=>{layer.remove(); layer=drawFronts(m,chart);};
    m.on('moveend resize',redraw);
    return ()=>{m.off('moveend resize',redraw); layer.remove();};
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
      <FrontKey type={type}/>{labels[type]}
    </span>)}</div>}
    {enabled && !!exact?.length && <div className="mf-progs" aria-label={l('Front chart times','Heures des cartes de fronts')}>
      {exact.map(c=><button key={c.at} className="btn btn-sm" aria-pressed={c.at===at}
        onClick={()=>seek(times.indexOf(c.at))}>{stamp(c.at)}</button>)}
    </div>}
  </div>;
}
