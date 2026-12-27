import { expandTimes, type WmsInfo } from './wmsTimes';
// Map: observed radar vs model forecast on one compact time slider; airspace/charts; KML/KMZ with folder tree.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import './trafficUx.css';
import { kmlWithFolders } from '@tmcw/togeojson';
import { del, get, set } from 'idb-keyval';
import type { AirportView } from '../derive';
import { useMapTmis } from '../components/Tmi';
import { useT } from '../i18n';
import { useLive, usePersist } from '../store';
import { refreshDemand } from '../api';
import { BedpostsPanel, bedpostAirports, drawBedposts } from './MapBedposts';
import { drawRunways } from './MapRunways';
import { ADM_MIN_ZOOM, drawAdm } from './MapAdm';
import { loadAdm } from '../adm';
import type { AdmData } from '../../shared/aerodrome';
import { drawProcedures } from './MapProcedures';
import { NavLayer, NavPanel, navDate, navText, useNavData, type NavOpts } from './MapNav';
import { SectorLayer, SectorPanel, useSectorData } from './MapSectors';
import type { DemandAirport } from '../../shared/aadc';
import { getAirport, type Airport } from '../airports';
import { Icon, Panel, useFmt, useModeControlsLayers } from '../ui';
import { CA_FIRS, canadianFirs, extractKml, firAt, firFromName, repPoint, type FirCode, type FirPoly, type KmlPart } from '../kml';
import { demoTracks } from '../fixtures';
import type { Track, TrackSet } from '../../shared/tracks';
import { aviationBase } from './MapBase';
import { boundaryLabel, edgeLabelLayer, type Labelled } from './firLabels';
import { AIRSIT_URL, FLTPLAN_URL, adsbExchangeUrl, fr24Url, skyVectorUrl } from '../extLinks';
import { ProcPanel, type ProcFeed } from './ProcPanel';
import { AirSitWebsite } from './AirSitWebsite';
import { AirSitBadge, AirSitPanel, useAirSit, useAirSitMarkers } from './AirSit';
import { partitionTraffic } from '../../shared/airsit';
import { useAdsbExchange } from './useAdsbExchange';
import { createTrafficLayer, departureBlue, useTraffic } from './MapTraffic';
import { departureRoles } from './departures';
import { useTrafficTags } from './useTrafficTags';
import { watchTrafficLabels } from './trafficLabels';
import { openAircraftCard } from './Fr24Card';
import { ALL_MONITORED, useRoles } from './TrafficFlow';
import { esc, TRACE_MAX, TrailStore, demoPast, roleAirport, roleOf, showFilter, traceCandidates, type TraceResult, type TrafficAc } from '../../shared/traffic';
import { DEFAULT_TRAIL, FlightAwareArrivals, TrafficPanel, type TrailPre } from './TrafficPanel';
import { drawTracks, parsePasted, trackKey, TracksPanel, useTrackText, visibleSets, type DirFilter, type TracksFeed } from './MapTracks';

const GEOMET = 'https://geo.weather.gc.ca/geomet';
const ESRI_FAA = 'https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services';
const WPC = 'https://mapservices.weather.noaa.gov/vector/rest/services/outlooks/natl_fcst_wx_chart/MapServer/export';

// ---------------------------------------------------------------- KML storage
type KNode = { id: string; name: string; kind: 'folder' | 'feature'; children?: KNode[]; feature?: GeoJSON.Feature };
interface KmlFile { id: string; name: string; tree: KNode[]; count: number; fir?: FirCode | null; skipped?: string[] }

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

/** One map entry from one or more KML documents (a KMZ/ZIP with several KML gets one folder per document). */
function buildFile(name: string, parts: KmlPart[], skipped: string[]): KmlFile {
  const trees: Array<{ path: string; tree: KNode[] }> = [];
  parts.forEach((p, i) => {
    const dom = new DOMParser().parseFromString(p.text, 'text/xml');
    if (dom.getElementsByTagName('parsererror').length) { skipped.push(`${p.path} (invalid KML)`); return; }
    trees.push({ path: p.path, tree: toTree(kmlWithFolders(dom), `r${i}`) });
  });
  if (!trees.length) throw new Error(skipped.join('; ') || 'no KML');
  const tree = trees.length === 1 ? trees[0].tree : trees.map((x, i) => ({ id: `f${i}`, name: x.path.replace(`${name} › `, ''), kind: 'folder' as const, children: x.tree }));
  return { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}-${name}`, name, tree, count: countFeatures(tree), fir: null, skipped };
}

interface Added { name: string; blob: Blob }
/** Files from a folder (picker or drop) become one entry named after the folder. */
async function readAdded(items: Added[], groupName: string | null): Promise<{ files: KmlFile[]; skipped: string[] }> {
  const skipped: string[] = [];
  const files: KmlFile[] = [];
  if (groupName) {
    const parts: KmlPart[] = [];
    for (const it of items) { const r = await extractKml(it.name, it.blob); parts.push(...r.parts); skipped.push(...r.skipped); }
    if (parts.length) files.push(buildFile(groupName, parts, skipped));
    return { files, skipped };
  }
  for (const it of items) {
    const r = await extractKml(it.name, it.blob);
    skipped.push(...r.skipped);
    if (r.parts.length) { try { files.push(buildFile(it.name, r.parts, skipped)); } catch (e) { skipped.push(`${it.name} (${e instanceof Error ? e.message : e})`); } }
  }
  return { files, skipped };
}

/** Walk a dropped folder (DataTransfer entries API). */
async function entryFiles(entry: any, prefix = ''): Promise<Added[]> {
  if (entry.isFile) return [{ name: prefix + entry.name, blob: await new Promise<File>((res, rej) => entry.file(res, rej)) }];
  if (!entry.isDirectory) return [];
  const reader = entry.createReader();
  const all: any[] = [];
  for (;;) { const batch: any[] = await new Promise((res, rej) => reader.readEntries(res, rej)); if (!batch.length) break; all.push(...batch); }
  const out: Added[] = [];
  for (const e of all) out.push(...(await entryFiles(e, `${prefix}${entry.name}/`)));
  return out;
}

/** FIR of every feature: manual file assignment › FIR named in the file/folder (or a code in the feature name) › location. */
function firOfFeatures(fl: KmlFile, polys: FirPoly[] | null): Map<string, FirCode | 'PENDING'> {
  const out = new Map<string, FirCode | 'PENDING'>();
  const walk = (nodes: KNode[], inherited: FirCode | null) => {
    for (const n of nodes) {
      if (n.kind === 'folder') walk(n.children ?? [], firFromName(n.name, true) ?? inherited);
      else {
        const named = fl.fir ?? firFromName(n.name, false) ?? inherited;
        out.set(n.id, named ?? (polys ? firAt(repPoint(n.feature?.geometry as never), polys) ?? 'OTHER' : 'PENDING'));
      }
    }
  };
  walk(fl.tree, firFromName(fl.name, true));
  return out;
}

function prune(nodes: KNode[], keep: (id: string) => boolean): KNode[] {
  const out: KNode[] = [];
  for (const n of nodes) {
    if (n.kind === 'feature') { if (keep(n.id)) out.push(n); }
    else { const c = prune(n.children ?? [], keep); if (c.length) out.push({ ...n, children: c }); }
  }
  return out;
}

function TreeNode({ n, on, toggle, depth = 0, openDepth = 1 }: { n: KNode; on: Set<string>; toggle: (id: string) => void; depth?: number; openDepth?: number }) {
  const [open, setOpen] = useState(depth < openDepth);
  const t = useT();
  return (
    <li>
      <div className="tn" style={{ paddingLeft: depth * 12 }}>
        {n.kind === 'folder' ? <button className={`tn-x${open ? ' open' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-label={n.name}><Icon.chevron /></button> : <span className="tn-x" />}
        <label><input type="checkbox" checked={on.has(n.id)} onChange={() => toggle(n.id)} /> {n.name}</label>
        {n.kind === 'folder' && <span className="muted small">{(countFeatures(n.children ?? []) === 1 ? t('map.kmlFeature1') : t('map.kmlFeatures', { n: countFeatures(n.children ?? []) }))}</span>}
      </div>
      {n.kind === 'folder' && open && <ul>{n.children!.map(c => <TreeNode key={c.id} n={c} on={on} toggle={toggle} depth={depth + 1} openDepth={openDepth} />)}</ul>}
    </li>
  );
}

/** A feature is drawn when it, or a folder above it, is ticked in the file view; when its FIR is ticked; or when it
 *  (or a folder above it) is ticked inside its FIR in the FIR view. */
function collectVisible(fl: KmlFile, onIds: Set<string>, firOn: Set<string>, firNodes: Set<string>, firs: Map<string, string>): GeoJSON.Feature[] {
  const out: GeoJSON.Feature[] = [];
  const walk = (nodes: KNode[], anc: string[], parentOn: boolean) => {
    for (const n of nodes) {
      const on = parentOn || onIds.has(n.id);
      if (n.kind === 'feature' && n.feature) {
        const fir = firs.get(n.id) ?? 'OTHER';
        if (on || firOn.has(fir) || [...anc, n.id].some(id => firNodes.has(`${fir}|${id}`))) out.push(n.feature);
      }
      if (n.kind === 'folder') walk(n.children ?? [], [...anc, n.id], on);
    }
  };
  walk(fl.tree, [], false);
  return out;
}

// ---------------------------------------------------------------- component

/** Default opacity per raster layer (the user can change each one; kept in this browser). */
const OPACITY_DEFAULT: Record<string, number> = { radar: 0.72, radarSnow: 0.72, model: 0.6, pressure: 0.9, fronts: 0.9, ifrHigh: 0.85, ifrLow: 0.85 };

type Grp = 'wx' | 'ops' | 'live' | 'charts';
/** Layers by group, in panel order. Labels are short (map.l.<key>); the source line (map.s.<key>) shows when the layer is on. */
const LAYERS: Array<{ key: string; group: Grp; timed?: 'obs' | 'fcst'; src?: boolean }> = [
  { key: 'radar', group: 'wx', timed: 'obs', src: true },
  { key: 'radarSnow', group: 'wx', timed: 'obs', src: true },
  { key: 'model', group: 'wx', timed: 'fcst', src: true },
  { key: 'pressure', group: 'wx', timed: 'fcst', src: true },
  { key: 'fronts', group: 'wx', src: true },
  { key: 'airports', group: 'ops', src: true },
  { key: 'runways', group: 'ops' },
  { key: 'adm', group: 'ops', src: true },
  { key: 'procs', group: 'ops', src: true },
  { key: 'bedposts', group: 'ops' },
  { key: 'airsit', group: 'live' },
  { key: 'traffic', group: 'live', src: true },
  { key: 'nat', group: 'live', src: true },
  { key: 'artcc', group: 'charts', src: true },
  { key: 'firFaa', group: 'charts', src: true },
  { key: 'sectors', group: 'charts', src: true },
  { key: 'nav', group: 'charts', src: true },
  { key: 'ifrHigh', group: 'charts', src: true },
  { key: 'ifrLow', group: 'charts', src: true },
];
const layerText = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const layerTerms: Record<string, string> = {
  traffic: 'adsb adsb.lol adsb.fi opensky', procs: 'sid star approach', runways: 'rwy', nav: 'waypoints fixes vor ndb',
  airports: 'metar flight category', radar: 'rain', radarSnow: 'snow', model: 'HRDPS', pressure: 'mslp',
};
const GROUPS: Grp[] = ['wx', 'ops', 'live', 'charts'];
const OpacityRow = ({ k, label, value, set, t }: { k: string; label: string; value: number; set: (k: string, v: number) => void; t: (key: string) => string }) => (
  <div className="opac" title={t('map.opacity')}>
    <span className="small muted">{t('map.opacity')}</span>
    <input type="range" min={10} max={100} step={5} value={Math.round(value * 100)} onChange={e => set(k, Number(e.target.value) / 100)} aria-label={`${t('map.opacity')} — ${label}`} />
    <output className="small mono">{Math.round(value * 100)}%</output>
  </div>
);

const AIRPORT_ZOOM = 10; // First zoom level that includes individual runway designators.

export function MapView({ views, focusIcao }: { views: AirportView[]; focusIcao?: string }) {
  const t = useT();
  const scope = useMemo(() => focusIcao ? views.filter(v => v.icao === focusIcao) : views, [views, focusIcao]);
  const airport = focusIcao ? scope[0]?.ap : null;
  if (focusIcao && !airport) return <p className="empty">{focusIcao} · {t('nav.map')} {t('unavailable')}</p>;
  return <MapCanvas key={focusIcao} airport={airport} views={scope} />;
}

function MapCanvas({ views, airport }: { views: AirportView[]; airport?: Airport | null }) {
  const t = useT();
  const f = useFmt();
  const focusIcao = airport?.icao;
  const stored = usePersist(s => s.layerPrefs);
  const saveLayer = usePersist(s => s.setLayer);
  const savePrefs = usePersist(s => s.setLayerPrefs);
  // The airport map borrows the active overlays. Its presentation is temporary,
  // while explicit edits to saved selections, fixes and tracks still persist.
  const [local, update] = useState<Partial<typeof stored>>(() => focusIcao ? {
    on: { ...stored.on, airports: true, runways: true }, beforePreset: undefined, panel: false,
  } : {});
  const lp = focusIcao ? { ...stored, ...local } : stored;
  const setLayerPrefs: typeof savePrefs = patch => {
    if (!focusIcao || 'saved' in patch || 'fixPos' in patch || 'bpLists' in patch || 'pastedTracks' in patch) savePrefs(patch);
    else update(prev => ({ ...prev, ...patch }));
  };
  const setLayer: typeof saveLayer = focusIcao ? (key, on) => setLayerPrefs({ on: { ...lp.on, [key]: on } }) : saveLayer;
  const theme = usePersist(s => s.prefs.theme);
  const homeTz = usePersist(s => airport?.tz ?? s.prefs.homeTz);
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
  const [firPolys, setFirPolys] = useState<FirPoly[] | null>(null);
  const [firErr, setFirErr] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [openFirs, setOpenFirs] = useState<Set<string>>(new Set());
  const [kmlMsg, setKmlMsg] = useState<string | null>(null);
  const simple = usePersist(s => s.prefs.experience === 'essential');
  const modeControlsLayers = useModeControlsLayers();
  const panelOpen = lp.panel ?? (!simple && modeControlsLayers);
  const setPanelOpen = (open: boolean) => setLayerPrefs({ panel: open });
  const [extOpen, setExtOpen] = useState(false);
  const [layerQuery, setLayerQuery] = useState('');
  const [activeOnly, setActiveOnly] = useState(false);
  const [folded, setFolded] = useState<string[]>([]);
  const layerBody = useRef<HTMLDivElement>(null);
  const resetFilter = (query = '', active = false) => {
    setLayerQuery(query);
    setActiveOnly(active);
    setFolded([]);
    if (layerBody.current) layerBody.current.scrollTop = 0;
  };
  const ext = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!extOpen) return;
    const dismiss = (e: PointerEvent) => { if (!ext.current?.contains(e.target as Node)) setExtOpen(false); };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setExtOpen(false);
      ext.current?.querySelector('button')?.focus();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [extOpen]);
  const siteId = focusIcao ? 'focus-airsit-website' : 'airsit-website';
  const [canadaRequest, setCanadaRequest] = useState(0);
  const canadaTraffic = canadaRequest > 0 && !demo && !!lp.on.traffic;
  useEffect(() => { if (!lp.on.traffic || demo) setCanadaRequest(0); }, [lp.on.traffic, demo]);
  const [website, setWebsite] = useState(() => !focusIcao && !demo && new URLSearchParams(location.search).get('view') === 'airsit');
  const [directSite, setDirectSite] = useState(false);
  const [wide, setWide] = useState(false);
  const webButton = useRef<HTMLButtonElement>(null);
  const closeWebsite = () => {
    setWebsite(false);
    setDirectSite(false);
    setWide(false);
    webButton.current?.focus();
  };
  useEffect(() => { if (demo) { setDirectSite(false); setWebsite(false); setWide(false); } }, [demo]);
  const baseTiles = useRef<L.TileLayer | null>(null);
  const aviLayer = useRef<L.LayerGroup | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [baseErr, setBaseErr] = useState(false);
  const [trk, setTrk] = useState<TracksFeed | null>(null);
  const [trkLoading, setTrkLoading] = useState(false);
  const [trkTick, setTrkTick] = useState(0);
  const tx = useTrackText();
  const txRef = useRef(tx);
  txRef.current = tx;
  const lang = usePersist(s => s.prefs.lang);
  const timeMode = usePersist(s => s.prefs.timeMode);
  const opOf = (k: string) => lp.opacity?.[k] ?? OPACITY_DEFAULT[k] ?? 1;

  // Explicit action only. A changing feed should never pull a controller's map away from their position.
  const monitored = views.flatMap(v => v.ap ? [L.latLng(v.ap.lat, v.ap.lon)] : []);
  const fitAirports = (m: L.Map) => {
    if (!monitored.length) return;
    m.fitBounds(L.latLngBounds(monitored), {
      paddingTopLeft: [24, 76], paddingBottomRight: [28, 94], maxZoom: 9, animate: false,
    });
  };

  // init map
  useEffect(() => {
    if (!box.current || map.current) return;
    // reopen where the user left the map (kept in this browser)
    const { prefs, layerPrefs } = usePersist.getState();
    const follow = layerPrefs.follow && getAirport(prefs.selected);
    const v = airport ? { ...airport, zoom: AIRPORT_ZOOM }
      : follow ? { ...follow, zoom: Math.max(layerPrefs.view?.zoom ?? 7, 7) } : layerPrefs.view;
    const m = L.map(box.current, { center: v ? [v.lat, v.lon] : [52, -92], zoom: v?.zoom ?? 4, minZoom: box.current.clientWidth < 515 ? 2 : 3, worldCopyJump: true, zoomControl: true, attributionControl: true });
    if (!v && !layerPrefs.saved.length && monitored.length > 1 && layerPrefs.on.airports) fitAirports(m);
    if (!airport) m.on('moveend', () => { const c = m.getCenter(); usePersist.getState().setLayerPrefs({ view: { lat: Math.round(c.lat * 1e4) / 1e4, lon: Math.round(c.lng * 1e4) / 1e4, zoom: m.getZoom() } }); });
    // OSM stays the bottom tile layer (zIndex 0) and is marked so the dark theme can filter it alone
    baseTiles.current = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 12, attribution: '© OpenStreetMap contributors', className: 'base-osm', zIndex: 0 }).addTo(m);
    map.current = m;
    setMapReady(true);
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(box.current);
    const stopLabels = watchTrafficLabels(m);
    return () => { stopLabels(); ro.disconnect(); m.remove(); map.current = null; baseTiles.current = null; aviLayer.current = null; setMapReady(false); };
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

  // base map: OpenStreetMap (light, or inverted for the dark theme) or the vector "aviation dark" map
  const dark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  const base = lp.base ?? 'auto';
  // Demo uses the bundled map. For live operations offer a manual fallback on failed street tiles.
  const [tileError, setTileError] = useState(false);
  const localBase = base === 'aviation' || (base === 'auto' && demo);
  const darkMap = localBase || base === 'dark' || (base === 'auto' && dark);
  const departureColor = departureBlue(darkMap);
  useEffect(() => {
    const m = map.current, el = box.current;
    if (!m || !el) return;
    const aviation = localBase;
    el.classList.toggle('dark-tiles', !aviation && darkMap);
    el.classList.toggle('dark-map', darkMap);
    el.classList.toggle('map-aviation', aviation);
    setTileError(false);
    if (aviation) {
      if (baseTiles.current && m.hasLayer(baseTiles.current)) m.removeLayer(baseTiles.current);
      if (!aviLayer.current) {
        const { layer, ready } = aviationBase(m);
        aviLayer.current = layer;
        setBaseErr(false);
        ready.catch(() => { setBaseErr(true); aviLayer.current = null; });
      }
      if (!m.hasLayer(aviLayer.current)) aviLayer.current.addTo(m);
    } else {
      if (aviLayer.current && m.hasLayer(aviLayer.current)) m.removeLayer(aviLayer.current);
      const tiles = baseTiles.current;
      if (!tiles) return;
      const failed = () => setTileError(true);
      const recovered = () => {
        if (el.querySelector('.base-osm .leaflet-tile-loaded')) setTileError(false);
      };
      tiles.on('tileerror', failed).on('load', recovered);
      if (!m.hasLayer(tiles)) tiles.addTo(m);
      return () => { tiles.off('tileerror', failed).off('load', recovered); };
    }
  }, [base, darkMap, mapReady, localBase]);
  // open the current view in an outside viewer (read at click time, so the link follows the map)
  const openExt = (e: React.MouseEvent<HTMLAnchorElement>, make: (lat: number, lon: number, z: number) => string) => {
    const m = map.current;
    if (!m) return;
    const c = m.getCenter();
    e.currentTarget.href = make(c.lat, c.lng, m.getZoom());
  };

  // manage layers
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const want = (k: string) => Boolean(lp.on[k]);
    const ensure = (k: string, make: () => L.Layer) => {
      if (want(k)) { if (!layers.current[k]) { layers.current[k] = make(); layers.current[k].addTo(m); } }
      else if (layers.current[k]) { m.removeLayer(layers.current[k]); delete layers.current[k]; }
    };
    const wms = (layer: string, k: string, extra: Record<string, string> = {}) => L.tileLayer.wms(GEOMET, { layers: layer, format: 'image/png', transparent: true, version: '1.3.0', opacity: opOf(k), attribution: 'ECCC MSC GeoMet', ...extra } as L.WMSOptions);
    ensure('radar', () => wms('RADAR_1KM_RRAI', 'radar'));
    ensure('radarSnow', () => wms('RADAR_1KM_RSNO', 'radarSnow'));
    ensure('model', () => wms(times.fcstLayer ?? 'HRDPS.CONTINENTAL_RT', 'model'));
    ensure('pressure', () => wms('HRDPS.CONTINENTAL_PN', 'pressure', { styles: 'SeaLevelPressure_4mb' } as never));
    ensure('fronts', () => {
      const Ex = L.TileLayer.extend({
        getTileUrl(c: L.Coords) {
          const size = 256, z = c.z, n = 20037508.342789244 * 2 / Math.pow(2, z);
          const minx = -20037508.342789244 + c.x * n, maxy = 20037508.342789244 - c.y * n;
          return `${WPC}?bbox=${minx},${maxy - n},${minx + n},${maxy}&bboxSR=3857&imageSR=3857&size=${size},${size}&layers=show:1,2&format=png32&transparent=true&f=image`;
        },
      });
      return new (Ex as unknown as new (u: string, o: L.TileLayerOptions) => L.TileLayer)('', { attribution: 'NOAA/NWS WPC', opacity: opOf('fronts') });
    });
    ensure('ifrHigh', () => L.tileLayer(`${ESRI_FAA}/IFR_High/MapServer/tile/{z}/{y}/{x}`, { minZoom: 5, maxZoom: 10, maxNativeZoom: 10, opacity: opOf('ifrHigh'), attribution: 'FAA AIS' }));
    ensure('ifrLow', () => L.tileLayer(`${ESRI_FAA}/IFR_AreaLow/MapServer/tile/{z}/{y}/{x}`, { minZoom: 5, maxZoom: 11, maxNativeZoom: 11, opacity: opOf('ifrLow'), attribution: 'FAA AIS' }));
    // Canadian FIRs: FIR polygons only (the FAA data also holds Canadian CTAs, transition areas and the domestic
    // airspace outline). Gander Oceanic and Gander Domestic (CZQX) are added by the server from the DAH.
    const isCanada = (ft: GeoJSON.Feature) => /canada/i.test(String(ft.properties?.COUNTRY ?? '')) || /^CZ/.test(String(ft.properties?.IDENT ?? ''));
    const boundary = (kind: 'ARTCC' | 'FIR', color: string) => {
      // Canada and the US: name and code written along each boundary, inside the area ("EDMONTON (CZEG)",
      // "SEATTLE (KZSE)") as on ForeFlight. Other FIR/OCA keep a code-only tooltip.
      const edge = edgeLabelLayer();
      const pending: Labelled[] = [];
      const seen = new Set<string>();
      const outer = (lls: unknown): L.LatLng[][] => {
        if (!Array.isArray(lls) || !lls.length) return [];
        if (lls[0] instanceof L.LatLng) return [lls as L.LatLng[]];
        if (Array.isArray(lls[0]) && lls[0][0] instanceof L.LatLng) return [lls[0] as L.LatLng[]];
        return lls.flatMap(outer);
      };
      const g = L.geoJSON(undefined, {
        filter: ft => kind !== 'FIR' || !isCanada(ft) || ft.properties?.TYPE_CODE === 'FIR',
        style: { color, weight: 1.4, fill: false, opacity: 0.85, className: `bnd-${kind.toLowerCase()}` },
        onEachFeature: (ft, l) => {
          const id = String(ft.properties?.IDENT ?? '');
          const text = boundaryLabel(ft.properties ?? {}, kind);
          // ARTCCs come twice (low and high strata): name the first one only; FIR pieces are named once each
          if (text && !(kind === 'ARTCC' && seen.has(text))) {
            if (kind === 'ARTCC') seen.add(text);
            const rings = outer((l as L.Polygon).getLatLngs()).filter(r => {
              if (kind === 'ARTCC') return true;
              const key = `${text}|${r.length}|${r[0]?.lat.toFixed(2)},${r[0]?.lng.toFixed(2)}`;
              if (seen.has(key)) return false;
              seen.add(key);
              return true;
            });
            if (rings.length) pending.push({ text, kind: kind === 'ARTCC' ? 'artcc' : 'fir', code: text.replace(/^.*\(|\)$/g, ''), rings });
          }
          // Gander (CZQX) comes from NAV CANADA's Designated Airspace Handbook, not the FAA: say so on hover
          if (kind === 'FIR' && isCanada(ft)) l.bindTooltip(ft.properties?.SOURCE ? `${id} — ${ft.properties.SOURCE}` : id, { sticky: true });
          else l.bindTooltip(kind === 'FIR' ? id : `${id} ${ft.properties?.NAME ?? ''} ${ft.properties?.LEVEL_ ?? ''}`, { sticky: true });
        },
      });
      if (!demo) fetch(`/api/airspace?kind=${kind}`).then(r => r.json()).then(j => { if (j.data) { g.addData(j.data); edge.add(pending.splice(0)); } }).catch(() => {});
      return L.layerGroup([g, edge.group]);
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
      if (cur.k === 'obs') l.setParams({ TIME: iso } as never);
    }
    for (const k of ['model', 'pressure']) {
      const l = layers.current[k] as L.TileLayer.WMS | undefined;
      if (!l) continue;
      if (cur.k === 'fcst') { const hour = new Date(Math.round(cur.x / 3600_000) * 3600_000).toISOString().replace('.000Z', 'Z'); l.setParams({ TIME: hour } as never); }
    }
  }, [cur?.x, cur?.k, lp.on]);

  // opacity: the user's setting per layer; observed radar is hidden while the slider is on a forecast hour,
  // and the precipitation forecast is hidden on observed hours
  useEffect(() => {
    for (const k of Object.keys(OPACITY_DEFAULT)) {
      const l = layers.current[k] as L.TileLayer | undefined;
      if (!l) continue;
      const hidden = cur ? ((k === 'radar' || k === 'radarSnow') && cur.k !== 'obs') || (k === 'model' && cur.k !== 'fcst') : false;
      l.setOpacity(hidden ? 0 : opOf(k));
    }
  }, [cur?.k, lp.opacity, lp.on, times.fcstLayer]);

  // ---------------------------------------------------------------- oceanic tracks
  useEffect(() => {
    if (!lp.on.nat) return;
    if (demo) { setTrk({ sets: demoTracks(), fetchedAt: new Date().toISOString(), stale: false, source: 'demo' }); return; }
    let cancelled = false;
    const load = (fresh: boolean) => {
      setTrkLoading(true);
      fetch(`/api/tracks${fresh ? '?fresh=1' : ''}`).then(async r => {
        const j = await r.json().catch(() => ({}));
        if (cancelled) return;
        if (!r.ok) { setTrk(prev => ({ sets: prev?.sets ?? [], fetchedAt: prev?.fetchedAt ?? null, stale: Boolean(prev), error: j.error ?? `HTTP ${r.status}` })); return; }
        setTrk({ sets: j.nat ?? [], fetchedAt: j.fetchedAt ?? null, stale: Boolean(j.stale), error: j.error, source: j.source });
      }).catch(e => !cancelled && setTrk(prev => ({ sets: prev?.sets ?? [], fetchedAt: prev?.fetchedAt ?? null, stale: Boolean(prev), error: String(e) })))
        .finally(() => !cancelled && setTrkLoading(false));
    };
    load(trkTick > 0);
    const id = setInterval(() => load(false), 10 * 60_000);
    return () => { cancelled = true; clearInterval(id); };
  }, [lp.on.nat, demo, trkTick]);

  const pastedSets = useMemo(() => (lp.pastedTracks ?? []).map(p => parsePasted(p.text, p.at)), [lp.pastedTracks]);
  const trkIndex = useRef(new Map<string, { bounds: L.LatLngBounds; line: L.Polyline }>());
  const [clock, setClock] = useState(0);
  useEffect(() => { const id = setInterval(() => setClock(c => c + 1), 60_000); return () => clearInterval(id); }, []);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (layers.current.__trk) { m.removeLayer(layers.current.__trk); delete layers.current.__trk; }
    const entries = [...(lp.on.nat && trk ? visibleSets(trk.sets) : []), ...pastedSets.map(set => ({ set, status: visibleSets([set])[0]?.status ?? 'unknown' as const }))];
    if (!entries.length) { trkIndex.current = new Map(); return; }
    const { group, index } = drawTracks(entries, (lp.trkDir ?? 'both') as DirFilter, { popup: (...a) => txRef.current.popup(...a), tip: (...a) => txRef.current.tip(...a) });
    group.addTo(m);
    layers.current.__trk = group;
    trkIndex.current = index;
  }, [trk, pastedSets, lp.on.nat, lp.trkDir, clock, lang, timeMode]);
  const focusTrack = (set: TrackSet, tr: Track) => {
    const hit = trkIndex.current.get(trackKey(set, tr));
    const m = map.current;
    if (!hit || !m) return;
    m.flyToBounds(hit.bounds.pad(0.25), { duration: 0.5, maxZoom: 6 });
    setTimeout(() => hit.line.openPopup(), 550);
  };
  const addPasted = (text: string): string | null => {
    const at = new Date().toISOString();
    const set = parsePasted(text, at);
    const drawable = set.tracks.filter(x => x.points.length >= 2).length;
    if (!drawable) return t('trk.pasteNone');
    setLayerPrefs({ pastedTracks: [...(lp.pastedTracks ?? []), { id: at, text, at }].slice(-5) });
    return null;
  };

  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setIdx(i => { const n = times.obs.length; if (!n) return i; return i == null || i >= n - 1 ? 0 : i + 1; }), 700);
    return () => clearInterval(id);
  }, [playing, times.obs.length]);

  const tmiMap = useMapTmis();
  // Keep the four hub labels and nearby airport names readable at national scale.
  // Offset labels only. All markers remain at their actual geographic positions.
  const [zoom, setZoom] = useState(() => airport ? AIRPORT_ZOOM : usePersist.getState().layerPrefs.view?.zoom ?? 4);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (layers.current.__ap) { m.removeLayer(layers.current.__ap); delete layers.current.__ap; }
    if (!lp.on.airports) return;
    const g = L.layerGroup();
    const occupied = views.flatMap(v => {
      if (!v.ap) return [];
      const p = m.latLngToContainerPoint([v.ap.lat, v.ap.lon]);
      return [L.bounds(p.subtract([8, 8]), p.add([8, 8]))];
    });
    for (const v of views) {
      if (!v.ap) continue;
      const cat = v.metar?.cat.cat ?? 'none';
      const tmi = tmiMap.get(v.icao);
      const label = tmi ? v.icao + ' · ' + tmi : v.icao;
      const p = m.latLngToContainerPoint([v.ap.lat, v.ap.lon]);
      const w = Math.ceil(3.6 * label.length + 6);
      const dx = w + 11;
      const candidates = [[dx, 0], [-dx, 0], [0, -21], [0, 21], [dx, -19], [-dx, -19], [dx, 19], [-dx, 19]];
      const size = m.getSize();
      const choices = candidates.map(([x, y]) => {
        const c = p.add([x, y]);
        const rect = L.bounds(c.subtract([w, 10]), c.add([w, 10]));
        const outside = c.x < w || c.x + w > size.x || c.y < 10 || c.y + 10 > size.y;
        return { x, y, rect, cost: (outside ? 2 : 0) + occupied.filter(b => b.intersects(rect)).length };
      });
      const best = choices.reduce((a, b) => a.cost <= b.cost ? a : b);
      occupied.push(best.rect);
      L.circleMarker([v.ap.lat, v.ap.lon], { radius: 7, className: `apm cat-${cat}`, weight: 2 })
        .bindTooltip(label, { permanent: true, direction: 'center', className: tmi ? 'ap-label ap-tmi' : 'ap-label', offset: [best.x, best.y] })
        .bindPopup(`<b>${v.icao}</b> ${cat}${tmi ? ' · ' + tmi : ''}<br>${v.arr.length ? 'ARR ' + v.arr.join(' ') : ''}${v.dep.length ? ' · DEP ' + v.dep.join(' ') : ''}`)
        .addTo(g);
    }
    g.addTo(m);
    layers.current.__ap = g;
  }, [views, lp.on.airports, tmiMap, zoom]);

  // arrival fixes (bedposts) of the airports in scope, with the AADC count for the next hour
  const demandFeed = useLive(s => s.feeds.demand);
  const [bpNow, setBpNow] = useState(() => Date.now());
  useEffect(() => { if (!lp.on.bedposts) return; const id = setInterval(() => setBpNow(Date.now()), 60_000); return () => clearInterval(id); }, [lp.on.bedposts]);
  useEffect(() => { if (lp.on.bedposts && !demandFeed.data && !demandFeed.loading) refreshDemand(); }, [lp.on.bedposts]); // eslint-disable-line react-hooks/exhaustive-deps
  // NOC bedpost positions (read from NAV CANADA charts) are kept on the server, behind the passcode
  const [nocPos, setNocPos] = useState<Record<string, { lat: number; lon: number }>>({});
  useEffect(() => {
    if (!lp.on.bedposts) return;
    let gone = false;
    fetch('/api/tiers?what=bedposts').then(r => (r.ok ? r.json() : null)).then(j => { if (!gone && j?.positions) setNocPos(j.positions); }).catch(() => {});
    return () => { gone = true; };
  }, [lp.on.bedposts]);
  const bpItems = useMemo(() => bedpostAirports(views, (demandFeed.data as { airports?: Record<string, { ok: boolean; data?: DemandAirport }> } | null)?.airports, lp.fixPos ?? {}, nocPos, lp.bpLists ?? {}, !demo, bpNow),
    [views, demandFeed.data, lp.fixPos, nocPos, lp.bpLists, demo, bpNow]);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (layers.current.__bp) { m.removeLayer(layers.current.__bp); delete layers.current.__bp; }
    if (!lp.on.bedposts) return;
    const g = drawBedposts(bpItems, t);
    g.addTo(m);
    layers.current.__bp = g;
  }, [bpItems, lp.on.bedposts, lang]); // eslint-disable-line react-hooks/exhaustive-deps

  // airport diagrams (OpenStreetMap) of the monitored airports in view, from zoom 11, with the NOTAM closures
  const admOn = Boolean(lp.on.adm);
  const [admView, setAdmView] = useState<{ z: number; b: L.LatLngBounds | null }>({ z: 0, b: null });
  const [admData, setAdmData] = useState<Record<string, AdmData>>({});
  useEffect(() => {
    const m = map.current;
    if (!m || !admOn) return;
    const upd = () => setAdmView({ z: m.getZoom(), b: m.getBounds() });
    upd();
    m.on('moveend', upd);
    return () => { m.off('moveend', upd); };
  }, [admOn, mapReady]);
  useEffect(() => {
    if (!admOn || admView.z < ADM_MIN_ZOOM || !admView.b) return;
    const b = admView.b.pad(0.5);
    for (const v of views) if (v.ap && b.contains([v.ap.lat, v.ap.lon]) && !admData[v.icao]) { const ap = v.ap; loadAdm(ap).then(d => setAdmData(x => ({ ...x, [ap.icao]: d }))); }
  }, [admOn, admView, views]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (layers.current.__adm) { m.removeLayer(layers.current.__adm); delete layers.current.__adm; }
    if (!admOn || admView.z < ADM_MIN_ZOOM) return;
    const g = drawAdm(views.filter(v => admData[v.icao]?.ways.length).map(v => ({ v, d: admData[v.icao] })), admView.z, Date.now(), t);
    g.addTo(m);
    layers.current.__adm = g;
  }, [admOn, admView.z, admData, views, lang]); // eslint-disable-line react-hooks/exhaustive-deps

  // runways with extended centrelines (arrival runways in use highlighted); drawn on the diagram's own runway
  // geometry when the airport's diagram is loaded, so the runway, its centreline and the closures line up
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (layers.current.__rw) { m.removeLayer(layers.current.__rw); delete layers.current.__rw; }
    if (!lp.on.runways) return;
    const drawn = new Set(admOn && admView.z >= ADM_MIN_ZOOM ? views.filter(v => admData[v.icao]?.ways.length).map(v => v.icao) : []);
    const g = drawRunways(views, t, { data: admData, drawn });
    g.addTo(m);
    layers.current.__rw = g;
  }, [views, lp.on.runways, lang, admOn, admView.z >= ADM_MIN_ZOOM, admData]); // eslint-disable-line react-hooks/exhaustive-deps

  // SIDs, STARs and approaches from the NOC's chart readings, kept on the server behind the passcode
  const [procs, setProcs] = useState<ProcFeed>({ state: 'idle', airports: {} });
  useEffect(() => {
    if (!lp.on.procs || procs.state !== 'idle') return;
    setProcs({ state: 'loading', airports: {} });
    fetch('/api/tiers?what=procedures')
      .then(async r => {
        if (!r.ok) { setProcs({ state: 'error', airports: {}, error: `HTTP ${r.status}` }); return; }
        const j = await r.json();
        const airports = focusIcao ? (j.airports?.[focusIcao] ? { [focusIcao]: j.airports[focusIcao] } : {}) : j.airports ?? {};
        setProcs(j.configured ? { state: 'ok', airports } : { state: j.error ? 'error' : 'none', airports: {}, error: j.error });
      })
      .catch(e => setProcs({ state: 'error', airports: {}, error: e instanceof Error ? e.message : String(e) }));
  }, [lp.on.procs, procs.state]);
  const procOpts = { all: Boolean(lp.proc?.all), stars: lp.proc?.stars !== false, iaps: lp.proc?.iaps !== false, sids: lp.proc?.sids !== false, sidAcft: lp.proc?.sidAcft ?? 'all' as const, off: lp.proc?.off ?? [] };
  const procOffKey = procOpts.off.join(',');
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (layers.current.__pr) { m.removeLayer(layers.current.__pr); delete layers.current.__pr; }
    if (!lp.on.procs || procs.state !== 'ok') return;
    const g = drawProcedures(procs.airports, views, procOpts, t, lang);
    g.addTo(m);
    layers.current.__pr = g;
  }, [views, lp.on.procs, procs, procOpts.all, procOpts.stars, procOpts.iaps, procOpts.sids, procOpts.sidAcft, procOffKey, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  // live traffic (adsb.lol through the server, or invented demo aircraft)
  const selected = usePersist(s => focusIcao ?? s.prefs.selected);
  const background = useLive(s => !focusIcao && !!s.ui.airportFocus);
  const air = useAirSit(!background && Boolean(lp.on.airsit), demo, selected);
  const showCanada = () => {
    if (!canadaTraffic) {
      setLayerPrefs({ on: { ...lp.on, traffic: true }, follow: false, panel: false });
      map.current?.fitBounds([[41.6, -141], [83.2, -52]], { animate: false, padding: [12, 32] });
    }
    setCanadaRequest(n => n + 1);
  };
  const community = useTraffic(map, mapReady, !background && Boolean(lp.on.traffic), demo,
    canadaTraffic ? 60 : lp.traffic?.every ?? 30, canadaTraffic ? canadaRequest : 0);
  const exchange = useAdsbExchange(map, mapReady && !background && !!lp.on.traffic && !demo && !canadaTraffic, lang);
  const snapshot = canadaTraffic ? undefined : exchange.snapshot;
  const feed = snapshot ?? community;
  const openSky = !snapshot && !demo && !!community.area?.openSky;
  const displayed = useMemo(() => partitionTraffic(feed.ac, air.shown), [feed.ac, air.shown]);
  useEffect(() => {
    if (map.current?.getContainer().querySelector('.fr24-pop')) map.current.closePopup();
  }, [snapshot]);
  const { tags, controls: tagControls } = useTrafficTags(!!(lp.on.traffic || lp.on.airsit) && !background, zoom, lang);
  useAirSitMarkers(map, mapReady, Boolean(lp.on.airsit), displayed.air, selected, t, lang, demo, tags);
  const tf = { ...feed, ac: displayed.adsb };
  const tfAlt = lp.traffic?.alt ?? 'all', tfGround = lp.traffic?.ground ?? false;
  const tfFlow = lp.traffic?.flow ?? 'all';
  const apChoices = views.map(v => v.icao);
  const tfAp = focusIcao ?? (lp.traffic?.ap && apChoices.includes(lp.traffic.ap) ? lp.traffic.ap :
    demo && !lp.traffic?.ap && apChoices.includes('CYYZ') ? 'CYYZ' : ALL_MONITORED);
  const roles = useRoles(Boolean(lp.on.traffic), tfAp, apChoices, demo);
  const known = useMemo(() => ({ arr: roles.arr.set, dep: roles.dep.set }), [roles.arr.set, roles.dep.set]);
  const trails = useRef(new TrailStore());
  const scope = tfAp === ALL_MONITORED ? apChoices.join(',') : tfAp;
  const fields = useMemo(() => scope.split(',').map(getAirport).filter((a): a is Airport => !!a), [scope]);
  const altim = useMemo(() => new Map(views.map(v => [v.icao, v.metarStale ? null : v.metar?.altimInHg ?? null])), [views]);
  const roleSets = useMemo(() => departureRoles(tf.ac,
    demo || tf.stale || !tf.fetchedAt ? [] : fields, trails.current, tf.fetchedAt ?? 0, known, icao => altim.get(icao) ?? null),
    [tf.ac, fields, demo, tf.stale, tf.fetchedAt, known, altim]);
  const coloured = Boolean(roleSets.arr || roleSets.dep || (!demo && fields.length));
  const tfList = useMemo(() => showFilter(tf.ac, tfFlow, roleSets), [tf.ac, tfFlow, roleSets]);
  const roleCounts = useMemo(() => {
    const c = { arr: 0, dep: 0, probable: roleSets.probable.size, faa: roleSets.faa.size };
    for (const x of tf.ac) { const r = roleOf(x, roleSets); if (r) c[r]++; }
    return c;
  }, [tf.ac, roleSets]);
  // Only draw regions that actually returned a fresh position list.
  const complete = community.area?.requestedRegions != null && community.area.regions?.length === community.area.requestedRegions;
  const regions = lp.on.traffic && !snapshot && !demo && !complete ? community.area?.regions : undefined;
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady || !regions) return;
    const centre = m.getCenter().lng;
    const outlines = L.layerGroup(regions.map(p => L.circle([p.lat, p.lon + 360 * Math.round((centre - p.lon) / 360)], {
      radius: p.r * 1852, className: 'tf-limit', fill: false, weight: 1, dashArray: '5 6', interactive: false,
    }))).addTo(m);
    return () => { outlines.remove(); };
  }, [regions, mapReady]);
  const limit = lp.on.traffic && feed.capped && !feed.demo && feed.area && feed.fetchedAt != null ? feed.area : null;
  useEffect(() => {
    const m = map.current;
    if (!m || !mapReady || !limit) return;
    const ring = L.circle([limit.lat, limit.lon], { radius: limit.r * 1852, className: 'tf-limit', fill: false, weight: 1.5, dashArray: '6 6', interactive: false }).addTo(m);
    const label = L.marker([Math.min(85, limit.lat + limit.r / 60), limit.lon], { interactive: false, keyboard: false,
      icon: L.divIcon({ className: 'tf-limit-label', html: esc(t('tf.limit', { n: limit.r })), iconSize: undefined }) }).addTo(m);
    return () => { ring.remove(); label.remove(); };
  }, [limit?.lat, limit?.lon, limit?.r, mapReady, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  const trafficLayer = useRef<ReturnType<typeof createTrafficLayer> | null>(null);
  useEffect(() => () => { trafficLayer.current?.clear(); trafficLayer.current = null; }, []);
  const tfTrail = snapshot || tf.area?.requestedRegions ? 0 : lp.traffic?.trail ?? DEFAULT_TRAIL;
  useEffect(() => { if (!lp.on.traffic) trails.current.clear(); }, [lp.on.traffic]);
  useEffect(() => { if (!snapshot && !tf.area?.requestedRegions && tf.fetchedAt && tf.ac.length) trails.current.add(tf.ac, tf.fetchedAt); }, [tf.fetchedAt, snapshot]); // eslint-disable-line react-hooks/exhaustive-deps
  // past trails at opening (1.46.1): the coloured aircraft (emergencies, arrivals, departures) get their recent trace
  // from adsb.lol once — at most 25 per opening, layer switch or airport change; the server shares each for 2 min.
  // Demonstration aircraft get their invented past at once. The others build up from the refreshes.
  const [trailTick, setTrailTick] = useState(0);
  const [trailPre, setTrailPre] = useState<TrailPre | null>(null);
  const preAsked = useRef(new Set<string>());
  const preGen = useRef(0);
  const tfEvery = lp.traffic?.every ?? 30;
  useEffect(() => { preGen.current++; preAsked.current = new Set(); setTrailPre(null); }, [lp.on.traffic, tfAp, demo]);
  useEffect(() => {
    if (!lp.on.traffic || !demo || !tfTrail) return;
    const now = Date.now();
    for (const [h, pts] of demoPast(now, tfEvery * 1000)) trails.current.seed(h, pts, now);
    setTrailTick(x => x + 1);
  }, [lp.on.traffic, demo, tfTrail > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (canadaTraffic || openSky || community.area?.canada || community.area?.publicAdsb || !lp.on.traffic || demo || !tfTrail || !(known.arr || known.dep) || tf.stale || !tf.ac.length) return;
    const room = TRACE_MAX - preAsked.current.size;
    if (room <= 0) return;
    const a = tfAp !== ALL_MONITORED ? getAirport(tfAp) : null;
    const c = map.current?.getCenter();
    const ref = a ? { lat: a.lat, lon: a.lon } : c ? { lat: c.lat, lon: c.lng } : { lat: tf.ac[0].lat, lon: tf.ac[0].lon };
    // Broadening the default display must not broaden paid or quota-limited lookups.
    // New departure matches use the local trail. Existing confirmed flights keep
    // the prior lookup scope unless the user explicitly chose all airports.
    const traceAp = tfAp === ALL_MONITORED && lp.traffic?.ap !== ALL_MONITORED
      ? (apChoices.includes('CYYZ') ? 'CYYZ' : apChoices[0]) : null;
    const hexes = traceCandidates(tf.ac, x => {
      if (roleSets.probable.has(x.h) || roleSets.faa.has(x.h)) return null;
      const r = roleOf(x, known);
      return r && traceAp && roleAirport(x, known[r]) !== traceAp ? null : r;
    }, preAsked.current, ref, room);
    if (!hexes.length) return;
    hexes.forEach(h => preAsked.current.add(h));
    const gen = preGen.current;
    const zero: TrailPre = { n: 0, asked: 0, none: 0, loading: false };
    setTrailPre(p => ({ ...(p ?? zero), loading: true }));
    fetch(`/api/tracks?what=trace&hex=${hexes.join(',')}`)
      .then(r => (r.ok ? r.json() as Promise<TraceResult> : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(j => {
        if (gen !== preGen.current) return;
        const now = Date.now();
        for (const x of j.traces) trails.current.seed(x.h, x.pts.map(([t, lat, lon]) => ({ t, lat, lon })), now);
        for (const h of j.skipped) preAsked.current.delete(h); // the server's per-minute guard: try again later
        setTrailPre(p => ({ n: (p?.n ?? 0) + j.traces.length, asked: (p?.asked ?? 0) + j.asked, none: (p?.none ?? 0) + j.none.length, loading: false, error: j.error, retryAt: j.retryAt, configured: j.configured }));
        setTrailTick(x => x + 1);
      })
      .catch(e => { if (gen === preGen.current) setTrailPre(p => ({ ...(p ?? zero), loading: false, error: e instanceof Error ? e.message : String(e) })); });
  }, [canadaTraffic, openSky, community.area?.canada, community.area?.publicAdsb, tf.fetchedAt, tf.stale, known, lp.on.traffic, demo, tfTrail > 0, tfAp, lp.traffic?.ap]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!lp.on.traffic) {
      if (trafficLayer.current) { m.removeLayer(trafficLayer.current.group); trafficLayer.current.clear(); trafficLayer.current = null; }
      delete layers.current.__tf;
      return;
    }
    const roleFn = coloured ? (x: TrafficAc) => roleOf(x, roleSets) : null;
    const note = (x: TrafficAc) => {
      const r = roleOf(x, roleSets);
      if (!r) return null;
      if (r === 'dep') return t(roleSets.probable.has(x.h) ? 'tf.flow.probable' :
        roleSets.faa.has(x.h) ? 'tf.flow.faaDep' : 'tf.flow.roleDep', { ap: roleAirport(x, roleSets.dep) ?? tfAp });
      const ap = roleAirport(x, roleSets.arr) ?? tfAp, o = x.c ? roleSets.arr?.origin.get(x.c.toUpperCase()) : undefined;
      return roles.arr.source === 'faa' ? t('tf.flow.roleArrFaa', { ap, o: o ?? '?' }) : t('tf.flow.roleArr', { ap });
    };
    const layer = trafficLayer.current ?? (trafficLayer.current = createTrafficLayer(m));
    layer.update(tfList, { tags, probable: roleSets.probable, alt: tfAlt, ground: tfGround, stale: tf.stale, role: roleFn, roleNote: note, departureColor, trail: tfTrail ? { store: trails.current, windowMs: tfTrail * 60_000, now: tf.fetchedAt ?? Date.now() } : null }, t, lang,
      x => { if (map.current) openAircraftCard(map.current, x, { demo, t, lang, note: note(x) }); });
    if (!m.hasLayer(layer.group)) layer.group.addTo(m);
    layers.current.__tf = layer.group;
  }, [tags, tfList, tf.stale, lp.on.traffic, tfAlt, tfGround, lang, demo, roles.arr.source, roleSets, tfAp, coloured, tfTrail, trailTick, mapReady, departureColor]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const m = map.current;
    if (!m || !lp.on.traffic) return;
    const a = snapshot ? 'Traffic: ADS-B Exchange' : openSky
      ? 'Traffic: <a href="https://opensky-network.org/" target="_blank" rel="noopener">The OpenSky Network</a>'
      : canadaTraffic ? 'Traffic: <a href="https://adsb.fi/" target="_blank" rel="noopener">adsb.fi</a>'
      : 'Traffic: <a href="https://www.adsb.lol" target="_blank" rel="noopener">adsb.lol</a> (ODbL)';
    m.attributionControl.addAttribution(a);
    return () => { m.attributionControl.removeAttribution(a); };
  }, [lp.on.traffic, mapReady, snapshot, openSky, canadaTraffic]); // eslint-disable-line react-hooks/exhaustive-deps
  const [tfNow, setTfNow] = useState(Date.now());
  useEffect(() => { if (!lp.on.traffic) return; const i = window.setInterval(() => setTfNow(Date.now()), 5000); return () => window.clearInterval(i); }, [lp.on.traffic]);
  // enroute waypoints and navaids (FAA live, DAH behind the passcode, OurAirports bundled), on one canvas
  const navOn = Boolean(lp.on.nav);
  const nav = useNavData(navOn);
  const navOpts: NavOpts = { strata: lp.nav?.strata ?? 'both', points: lp.nav?.points !== false, navaids: lp.nav?.navaids !== false };
  const navLayer = useRef<NavLayer | null>(null);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!navOn || !nav.merged) { if (navLayer.current) { m.removeLayer(navLayer.current); navLayer.current = null; } return; }
    const text = navText(nav.feed, t, navDate(lang));
    if (!navLayer.current) { navLayer.current = new NavLayer(nav.merged, navOpts, text); navLayer.current.addTo(m); }
    else navLayer.current.update(nav.merged, navOpts, text);
  }, [navOn, nav.merged, navOpts.strata, navOpts.points, navOpts.navaids, lang, mapReady, base, dark, nav.feed.faa.data, nav.feed.dah.data, nav.feed.oa]); // eslint-disable-line react-hooks/exhaustive-deps
  // NAV CANADA ACC sectors (Master Sector Description, 2D, behind the passcode)
  const scOn = Boolean(lp.on.sectors);
  const sc = useSectorData(scOn);
  const scLayer = useRef<SectorLayer | null>(null);
  const scSel = lp.sectors?.sel, scLevel = lp.sectors?.level ?? null;
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!scOn || !sc.data) { if (scLayer.current) { m.removeLayer(scLayer.current); scLayer.current = null; } return; }
    if (!scLayer.current) { scLayer.current = new SectorLayer(t); scLayer.current.addTo(m); }
    scLayer.current.update(sc.data, new Set(scSel ?? []), scLevel, t);
  }, [scOn, sc.data, scSel, scLevel, lang, mapReady]); // eslint-disable-line react-hooks/exhaustive-deps
  const focusPolys = (polys: Array<Array<Array<[number, number]>>>) => {
    const m = map.current;
    if (!m || !polys.length) return;
    const b = L.latLngBounds(polys.flatMap(p => p[0].map(([x, y]) => [y, x] as [number, number])));
    // keep clear of the layer panel on the right
    const pw = box.current?.parentElement?.querySelector('.layerpanel')?.getBoundingClientRect().width ?? 0;
    const view = m.getBounds(), sz = m.getSize();
    const visible = L.latLngBounds(view.getSouthWest(), m.containerPointToLatLng([Math.max(0, sz.x - pw), 0]));
    if (b.isValid() && !visible.contains(b)) m.flyToBounds(b, { paddingTopLeft: [30, 30], paddingBottomRight: [Math.min(pw + 30, sz.x / 2), 30], duration: 0.5, maxZoom: 8 });
  };
  const findNav = (lat: number, lon: number) => {
    const m = map.current;
    if (!m) return;
    m.flyTo([lat, lon], Math.max(m.getZoom(), 9), { duration: 0.6 });
    m.once('moveend', () => navLayer.current?.openAt(lat, lon));
  };

  // point names only once zoomed in enough to read them
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const upd = () => { const z = m.getZoom(), c = m.getContainer().classList; c.toggle('z-lo', z < 8); c.toggle('z-mid', z < 10); setZoom(z); };
    upd();
    m.on('zoomend', upd);
    return () => { m.off('zoomend', upd); };
  }, [mapReady]); // eslint-disable-line react-hooks/exhaustive-deps

  // Optional: fly to an airport when the user picks it in the side menu while on the map.
  // Only a change of selection moves the map — data refreshes never do — and it is off unless the user turns it on.
  const jump = useLive(s => focusIcao ? null : s.ui.focusAirport);
  useEffect(() => {
    if (!jump || !mapReady) return;
    const ap = getAirport(jump);
    if (ap) map.current?.setView([ap.lat, ap.lon], demo && lp.on.airsit && window.innerWidth < 640 ? 8 : 9, { animate: false });
    useLive.getState().setUi({ focusAirport: null });
  }, [jump, mapReady]);
  const prevSel = useRef(selected);
  useEffect(() => {
    if (prevSel.current === selected) return;
    prevSel.current = selected;
    const m = map.current;
    const ap = getAirport(selected);
    if (!m || !ap || jump || !usePersist.getState().layerPrefs.follow) return;
    m.flyTo([ap.lat, ap.lon], Math.max(m.getZoom(), 7), { duration: 0.6 });
  }, [selected]);

  // Canadian FIR boundaries (FAA-published) for grouping KML content by FIR
  useEffect(() => {
    if (!files.length || firPolys || firErr) return;
    fetch('/api/airspace?kind=FIR').then(r => (r.ok ? r.json() : Promise.reject(r.status))).then(j => setFirPolys(canadianFirs(j.data))).catch(() => setFirErr(true));
  }, [files.length, firPolys, firErr]);
  const polysOrNone = firPolys ?? (firErr ? [] : null);
  const firMaps = useMemo(() => new Map(files.map(fl => [fl.id, firOfFeatures(fl, polysOrNone)])), [files, polysOrNone]);

  // KML files
  useEffect(() => { (async () => { const ids: string[] = (await get('vigie.kml.index')) ?? []; const out: KmlFile[] = []; for (const id of ids) { const f = await get(`vigie.kml.${id}`); if (f) out.push(f as KmlFile); } setFiles(out); })().catch(() => {}); }, []);
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (layers.current.__kml) { m.removeLayer(layers.current.__kml); delete layers.current.__kml; }
    const firOn = new Set(lp.kmlFirOn ?? []);
    const feats = files.flatMap(fl => collectVisible(fl, new Set(lp.kmlOn[fl.id] ?? []), firOn, new Set(lp.kmlFirNodes?.[fl.id] ?? []), (firMaps.get(fl.id) ?? new Map()) as Map<string, string>));
    if (!feats.length) return;
    const g = L.geoJSON({ type: 'FeatureCollection', features: feats } as GeoJSON.FeatureCollection, {
      style: ft => ({ color: (ft?.properties as Record<string, string>)?.stroke ?? '#e11d48', weight: Number((ft?.properties as Record<string, string>)?.['stroke-width'] ?? 1.6), fillOpacity: Number((ft?.properties as Record<string, string>)?.['fill-opacity'] ?? 0.08), fillColor: (ft?.properties as Record<string, string>)?.fill ?? '#e11d48' }),
      pointToLayer: (_ft, ll) => L.circleMarker(ll, { radius: 4 }),
      onEachFeature: (ft, l) => { const name = ft.properties?.name; if (name) l.bindTooltip(String(name), labels ? { permanent: true, direction: 'center', className: 'kml-label' } : { sticky: true }); },
    });
    g.addTo(m);
    layers.current.__kml = g;
  }, [files, lp.kmlOn, lp.kmlFirOn, lp.kmlFirNodes, firMaps, labels]);

  const addItems = async (items: Added[], groupName: string | null) => {
    if (!items.length) return;
    setKmlErr(null); setKmlMsg(null);
    try {
      const r = await readAdded(items, groupName);
      for (const k of r.files) {
        await set(`vigie.kml.${k.id}`, k);
        const ids: string[] = (await get('vigie.kml.index')) ?? [];
        await set('vigie.kml.index', [...ids, k.id]);
      }
      if (r.files.length) setFiles(prev => [...prev, ...r.files]);
      if (r.files.length) setKmlMsg(t('map.added', { n: r.files.length, f: r.files.reduce((a, k) => a + k.count, 0) }));
      if (r.skipped.length) setKmlErr(t('map.skipped', { x: r.skipped.join(' · ') }));
    } catch (e) { setKmlErr(e instanceof Error ? e.message : String(e)); }
  };
  const onUpload = (fl: FileList | null, folder = false) => {
    if (!fl || !fl.length) return;
    const list = Array.from(fl);
    const top = folder ? (list[0] as File & { webkitRelativePath?: string }).webkitRelativePath?.split('/')[0] || 'folder' : null;
    addItems(list.map(f => ({ name: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name, blob: f })), top);
  };
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault(); setDragging(false);
    const entries: any[] = Array.from(e.dataTransfer.items ?? []).map(i => (i as DataTransferItem & { webkitGetAsEntry?: () => any }).webkitGetAsEntry?.()).filter(Boolean);
    const dirs = entries.filter((x: any) => x.isDirectory);
    if (dirs.length) {
      for (const d of dirs) addItems(await entryFiles(d), d.name);
      const loose = await Promise.all(entries.filter((x: any) => x.isFile).map((x: any) => entryFiles(x)));
      addItems(loose.flat(), null);
      return;
    }
    addItems(Array.from(e.dataTransfer.files).map(f => ({ name: f.name, blob: f })), null);
  };
  const setFileFir = async (id: string, fir: FirCode | null) => {
    const next = files.map(x => (x.id === id ? { ...x, fir } : x));
    setFiles(next);
    const k = next.find(x => x.id === id);
    if (k) await set(`vigie.kml.${id}`, k);
  };
  const toggleFir = (fir: string) => {
    const s0 = new Set(lp.kmlFirOn ?? []);
    if (s0.has(fir)) s0.delete(fir); else s0.add(fir);
    setLayerPrefs({ kmlFirOn: [...s0] });
  };
  const toggleFirNode = (fileId: string, fir: string, nodeId: string) => {
    const s0 = new Set(lp.kmlFirNodes?.[fileId] ?? []);
    const k = `${fir}|${nodeId}`;
    if (s0.has(k)) s0.delete(k); else s0.add(k);
    setLayerPrefs({ kmlFirNodes: { ...(lp.kmlFirNodes ?? {}), [fileId]: [...s0] } });
  };
  const canPickFolder = typeof document !== 'undefined' && 'webkitdirectory' in document.createElement('input') && !(navigator.maxTouchPoints > 1 && /Macintosh|iPad|iPhone/.test(navigator.userAgent));
  const firGroups = useMemo(() => {
    const codes: string[] = [...CA_FIRS.map(f => f.code), 'OTHER', 'PENDING'];
    return codes.map(code => {
      const items = files.map(fl => {
        const fm = firMaps.get(fl.id) ?? new Map();
        const tree = prune(fl.tree, id => fm.get(id) === code);
        return { fl, tree, n: countFeatures(tree) };
      }).filter(x => x.n > 0);
      return { code, items, n: items.reduce((a, x) => a + x.n, 0) };
    }).filter(g => g.n > 0);
  }, [files, firMaps]);
  const removeFile = async (id: string) => {
    await del(`vigie.kml.${id}`);
    const ids: string[] = (await get('vigie.kml.index')) ?? [];
    await set('vigie.kml.index', ids.filter(x => x !== id));
    setFiles(prev => prev.filter(x => x.id !== id));
    const { [id]: _, ...rest } = lp.kmlOn;
    const { [id]: __, ...restFir } = lp.kmlFirNodes ?? {};
    setLayerPrefs({ kmlOn: rest, kmlFirNodes: restFir });
  };
  const toggleNode = (fileId: string, nodeId: string) => {
    const s = new Set(lp.kmlOn[fileId] ?? []);
    if (s.has(nodeId)) s.delete(nodeId); else s.add(nodeId);
    setLayerPrefs({ kmlOn: { ...lp.kmlOn, [fileId]: [...s] } });
  };
  const [selName, setSelName] = useState('');
  const saveSel = () => {
    const n = selName.trim() || `${t('map.saved')} ${lp.saved.length + 1}`;
    setLayerPrefs({ saved: [...lp.saved.filter(x => x.name !== n), { name: n, on: { ...lp.on }, kml: { ...lp.kmlOn }, firOn: [...(lp.kmlFirOn ?? [])], firNodes: { ...(lp.kmlFirNodes ?? {}) } }] });
    setSelName('');
  };

  const setOpacity = (k: string, v: number) => setLayerPrefs({ opacity: { ...(lp.opacity ?? {}), [k]: v } });
  const sliderLabel = cur ? `${cur.k === 'obs' ? t('map.observed') : t('map.forecast')} · ${f.time(new Date(cur.x).toISOString(), homeTz)}${cur.k === 'fcst' ? ` (+${Math.round((cur.x - Date.now()) / 3600_000)} h)` : ''}` : t('map.noTimes');
  const timedOn = LAYERS.some(l => l.timed && lp.on[l.key]);
  const nOn = (g?: Grp) => LAYERS.filter(l => (!g || l.group === g) && lp.on[l.key]).length;
  const kmlShown = (lp.kmlFirOn ?? []).length + Object.values(lp.kmlOn ?? {}).reduce((n, x) => n + x.length, 0) + Object.values(lp.kmlFirNodes ?? {}).reduce((n, x) => n + x.length, 0);
  const totalOn = nOn() + (kmlShown > 0 ? 1 : 0);
  // a group not opened or closed by the user starts open when it has layers on (decided once, so unticking the last
  // layer does not fold the group under the pointer)
  const [grpDefault] = useState<Record<string, boolean>>(() => Object.fromEntries([...GROUPS.map(g => [g, g === 'wx' || g === 'ops' || LAYERS.some(l => l.group === g && lp.on[l.key])]), ['kml', false], ['saved', false]]));
  const grpOpen = (id: string, active: number) => lp.lpOpen?.[id] ?? (grpDefault[id] || active > 0);
  const toggleGrp = (id: string, open: boolean) => setLayerPrefs({ lpOpen: { ...(lp.lpOpen ?? {}), [id]: !open } });
  const clearAll = () => setLayerPrefs({ on: {}, kmlOn: {}, kmlFirOn: [], kmlFirNodes: {} });
  const query = layerText(layerQuery);
  const filtering = !!query || activeOnly;
  const matches = (l: typeof LAYERS[number]) => (!activeOnly || lp.on[l.key]) &&
    (!query || [l.key, t(`map.l.${l.key}`), t(`map.grp.${l.group}`), layerTerms[l.key] ?? ''].some(x => layerText(x).includes(query)));
  const list = LAYERS.filter(matches);
  const showGroup = (id: string) => {
    if (id === 'kml') return (!activeOnly || kmlShown > 0) && layerText(t('map.grp.kml')).includes(query);
    if (id === 'saved') return !activeOnly && layerText(t('map.saved')).includes(query);
    return list.some(l => l.group === id);
  };
  const noResults = filtering && !list.length && !showGroup('kml') && !showGroup('saved');
  // plain functions, not components: defined in render, a component would remount (and lose focus) on every render
  const group = (id: string, title: string, n: number, children: ReactNode) => {
    if (filtering && !showGroup(id)) return null;
    // Filtering never changes the user's saved group state.
    const open = filtering ? !folded.includes(id) : grpOpen(id, n);
    const toggle = () => filtering ? setFolded(open ? [...folded, id] : folded.filter(value => value !== id)) : toggleGrp(id, open);
    return (
      <section key={id} className={`lp-grp${open ? ' open' : ''}`} data-grp={id}>
        <button className="lp-gh" aria-expanded={open} onClick={toggle}><Icon.chevron /><span>{title}</span>{n > 0 && <span className="lp-badge" aria-label={t('map.nOn', { n })}>{n}</span>}</button>
        {open && <div className="lp-gb">{children}</div>}
      </section>
    );
  };
  const extra = (key: string) => {
    if (key === 'runways') return <p className="muted small bp-panel">{t('map.rw.note', { n: 10, m: 15 })}</p>;
    if (key === 'procs') return <ProcPanel procs={procs} views={views} prefs={lp.proc ?? {}} set={proc => setLayerPrefs({ proc })} t={t} />;
    if (key === 'airsit') return <AirSitPanel layer={air} count={displayed.air.length} t={t}
      openWebsite={demo || website ? undefined : () => { setPanelOpen(false); setWebsite(true); webButton.current?.focus(); }}
      adsb={!!lp.on.traffic} enableAdsb={() => setLayer('traffic', true)}
      focus={() => { const ap = getAirport(selected); if (ap) map.current?.setView([ap.lat, ap.lon], demo && window.innerWidth < 640 ? 8 : 9); }} />;
    if (key === 'traffic') return <TrafficPanel onCanada={focusIcao || canadaTraffic ? undefined : showCanada} lang={lang} exchange={!!snapshot} st={tf} prefs={lp.traffic ?? {}} set={traffic => setLayerPrefs({ traffic })} t={t} now={tfNow} flow={{ st: roles, ap: tfAp, fixed: !!focusIcao, choices: apChoices, shown: tfList, demo, counts: roleCounts, coloured }} pre={trailPre} />;
    if (key === 'adm') {
      const shown = views.filter(v => admData[v.icao]);
      return (
        <div className="small adm-mp" data-adm-panel>
          {admView.z < ADM_MIN_ZOOM ? <p className="muted">{t('map.adm.zoom')}</p> : <p className="muted">{shown.length ? shown.map(v => `${v.icao}${admData[v.icao].ways.length ? '' : ` (${t('map.adm.none')})`}`).join(' · ') : t('map.adm.noneInView')}</p>}
          <p className="adm-legend"><span><i className="sw now" />{t('adm.lg.now')}</span><span><i className="sw later" />{t('adm.lg.later')}</span><span><i className="sw restricted" />{t('adm.lg.restricted')}</span><span><i className="sw inuse" />{t('adm.lg.inuse')}</span></p>
        </div>
      );
    }
    if (key === 'sectors') return <SectorPanel feed={sc} prefs={lp.sectors ?? {}} set={p => setLayerPrefs({ sectors: p })} t={t} onFocus={focusPolys} onReload={sc.reload} />;
    if (key === 'nav') return <NavPanel feed={nav.feed} merged={nav.merged} prefs={navOpts} set={p => setLayerPrefs({ nav: p })} zoom={zoom} t={t} onFind={findNav} onReload={nav.reload} />;
    if (key === 'bedposts') return <BedpostsPanel items={bpItems} userPos={lp.fixPos ?? {}} setUserPos={u => setLayerPrefs({ fixPos: u })} userLists={lp.bpLists ?? {}} setUserLists={u => setLayerPrefs({ bpLists: u })} t={t} />;
    return null;
  };
  const row = (l: typeof LAYERS[number]) => {
    const on = Boolean(lp.on[l.key]);
    return (
      <div key={l.key} className={`lyrrow${on ? ' on' : ''}`} data-layer={l.key}>
        <label className="lyr"><input type="checkbox" checked={on} onChange={e => setLayer(l.key, e.target.checked)} /><span>{t(`map.l.${l.key}`)}</span></label>
        {on && (l.src || OPACITY_DEFAULT[l.key] != null) && (
          <div className="lr-more">
            {l.src && <span className="small muted lr-src">{t(`map.s.${l.key}`)}</span>}
            {OPACITY_DEFAULT[l.key] != null && <OpacityRow k={l.key} label={t(`map.l.${l.key}`)} value={opOf(l.key)} set={setOpacity} t={t} />}
          </div>
        )}
        {on && extra(l.key)}
      </div>
    );
  };

  const presets = {
    weather: ['airports', 'radar', 'radarSnow', 'fronts'],
    traffic: ['airports', 'traffic'],
    airspace: ['airports', 'firFaa', 'sectors'],
    airport: ['airports', 'runways', 'adm', 'bedposts'],
  };
  const before = lp.beforePreset;
  const preset = (name: string) => {
    const m = map.current;
    if (!m) return;
    resetFilter();
    const center = m.getCenter();
    if (name === 'undo' && before) {
      setLayerPrefs({ ...before, panel: before.panel, beforePreset: undefined });
      if (before.view) m.setView([before.view.lat, before.view.lon], before.view.zoom, { animate: false });
      return;
    }
    const keys = presets[name as keyof typeof presets];
    if (!keys) return;
    const beforePreset = before ?? { on: lp.on, kmlOn: lp.kmlOn, kmlFirOn: lp.kmlFirOn, kmlFirNodes: lp.kmlFirNodes, panel: lp.panel,
      view: { lat: center.lat, lon: center.lng, zoom: m.getZoom() } };
    setLayerPrefs({ beforePreset, on: Object.fromEntries(keys.map(k => [k, true])), kmlOn: {}, kmlFirOn: [], kmlFirNodes: {}, panel: false });
    const ap = getAirport(selected);
    if (name === 'airport' && ap) m.setView([ap.lat, ap.lon], 12, { animate: false });
    if (name === 'airspace' && !focusIcao) m.setView([55, -95], 4, { animate: false });
    if (name === 'traffic' && ap && m.getZoom() < 7) m.setView([ap.lat, ap.lon], 8, { animate: false });
  };
  const chosen = Object.entries(presets).find(([, keys]) => keys.length === nOn() && keys.every(k => lp.on[k]))?.[0];
  return (
    <Panel id={focusIcao ? 'focus-map' : 'map'} title={t('nav.map')} className={`mappanel${website && !demo ? ' with-site' : ''}${wide ? ' site-wide' : ''}`} actions={<>
      {!demo && <button type="button" className="btn btn-sm as-launch" data-site-toggle ref={webButton}
        aria-expanded={website} aria-controls={website ? siteId : undefined} title={t(website ? 'site.close' : 'site.toggle')}
        onClick={() => {
          if (website) return closeWebsite();
          setDirectSite(true);
          setWebsite(true);
        }}>
        <svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <rect x="1.5" y="2.5" width="15" height="13" rx="2" /><path d="M9 3v12" />
        </svg>NC-AirSit
      </button>}
      <select className="v2-select" data-presets aria-label={t('v2.presets')} value="" onChange={e => preset(e.target.value)}>
        <option value="" disabled>{chosen ? t(`v2.map.${chosen}`) : t('v2.presets')}</option>
        {Object.keys(presets).map(k => <option key={k} value={k}>{t(`v2.map.${k}`)}</option>)}
      </select>
      {before && <button className="btn btn-sm" data-undo-preset onClick={() => preset('undo')}><Icon.back />{t('side.undo')}</button>}
      <button className={`btn${panelOpen ? '' : ' btn-quiet'}`} data-layers-btn onClick={() => { if (wide) setWide(false); setPanelOpen(wide || !panelOpen); }} aria-expanded={panelOpen}>{t('map.layers')}{totalOn > 0 && <span className="lp-badge">{totalOn}</span>}</button></>}>
      <div className={`mapwrap${panelOpen ? ' lp-open' : ''}`} style={{ '--traffic-dep': departureColor, '--traffic-dep-ui': departureBlue(dark) } as React.CSSProperties}
        onDragOver={e => { if (Array.from(e.dataTransfer.types).includes('Files')) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={e => { if (e.currentTarget === e.target || !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setDragging(false); }} onDrop={onDrop}>
        <div ref={box} className="mapbox" role="application" aria-label={t('nav.map')} />
        <div className="map-tools">
          {airport ? (
            <button className="btn btn-sm map-tool" data-home
              onClick={() => map.current?.setView([airport.lat, airport.lon], AIRPORT_ZOOM, { animate: false })}
              title={(lang === 'fr' ? 'Recentrer sur ' : 'Recenter on ') + focusIcao}>{focusIcao}</button>
          ) : <>
            <button className="btn btn-sm map-tool" data-home onClick={() => map.current?.flyTo([52, -92], 4, { duration: 0.5 })} title={t('map.resetView')}>{t('map.home')}</button>
            {!demo && <button type="button" className="btn btn-sm map-tool" aria-pressed={canadaTraffic}
              onClick={canadaTraffic ? () => setCanadaRequest(0) : showCanada}>
              {canadaTraffic ? (lang === 'fr' ? 'Retour au trafic local' : 'Back to local traffic') : (lang === 'fr' ? 'Trafic Canada · Usage personnel uniquement' : 'Canada traffic · Personal use only')}
            </button>}
            {canadaTraffic && !openSky && <span className="tf-map-warning" role="status">
              {(tf.retryAt ?? 0) > tfNow
                ? (lang === 'fr' ? 'Reprise à ' : 'Resuming at ') + new Date(tf.retryAt!).toISOString().slice(11, 19) + 'Z'
                : tf.state === 'loading' || tf.scanning
                  ? (lang === 'fr' ? 'Canada · Chargement automatique…' : 'Canada · Loading automatically…')
                  : (lang === 'fr' ? 'Canada · Actualisation automatique' : 'Canada · Auto-refresh')}
            </span>}
            <button className={`btn btn-sm map-tool${lp.follow ? ' on' : ''}`} data-follow aria-pressed={Boolean(lp.follow)} onClick={() => {
              setLayerPrefs({ follow: !lp.follow });
              if (!lp.follow && selected) useLive.getState().setUi({ focusAirport: selected });
            }} title={t('map.follow')}>{t('map.followShort')}</button>
          </>}
          <div className="map-ext" ref={ext}>
            <button className="btn btn-sm map-tool" data-ext-btn aria-expanded={extOpen} onClick={() => setExtOpen(!extOpen)}>{t('map.ext')} ▾</button>
            {extOpen && (
              <nav className="map-ext-menu" aria-label={t('map.ext')} onClick={() => setExtOpen(false)}>
                <a href="https://adsb.lol/" target="_blank" rel="noopener noreferrer" data-ext="adsblol"
                  onClick={e => openExt(e, (a, b, z) => `https://adsb.lol/?lat=${a.toFixed(3)}&lon=${b.toFixed(3)}&zoom=${z}`)}>
                  {lang === 'fr' ? 'Monde entier' : 'Worldwide'} · adsb.lol ↗</a>
                <a href="https://globe.adsbexchange.com/" target="_blank" rel="noopener noreferrer" data-ext="adsbx"
                  title={t('map.ext.adsbxArea')} onClick={e => openExt(e, adsbExchangeUrl)}>{t('map.ext.adsbx')} <span aria-hidden="true">↗</span></a>
                <a href={AIRSIT_URL} target="_blank" rel="noopener noreferrer" data-ext="airsit" title={t('map.ext.airsit')} aria-label={t('map.ext.airsit')}>NC-AirSit <span aria-hidden="true">↗</span></a>
                <a href="https://skyvector.com/" target="_blank" rel="noopener noreferrer" data-ext="sv-hi" title={t('map.ext.svHi')} onClick={e => openExt(e, (a, b, z) => skyVectorUrl(a, b, z, 'hi'))}>SkyVector Hi</a>
                <a href="https://skyvector.com/" target="_blank" rel="noopener noreferrer" data-ext="sv-lo" title={t('map.ext.svLo')} onClick={e => openExt(e, (a, b, z) => skyVectorUrl(a, b, z, 'lo'))}>SkyVector Lo</a>
                <a href="https://www.flightradar24.com/" target="_blank" rel="noopener noreferrer" data-ext="fr24" title={t('map.ext.fr24')} onClick={e => openExt(e, fr24Url)}>Flightradar24</a>
                <a href={FLTPLAN_URL} target="_blank" rel="noopener noreferrer" data-ext="fltplan" title={t('map.ext.fltplan')}>FltPlan</a>
              </nav>
            )}
          </div>
          {!focusIcao && monitored.length > 0 && lp.on.airports && <button className="btn btn-sm map-tool fit-scope" data-fit-scope
            title={lang === 'fr' ? 'Cadrer les aéroports suivis' : 'Fit monitored airports'}
            aria-label={lang === 'fr' ? 'Cadrer les aéroports suivis' : 'Fit monitored airports'}
            onClick={() => { if (map.current) fitAirports(map.current); }}>
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="M2 7V2h5m6 0h5v5m0 6v5h-5m-6 0H2v-5"/><circle cx="10" cy="10" r="3" />
            </svg>
            <span>{lang === 'fr' ? 'Cadrer' : 'Fit airports'}</span>
          </button>}
          {!localBase && tileError && <button className="btn map-tool base-warning" onClick={() => setLayerPrefs({ base: 'aviation' })}>
            {lang === 'fr' ? 'Fond incomplet · Utiliser Aviation' : 'Incomplete map · Use Aviation'}
          </button>}
          {tagControls}
          {!canadaTraffic && exchange.controls}
          {lp.on.airsit && <AirSitBadge layer={air} count={displayed.air.length} t={t} open={() => {
            resetFilter();
            setLayerPrefs({ panel: true, lpOpen: { ...lp.lpOpen, live: true } });
            requestAnimationFrame(() => {
              const panel = box.current?.parentElement?.querySelector('.lp-body');
              const target = panel?.querySelector('[data-layer="airsit"]');
              if (panel && target) panel.scrollTop += target.getBoundingClientRect().top - panel.getBoundingClientRect().top - 6;
            });
          }} />}
          {openSky && !tf.stale && tf.state === 'ok' && (
            <span className="tf-map-warning" role="status" style={{ color: 'inherit', borderColor: 'currentColor' }}>
              OpenSky · {lang === 'fr' ? 'Actualisation' : 'Refresh'} 60 s
            </span>
          )}
          {canadaTraffic && tf.area?.requestedRegions && !tf.stale && tf.fetchedAt != null && (
            <span className="tf-map-warning" role="status">
              {complete ? (lang === 'fr' ? 'Instantané Canada' : 'Canada snapshot') : lang === 'fr' ? 'Couverture partielle' : 'Partial coverage'} · {tf.area.adsbFi ? 'adsb.fi' : 'adsb.lol'} · {tf.area.regions?.length ?? 0}/{tf.area.requestedRegions} · {lang === "fr" ? "depuis" : "from"} {new Date(tf.fetchedAt).toISOString().slice(11, 19)}Z
            </span>
          )}
          {!canadaTraffic && regions && !tf.stale && tf.state === 'ok' && (
            <span className="tf-map-warning" role="status">
              {lang === 'fr' ? 'adsb.lol · Couverture partielle' : 'adsb.lol · Partial coverage'} · {regions.length} × 250 NM · 60 s
            </span>
          )}
          {lp.on.traffic && !demo && (tf.stale || tf.state === 'error' || tf.state === 'quota') && (
            <span className="tf-map-warning" role="status">
              {tf.ac.length && tf.fetchedAt != null
                ? t('tf.mapLast', { time: new Date(tf.fetchedAt).toISOString().slice(11, 19) + 'Z' })
                : t('tf.mapUnavailable')}
            </span>
          )}
        </div>
        {dragging && <div className="drop-zone" aria-hidden><span>{t('map.drop')}</span></div>}
        {panelOpen && (
          <aside className="layerpanel" aria-label={t('map.layers')}>
            <div className="lp-h">
              <b>{t('map.layers')}</b>
              {totalOn > 0 && <span className="small muted">{t('map.nOn', { n: totalOn })}</span>}
              <span className="lp-sp" />
              {totalOn > 0 && <button className="linkish small" data-clear onClick={clearAll}>{t('map.clearAll')}</button>}
              <button className="icon-btn" onClick={() => setPanelOpen(false)} aria-label={t('close')} title={t('close')}><Icon.x /></button>
            </div>
            <div className="lp-search">
              <input type="search" value={layerQuery} aria-label={lang === 'fr' ? 'Filtrer les couches' : 'Filter layers'}
                placeholder={lang === 'fr' ? 'Filtrer les couches' : 'Filter layers'} autoComplete="off" spellCheck={false}
                onChange={e => resetFilter(e.target.value, activeOnly)}/>
              <button type="button" className="btn btn-sm" aria-pressed={activeOnly}
                onClick={() => resetFilter(layerQuery, !activeOnly)}>{lang === 'fr' ? 'Actives' : 'Active only'}</button>
            </div>
            <div className="lp-body" ref={layerBody}>
              {filtering && <div className="lp-results">
                <span role="status">{noResults ? (lang === 'fr' ? 'Aucun résultat' : 'No matches') :
                  (lang === 'fr' ? 'Filtre appliqué' : 'Filtered layers')}</span>
                <button className="linkish" onClick={() => resetFilter()}>{lang === 'fr' ? 'Tout afficher' : 'Show all'}</button>
              </div>}
              {!filtering && <>
              <div className="seg sm base-seg" role="radiogroup" aria-label={t('map.base')}>
                {(['auto', 'light', 'dark', 'aviation'] as const).map(b => (
                  <button key={b} role="radio" aria-checked={base === b} className={base === b ? 'on' : ''} title={t(`map.base.${b}`)} onClick={() => setLayerPrefs({ base: b })}>{t(`map.base.${b}.short`)}</button>
                ))}
              </div>
              {localBase && <p className={`small ${baseErr ? 'note warn' : 'muted'}`}>{baseErr ? t('map.base.err') : t('map.base.aviationNote')}</p>}
              </>}
              {GROUPS.map(g => group(g, t(`map.grp.${g}`), nOn(g), <>
                  {g === 'live' && !filtering && <FlightAwareArrivals t={t} focusIcao={focusIcao} />}
                  {list.filter(l => l.group === g).map(row)}
                  {g === 'wx' && !filtering && LAYERS.some(l => l.group === 'wx' && lp.on[l.key] && lp.opacity?.[l.key] != null) && <button className="btn btn-sm btn-quiet" onClick={() => { const o = { ...(lp.opacity ?? {}) }; for (const l of LAYERS) if (l.group === 'wx') delete o[l.key]; setLayerPrefs({ opacity: o }); }}>{t('map.opacityReset')}</button>}
                  {g === 'live' && list.some(l => l.key === 'nat') && (
                    <TracksPanel natOn={Boolean(lp.on.nat)} feed={lp.on.nat ? trk : null} loading={trkLoading} demo={demo} dir={(lp.trkDir ?? 'both') as DirFilter} setDir={d => setLayerPrefs({ trkDir: d })}
                      pasted={pastedSets} onPaste={addPasted} onRemovePasted={i => setLayerPrefs({ pastedTracks: (lp.pastedTracks ?? []).filter((_, k) => k !== i) })}
                      onFocus={focusTrack} onRefresh={() => setTrkTick(x => x + 1)} />
                  )}
                </>))}
              {group('kml', t('map.grp.kml'), kmlShown > 0 ? files.length : 0, <>
              <div className="kml-add">
                <label className="btn btn-sm upload">{t('map.upload')}<input type="file" multiple onChange={e => { onUpload(e.target.files); e.target.value = ''; }} /></label>
                {canPickFolder && <label className="btn btn-sm btn-quiet upload">{t('map.uploadFolder')}<input type="file" multiple ref={el => { if (el) el.setAttribute('webkitdirectory', ''); }} onChange={e => { onUpload(e.target.files, true); e.target.value = ''; }} /></label>}
              </div>
              <p className="small muted">{t('map.kmlHelp')}</p>
              {!files.length && <p className="small muted">{t('map.licence')}</p>}
              {kmlMsg && <p className="note small">{kmlMsg}</p>}
              {kmlErr && <p className="note warn small">{kmlErr}</p>}
              {files.length > 0 && (
                <div className="seg sm kml-group" role="radiogroup" aria-label={t('map.groupBy')}>
                  {(['fir', 'file'] as const).map(g => <button key={g} role="radio" aria-checked={(lp.kmlGroup ?? 'fir') === g} className={(lp.kmlGroup ?? 'fir') === g ? 'on' : ''} onClick={() => setLayerPrefs({ kmlGroup: g })}>{t(g === 'fir' ? 'map.byFir' : 'map.byFile')}</button>)}
                </div>
              )}
              {files.length > 0 && (lp.kmlGroup ?? 'fir') === 'fir' && (
                <div className="firgroups">
                  {firGroups.map(g => {
                    const meta = CA_FIRS.find(x => x.code === g.code);
                    const open = openFirs.has(g.code);
                    const partial = !(lp.kmlFirOn ?? []).includes(g.code) && g.items.some(x => (lp.kmlFirNodes?.[x.fl.id] ?? []).some(k => k.startsWith(`${g.code}|`)));
                    return (
                      <div key={g.code} className={`firgroup${open ? ' open' : ''}`} data-fir={g.code}>
                        <div className="fg-h">
                          <button className={`tn-x${open ? ' open' : ''}`} onClick={() => { const n = new Set(openFirs); if (n.has(g.code)) n.delete(g.code); else n.add(g.code); setOpenFirs(n); }} aria-expanded={open} aria-label={g.code}><Icon.chevron /></button>
                          <label>
                            <input type="checkbox" checked={(lp.kmlFirOn ?? []).includes(g.code)} ref={el => { if (el) el.indeterminate = partial; }} onChange={() => toggleFir(g.code)} disabled={g.code === 'PENDING'} />
                            {meta ? <b className="mono">{meta.code}</b> : <b>{t(g.code === 'OTHER' ? 'map.firOther' : 'map.firPending')}</b>}
                          </label>
                          <span className="muted small">{(g.n === 1 ? t('map.kmlFeature1') : t('map.kmlFeatures', { n: g.n }))}</span>
                        </div>
                        {open && g.items.map(({ fl, tree }) => (
                          <div key={fl.id} className="fg-file">
                            <div className="fg-fname small">{fl.name}</div>
                            <ul className="tree">{tree.map(n => <TreeNode key={n.id} n={n} on={new Set((lp.kmlFirNodes?.[fl.id] ?? []).filter(k => k.startsWith(`${g.code}|`)).map(k => k.slice(g.code.length + 1)))} toggle={id => toggleFirNode(fl.id, g.code, id)} openDepth={3} />)}</ul>
                          </div>
                        ))}
                      </div>
                    );
                  })}
                  <p className="small muted">{firErr ? t('map.firNoBounds') : t('map.firNote')}</p>
                </div>
              )}
              {files.map(fl => (
                <div key={fl.id} className="kmlfile">
                  <div className="kf-h"><b title={fl.name}>{fl.name}</b> <span className="muted small">{(fl.count === 1 ? t('map.kmlFeature1') : t('map.kmlFeatures', { n: fl.count }))}</span><button className="icon-btn" onClick={() => removeFile(fl.id)} title={t('map.kmlRemove')} aria-label={t('map.kmlRemove')}><Icon.x /></button></div>
                  <label className="kf-fir small">{t('map.firAssign')}
                    <select value={fl.fir ?? ''} onChange={e => setFileFir(fl.id, (e.target.value || null) as FirCode | null)}>
                      <option value="">{t('map.firAuto')}</option>
                      {CA_FIRS.map(x => <option key={x.code} value={x.code}>{x.code}</option>)}
                      <option value="OTHER">{t('map.firOther')}</option>
                    </select>
                  </label>
                  {(lp.kmlGroup ?? 'fir') === 'file' && <ul className="tree">{fl.tree.map(n => <TreeNode key={n.id} n={n} on={new Set(lp.kmlOn[fl.id] ?? [])} toggle={id => toggleNode(fl.id, id)} />)}</ul>}
                </div>
              ))}
              {files.length > 0 && <label className="lyr"><input type="checkbox" checked={labels} onChange={e => setLabels(e.target.checked)} /> {t('map.labels')}</label>}
              </>)}
              {group('saved', t('map.saved'), 0, <>
                {lp.saved.length > 0 && (
                  <ul className="saved">
                    {lp.saved.map((sv, i) => (
                      <li key={i}><button className="linkish" onClick={() => setLayerPrefs({ beforePreset: undefined, on: sv.on, kmlOn: sv.kml, kmlFirOn: sv.firOn ?? [], kmlFirNodes: sv.firNodes ?? {} })}>{sv.name}</button> <button className="icon-btn" onClick={() => setLayerPrefs({ saved: lp.saved.filter((_, k) => k !== i) })} aria-label={t('map.savedDelete', { a: sv.name })} title={t('map.savedDelete', { a: sv.name })}><Icon.x /></button></li>
                    ))}
                  </ul>
                )}
                <div className="savesel"><input value={selName} onChange={e => setSelName(e.target.value)} placeholder={t('map.saveName')} aria-label={t('map.saveName')} /><button className="btn btn-sm" onClick={saveSel} disabled={!selName.trim()}>{t('map.saveShort')}</button></div>
              </>)}
            </div>
          </aside>
        )}
        {timedOn && (
        <div className={'timebar' + (all.length ? '' : ' tb-offline')}>
          <button className="icon-btn" onClick={() => setPlaying(!playing)} disabled={!times.obs.length} aria-label={playing ? t('map.pause') : t('map.play')} title={playing ? t('map.pause') : t('map.play')}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d={playing ? 'M3 2h4v12H3zm6 0h4v12H9z' : 'M3 2v12l11-6z'} /></svg></button>
          <div className="tb-track">
            <div className="tb-seg obs" style={{ flexGrow: Math.max(1, times.obs.length) }}><span>{t('map.observed')}</span></div>
            <div className="tb-seg fcst" style={{ flexGrow: Math.max(1, times.fcst.length) }}><span>{t('map.forecast')}</span></div>
            <input type="range" min={0} max={Math.max(0, all.length - 1)} value={idx ?? 0} onChange={e => { setPlaying(false); setIdx(Number(e.target.value)); }} aria-label={lang === 'fr' ? 'Heure météo' : 'Weather time'} aria-valuetext={sliderLabel} disabled={!all.length} />
          </div>
          {times.obs.length > 0 && idx !== times.obs.length - 1 && <button className="btn btn-sm tb-latest"
            onClick={() => { setPlaying(false); setIdx(times.obs.length - 1); }}>{lang === 'fr' ? 'Dernière obs.' : 'Latest obs.'}</button>}
          <span className={`tb-label ${cur?.k ?? ''}`}>{sliderLabel}</span>
        </div>
        )}
        {cur?.k === 'fcst' && (lp.on.radar || lp.on.radarSnow) && <p className="map-note">{t('map.radarRange')}</p>}
      </div>
      {website && !demo && <AirSitWebsite id={siteId} direct={directSite} map={mapReady?map.current:null} base={baseTiles.current} site={selected} wide={wide} toggle={() => setWide(!wide)} close={closeWebsite} />}
    </Panel>
  );
}
