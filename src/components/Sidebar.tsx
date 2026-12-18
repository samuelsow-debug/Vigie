// Side menu: sections, the monitoring scope (tick to monitor, drag / touch-and-hold to reorder), tools.
import { useEffect, useState } from 'react';
import { closestCenter, DndContext, KeyboardSensor, MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { getAirport } from '../airports';
import type { AirportView } from '../derive';
import { useT } from '../i18n';
import { useLive, usePersist, type View } from '../store';
import { BrandMark, Icon, NavIcon } from '../ui';

function ScopeItem({ icao, v, selected, editing, canRemove, onRemove }: { icao: string; v: AirportView | undefined; selected: boolean; editing: boolean; canRemove: boolean; onRemove: () => void }) {
  const t = useT();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: icao });
  const paused = usePersist(s => s.prefs.paused.includes(icao));
  const toggle = usePersist(s => s.togglePaused);
  const patch = usePersist(s => s.patchPrefs);
  const ap = v?.ap ?? getAirport(icao);
  const cat = v?.metar?.cat.cat ?? '';
  const level = v?.attention.some(a => a.level === 'crit') ? 'crit' : v?.attention.some(a => a.level === 'warn') ? 'warn' : null;
  const select = () => {
    if (usePersist.getState().prefs.view === 'overview') {
      patch({ selected: icao });
      useLive.getState().setUi({ menuOpen: false, overviewAirport: icao });
      return;
    }
    const view = usePersist.getState().prefs.view;
    patch({ selected: icao, ...(view === 'notams' ? { notamScope: 'selected' as const } : {}) });
    useLive.getState().setUi({ menuOpen: false, mobileDetail: true, focusAirport: view === 'wx' ? icao : null });
    if (view === 'ops') requestAnimationFrame(() => document.getElementById(`rw-${icao}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  };
  const title = `${ap?.name ?? icao}${v?.attention.length ? ' — ' + v.attention.map(a => t(`att.${a.code}`)).join(', ') : ''}`;
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={`${selected ? 'on' : ''}${isDragging ? ' dragging' : ''}${paused ? ' off' : ''}${editing ? ' editing' : ''}`}>
      <input type="checkbox" checked={!paused} onChange={() => toggle(icao)} aria-label={t('side.monitor', { x: icao })} title={paused ? t('side.paused') : t('side.monitored')} />
      <span className={`sc-dot ${paused ? '' : cat}`} aria-hidden />
      <button className="sc-code" disabled={paused} onClick={select} aria-pressed={selected} title={title}>
        {icao}{level && !paused && <span className={`att ${level}`} aria-label={level} />}
      </button>
      <button className="sc-city" disabled={paused} onClick={select} tabIndex={-1} title={title}>{paused ? t('side.paused') : ap?.city ?? ap?.name ?? ''}</button>
      {editing
        ? <button className="sc-remove" onClick={onRemove} disabled={!canRemove} aria-label={t('side.remove', { x: icao })} title={canRemove ? t('side.remove', { x: icao }) : t('side.lastOne')}><Icon.x /></button>
        : <button className="sc-grip" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={t('side.reorder', { x: icao })} title={t('reorderHint')}><Icon.grip /></button>}
    </li>
  );
}

export function Sidebar({ views }: { views: AirportView[] }) {
  const t = useT();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const move = usePersist(s => s.moveAirport);
  const setUi = useLive(s => s.setUi);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 280, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    move(prefs.airports.indexOf(String(e.active.id)), prefs.airports.indexOf(String(e.over.id)));
  };
  const go = (view: View) => { patch({ view }); setUi({ menuOpen: false }); };
  const nav: Array<{ v: View; on: boolean; icon: keyof typeof NavIcon; label: string; badge?: number }> = [
    { v: 'shift', on: prefs.view === 'shift', icon: 'shift', label: t('nav.shift') },
    { v: 'ops', on: prefs.view === 'ops', icon: 'ops', label: t('nav.ops') },
    { v: 'notams', on: prefs.view === 'notams', icon: 'notams', label: t('nav.notams') },
    { v: 'wx', on: prefs.view === 'wx', icon: 'wx', label: t('nav.wx') },
    { v: 'outlook', on: prefs.view === 'outlook', icon: 'outlook', label: t('nav.outlook') },
    { v: 'demand', on: prefs.view === 'demand', icon: 'demand', label: t('nav.demand') },
    { v: 'map', on: prefs.view === 'map', icon: 'map', label: t('nav.map') },
    { v: 'mail', on: prefs.view === 'mail', icon: 'mail', label: t('nav.mail') },
    { v: 'liveatc', on: prefs.view === 'liveatc', icon: 'liveatc', label: t('nav.liveatc') },
    { v: 'flightaware', on: prefs.view === 'flightaware', icon: 'flightaware', label: t('nav.flightaware') },
  ];
  const monitored = prefs.airports.length - prefs.paused.filter(p => prefs.airports.includes(p)).length;
  // remove airports: an Edit mode shows a remove button per airport; the last removal can be undone
  const removeAirport = usePersist(s => s.removeAirport);
  const [editing, setEditing] = useState(false);
  const [undo, setUndo] = useState<{ icao: string; index: number; paused: boolean; selected: boolean } | null>(null);
  useEffect(() => { if (!undo) return; const id = setTimeout(() => setUndo(null), 12_000); return () => clearTimeout(id); }, [undo]);
  const remove = (icao: string) => {
    setUndo({ icao, index: prefs.airports.indexOf(icao), paused: prefs.paused.includes(icao), selected: prefs.selected === icao });
    removeAirport(icao);
  };
  const restore = () => {
    if (!undo) return;
    const p = usePersist.getState().prefs;
    if (!p.airports.includes(undo.icao)) {
      const airports = [...p.airports];
      airports.splice(Math.min(undo.index, airports.length), 0, undo.icao);
      patch({ airports, paused: undo.paused ? [...p.paused, undo.icao] : p.paused, ...(undo.selected ? { selected: undo.icao } : {}) });
    }
    setUndo(null);
  };
  return (
    <>
    {!prefs.sidebar && prefs.view !== 'overview' && <nav className="icon-rail" aria-label={t('side.sections')}>
      <button onClick={() => go('overview')} title={t('nav.overview')} aria-label={t('nav.overview')}><BrandMark /></button>
      {nav.map(n => {
        const Glyph = NavIcon[n.icon];
        return <button key={n.v} aria-label={n.label} title={n.label} aria-current={n.on ? 'page' : undefined} onClick={() => go(n.v)}><Glyph /></button>;
      })}
      <button title={t('settings')} aria-label={t('settings')} onClick={() => setUi({ modal: 'settings' })}><NavIcon.gear /></button>
    </nav>}
    <aside id="sidebar" className="sidebar" aria-label={t('side.menu')}>
      <button className="brand home-brand" onClick={() => go('overview')} aria-keyshortcuts="0"
        title={t('nav.overview') + ' (0)'} aria-current={prefs.view === 'overview' ? 'page' : undefined}>
        <BrandMark />
        <span>
          <span className="brand-name">Vigie 3.0</span>
          <span className="brand-sub">{t('nav.overview')}</span>
        </span>
      </button>
      <nav className="nav" aria-label={t('side.sections')}>
        {nav.map((n, i) => {
          const I = NavIcon[n.icon];
          const key = 'S192345678'[i];
          return (
            <button key={n.v} className={n.on ? 'on' : ''} aria-current={n.on ? 'page' : undefined} onClick={() => go(n.v)} title={`${n.label} (${key})`} aria-keyshortcuts={String(key)}>
              <I />{n.label}<kbd className="nav-key" aria-hidden>{key}</kbd>
            </button>
          );
        })}
      </nav>
      <div className="side-sep" />
      <div className="side-scroll">
      <div className="scope-h">
        <span className="eyebrow">{t('side.scope')} <span className="scope-n">{monitored}/{prefs.airports.length}</span></span>
        <span className="scope-acts">
          <button onClick={() => setEditing(e => !e)} aria-pressed={editing} className={editing ? 'on' : ''}>{editing ? t('side.done') : t('side.edit')}</button>
          <button onClick={() => setUi({ modal: 'add', menuOpen: false })} aria-label={t('add')} title={t('add')}>+ {t('side.add')}</button>
        </span>
      </div>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onEnd}>
        <SortableContext items={prefs.airports} strategy={verticalListSortingStrategy}>
          <ul className="scope">
            {prefs.airports.map(icao => <ScopeItem key={icao} icao={icao} v={views.find(v => v.icao === icao)} selected={prefs.selected === icao} editing={editing} canRemove={prefs.airports.length > 1} onRemove={() => remove(icao)} />)}
          </ul>
        </SortableContext>
      </DndContext>
      {undo && (
        <div className="scope-undo" role="status">
          <span>{t('side.removed', { x: undo.icao })}</span>
          <button onClick={restore}>{t('side.undo')}</button>
        </div>
      )}
      {editing && <p className="scope-hint">{t('side.editHint')} {t('side.hint')}</p>}
      </div>
      {/* always in view, under the list: what its dots mean, and how to read an explanation with a finger */}
      <div className="side-legend">
        <p className="scope-legend" data-scope-legend aria-label={t('side.legend')}>
          {(['VFR', 'MVFR', 'IFR', 'LIFR'] as const).map(c => <span key={c}><i className={`sc-dot ${c}`} aria-hidden />{c}</span>)}
          <span><i className="att warn" aria-hidden />{t('side.legend.warn')}</span>
          <span><i className="att crit" aria-hidden />{t('side.legend.crit')}</span>
        </p>
        <p className="scope-hint touch-only" data-touch-hint>{t('tip.touch')}</p>
      </div>
      <div className="side-foot">
        <button className="side-link" onClick={() => setUi({ modal: 'settings', menuOpen: false })} title={t('settings')}><NavIcon.gear /><span>{t('settings')}</span></button>
        <button className="side-link" onClick={() => setUi({ modal: 'about', menuOpen: false })} title={t('side.sources')}><NavIcon.info /><span>{t('side.sourcesShort')}</span></button>
        <a className="side-link" href="https://plan.navcanada.ca/" target="_blank" rel="noreferrer" title={t('side.cfps')}><NavIcon.ext /><span>CFPS</span></a>
      </div>
    </aside>
    </>
  );
}
