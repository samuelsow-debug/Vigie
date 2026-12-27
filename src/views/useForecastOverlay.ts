import { useEffect, useRef, useState, type RefObject } from 'react';
import L from 'leaflet';
import { gridImage } from '../../shared/forecastOverlay';
import { isHourlyFeed, type Forecast } from '../../shared/modelForecast';

type Status = 'loading' | 'ready' | 'error';
interface Frame { layer:L.ImageOverlay; status:Status; dispose:()=>void }

function viewport(map:L.Map) {
  const bounds = map.getBounds();
  const sw = L.CRS.EPSG3857.project(bounds.getSouthWest());
  const ne = L.CRS.EPSG3857.project(bounds.getNorthEast());
  const {x,y} = map.getSize();
  const scale = Math.min(2,2400/Math.max(1,x),1600/Math.max(1,y));
  const metresPerPixel = (ne.x-sw.x)*Math.cos(map.getCenter().lat*Math.PI/180)/Math.max(1,x);
  return {bounds,metresPerPixel,bbox:[sw.x,sw.y,ne.x,ne.y].map(Math.round).join(','),
    width:Math.max(1,Math.round(x*scale)),height:Math.max(1,Math.round(y*scale))};
}

// Keep only the current image and one look-ahead. A late response must
// never paint over a different time, zoom level or viewport.
export function useForecastOverlay(map:RefObject<L.Map|null>, data:Forecast, at:number|undefined, next:number|undefined) {
  const frames = useRef(new Map<string,Frame>());
  const [view,setView] = useState<ReturnType<typeof viewport>>();
  const [,refresh] = useState(0);
  const [retry,setRetry] = useState(0);
  useEffect(()=>{
    const m = map.current!;
    const update = ()=>setView(viewport(m));
    update();
    m.on('moveend resize',update);
    return ()=>{
      m.off('moveend resize',update);
      frames.current.forEach(frame=>frame.dispose());
      frames.current.clear();
    };
  },[map]);

  function url(time?:number) {
    if (!view || time==null || data.run==null || isHourlyFeed(data.model)) return;
    return gridImage(data.model,data.run,time,view.bbox,view.width,view.height);
  }
  const current = url(at), ahead = url(next);
  const status = current ? frames.current.get(current)?.status ?? 'loading' : 'loading';
  useEffect(()=>{
    const cache = frames.current;
    for (const [key,frame] of cache) {
      if (key!==current && key!==ahead) { frame.dispose(); cache.delete(key); }
      else frame.layer.setOpacity(key===current && frame.status==='ready'?0.78:0);
    }
    if (!current || !view) return;
    function add(key:string) {
      if (cache.has(key)) return;
      const layer = L.imageOverlay(key,view!.bounds,{opacity:0,className:'mf-grid',attribution:'Unidata THREDDS'});
      function finish(value:Status) {
        if (cache.get(key)!==frame || frame.status!=='loading') return;
        window.clearTimeout(timeout);
        frame.status=value;
        refresh(n=>n+1);
      }
      const timeout = window.setTimeout(()=>finish('error'),20000);
      const frame:Frame = {layer,status:'loading',dispose:()=>{
        window.clearTimeout(timeout);
        layer.off('load').off('error').remove();
      }};
      cache.set(key,frame);
      // Soften cell edges at high zoom. Leave the source image, airport
      // values and vector fronts untouched. The user can show raw cells.
      const spacing = isHourlyFeed(data.model) ? 0 : {gfs:25000,rdps:10000,rap:13000,hrrr:2500}[data.model];
      const blur = Math.min(5,spacing/view!.metresPerPixel/5);
      layer.once('load',()=>finish('ready')).once('error',()=>finish('error')).addTo(map.current!);
      layer.getElement()?.style.setProperty('--mf-soften',blur.toFixed(2)+'px');
    }
    // Debounce dragging. Start preloading only after the visible request succeeds.
    const timer = window.setTimeout(()=>{
      add(current);
      if (ahead && status==='ready') add(ahead);
    },100);
    return ()=>window.clearTimeout(timer);
  },[map,current,ahead,view,status,retry]);

  return {status,reload:()=>{
    if (current) { frames.current.get(current)?.dispose(); frames.current.delete(current); }
    setRetry(n=>n+1);
  }};
}
