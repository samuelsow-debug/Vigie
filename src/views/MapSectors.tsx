// "ACC sectors" map layer (1.41): NAV CANADA's Master Sector Description in 2D, by FIR — pick any FIR outline,
// specialty or sector, optionally only the altitude bands containing a level. Data served behind the passcode.
import L from 'leaflet';
import { useEffect, useMemo, useState } from 'react';
import { bandText, drawItems, FIR_NAMES, labelPoint, searchSectors, sectorId, sectorLabel, specColor, specId, type DrawItem, type SectorData } from '../../shared/sectors';
import { Icon } from '../ui';

type T = (k: string, p?: Record<string, string | number>) => string;
export interface SectorPrefs { sel?: string[]; level?: number | null; open?: string[] }
export type SectorFeed = { state: 'idle' | 'loading' | 'ok' | 'none' | 'error'; data?: SectorData; error?: string };

/** Loads the sector data once the layer is on (kept in memory only: NAV CANADA internal). */
export function useSectorData(on: boolean): SectorFeed & { reload: () => void } {
  const [feed, setFeed] = useState<SectorFeed>({ state: 'idle' });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!on || (feed.state === 'ok' && tick === 0)) return;
    let gone = false;
    setFeed(f => ({ ...f, state: f.data ? f.state : 'loading' }));
    fetch('/api/tiers?what=sectors').then(async r => {
      const j = await r.json().catch(() => ({}));
      if (gone) return;
      if (!r.ok) setFeed({ state: 'error', error: j.error ?? `HTTP ${r.status}` });
      else if (j.configured && Array.isArray(j.firs)) setFeed({ state: 'ok', data: j as SectorData });
      else setFeed({ state: j.error ? 'error' : 'none', error: j.error });
    }).catch(e => !gone && setFeed({ state: 'error', error: e instanceof Error ? e.message : String(e) }));
    return () => { gone = true; };
  }, [on, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...feed, reload: () => setTick(x => x + 1) };
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const LABEL_ZOOM = { fir: 0, spec: 4, sector: 5 } as const;

/** Polygons and labels of the selection. Canvas-rendered; labels shown by zoom (FIR always, specialty ≥ 4, sector ≥ 5). */
export class SectorLayer extends L.LayerGroup {
  private renderer = L.canvas({ padding: 0.3 });
  private labels = L.layerGroup();
  private items: DrawItem[] = [];
  private t: T;
  constructor(t: T) { super(); this.t = t; }
  onAdd(map: L.Map): this {
    super.onAdd(map);
    this.labels.addTo(map);
    map.on('zoomend', this.relabel, this);
    this.relabel();
    return this;
  }
  onRemove(map: L.Map): this {
    map.off('zoomend', this.relabel, this);
    this.labels.remove();
    super.onRemove(map);
    return this;
  }
  update(d: SectorData, sel: Set<string>, level: number | null, t: T) {
    this.t = t;
    this.clearLayers();
    this.items = drawItems(d, sel, level);
    // FIR outlines under specialties under sectors
    const order = { fir: 0, spec: 1, sector: 2 } as const;
    for (const it of [...this.items].sort((a, b) => order[a.kind] - order[b.kind])) {
      const latlngs = it.polys.map(p => p.map(r => r.map(([x, y]) => [y, x] as [number, number])));
      const style: L.PathOptions = it.kind === 'fir' ? { color: it.color, weight: 2.5, dashArray: '8 5', fill: false }
        : it.kind === 'spec' ? { color: it.color, weight: 2.2, fillColor: it.color, fillOpacity: 0.05 }
        : { color: it.color, weight: 1.3, fillColor: it.color, fillOpacity: 0.12 };
      const pg = L.polygon(latlngs, { ...style, renderer: this.renderer, interactive: true, className: `sc-${it.kind}` });
      pg.bindTooltip(this.tip(it, d), { sticky: true, className: 'sc-tip', direction: 'top' });
      this.addLayer(pg);
    }
    this.relabel();
  }
  private tip(it: DrawItem, d: SectorData): string {
    const t = this.t;
    const fir = `<b class="mono">${esc(it.fir)}</b> ${esc(FIR_NAMES[it.fir] ?? '')}`;
    if (it.kind === 'fir') {
      const f = d.firs.find(x => x.id === it.fir);
      return `${fir}<br><span class="muted">${esc(t('map.sc.firTip', { s: f?.specialties.length ?? 0, n: f?.specialties.reduce((n, s) => n + s.sectors.length, 0) ?? 0 }))}</span>`;
    }
    if (it.kind === 'spec') return `${fir} · ${t('map.sc.specialty')}<br><b>${esc(it.spec!)}</b>`;
    const x = it.sector!, b = it.band!;
    return `${fir} · ${esc(it.spec!)}<br><b class="mono">${esc(sectorLabel(x))}</b> <span class="mono">${esc(bandText(b, t('map.sc.sfc')) || t('map.sc.noBand'))}</span>${b.band ? ` <span class="muted small mono">(${esc(b.band)})</span>` : ''}`
      + (x.freq.length ? `<br>${esc(x.freq.join(' · '))}` : '')
      + (x.effective ? `<br><span class="muted small">${esc(t('map.sc.effective', { d: x.effective }))}</span>` : '');
  }
  private relabel() {
    const map = (this as unknown as { _map?: L.Map })._map;
    this.labels.clearLayers();
    if (!map) return;
    const z = map.getZoom();
    const seen = new Set<string>();
    for (const it of this.items) {
      if (z < LABEL_ZOOM[it.kind] || seen.has(it.id)) continue;
      const pt = labelPoint(it.kind === 'sector' ? it.sector!.layers.filter(b => this.items.some(i => i.id === it.id && i.band === b)).flatMap(b => b.polys) : it.polys);
      if (!pt) continue;
      seen.add(it.id);
      const text = it.kind === 'fir' ? it.fir : it.kind === 'spec' ? it.spec! : (it.sector!.code ?? it.sector!.name);
      this.labels.addLayer(L.marker([pt[1], pt[0]], { interactive: false, keyboard: false, icon: L.divIcon({ className: `sc-label sc-l-${it.kind}`, html: `<span style="color:${it.color}">${esc(text)}</span>`, iconSize: [0, 0] }) }));
    }
  }
}

/** Layer panel: level filter, search, and the FIR → specialty → sector tree with independent ticks. */
export function SectorPanel({ feed, prefs, set, t, onFocus, onReload }: {
  feed: SectorFeed; prefs: SectorPrefs; set: (p: SectorPrefs) => void; t: T; onFocus: (polys: Array<Array<Array<[number, number]>>>) => void; onReload: () => void;
}) {
  const [q, setQ] = useState('');
  const sel = useMemo(() => new Set(prefs.sel ?? []), [prefs.sel]);
  const open = useMemo(() => new Set(prefs.open ?? []), [prefs.open]);
  const d = feed.data;
  const found = useMemo(() => (d ? searchSectors(d, q) : null), [d, q]);
  if (feed.state === 'loading' || feed.state === 'idle') return <p className="small muted sc-panel">{t('loading')}</p>;
  if (!d) return <div className="sc-panel"><p className={`small ${feed.state === 'error' ? 'note warn' : 'muted'}`} data-sc-status={feed.state}>{feed.state === 'none' ? t('map.sc.none') : t('map.sc.err', { e: feed.error ?? '' })}</p><button className="btn btn-sm btn-quiet" onClick={onReload}>{t('map.sc.retry')}</button></div>;
  const toggle = (ids: string[], on: boolean) => { const s = new Set(sel); for (const id of ids) on ? s.add(id) : s.delete(id); set({ ...prefs, sel: [...s] }); };
  const flip = (id: string) => { const s = new Set(open); s.has(id) ? s.delete(id) : s.add(id); set({ ...prefs, open: [...s] }); };
  const isOpen = (id: string) => open.has(id) || Boolean(found);
  const level = prefs.level ?? null;
  return (
    <div className="sc-panel" data-sc-panel>
      <p className="small muted sc-src">{t('map.sc.src', { v: d.volume || d.title })}</p>
      <div className="sc-level">
        <label><input type="checkbox" checked={level != null} onChange={e => set({ ...prefs, level: e.target.checked ? 29000 : null })} data-sc-level-on /> {t('map.sc.atLevel')}</label>
        {level != null && <span className="sc-fl">FL<input type="number" min={0} max={600} step={10} inputMode="numeric" value={Math.round(level / 100)} aria-label={t('map.sc.fl')} data-sc-level
          onChange={e => { const n = Number(e.target.value); if (Number.isFinite(n) && n >= 0) set({ ...prefs, level: n * 100 }); }} /></span>}
      </div>
      <input className="sc-q" type="search" placeholder={t('map.sc.search')} aria-label={t('map.sc.search')} value={q} onChange={e => setQ(e.target.value)} data-sc-q />
      <div className="sc-acts">
        {sel.size > 0 && <span className="small muted">{t('map.sc.nSel', { n: sel.size })}</span>}
        {sel.size > 0 && <button className="linkish small" onClick={() => set({ ...prefs, sel: [] })} data-sc-clear>{t('map.sc.clear')}</button>}
      </div>
      <ul className="tree sc-tree">
        {d.firs.map(f => {
          const specs = f.specialties.filter(s => !found || found.specs.has(specId(f.id, s.name)));
          if (found && !specs.length && !`${f.id} ${FIR_NAMES[f.id] ?? ''}`.toUpperCase().includes(q.trim().toUpperCase())) return null;
          const allSec = f.specialties.flatMap(s => s.sectors.map(x => sectorId(f.id, s.name, x)));
          const allSpec = f.specialties.map(s => specId(f.id, s.name));
          const nSec = allSec.filter(id => sel.has(id)).length, nSpec = allSpec.filter(id => sel.has(id)).length;
          return (
            <li key={f.id} data-sc-fir={f.id}>
              <div className="tn">
                <button className={`tn-x${isOpen(f.id) ? ' open' : ''}`} onClick={() => flip(f.id)} aria-expanded={isOpen(f.id)} aria-label={f.id}><Icon.chevron /></button>
                <label title={f.doc}><input type="checkbox" checked={sel.has(f.id)} onChange={e => { toggle([f.id], e.target.checked); if (e.target.checked) onFocus(f.outline); }} data-sc-id={f.id} />
                  <b className="mono">{f.id}</b> {FIR_NAMES[f.id] ?? ''} {(nSec + nSpec) > 0 && <span className="lp-badge">{nSec + nSpec}</span>}</label>
              </div>
              {isOpen(f.id) && (
                <>
                  <div className="sc-bulk small">
                    <button className="linkish" onClick={() => toggle(allSpec, nSpec < allSpec.length)} data-sc-all-spec={f.id}>{nSpec < allSpec.length ? t('map.sc.allSpecs') : t('map.sc.noSpecs')}</button>
                    <button className="linkish" onClick={() => toggle(allSec, nSec < allSec.length)} data-sc-all-sec={f.id}>{nSec < allSec.length ? t('map.sc.allSectors', { n: allSec.length }) : t('map.sc.noSectors')}</button>
                  </div>
                  <ul>
                    {specs.map(s => {
                      const sid = specId(f.id, s.name), color = specColor(f, s.name);
                      const secs = s.sectors.filter(x => !found || found.sectors.has(sectorId(f.id, s.name, x)) || found.specs.has(sid) && !s.sectors.some(y => found.sectors.has(sectorId(f.id, s.name, y))));
                      const ids = s.sectors.map(x => sectorId(f.id, s.name, x)), n = ids.filter(id => sel.has(id)).length;
                      return (
                        <li key={sid} data-sc-spec={sid}>
                          <div className="tn">
                            <button className={`tn-x${isOpen(sid) ? ' open' : ''}`} onClick={() => flip(sid)} aria-expanded={isOpen(sid)} aria-label={s.name}><Icon.chevron /></button>
                            <label><input type="checkbox" checked={sel.has(sid)} onChange={e => { toggle([sid], e.target.checked); if (e.target.checked) onFocus(s.area); }} data-sc-id={sid} />
                              <i className="sc-sw" style={{ background: color }} /><span>{s.name}</span></label>
                            {s.sectors.length > 0 && <button className="linkish small sc-secs" onClick={() => toggle(ids, n < ids.length)} title={t('map.sc.specSectors')} data-sc-spec-secs={sid}>{n ? `${n}/` : ''}{ids.length}</button>}
                          </div>
                          {isOpen(sid) && (
                            <ul>
                              {secs.map(x => {
                                const id = sectorId(f.id, s.name, x);
                                return (
                                  <li key={id}>
                                    <div className="tn sc-sec">
                                      <label title={[x.freq.join(' · '), x.effective ? t('map.sc.effective', { d: x.effective }) : ''].filter(Boolean).join('\n')}>
                                        <input type="checkbox" checked={sel.has(id)} onChange={e => { toggle([id], e.target.checked); if (e.target.checked) onFocus(x.layers.flatMap(b => b.polys)); }} data-sc-id={id} />
                                        <span className="sc-sn">
                                          <span className="mono">{sectorLabel(x)}</span>
                                          <span className="small muted sc-bands">{x.layers.map(b => bandText(b, t('map.sc.sfc')) || t('map.sc.noBand')).join(' · ')}</span>
                                        </span>
                                      </label>
                                    </div>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </li>
          );
        })}
      </ul>
      <p className="small muted">{t('map.sc.note')}</p>
    </div>
  );
}
