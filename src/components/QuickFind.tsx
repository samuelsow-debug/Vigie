import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { activeAirports, HUBS, useLive, usePersist, type View } from '../store';
import { getAirport } from '../airports';
import { useT } from '../i18n';
import { sectionKeys } from '../sections';
import { useShift } from '../shift/Provider';
import { useWebinar } from '../webinar/session';
import { BrandMark, Icon, ModalLayer, NavIcon } from '../ui';

const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const FindIcon = () => <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
  <circle cx="8.5" cy="8.5" r="5.8"/><path d="M13 13l4.7 4.7"/>
</svg>;

export function QuickFind() {
  const t = useT();
  const [shown, show] = useState(false);
  const locked = useLive(s => s.ui.authRequired);
  useEffect(() => {
    if (locked) { show(false); return; }
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.altKey || e.shiftKey ||
          !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k' || useLive.getState().ui.menuOpen ||
          document.querySelector('dialog[open]') || document.fullscreenElement) return;
      e.preventDefault();
      show(true);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [locked]);
  return <>
    <button className="find-launch" title={t('find.title') + ' (Ctrl K / ⌘ K)'} aria-label={t('find.title')}
      aria-keyshortcuts="Control+k Meta+k" aria-haspopup="dialog" onClick={() => show(true)}>
      <FindIcon/><span>{t('find.title')}</span><kbd>{/Mac|iPad|iPhone/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
    </button>
    {shown && !locked && createPortal(<Finder close={() => show(false)} />, document.body)}
  </>;
}

type Entry = { id: string; label: string; hint: string; extra?: string; icon: ReactNode; run: () => void };
function Finder({ close }: { close: () => void }) {
  const id = useId();
  const t = useT();
  const [query, setQuery] = useState('');
  const [cursor, focus] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const setUi = useLive(s => s.setUi);
  const { ready, openNextCall, open, selectCall, setCptAirport } = useShift();
  const { up, job } = useWebinar();
  const go = (view: View) => {
    patch({ view });
    if (view === 'demand') setCptAirport('');
    if (view === prefs.view) window.scrollTo(0, 0);
  };
  const tools: Entry[] = [
    { id: 'overview', label: t('nav.overview'), hint: '0', icon: <BrandMark/>, run: () => go('overview') },
  ];
  if (ready && !prefs.hiddenSections.includes('shift')) tools.push(
    { id: 'impact', label: t('find.impact'), extra: 'critical windows fenêtres critiques TAF simulation what if',
      hint: t('nav.shift'), icon: <NavIcon.demand/>, run: () => { open('impact'); go('shift'); } },
    { id: 'brief', label: t('find.call'), extra: 'NOC planning briefing appel', hint: t('nav.shift'), icon: <Icon.calendar/>,
      run: () => { openNextCall(); go('shift'); } },
    { id: 'webinar', label: t('find.webinar'), extra: 'Upmeet Teams recording record enregistrer transcript courriel recap résumé',
      hint: t('nav.shift'), icon: <NavIcon.mail/>, run: () => {
        if (!job && !up.job && /upmeet|teams/.test(normalize(query))) up.show(true);
        selectCall('webinar'); open('brief'); go('shift');
      } },
  );
  const hub = [prefs.selected, prefs.demandSel].find(x => HUBS.includes(x)) ?? HUBS[0];
  if (ready && !prefs.hiddenSections.includes('demand')) tools.push({
    id: 'cpt', label: t('find.cpt'), extra: 'capacity capacité', hint: hub, icon: <NavIcon.demand/>,
    run: () => { setCptAirport(hub); patch({view: 'demand'}); window.scrollTo(0, 0); },
  });
  if (ready && !prefs.hiddenSections.includes('demand')) tools.push({
    id: 'compare', label: t('ov.compare'), extra: 'matrix matrice AAR', hint: 'UTC', icon: <NavIcon.demand/>,
    run: () => { go('demand'); setUi({ compareOpen: true }); },
  });
  const airports: Entry[] = activeAirports(prefs).map(icao => {
    const ap = getAirport(icao);
    return { id: icao, label: ap?.city || ap?.name || icao, hint: t('find.details'), icon: <b>{icao}</b>,
      extra: [ap?.iata, ap?.name].join(' '), run: () => {
        if (prefs.view === 'overview') patch({selected: icao});
        setUi({ overviewAirport: icao });
      } };
  });
  const sections: Entry[] = prefs.sectionOrder.filter(x => !prefs.hiddenSections.includes(x)).map(view => {
    const Glyph = NavIcon[view];
    return { id: view, label: t(`nav.${view}`), hint: sectionKeys[view], icon: <Glyph/>, run: () => go(view) };
  });
  sections.push({ id: 'settings', label: t('settings'), hint: '', icon: <NavIcon.gear/>, run: () => setUi({ modal:'settings' }) },
    { id: 'add', label: t('add'), hint: '', icon: <Icon.plus/>, run: () => setUi({ modal:'add' }) });
  const words = normalize(query.trim()).split(/\s+/);
  const matches = (x: Entry) => words.every(w => normalize([x.label,x.id,x.extra].join(' ')).includes(w));
  const groups = [
    { label: t('find.quick'), rows: tools.filter(matches) },
    { label: t('side.scope'), rows: airports.filter(matches) },
    { label: t('side.sections'), rows: sections.filter(matches) },
  ];
  const results = groups.flatMap(g => g.rows);
  const index = Math.min(cursor, results.length - 1);
  const pick = (item: Entry) => { close(); item.run(); };
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    if (index <= 0) el.scrollTop = 0;
    else el.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'});
  }, [index, query]);
  return <ModalLayer labelledBy={id} onClose={close}>
    <div className="finder">
      <header><FindIcon/>
        <label htmlFor={id+'-q'} id={id}>{t('find.title')}</label>
        <input data-initial-focus id={id+'-q'} type="text" autoComplete="off" spellCheck={false}
          placeholder={t('find.example')} role="combobox" aria-autocomplete="list" aria-expanded="true"
          aria-controls={id+'-list'} aria-activedescendant={results[index] ? id+index : undefined}
          value={query} onChange={e => { setQuery(e.target.value); focus(0); }}
          onKeyDown={e => {
            if (!results.length || e.nativeEvent.isComposing) return;
            if (e.key==='Enter') { e.preventDefault(); pick(results[index]); }
            if (e.key==='ArrowDown' || e.key==='ArrowUp') {
              e.preventDefault(); focus((index + (e.key==='ArrowDown' ? 1 : -1) + results.length) % results.length);
            }
          }}/>
        <button className="icon-btn" aria-label={t('close')} onClick={close}><Icon.x/></button>
      </header>
      <div role="listbox" id={id+'-list'} aria-label={t('find.title')} ref={list}>
        {groups.filter(g => g.rows.length).map(g => <div role="group" key={g.label} aria-label={g.label}>
          <h3 className="eyebrow">{g.label}</h3>
          {g.rows.map(item => {
            const i = results.indexOf(item);
            return <button key={item.id} id={id+i} type="button" role="option" aria-selected={i===index}
              tabIndex={-1} onMouseDown={e=>e.preventDefault()} onClick={() => pick(item)}>
              <span>{item.icon}</span>{item.label}<small>{item.hint}</small>
            </button>;
          })}
        </div>)}
      </div>
      {!results.length && <p role="status">{t('find.none')}</p>}
      <footer>{t('find.keys')}</footer>
    </div>
  </ModalLayer>;
}
