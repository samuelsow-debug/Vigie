// "Waypoints & navaids" map layer: enroute fixes/waypoints and radio navaids, low and/or high structure, drawn on one
// canvas (tens of thousands of points stay fast), names written where they fit, details on hover or tap.
// Sources and their order: shared/navdata.ts. Display only — not for navigation.
import { useEffect, useMemo, useState } from 'react';
import L from 'leaflet';
import { get, set } from 'idb-keyval';
import { dahExpired, dmsText, findNav, inStrata, mergeNavdata, NAV_ZOOM, type DahNavdata, type FaaNavdata, type Merged, type Navaid, type NavPoint, type OaNavdata, type Strata } from '../../shared/navdata';
import { usePersist } from '../store';

type T = (k: string, v?: Record<string, string | number>) => string;
/** AIRAC dates are UTC days: "2026-10-29" → "29 Oct 2026" / "29 oct. 2026". */
export const navDate = (lang: 'en' | 'fr') => (iso: string) => {
  const t = Date.parse(iso.length === 10 ? `${iso}T12:00:00Z` : iso);
  return Number.isFinite(t) ? new Intl.DateTimeFormat(lang === 'fr' ? 'fr-CA' : 'en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(t)) : iso;
};
export interface NavOpts { strata: Strata; points: boolean; navaids: boolean }

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const TYPE_LABEL: Record<Navaid['type'], string> = { VOR: 'VOR', VORDME: 'VOR/DME', VORTAC: 'VORTAC', TACAN: 'TACAN', DME: 'DME', NDB: 'NDB', NDBDME: 'NDB/DME' };
const isVorFam = (t: Navaid['type']) => t === 'VOR' || t === 'VORDME' || t === 'VORTAC' || t === 'TACAN' || t === 'DME';

// ---------------------------------------------------------------- data

export interface FaaFeed extends FaaNavdata { fetchedAt: string; stale?: boolean; error?: string; source: string }
export interface NavFeed {
  faa: { state: 'idle' | 'loading' | 'ok' | 'error'; data?: FaaFeed; error?: string };
  dah: { state: 'idle' | 'loading' | 'ok' | 'none' | 'error'; data?: DahNavdata; error?: string };
  oa: OaNavdata | null;
}
const FAA_CACHE = 'vigie.navdata.faa.v1';
const FAA_CACHE_MS = 12 * 3600_000;

/** Loads the three sources once the layer is turned on: FAA (kept 12 h in this browser), DAH (behind the passcode),
 *  OurAirports (bundled with the app, loaded on demand). */
export function useNavData(on: boolean): { feed: NavFeed; merged: Merged | null; reload: () => void } {
  const [feed, setFeed] = useState<NavFeed>({ faa: { state: 'idle' }, dah: { state: 'idle' }, oa: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!on) return;
    let gone = false;
    const fresh = tick > 0;
    setFeed(f => ({ ...f, faa: { ...f.faa, state: f.faa.data ? f.faa.state : 'loading' }, dah: { ...f.dah, state: f.dah.data ? f.dah.state : 'loading' } }));
    (async () => {
      try {
        const c = fresh ? null : ((await get(FAA_CACHE).catch(() => null)) as { at: number; data: FaaFeed } | null);
        if (c && Date.now() - c.at < FAA_CACHE_MS && c.data?.points?.length) { if (!gone) setFeed(f => ({ ...f, faa: { state: 'ok', data: c.data } })); return; }
        const r = await fetch(`/api/airspace?kind=navdata${fresh ? '&fresh=1' : ''}`);
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !Array.isArray(j.points)) throw new Error(j.error ?? `HTTP ${r.status}`);
        await set(FAA_CACHE, { at: Date.now(), data: j }).catch(() => {});
        if (!gone) setFeed(f => ({ ...f, faa: { state: 'ok', data: j } }));
      } catch (e) { if (!gone) setFeed(f => ({ ...f, faa: { state: f.faa.data ? 'ok' : 'error', data: f.faa.data, error: e instanceof Error ? e.message : String(e) } })); }
    })();
    fetch('/api/tiers?what=navdah').then(async r => {
      const j = await r.json().catch(() => ({}));
      if (gone) return;
      if (!r.ok) setFeed(f => ({ ...f, dah: { state: 'error', error: j.error ?? `HTTP ${r.status}` } }));
      else if (j.configured && Array.isArray(j.fixes)) setFeed(f => ({ ...f, dah: { state: 'ok', data: j as DahNavdata } }));
      else setFeed(f => ({ ...f, dah: { state: j.error ? 'error' : 'none', error: j.error } }));
    }).catch(e => !gone && setFeed(f => ({ ...f, dah: { state: 'error', error: e instanceof Error ? e.message : String(e) } })));
    import('../data/navaids-ca.json').then(m => { if (!gone) setFeed(f => ({ ...f, oa: (m.default ?? m) as unknown as OaNavdata })); }).catch(() => {});
    return () => { gone = true; };
  }, [on, tick]);
  const merged = useMemo(() => (feed.faa.data || feed.dah.data || feed.oa ? mergeNavdata(feed.faa.data ?? null, feed.dah.data ?? null, feed.oa) : null), [feed.faa.data, feed.dah.data, feed.oa]);
  return { feed, merged, reload: () => setTick(x => x + 1) };
}

// ---------------------------------------------------------------- hover text

function pointHtml(p: NavPoint, d: { dah?: DahNavdata; faaDate: string | null }, t: T, fmtDate: (iso: string) => string): string {
  const kind = t(p.comp ? `map.nv.k.${p.kind}C` : `map.nv.k.${p.kind}`);
  const strata = [p.lo ? t('map.nv.lo') : '', p.hi ? t('map.nv.hi') : ''].filter(Boolean).join(' · ');
  const src = p.src === 'faa' ? t('map.nv.src.faa', { d: d.faaDate ? fmtDate(d.faaDate) : '—' })
    : p.src === 'dah' ? t('map.nv.src.dah', { d: d.dah ? fmtDate(d.dah.effective) : '—' })
    : t('map.nv.src.dahFaa', { d: d.dah ? fmtDate(d.dah.effective) : '—', nm: (p.diffNm ?? 0).toFixed(2) });
  return `<b class="mono">${esc(p.id)}</b> <span class="muted">${esc(kind)}</span><br>${esc(strata)}<br><span class="mono small">${dmsText(p.lat, true)} ${dmsText(p.lon, false)}</span><br><span class="muted small">${esc(src)}</span>`;
}
function navaidHtml(n: Navaid, d: { dah?: DahNavdata; faaDate: string | null; oaRead: string | null }, t: T, fmtDate: (iso: string) => string): string {
  const head = `${n.id ? `<b class="mono">${esc(n.id)}</b> ` : ''}${esc(n.name)} <span class="muted">${TYPE_LABEL[n.type]}</span>`;
  const radio = [n.freq ? (n.type.startsWith('NDB') ? `${n.freq} kHz` : `${n.freq} MHz`) : '', n.ch ? `ch ${n.ch}` : ''].filter(Boolean).join(' · ');
  const strata = [n.lo ? t('map.nv.lo') : '', n.hi ? t('map.nv.hi') : ''].filter(Boolean).join(' · ');
  const src = n.src === 'faa' ? t('map.nv.src.faa', { d: d.faaDate ? fmtDate(d.faaDate) : '—' })
    : n.src === 'oa' ? t('map.nv.src.oa', { d: d.oaRead ? fmtDate(d.oaRead) : '—' })
    : t('map.nv.src.dah', { d: d.dah ? fmtDate(d.dah.effective) : '—' });
  const conf = n.dah && n.src !== 'dah' ? `<br><span class="muted small">${esc(t('map.nv.dahPos', { d: d.dah ? fmtDate(d.dah.effective) : '—' }))}</span>` : '';
  return `${head}${radio ? `<br>${esc(radio)}` : ''}<br>${esc(strata)}<br><span class="mono small">${dmsText(n.lat, true)} ${dmsText(n.lon, false)}</span><br><span class="muted small">${esc(src)}</span>${conf}`;
}

// ---------------------------------------------------------------- canvas layer

interface Hit { x: number; y: number; lat: number; lon: number; html: string }
const PANE = 'navPane';

/** Points and navaids on one canvas above the base map and charts, below markers. */
export class NavLayer extends L.Layer {
  private cv: HTMLCanvasElement | null = null;
  private hits: Hit[] = [];
  private tip: L.Tooltip | null = null;
  private raf = 0;
  private data: Merged;
  private o: NavOpts;
  private text: (x: NavPoint | Navaid) => string;
  constructor(data: Merged, o: NavOpts, text: (x: NavPoint | Navaid) => string) { super(); this.data = data; this.o = o; this.text = text; }

  update(data: Merged, o: NavOpts, text: (x: NavPoint | Navaid) => string) { this.data = data; this.o = o; this.text = text; this.schedule(); }

  onAdd(map: L.Map): this {
    if (!map.getPane(PANE)) { const p = map.createPane(PANE); p.style.zIndex = '450'; p.style.pointerEvents = 'none'; }
    this.cv = L.DomUtil.create('canvas', 'nav-canvas leaflet-zoom-hide', map.getPane(PANE));
    map.on('moveend zoomend resize viewreset', this.schedule, this);
    map.on('move', this.schedule, this);
    map.on('mousemove', this.onHover, this);
    map.on('mouseout', this.hideTip, this);
    map.on('click', this.onClick, this);
    this.draw();
    return this;
  }
  onRemove(map: L.Map): this {
    map.off('moveend zoomend resize viewreset', this.schedule, this);
    map.off('move', this.schedule, this);
    map.off('mousemove', this.onHover, this);
    map.off('mouseout', this.hideTip, this);
    map.off('click', this.onClick, this);
    cancelAnimationFrame(this.raf);
    this.hideTip();
    this.cv?.remove();
    this.cv = null;
    map.getContainer().classList.remove('nav-hover');
    return this;
  }

  private schedule() { cancelAnimationFrame(this.raf); this.raf = requestAnimationFrame(() => this.draw()); }

  /** Hover box of the nearest drawn point within `px`. */
  private nearest(pt: L.Point, px: number): Hit | null {
    let best: Hit | null = null, bd = px * px;
    for (const h of this.hits) { const d = (h.x - pt.x) ** 2 + (h.y - pt.y) ** 2; if (d <= bd) { bd = d; best = h; } }
    return best;
  }
  private onHover(e: L.LeafletMouseEvent) {
    const m = this._map;
    if (!m) return;
    const h = this.nearest(e.containerPoint, 8);
    m.getContainer().classList.toggle('nav-hover', Boolean(h));
    if (!h) { this.hideTip(); return; }
    if (!this.tip) this.tip = L.tooltip({ direction: 'top', offset: [0, -8], className: 'nav-tip', opacity: 1 });
    this.tip.setLatLng([h.lat, h.lon]).setContent(h.html);
    if (!m.hasLayer(this.tip)) this.tip.addTo(m);
  }
  private hideTip() { if (this.tip && this._map?.hasLayer(this.tip)) this._map.removeLayer(this.tip); }
  private onClick(e: L.LeafletMouseEvent) {
    const h = this.nearest(e.containerPoint, 14);
    if (h && this._map) L.popup({ className: 'nav-pop', offset: [0, -4] }).setLatLng([h.lat, h.lon]).setContent(h.html).openOn(this._map);
  }
  /** Opens the details of the point drawn nearest to a position (after "Find"). */
  openAt(lat: number, lon: number) {
    const m = this._map;
    if (!m) return;
    this.draw();
    const h = this.nearest(m.latLngToContainerPoint([lat, lon]), 3);
    if (h) L.popup({ className: 'nav-pop', offset: [0, -4] }).setLatLng([h.lat, h.lon]).setContent(h.html).openOn(m);
  }

  private draw() {
    const m = this._map, cv = this.cv;
    if (!m || !cv) return;
    const size = m.getSize(), dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(size.x * dpr) || cv.height !== Math.round(size.y * dpr)) { cv.width = Math.round(size.x * dpr); cv.height = Math.round(size.y * dpr); }
    cv.style.width = `${size.x}px`; cv.style.height = `${size.y}px`;
    L.DomUtil.setPosition(cv, m.containerPointToLayerPoint([0, 0]));
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.x, size.y);
    this.hits = [];
    const z = m.getZoom(), b = m.getBounds().pad(0.02);
    const s = b.getSouth(), n = b.getNorth(), w = b.getWest(), e = b.getEast();
    const inView = (lat: number, lon: number) => lat >= s && lat <= n && lon >= w && lon <= e;
    const dark = m.getContainer().classList.contains('dark-map');
    const C = dark
      ? { lo: '#7dd3fc', hi: '#f9a8d4', vor: '#86efac', ndb: '#fcd34d', halo: 'rgba(8,13,22,.92)' }
      : { lo: '#075985', hi: '#9d174d', vor: '#166534', ndb: '#92400e', halo: 'rgba(255,255,255,.92)' };
    const labels: Array<{ x: number; y: number; text: string; color: string; pri: number }> = [];
    const { strata } = this.o;

    if (this.o.points && z >= NAV_ZOOM.points) {
      for (const p of this.data.points) {
        if (!inStrata(p, strata) || !inView(p.lat, p.lon)) continue;
        const q = m.latLngToContainerPoint([p.lat, p.lon]);
        const color = strata === 'hi' || (strata === 'both' && p.hi && !p.lo) ? C.hi : C.lo;
        ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.3;
        pointSymbol(ctx, p, q.x, q.y);
        this.hits.push({ x: q.x, y: q.y, lat: p.lat, lon: p.lon, html: this.text(p) });
        if (z >= NAV_ZOOM.pointLabels) labels.push({ x: q.x + 6, y: q.y + 3.5, text: p.id, color, pri: p.comp ? 1 : 2 });
      }
    }
    if (this.o.navaids && z >= NAV_ZOOM.navaids) {
      for (const a of this.data.navaids) {
        if (!inStrata(a, strata) || !inView(a.lat, a.lon)) continue;
        const q = m.latLngToContainerPoint([a.lat, a.lon]);
        const color = isVorFam(a.type) ? C.vor : C.ndb;
        ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.4;
        navaidSymbol(ctx, a.type, q.x, q.y);
        this.hits.push({ x: q.x, y: q.y, lat: a.lat, lon: a.lon, html: this.text(a) });
        if (z >= NAV_ZOOM.navaidLabels) {
          const id = a.id ?? a.name;
          labels.push({ x: q.x + 9, y: q.y + 3.5, text: z >= 8 && a.freq ? `${id} ${a.freq}` : id, color, pri: 0 });
        }
      }
    }
    // names: navaids first, then compulsory points, then the rest; a name that would overlap one already written is skipped
    labels.sort((a, b2) => a.pri - b2.pri);
    ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.lineJoin = 'round';
    const taken: Array<[number, number, number, number]> = [];
    for (const l of labels) {
      const wd = ctx.measureText(l.text).width;
      const box: [number, number, number, number] = [l.x - 1, l.y - 9, l.x + wd + 1, l.y + 2];
      if (box[2] < 0 || box[0] > size.x || box[3] < 0 || box[1] > size.y) continue;
      if (taken.some(t => !(box[2] < t[0] || box[0] > t[2] || box[3] < t[1] || box[1] > t[3]))) continue;
      taken.push(box);
      ctx.lineWidth = 3; ctx.strokeStyle = C.halo; ctx.strokeText(l.text, l.x, l.y);
      ctx.fillStyle = l.color; ctx.fillText(l.text, l.x, l.y);
    }
  }
}

/** Triangle = named fix / reporting point, 4-point star = RNAV waypoint, small cross = computer navigation fix;
 *  filled = compulsory reporting point. */
function pointSymbol(ctx: CanvasRenderingContext2D, p: NavPoint, x: number, y: number) {
  ctx.beginPath();
  if (p.kind === 'cnf') { ctx.moveTo(x - 3, y - 3); ctx.lineTo(x + 3, y + 3); ctx.moveTo(x + 3, y - 3); ctx.lineTo(x - 3, y + 3); ctx.stroke(); return; }
  if (p.kind === 'rnav') {
    const pts: Array<[number, number]> = [[0, -5.5], [1.4, -1.4], [5.5, 0], [1.4, 1.4], [0, 5.5], [-1.4, 1.4], [-5.5, 0], [-1.4, -1.4]];
    pts.forEach(([dx, dy], i) => (i ? ctx.lineTo(x + dx, y + dy) : ctx.moveTo(x + dx, y + dy)));
  } else { ctx.moveTo(x, y - 5); ctx.lineTo(x + 4.6, y + 3); ctx.lineTo(x - 4.6, y + 3); }
  ctx.closePath();
  if (p.comp) ctx.fill(); else ctx.stroke();
}

/** Chart-like navaid symbols: hexagon (VOR), hexagon in a square (VOR/DME), hexagon with three blades (VORTAC),
 *  blades alone (TACAN), square (DME), dotted circle (NDB, with a square for NDB/DME). */
function navaidSymbol(ctx: CanvasRenderingContext2D, type: Navaid['type'], x: number, y: number) {
  const hex = (r: number) => { ctx.beginPath(); for (let i = 0; i < 6; i++) { const a = Math.PI / 3 * i; const px = x + r * Math.cos(a), py = y + r * Math.sin(a); if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); } ctx.closePath(); ctx.stroke(); };
  const dot = (r = 1.4) => { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); };
  const square = (h: number) => ctx.strokeRect(x - h, y - h, h * 2, h * 2);
  const blades = () => { for (const a of [Math.PI / 2, Math.PI / 2 + 2 * Math.PI / 3, Math.PI / 2 + 4 * Math.PI / 3]) { ctx.save(); ctx.translate(x + 7 * Math.cos(a), y + 7 * Math.sin(a)); ctx.rotate(a + Math.PI / 2); ctx.fillRect(-3, -1.6, 6, 3.2); ctx.restore(); } };
  switch (type) {
    case 'VOR': hex(6); dot(); break;
    case 'VORDME': hex(5.5); square(7.5); dot(); break;
    case 'VORTAC': hex(6); blades(); dot(); break;
    case 'TACAN': hex(5); blades(); break;
    case 'DME': square(5.5); dot(); break;
    case 'NDB':
    case 'NDBDME': {
      dot(1.8);
      for (let i = 0; i < 12; i++) { const a = Math.PI / 6 * i; ctx.beginPath(); ctx.arc(x + 6 * Math.cos(a), y + 6 * Math.sin(a), 0.9, 0, Math.PI * 2); ctx.fill(); }
      if (type === 'NDBDME') square(8.5);
      break;
    }
  }
}

// ---------------------------------------------------------------- layer panel

export function NavPanel({ feed, merged, prefs, set: setPrefs, zoom, t, onFind, onReload }: {
  feed: NavFeed; merged: Merged | null; prefs: NavOpts; set: (p: NavOpts) => void; zoom: number; t: T;
  onFind: (lat: number, lon: number) => void; onReload: () => void;
}) {
  const lang = usePersist(s => s.prefs.lang);
  const f = { num: (n: number) => new Intl.NumberFormat(lang === 'fr' ? 'fr-CA' : 'en-CA').format(n) };
  const [q, setQ] = useState('');
  const found = useMemo(() => (merged && q.trim().length >= 2 ? findNav(merged, q) : []), [merged, q]);
  const d = navDate(lang);
  const shown = useMemo(() => merged ? {
    pts: merged.points.filter(p => inStrata(p, prefs.strata)).length,
    aids: merged.navaids.filter(n => inStrata(n, prefs.strata)).length,
  } : null, [merged, prefs.strata]);
  const dah = feed.dah.data;
  return (
    <div className="nv-panel" data-nav-panel>
      <div className="seg sm" role="radiogroup" aria-label={t('map.nv.strata')}>
        {(['lo', 'hi', 'both'] as const).map(s => (
          <button key={s} role="radio" aria-checked={prefs.strata === s} className={prefs.strata === s ? 'on' : ''} data-nav-strata={s} onClick={() => setPrefs({ ...prefs, strata: s })}>{t(`map.nv.strata.${s}`)}</button>
        ))}
      </div>
      <div className="nv-kinds">
        <label className="lyr"><input type="checkbox" data-nav-pts checked={prefs.points} onChange={e => setPrefs({ ...prefs, points: e.target.checked })} /> {t('map.nv.points')}{shown && <span className="muted small"> {f.num(shown.pts)}</span>}</label>
        <label className="lyr"><input type="checkbox" data-nav-aids checked={prefs.navaids} onChange={e => setPrefs({ ...prefs, navaids: e.target.checked })} /> {t('map.nv.navaids')}{shown && <span className="muted small"> {f.num(shown.aids)}</span>}</label>
      </div>
      {((prefs.points && zoom < NAV_ZOOM.points) || (prefs.navaids && zoom < NAV_ZOOM.navaids)) && <p className="small muted" data-nav-zoomhint>{t('map.nv.zoom', { a: NAV_ZOOM.navaids, p: NAV_ZOOM.points, z: zoom })}</p>}
      <div className="nv-find">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder={t('map.nv.findPh')} aria-label={t('map.nv.find')} data-nav-find
          onKeyDown={e => { if (e.key === 'Enter' && found[0]) { onFind(found[0].lat, found[0].lon); setQ(''); } }} />
        {found.length > 0 && (
          <ul className="nv-found">
            {found.map((x, i) => <li key={`${x.id}-${i}`}><button className="linkish small" onClick={() => { onFind(x.lat, x.lon); setQ(''); }}>{x.label}</button></li>)}
          </ul>
        )}
        {q.trim().length >= 2 && merged && !found.length && <p className="small muted">{t('map.nv.notFound')}</p>}
      </div>
      <ul className="nv-legend small muted" aria-label={t('map.nv.legend')}>
        <li><svg viewBox="-7 -7 14 14" aria-hidden><path d="M0-5L4.6 3L-4.6 3Z" /></svg>{t('map.nv.k.fix')}</li>
        <li><svg viewBox="-7 -7 14 14" aria-hidden><path d="M0-5.5L1.4-1.4L5.5 0L1.4 1.4L0 5.5L-1.4 1.4L-5.5 0L-1.4-1.4Z" /></svg>{t('map.nv.k.rnav')}</li>
        <li><svg viewBox="-7 -7 14 14" aria-hidden><path className="fill" d="M0-5L4.6 3L-4.6 3Z" /></svg>{t('map.nv.compulsory')}</li>
        <li><svg viewBox="-9 -9 18 18" aria-hidden><path d="M6 0L3 5.2L-3 5.2L-6 0L-3-5.2L3-5.2Z" /></svg>VOR</li>
        <li><svg viewBox="-9 -9 18 18" aria-hidden><circle className="fill" r="1.8" /><circle r="6" strokeDasharray="1 2.1" /></svg>NDB</li>
      </ul>
      <div className="nv-status small" data-nav-status>
        {feed.faa.state === 'loading' && <p className="muted">{t('map.nv.loading')}</p>}
        {feed.faa.state === 'error' && <p className="note warn">{t('map.nv.faaErr', { e: feed.faa.error ?? '' })} <button className="linkish" onClick={onReload}>{t('map.nv.retry')}</button></p>}
        {feed.faa.data?.stale && <p className="note warn">{t('map.nv.faaStale')}</p>}
        {feed.dah.state === 'none' && <p className="note warn">{t('map.nv.dahNone')}</p>}
        {feed.dah.state === 'error' && <p className="note warn">{t('map.nv.dahErr', { e: feed.dah.error ?? '' })}</p>}
        {dah && dahExpired(dah) && <p className="note warn" data-nav-dah-old>{t('map.nv.dahOld', { d: d(dah.next) })}</p>}
      </div>
      {prefs.strata !== 'lo' && <p className="small note" data-nav-gap>{t('map.nv.gapHi')}</p>}
      <details className="nv-src small">
        <summary>{t('map.nv.sources')}</summary>
        <ul>
          <li>{t('map.nv.s.faa', { d: feed.faa.data?.updated ? d(feed.faa.data.updated) : '—', n: f.num(merged?.counts.faaPts ?? 0), m: f.num(merged?.counts.faaNav ?? 0) })}</li>
          <li>{dah ? t('map.nv.s.dah', { i: dah.issue, d: d(dah.effective), to: d(dah.next), n: dah.fixes.length, m: dah.navaids.length, b: merged?.counts.both ?? 0 }) : t('map.nv.s.dahNone')}</li>
          <li>{t('map.nv.s.oa', { d: feed.oa ? d(feed.oa.read) : '—', n: f.num(merged?.counts.oaNav ?? 0), c: merged?.counts.dahConfirmed ?? 0 })}</li>
        </ul>
        <p className="muted">{t('map.nv.notNav')}</p>
      </details>
    </div>
  );
}

/** Hover/tap text for one point or navaid (closes over the source dates). */
export function navText(feed: NavFeed, t: T, fmtDate: (iso: string) => string) {
  const d = { dah: feed.dah.data, faaDate: feed.faa.data?.updated ?? null, oaRead: feed.oa?.read ?? null };
  return (x: NavPoint | Navaid) => ('kind' in x ? pointHtml(x, d, t, fmtDate) : navaidHtml(x, d, t, fmtDate));
}
