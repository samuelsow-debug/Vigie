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
  return {bounds,bbox:[sw.x,sw.y,ne.x,ne.y].map(Math.round).join(','),
    width:Math.max(1,Math.min(1400,x)),height:Math.max(1,Math.min(1000,y))};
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
      layer.once('load',()=>finish('ready')).once('error',()=>finish('error')).addTo(map.current!);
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
