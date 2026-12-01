// "Aviation dark" base map in the style of ForeFlight's: navy land, near-black water and lakes, dark rivers, faint
// dashed province/state lines and a brighter international border — nothing else, so weather, FIRs and tracks
// stand out. Drawn as vectors on one canvas from Natural Earth (public domain) bundled with the app: 1:10 m detail
// over North America and the North Atlantic (lon −170…−5, lat 15…84), 1:50 m for the rest of the world.
// The file (~0.7 MB compressed) is fetched only when this base map is chosen, then cached by the browser.
import L from 'leaflet';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import basemapUrl from '../assets/basemap-na.topo.json?url';

export const AVIATION_COLORS = { water: '#020e15', land: '#243e54', river: '#0b1b27', adm1: '#4d6d8a', adm0: '#a9bccd' } as const;

let topo: Promise<Topology> | null = null;
const load = () => (topo ??= fetch(basemapUrl).then(res => {
  if (!res.ok) throw new Error(`base map ${res.status}`);
  return res.json() as Promise<Topology>;
}).catch(e => { topo = null; throw e; }));

export function aviationBase(map: L.Map): { layer: L.LayerGroup; ready: Promise<void> } {
  if (!map.getPane('basemap')) {
    const pane = map.createPane('basemap');
    pane.style.zIndex = '150'; // under the weather / chart tiles (200) and every overlay
    pane.style.pointerEvents = 'none';
  }
  const renderer = L.canvas({ pane: 'basemap', padding: 0.5 });
  const group = L.layerGroup();
  const ready = load().then(t => {
    const fc = (k: string) => feature(t, t.objects[k] as GeometryCollection) as unknown as GeoJSON.FeatureCollection;
    const opts = (style: L.PathOptions, attribution?: string) => ({ pane: 'basemap', renderer, interactive: false, attribution, style } as L.GeoJSONOptions);
    const fill = (color: string): L.PathOptions => ({ stroke: false, fill: true, fillColor: color, fillOpacity: 1 });
    const C = AVIATION_COLORS;
    group.addLayer(L.geoJSON(fc('land50'), opts(fill(C.land), 'Base: Natural Earth')));
    group.addLayer(L.geoJSON(fc('land10'), opts(fill(C.land))));
    group.addLayer(L.geoJSON(fc('lakes50'), opts(fill(C.water))));
    group.addLayer(L.geoJSON(fc('lakes10'), opts(fill(C.water))));
    group.addLayer(L.geoJSON(fc('rivers'), opts({ fill: false, color: C.river, weight: 1.1, opacity: 0.95 })));
    group.addLayer(L.geoJSON(fc('adm1'), opts({ fill: false, color: C.adm1, weight: 0.8, opacity: 0.9, dashArray: '4 4' })));
    group.addLayer(L.geoJSON(fc('adm0'), opts({ fill: false, color: C.adm0, weight: 1.3, opacity: 0.85 })));
  });
  return { layer: group, ready };
}
