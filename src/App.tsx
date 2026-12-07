import { lazy, Suspense, useEffect } from 'react';
import { useLiveData } from './api';
import { useAirportViews } from './derive';
import { useT } from './i18n';
import { useLive, usePersist } from './store';
import { Sidebar } from './components/Sidebar';
import { FeedBanner, TopBar } from './components/TopBar';
import { AboutModal, AddAirportModal, AlertsModal, AuthGate, SettingsModal } from './components/Modals';
import { RunwaysPanel } from './views/Runways';
import { NotamDrawer, NotamPanel } from './views/NotamTimeline';
import { WeatherView } from './views/Weather';
import { OutlookView } from './views/Outlook';
import { DemandView } from './views/Demand';
import { MailView } from './views/Mail';
import { refreshAll, refreshDemand, refreshOutlook } from './api';
const MapView = lazy(() => import('./views/MapView').then(m => ({ default: m.MapView })));

function useTheme() {
  const theme = usePersist(s => s.prefs.theme);
  const lang = usePersist(s => s.prefs.lang);
  useEffect(() => {
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    apply();
    const mq = matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
}

export default function App() {
  useTheme();
  useLiveData();
  const t = useT();
  const view = usePersist(s => s.prefs.view);
  const demo = usePersist(s => s.prefs.demo);
  const sidebar = usePersist(s => s.prefs.sidebar);
  const patch = usePersist(s => s.patchPrefs);
  const ui = useLive(s => s.ui);
  const setUi = useLive(s => s.setUi);
  const views = useAirportViews();
  // Keyboard shortcuts (ignored while typing): 1–6 sections, R refresh, U UTC/local.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) return;
      const views = ['ops', 'wx', 'outlook', 'demand', 'map', 'mail'] as const;
      if (/^[1-6]$/.test(e.key)) { patch({ view: views[Number(e.key) - 1] }); return; }
      if (e.key === 'r' || e.key === 'R') {
        refreshAll(true);
        const v = usePersist.getState().prefs.view;
        if (v === 'outlook') refreshOutlook(true);
        if (v === 'demand') refreshDemand(true);
      }
      if (e.key === 'u' || e.key === 'U') patch({ timeMode: usePersist.getState().prefs.timeMode === 'utc' ? 'local' : 'utc' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [patch]);
  useEffect(() => {
    if (!ui.menuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setUi({ menuOpen: false }); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ui.menuOpen, setUi]);
  return (
    <div className={`shell view-${view}${sidebar ? '' : ' menu-off'}${ui.menuOpen ? ' menu-open' : ''}`}
      onClick={e => { if (ui.menuOpen && (e.target as HTMLElement).classList.contains('shell')) setUi({ menuOpen: false }); }}>
      <Sidebar views={views} />
      <div className="workspace">
        {demo && (
          <div className="demo-banner" role="alert">
            <span>{t('demo.banner')}</span>
            <button className="btn btn-sm" onClick={() => patch({ demo: false })}>{t('demo.exit')}</button>
          </div>
        )}
        <TopBar />
        <FeedBanner />
        <main className="main">
          {view === 'ops' && (<><RunwaysPanel views={views} /><NotamPanel views={views} /></>)}
          {view === 'wx' && <WeatherView views={views} />}
          {view === 'outlook' && <OutlookView />}
          {view === 'demand' && <DemandView views={views} />}
          {view === 'map' && <Suspense fallback={<p className="empty">{t('loading')}</p>}><MapView views={views} /></Suspense>}
          {view === 'mail' && <MailView views={views} />}
        </main>
      </div>
      {ui.menuOpen && <div className="scrim" onClick={() => setUi({ menuOpen: false })} aria-hidden />}
      {ui.drawer?.kind === 'notam' && <NotamDrawer id={ui.drawer.id} onClose={() => setUi({ drawer: null })} />}
      {ui.modal === 'settings' && <SettingsModal onClose={() => setUi({ modal: null })} />}
      {ui.modal === 'alerts' && <AlertsModal onClose={() => setUi({ modal: null })} />}
      {ui.modal === 'add' && <AddAirportModal onClose={() => setUi({ modal: null })} />}
      {ui.modal === 'about' && <AboutModal onClose={() => setUi({ modal: null })} />}
      {ui.authRequired && <AuthGate />}
    </div>
  );
}
