import { authState } from './auth';
import { flush } from './briefSync';
import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { WebinarStatus } from './webinar/Webinar';
import { ShiftProvider, ShiftPulse } from './shift/Provider';
const Shift = lazy(() => import('./shift/Desk'));
import { FieldProvider } from './components/FieldData';
import { TmiProvider } from './components/Tmi';
import { useLiveData } from './api';
import { useAirportViews } from './derive';
import { useT } from './i18n';
import { HUBS, useLive, usePersist, useStorageIssue } from './store';
import { sectionForKey } from './sections';
import { installTouchTips } from './touchTips';
import { Sidebar } from './components/Sidebar';
import { FeedBanner, OverviewLinks, TopBar } from './components/TopBar';
import { AuthGate } from './components/AuthGate';
import { Handover, WorkTools, useJournal } from './components/WorkTools';
import { AirportSheet, Overview } from './views/Overview';
import { refreshAll, refreshDemand, refreshOutlook } from './api';
const RunwaysPanel = lazy(() => import('./views/Runways').then(m => ({ default: m.RunwaysPanel })));
const WeatherView = lazy(() => import('./views/Weather').then(m => ({ default: m.WeatherView })));
const OutlookView = lazy(() => import('./views/Outlook').then(m => ({ default: m.OutlookView })));
const DemandView = lazy(() => import('./views/Demand').then(m => ({ default: m.DemandView })));
const MailView = lazy(() => import('./views/Mail').then(m => ({ default: m.MailView })));
const MapView = lazy(() => import('./views/MapView').then(m => ({ default: m.MapView })));
const LiveAtcView = lazy(() => import('./views/LiveAtc').then(m => ({ default: m.LiveAtcView })));
const FlightAwareView = lazy(() => import('./views/FlightAware').then(m => ({ default: m.FlightAwareView })));

const loadNotams = () => import('./views/NotamTimeline'), loadModals = () => import('./components/Modals'), loadFocus = () => import('./components/AirportFocus');
const NotamPanel = lazy(() => loadNotams().then(m => ({ default: m.NotamPanel })));
const NotamDrawer = lazy(() => loadNotams().then(m => ({ default: m.NotamDrawer })));
const AirportFocus = lazy(() => loadFocus().then(m => ({ default: m.AirportFocus })));
const SettingsModal = lazy(() => loadModals().then(m => ({ default: m.SettingsModal })));
const AlertsModal = lazy(() => loadModals().then(m => ({ default: m.AlertsModal })));
const AddAirportModal = lazy(() => loadModals().then(m => ({ default: m.AddAirportModal })));
const AboutModal = lazy(() => loadModals().then(m => ({ default: m.AboutModal })));

/** Once the first screen is up, fetch what can open over any section, so that it opens at once and also when the network is down. */
function usePreload() {
  useEffect(() => {
    const id = setTimeout(() => { for (const load of [loadNotams, loadModals, loadFocus]) load().catch(() => {}); }, 2500);
    return () => clearTimeout(id);
  }, []);
}

// A failed import (e.g. after a deployment) must not take the menu and other sections down.
class ViewBoundary extends Component<{ children: ReactNode; fallback: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/** Something that opens over the page: its file may still be on its way, and a failure to get it must be said. */
function Layer({ children }: { children: ReactNode }) {
  const t = useT();
  return <ViewBoundary fallback={
    <div className="feed-banner layer-error" role="alert" data-view-error>{t('view.error')} <button className="btn btn-sm" onClick={() => window.location.reload()}>{t('view.reload')}</button></div>
  }><Suspense fallback={null}>{children}</Suspense></ViewBoundary>;
}

function useTheme() {
  const theme = usePersist(s => s.prefs.theme);
  const lang = usePersist(s => s.prefs.lang);
  useEffect(() => {
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0e1b20' : '#e9efef');
    };
    apply();
    const mq = matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  // explanations given as tooltips, for a finger: touch and hold
  useEffect(() => installTouchTips(), []);
}

export default function App() {
  useTheme();
  usePreload();
  useLiveData();
  const t = useT();
  const view = usePersist(s => s.prefs.view);
  const lang = usePersist(s => s.prefs.lang);
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  const demo = usePersist(s => s.prefs.demo);
  const experience = usePersist(s => s.prefs.experience);
  const sidebar = usePersist(s => s.prefs.sidebar);
  const patch = usePersist(s => s.patchPrefs);
  const ui = useLive(s => s.ui);
  const setUi = useLive(s => s.setUi);
  const views = useAirportViews();
  useJournal(views);
  useEffect(()=>{
    if(demo || ui.authRequired) return;
    let active=true;
    const resume=async()=>{
      const auth=await authState();
      if(active && auth?.ok && auth.user) await flush('user:'+auth.user.name);
    };
    void resume();
    window.addEventListener('online',resume);
    return ()=>{active=false;window.removeEventListener('online',resume);};
  },[demo,ui.authRequired]);
  const solo = ui.airportFocus && !ui.authRequired ? views.find(v => v.icao === ui.airportFocus) : null;
  useEffect(() => {
    if (ui.airportFocus && !solo) setUi({ airportFocus: null });
  }, [ui.airportFocus, solo, setUi]);
  const storageIssue = useStorageIssue(s => s.issue);
  const title = t(`nav.${view}`);
  useEffect(() => {
    const route = new URLSearchParams(window.location.search).get('view');
    const cpt = new URLSearchParams(window.location.search).get('cpt') ?? '';
    if (route === 'demand' && HUBS.includes(cpt)) patch({ view: route, demandSel: cpt });
    else if (route === 'shift' || route === 'notams' || route === 'demand') patch({ view: route });
  }, [patch]);
  useEffect(() => { document.title = `Vigie — ${title}`; }, [title]);
  useEffect(() => {
    if (view !== 'demand' && useLive.getState().ui.compareOpen) setUi({ compareOpen: false });
    if (view !== 'ops' && view !== 'wx') window.scrollTo(0, 0);
    if (view !== 'ops' && view !== 'wx') setUi({ focusAirport: null });
  }, [view, setUi]);
  // Keyboard shortcuts (ignored while typing): 0–9 sections, S shift, R refresh, U UTC/local.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented || e.repeat) return;
      // a dialog that was asked for counts from the moment it is asked, also while its file is still loading
      const open = useLive.getState().ui;
      if (document.querySelector('dialog[open]') || open.menuOpen || open.modal || open.drawer) return;
      const el = e.target as HTMLElement | null;
      if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) return;
      const target = e.key === '0' ? 'overview' : sectionForKey(e.key);
      if (target) { patch({ view: target }); return; }
      if (e.key === 'r' || e.key === 'R') {
        refreshAll(true);
        const v = usePersist.getState().prefs.view;
        if (v === 'outlook') refreshOutlook(true);
        if (v === 'demand' || v === 'overview' || v === 'shift') refreshDemand(true);
      }
      if (e.key === 'u' || e.key === 'U') patch({ timeMode: usePersist.getState().prefs.timeMode === 'utc' ? 'local' : 'utc' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [patch]);
  useEffect(() => {
    if (!ui.menuOpen) return;
    const media = matchMedia('(max-width: 1100px)');
    const close = () => setUi({ menuOpen: false });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) close();
    };
    media.addEventListener('change', close);
    const active = document.querySelector<HTMLElement>('.sidebar [aria-current=page]');
    const target = active?.getClientRects().length ? active : document.querySelector<HTMLElement>('.sidebar .brand');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({block:'nearest'});
    window.addEventListener('keydown', onKey);
    return () => {
      media.removeEventListener('change', close);
      window.removeEventListener('keydown', onKey);
      if (!document.querySelector('dialog[open]')) document.querySelector<HTMLElement>('[aria-controls="sidebar"]')?.focus({ preventScroll: true });
    };
  }, [ui.menuOpen, setUi]);
  return (
    <TmiProvider><FieldProvider><ShiftProvider key={String(demo)} views={views}><div className={`shell ${experience} view-${view}${sidebar ? '' : ' menu-off'}${ui.menuOpen ? ' menu-open' : ''}`}
      onClick={e => { if (ui.menuOpen && (e.target as HTMLElement).classList.contains('shell')) setUi({ menuOpen: false }); }}>
      <Sidebar views={views} />
      <div className="workspace" inert={ui.menuOpen}>
        {demo && (
          <div className="demo-banner" role="alert">
            <span>{t('demo.banner')}</span>
            <button className="btn btn-sm" onClick={() => patch({ demo: false })}>{t('demo.exit')}</button>
          </div>
        )}
        <button className="skip-work" onClick={() => document.getElementById('vigie-work')?.focus()}>{t('nav.' + view)}</button>
        <TopBar />
        {offline && !demo && <div className="offline-note" role="alert">{lang === 'fr'
          ? 'Hors ligne · Vérifie l’heure des dernières données reçues.'
          : 'Offline · Check the timestamps of the last reports.'}</div>}
        {storageIssue && <div className="feed-banner" role="alert" data-storage-issue>{t('storage.issue')}</div>}
        <FeedBanner />
        {!ui.authRequired && <><WebinarStatus/>{view === 'overview'
          ? <div className="overview-nav"><ShiftPulse /><OverviewLinks /></div>
          : <ShiftPulse />}</>}
        {view !== 'overview' && view !== 'shift' && <WorkTools views={views} />}
        <main id="vigie-work" className="main" tabIndex={-1}>
          <ViewBoundary key={view} fallback={
            <section className="panel panel-b" role="alert" data-view-error>
              <p>{t('view.error')}</p>
              <button className="btn" onClick={() => window.location.reload()}>{t('view.reload')}</button>
            </section>
          }>
            <Suspense fallback={<p className="empty" role="status">{t('loading')}</p>}>
              {view === 'overview' && <Overview views={views} />}
              {view === 'ops' && <RunwaysPanel views={views} />}
              {view === 'notams' && <NotamPanel views={views} />}
              {view === 'shift' && !ui.authRequired && <Shift />}
              {view === 'wx' && <WeatherView views={views} />}
              {view === 'outlook' && <OutlookView />}
              {view === 'demand' && <DemandView views={views} />}
              {view === 'map' && !ui.authRequired && <MapView views={views} />}
              {view === 'mail' && <MailView key={String(demo)} views={views} />}
              {view === 'liveatc' && <LiveAtcView />}
              {view === 'flightaware' && <FlightAwareView />}
            </Suspense>
          </ViewBoundary>
        </main>
        <footer className="app-foot" data-disclaimer>{t('app.disclaimer')} <span className="touch-only">{t('tip.touch')}</span></footer>
      </div>
      {ui.menuOpen && <div className="scrim" onClick={() => setUi({ menuOpen: false })} aria-hidden />}
      {ui.overviewAirport && !ui.authRequired && <AirportSheet icao={ui.overviewAirport} views={views}/>}
      {solo && <Layer><AirportFocus v={solo} views={views}>{(tab, go, group) =>
        <ViewBoundary key={tab + solo.icao} fallback={<p className="empty" role="alert">{t('view.error')}</p>}>
          <Suspense fallback={<p className="empty" role="status">{t('loading')}</p>}>
            {tab === 'ops' && <RunwaysPanel views={[solo]} onNotams={() => go('notams')} />}
            {tab === 'wx' && <WeatherView views={[solo]} focusIcao={solo.icao} initialGroup={group} />}
            {tab === 'demand' && <DemandView views={[solo]} focusIcao={solo.icao} />}
            {tab === 'notams' && <NotamPanel views={[solo]} focusIcao={solo.icao} />}
            {tab === 'map' && <MapView views={[solo]} focusIcao={solo.icao} />}
          </Suspense>
        </ViewBoundary>}
      </AirportFocus></Layer>}
      {ui.drawer?.kind === 'notam' && <Layer><NotamDrawer id={ui.drawer.id} focusIcao={ui.drawer.icao ?? solo?.icao} onClose={() => setUi({ drawer: null })} /></Layer>}
      {ui.modal === 'handover' && <Handover views={views} />}
      {ui.modal === 'settings' && <Layer><SettingsModal onClose={() => setUi({ modal: null })} /></Layer>}
      {ui.modal === 'alerts' && <Layer><AlertsModal onClose={() => setUi({ modal: null })} /></Layer>}
      {ui.modal === 'add' && <Layer><AddAirportModal onClose={() => setUi({ modal: null })} /></Layer>}
      {ui.modal === 'about' && <Layer><AboutModal onClose={() => setUi({ modal: null })} /></Layer>}
      {ui.authRequired && <AuthGate />}
    </div></ShiftProvider></FieldProvider></TmiProvider>
  );
}
