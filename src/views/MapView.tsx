// Map: observed radar vs model forecast on one compact time slider; airspace/charts; KML/KMZ with folder tree.
import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { kmlWithFolders } from '@tmcw/togeojson';
import JSZip from 'jszip';
import { del, get, set } from 'idb-keyval';
import type { AirportView } from '../derive';
import { useT } from '../i18n';
import { usePersist } from '../store';
import { Icon, Panel, useFmt } from '../ui';

const GEOMET = 'https://geo.weather.gc.ca/geomet';
const ESRI_FAA = 'https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services';
const WPC = 'https://mapservices.weather.noaa.gov/vector/rest/services/outlooks/natl_fcst_wx_chart/MapServer/export';

interface Dim { start: string; end: string; step: string; default: string | null }
interface WmsInfo { layer: string; time?: Dim | null; error?: string }

function expandTimes(d: Dim | null | undefined): number[] {
  if (!d) return [];
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?$/.exec(d.step);
  const stepMs = m ? ((Number(m[1] ?? 0) * 60) + Number(m[2] ?? 0)) * 60000 : 0;
  const a = Date.parse(d.start), b = Date.parse(d.end);
  if (!stepMs || isNaN(a) || isNaN(b)) return [];
  const out: number[] = [];
  for (let x = a; x <= b && out.length < 400; x += stepMs) out.push(x);
  return out;
}

// ---------------------------------------------------------------- KML storage
type KNode = { id: string; name: string; kind: 'folder' | 'feature'; children?: KNode[]; feature?: GeoJSON.Feature };
interface KmlFile { id: string; name: string; tree: KNode[]; count: number }

function toTree(node: any, path: string): KNode[] {
  const out: KNode[] = [];
  (node.children ?? []).forEach((c: any, i: number) => {
    const id = `${path}.${i}`;
    if (c.type === 'folder') out.push({ id, name: c.meta?.name ?? `Folder ${i + 1}`, kind: 'folder', children: toTree(c, id) });
    else if (c.type === 'Feature') out.push({ id, name: c.properties?.name ?? `Feature ${i + 1}`, kind: 'feature', feature: c });
  });
  return out;
}
const countFeatures = (n: KNode[]): number => n.reduce((a, x) => a + (x.kind === 'feature' ? 1 : countFeatures(x.children ?? [])), 0);

async function readKmlFile(file: File): Promise<KmlFile> {
  let text: string;
  if (/\.kmz$/i.test(file.name)) {
    const zip = await JSZip.loadAsync(file);
    const entry = Object.values(zip.files).find(f => /\.kml$/i.test(f.name) && !f.dir);
    if (!entry) throw new Error('no .kml inside KMZ');
    text = await entry.async('string');
  } else text = await file.text();
  const dom = new DOMParser().parseFromString(text, 'text/xml');
  if (dom.getElementsByTagName('parsererror').length) throw new Error('invalid KML');
  const tree = toTree(kmlWithFolders(dom), 'r');
  return { id: `${Date.now().toString(36)}-${file.name}`, name: file.name, tree, count: countFeatures(tree) };
}

function TreeNode({ n, on, toggle, depth = 0 }: { n: KNode; on: Set<string>; toggle: (id: string) => void; depth?: number }) {
  const [open, setOpen] = useState(depth < 1);
  const t = useT();
  return (
    <li>
      <div className="tn" style={{ paddingLeft: depth * 12 }}>
        {n.kind === 'folder' ? <button className={`tn-x${open ? ' open' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-label={n.name}><Icon.chevron /></button> : <span className="tn-x" />}
        <label><input type="checkbox" checked={on.has(n.id)} onChange={() => toggle(n.id)} /> {n.name}</label>
        {n.kind === 'folder' && <span className="muted small">{t('map.kmlFeatures', { n: countFeatures(n.children ?? []) })}</span>}
      </div>
      {n.kind === 'folder' && open && <ul>{n.children!.map(c => <TreeNode key={c.id} n={c} on={on} toggle={toggle} depth={depth + 1} />)}</ul>}
    </li>
  );
}

function collectVisible(nodes: KNode[], on: Set<string>, parentOn = false): GeoJSON.Feature[] {
  const out: GeoJSON.Feature[] = [];
  for (const n of nodes) {
    const vis = parentOn || on.has(n.id);
    if (n.kind === 'feature' && vis && n.feature) out.push(n.feature);
    if (n.kind === 'folder') out.push(...collectVisible(n.children ?? [], on, vis));
  }
  return out;
}

// ---------------------------------------------------------------- component

const LAYERS: Array<{ key: string; label: string; group: 'wx' | 'airspace'; timed?: 'obs' | 'fcst' }> = [
  { key: 'radar', label: 'map.radar', group: 'wx', timed: 'obs' },
  { key: 'radarSnow', label: 'map.radarSnow', group: 'wx', timed: 'obs' },
  { key: 'model', label: 'map.model', group: 'wx', timed: 'fcst' },
  { key: 'pressure', label: 'map.pressure', group: 'wx', timed: 'fcst' },
  { key: 'fronts', label: 'map.fronts', group: 'wx' },
  { key: 'airports', label: 'map.airports', group: 'airspace' },
  { key: 'artcc', label: 'map.artcc', group: 'airspace' },
  { key: 'firFaa', label: 'map.firFaa', group: 'airspace' },
  { key: 'ifrHigh', label: 'map.ifrHigh', group: 'airspace' },
  { key: 'ifrLow', label: 'map.ifrLow', group: 'airspace' },
];

export function MapView({ views }: { views: AirportView[] }) {
  const t = useT();
  const f = useFmt();
  const lp = usePersist(s => s.layerPrefs);
  const setLayer = usePersist(s => s.setLayer);
  const setLayerPrefs = usePersist(s => s.setLayerPrefs);
  const theme = usePersist(s => s.prefs.theme);
  const homeTz = usePersist(s => s.prefs.homeTz);
  const demo = usePersist(s => s.prefs.demo);
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layers = useRef<Record<string, L.Layer>>({});
  const [times, setTimes] = useState<{ obs: number[]; fcst: number[]; fcstLayer: string | null; err?: string }>({ obs: [], fcst: [], fcstLayer: null });
  const [idx, setIdx] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [files, setFiles] = useState<KmlFile[]>([]);
  const [kmlErr, setKmlErr] = useState<string | null>(null);
  const [labels, setLabels] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);

  // init map
  useEffect(() => {
    if (!box.current || map.current) return;
    const m = L.map(box.current, { center: [52, -92], zoom: 4, minZoom: 3, worldCopyJump: true, zoomControl: true, attributionControl: true });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 12, attribution: '© OpenStreetMap contributors' }).addTo(m);
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(box.current);
    return () => { ro.disconnect(); m.remove(); map.current = null; };
  }, []);

  // time dimensions from GeoMet (via API to avoid CORS on XML)
  useEffect(() => {
    if (demo) { setTimes({ obs: [], fcst: [], fcstLayer: null, err: 'demo' }); return; }
    let cancelled = false;
    fetch('/api/wms-times?layers=RADAR_1KM_RRAI,HRDPS.CONTINENTAL_RT,HRDPS.CONTINENTAL_PR,HRDPS.CONTINENTAL_PN').then(r => r.json()).then((j: { layers: WmsInfo[] }) => {
      if (cancelled) return;
      const by = Object.fromEntries(j.layers.map(l => [l.layer, l]));
      const obs = expandTimes(by.RADAR_1KM_RRAI?.time);
      const now = Date.now();
      const rt = expandTimes(by['HRDPS.CONTINENTAL_RT']?.time).filter(x => x > now);
      const pr = expandTimes(by['HRDPS.CONTINENTAL_PR']?.time).filter(x => x > now);
      const fcstLayer = rt.length ? 'HRDPS.CONTINENTAL_RT' : pr.length ? 'HRDPS.CONTINENTAL_PR' : null;
      const fcst = (rt.length ? rt : pr).slice(0, 36);
      setTimes({ obs, fcst, fcstLayer });
      setIdx(obs.length ? obs.length - 1 : 0);
    }).catch(e => !cancelled && setTimes({ obs: [], fcst: [], fcstLayer: null, err: String(e) }));
    return () => { cancelled = true; };
  }, [demo]);

  const all = useMemo(() => [...times.obs.map(x => ({ x, k: 'obs' as const })), ...times.fcst.map(x => ({ x, k: 'fcst' as const }))], [times]);
  const cur = idx != null ? all[Math.min(idx, all.length - 1)] : undefined;

  // base map dark filter
  const dark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    box.current?.classList.toggle('dark-tiles', lp.base === 'dark' || (lp.base === 'auto' && dark));
  }, [lp.base, dark]);

  // manage layers
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const want = (k: string) => Boolean(lp.on[k]);
    const ensure = (k: string, make: () => L.Layer) => {
      if (want(k)) { if (!layers.current[k]) { layers.current[k] = make(); layers.current[k].addTo(m); } }
      else if (layers.current[k]) { m.removeLayer(layers.current[k]); delete layers.current[k]; }
    };
    const wms = (layer: string, extra: Record<string, string> = {}) => L.tileLayer.wms(GEOMET, { layers: layer, format: 'image/png', transparent: true, version: '1.3.0', opacity: 0.72, attribution: 'ECCC MSC GeoMet', ...extra } as L.WMSOptions);
    ensure('radar', () => wms('RADAR_1KM_RRAI'));
    ensure('radarSnow', () => wms('RADAR_1KM_RSNO'));
    ensure('model', () => wms(times.fcstLayer ?? 'HRDPS.CONTINENTAL_RT', { opacity: '0.6' } as never));
    ensure('pressure', () => wms('HRDPS.CONTINENTAL_PN', { styles: 'SeaLevelPressure_4mb' } as never));
    ensure('fronts', () => {
      const Ex = L.TileLayer.extend({
        getTileUrl(c: L.Coords) {
          const size = 256, z = c.z, n = 20037508.342789244 * 2 / Math.pow(2, z);
          const minx = -20037508.342789244 + c.x * n, maxy = 20037508.342789244 - c.y * n;
          return `${WPC}?bbox=${minx},${maxy - n},${minx + n},${maxy}&bboxSR=3857&imageSR=3857&size=${size},${size}&layers=show:1,2&format=png32&transparent=true&f=image`;
        },
      });
      return new (Ex as unknown as new (u: string, o: L.TileLayerOptions) => L.TileLayer)('', { attribution: 'NOAA/NWS WPC', opacity: 0.9 });
    });
    ensure('ifrHigh', () => L.tileLayer(`${ESRI_FAA}/IFR_High/MapServer/tile/{z}/{y}/{x}`, { minZoom: 5, maxZoom: 10, maxNativeZoom: 10, opacity: 0.85, attribution: 'FAA AIS' }));
    ensure('ifrLow', () => L.tileLayer(`${ESRI_FAA}/IFR_AreaLow/MapServer/tile/{z}/{y}/{x}`, { minZoom: 5, maxZoom: 11, maxNativeZoom: 11, opacity: 0.85, attribution: 'FAA AIS' }));
    const boundary = (kind: 'ARTCC' | 'FIR', color: string) => {
      const g = L.geoJSON(undefined, { style: { color, weight: 1.4, fill: false, opacity: 0.85 }, onEachFeature: (ft, l) => l.bindTooltip(`${ft.properties?.IDENT ?? ''} ${ft.properties?.NAME ?? ''} ${ft.properties?.LEVEL_ ?? ''}`, { sticky: true }) });
      if (!demo) fetch(`/api/airspace?kind=${kind}`).then(r => r.json()).then(j => j.data && g.addData(j.data)).catch(() => {});
      return g;
    };
    ensure('artcc', () => boundary('ARTCC', '#7c3aed'));
    ensure('firFaa', () => boundary('FIR', '#0e7490'));
  }, [lp.on, times.fcstLayer, demo]);

  // time parameter on timed layers (radar only when time is observed; model only when forecast)
  useEffect(() => {
    const m = map.current;
    if (!m || !cur) return;
    const iso = new Date(cur.x).toISOString().replace('.000Z', 'Z');
    for (const k of ['radar', 'radarSnow']) {
      const l = layers.current[k] as L.TileLayer.WMS | undefined;
      if (!l) continue;
      if (cur.k === 'obs') { l.setParams({ TIME: iso } as never); l.setOpacity(0.72); } else l.setOpacity(0);
    }
    for (const k of ['model', 'pressure']) {
      const l = layers.current[k] as L.TileLayer.WMS | undefined;
      if (!l) continue;
      if (cur.k === 'fcst') { const hour = new Date(Math.round(cur.x / 3600_000) * 3600_000).toISOString().replace('.000Z', 'Z'); l.setParams({ TIME: hour } as never); l.setOpacity(k === 'model' ? 0.6 : 0.9); }
      else l.setOpacity(k === 'pressure' ? 0.9 : 0);
    }
  }, [cur?.x, cur?.k, lp.on]);

  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setIdx(i => { const n = times.obs.length; if (!n) return i; return i == null || i >= n - 1 ? 0 : i + 1; }), 700);
    return () => clearInterval(id);
  }, [playing, times.obs.length]);

  // airports markers
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (layers.current.__ap) { m.removeLayer(layers.current.__ap); delete layers.current.__ap; }
    if (!lp.on.airports) return;
    const g = L.layerGroup();
    for (const v of views) {
      if (!v.ap) continue;
      const cat = v.metar?.cat.cat ?? 'none';
      L.circleMarker([v.ap.lat, v.ap.lon], { radius: 7, className: `apm cat-${cat}`, weight: 2 })
        .bindTooltip(v.icao, { permanent: true, direction: 'right', className: 'ap-label', offset: [8, 0] })
        .bindPopup(`<b>${v.icao}</b> ${cat}<br>${v.arr.length ? 'ARR ' + v.arr.join(' ') : ''}${v.dep.length ? ' · DEP ' + v.dep.join(' ') : ''}`)
        .addTo(g);
    }
    g.addTo(m);
    layers.current.__ap = g;
  }, [views, lp.on.airports]);

  // follow the airport selected in the side menu
  const selected = usePersist(s => s.prefs.selected);
  const firstSel = useRef(true);
  useEffect(() => {
    const m = map.current;
    const ap = views.find(v => v.icao === selected)?.ap;
    if (!m || !ap) return;
    if (firstSel.current) { firstSel.current = false; return; } // keep the overview on first open
    m.flyTo([ap.lat, ap.lon], Math.max(m.getZoom(), 7), { duration: 0.6 });
  }, [selected, views]);

  // KML files
  useEffect(() => { (async () => { const ids: string[] = (await get('vigie.kml.index')) ?? []; const out: KmlFile[] = []; for (const id of ids) { const f = await get(`vigie.kml.${id}`); if (f) out.push(f as KmlFile); } setFiles(out); })().catch(() => {}); }, []);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (layers.current.__kml) { m.removeLayer(layers.current.__kml); delete layers.current.__kml; }
    const feats = files.flatMap(fl => collectVisible(fl.tree, new Set(lp.kmlOn[fl.id] ?? [])));
    if (!feats.length) return;
    const g = L.geoJSON({ type: 'FeatureCollection', features: feats } as GeoJSON.FeatureCollection, {
      style: ft => ({ color: (ft?.properties as Record<string, string>)?.stroke ?? '#e11d48', weight: Number((ft?.properties as Record<string, string>)?.['stroke-width'] ?? 1.6), fillOpacity: Number((ft?.properties as Record<string, string>)?.['fill-opacity'] ?? 0.08), fillColor: (ft?.properties as Record<string, string>)?.fill ?? '#e11d48' }),
      pointToLayer: (_ft, ll) => L.circleMarker(ll, { radius: 4 }),
      onEachFeature: (ft, l) => { const name = ft.properties?.name; if (name) l.bindTooltip(String(name), labels ? { permanent: true, direction: 'center', className: 'kml-label' } : { sticky: true }); },
    });
    g.addTo(m);
    layers.current.__kml = g;
  }, [files, lp.kmlOn, labels]);

  const onUpload = async (fl: FileList | null) => {
    if (!fl) return;
    setKmlErr(null);
    for (const file of Array.from(fl)) {
      try {
        const k = await readKmlFile(file);
        await set(`vigie.kml.${k.id}`, k);
        const ids: string[] = (await get('vigie.kml.index')) ?? [];
        await set('vigie.kml.index', [...ids, k.id]);
        setFiles(prev => [...prev, k]);
      } catch (e) { setKmlErr(`${file.name}: ${e instanceof Error ? e.message : String(e)}`); }
    }
  };
  const removeFile = async (id: string) => {
    await del(`vigie.kml.${id}`);
    const ids: string[] = (await get('vigie.kml.index')) ?? [];
    await set('vigie.kml.index', ids.filter(x => x !== id));
    setFiles(prev => prev.filter(x => x.id !== id));
    const { [id]: _, ...rest } = lp.kmlOn; setLayerPrefs({ kmlOn: rest });
  };
  const toggleNode = (fileId: string, nodeId: string) => {
    const s = new Set(lp.kmlOn[fileId] ?? []);
    if (s.has(nodeId)) s.delete(nodeId); else s.add(nodeId);
    setLayerPrefs({ kmlOn: { ...lp.kmlOn, [fileId]: [...s] } });
  };
  const [selName, setSelName] = useState('');
  const saveSel = () => {
    const n = selName.trim() || `${t('map.saved')} ${lp.saved.length + 1}`;
    setLayerPrefs({ saved: [...lp.saved.filter(x => x.name !== n), { name: n, on: { ...lp.on }, kml: { ...lp.kmlOn } }] });
    setSelName('');
  };

  const sliderLabel = cur ? `${cur.k === 'obs' ? t('map.observed') : t('map.forecast')} · ${f.time(new Date(cur.x).toISOString(), homeTz)}${cur.k === 'fcst' ? ` (+${Math.round((cur.x - Date.now()) / 3600_000)} h)` : ''}` : t('map.noTimes');
  const timedOn = LAYERS.some(l => l.timed && lp.on[l.key]);

  return (
    <Panel id="map" title={t('nav.map')} className="mappanel" actions={<button className="btn btn-quiet" onClick={() => setPanelOpen(!panelOpen)} aria-expanded={panelOpen}>{t('map.layers')}</button>}>
      <div className="mapwrap">
        <div ref={box} className="mapbox" role="application" aria-label={t('nav.map')} />
        {panelOpen && (
          <aside className="layerpanel">
            <h4>{t('map.grp.wx')}</h4>
            {LAYERS.filter(l => l.group === 'wx').map(l => (
              <label key={l.key} className="lyr"><input type="checkbox" checked={Boolean(lp.on[l.key])} onChange={e => setLayer(l.key, e.target.checked)} /><span>{t(l.label)}{l.timed && <span className={`tag ${l.timed === 'obs' ? 'tag-obs' : 'tag-fcst'}`}>{l.timed === 'obs' ? t('map.observed') : t('map.forecast')}</span>}</span></label>
            ))}
            <h4>{t('map.grp.airspace')}</h4>
            {LAYERS.filter(l => l.group === 'airspace').map(l => (
              <label key={l.key} className="lyr"><input type="checkbox" checked={Boolean(lp.on[l.key])} onChange={e => setLayer(l.key, e.target.checked)} /> {t(l.label)}</label>
            ))}
            <p className="small muted">{t('map.licence')}</p>
            <h4>{t('map.grp.kml')}</h4>
            <label className="btn upload">{t('map.upload')}<input type="file" accept=".kml,.kmz,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz" multiple onChange={e => { onUpload(e.target.files); e.target.value = ''; }} /></label>
            <p className="small muted">{t('map.kmlHelp')}</p>
            {kmlErr && <p className="note warn small">{kmlErr}</p>}
            {files.map(fl => (
              <div key={fl.id} className="kmlfile">
                <div className="kf-h"><b>{fl.name}</b> <span className="muted small">{t('map.kmlFeatures', { n: fl.count })}</span><button className="icon-btn" onClick={() => removeFile(fl.id)} title={t('map.kmlRemove')} aria-label={t('map.kmlRemove')}><Icon.x /></button></div>
                <ul className="tree">{fl.tree.map(n => <TreeNode key={n.id} n={n} on={new Set(lp.kmlOn[fl.id] ?? [])} toggle={id => toggleNode(fl.id, id)} />)}</ul>
              </div>
            ))}
            {files.length > 0 && <label className="lyr"><input type="checkbox" checked={labels} onChange={e => setLabels(e.target.checked)} /> Labels</label>}
            <h4>{t('map.saved')}</h4>
            <div className="savesel"><input value={selName} onChange={e => setSelName(e.target.value)} placeholder={t('map.saveName')} aria-label={t('map.saveName')} /><button className="btn btn-quiet" onClick={saveSel}>{t('map.save')}</button></div>
            <ul className="saved">
              {lp.saved.map((s, i) => (
                <li key={i}><button className="linkish" onClick={() => setLayerPrefs({ on: s.on, kmlOn: s.kml })}>{s.name}</button> <button className="icon-btn" onClick={() => setLayerPrefs({ saved: lp.saved.filter((_, k) => k !== i) })} aria-label="delete"><Icon.x /></button></li>
              ))}
            </ul>
          </aside>
        )}
        <div className={`timebar${timedOn ? '' : ' dim'}`}>
          <button className="icon-btn" onClick={() => setPlaying(!playing)} disabled={!times.obs.length} aria-label={playing ? t('map.pause') : t('map.play')} title={playing ? t('map.pause') : t('map.play')}>{playing ? '❚❚' : '▶'}</button>
          <div className="tb-track">
            <div className="tb-seg obs" style={{ flexGrow: Math.max(1, times.obs.length) }}><span>{t('map.observed')}</span></div>
            <div className="tb-seg fcst" style={{ flexGrow: Math.max(1, times.fcst.length) }}><span>{t('map.forecast')}</span></div>
            <input type="range" min={0} max={Math.max(0, all.length - 1)} value={idx ?? 0} onChange={e => { setPlaying(false); setIdx(Number(e.target.value)); }} aria-label="time" disabled={!all.length} />
          </div>
          <span className={`tb-label ${cur?.k ?? ''}`}>{timedOn ? sliderLabel : t('map.timeOff')}</span>
        </div>
        {cur?.k === 'fcst' && (lp.on.radar || lp.on.radarSnow) && <p className="map-note">{t('map.radarRange')}</p>}
      </div>
    </Panel>
  );
}
