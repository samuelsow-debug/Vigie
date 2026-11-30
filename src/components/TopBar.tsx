import { useEffect, useState } from 'react';
import { getAirport } from '../airports';
import { refreshAll, refreshDemand, refreshOutlook } from '../api';
import { useT } from '../i18n';
import { useLive, usePersist } from '../store';
import { Icon, NavIcon, Seg } from '../ui';

const pad = (n: number) => String(n).padStart(2, '0');

function Clock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(id); }, []);
  return (
    <span className="clock" role="timer" aria-label="UTC">
      <i aria-hidden />{pad(now.getUTCHours())}:{pad(now.getUTCMinutes())}:{pad(now.getUTCSeconds())}Z
    </span>
  );
}

function RefreshStatus() {
  const t = useT();
  const wx = useLive(s => s.feeds.wx);
  const atis = useLive(s => s.feeds.atis);
  const notam = useLive(s => s.feeds.notam);
  const refreshSec = usePersist(s => s.prefs.refreshSec);
  const view = usePersist(s => s.prefs.view);
  const loading = wx.loading || atis.loading || notam.loading;
  const failed = [wx, atis, notam].some(f => f.error && f.error !== 'authentication required');
  const lastOk = Math.min(...[wx, atis, notam].map(f => f.lastOk ?? 0));
  const fmt = (ms: number) => { const d = new Date(ms); return `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}Z`; };
  const label = !lastOk ? t('refresh.never') : failed ? t('refresh.failedShort', { t: fmt(lastOk) }) : `${t('updated')} ${fmt(Math.max(...[wx, atis, notam].map(f => f.lastOk ?? 0)))}`;
  return (
    <div className={`refresh${failed ? ' is-failed' : ''}`} title={failed ? t('refresh.failed', { t: lastOk ? fmt(lastOk) : '—' }) : undefined}>
      <span className="refresh-meta">
        <span className="refresh-label">{label}</span>
        <span className="refresh-mode">{refreshSec ? t('refresh.every', { n: Math.round(refreshSec / 60) }) : t('refresh.manual')}</span>
      </span>
      <button className={`btn btn-sm${loading ? ' spin' : ''}`} onClick={() => { refreshAll(true); if (view === 'outlook') refreshOutlook(true); if (view === 'demand') refreshDemand(true); }} disabled={loading} title={t('refresh')}>
        <Icon.refresh /><span className="hide-sm">{t('refresh')}</span>
      </button>
    </div>
  );
}

export function TopBar() {
  const t = useT();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const alerts = usePersist(s => s.alerts.length);
  const setUi = useLive(s => s.setUi);
  const menuOpen = useLive(s => s.ui.menuOpen);
  const dark = prefs.theme === 'dark' || (prefs.theme === 'auto' && typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches);
  const ap = getAirport(prefs.selected);
  const toggleMenu = () => {
    if (matchMedia('(max-width: 1100px)').matches) setUi({ menuOpen: !menuOpen });
    else patch({ sidebar: !prefs.sidebar });
  };
  return (
    <header className="topbar">
      <button className="icon-btn ghost" onClick={toggleMenu} aria-label={t('side.menu')} title={t('side.menu')} aria-expanded={menuOpen || prefs.sidebar}><Icon.menu /></button>
      <div className="crumb">
        <span className="eyebrow">Vigie</span>
        <span className="muted hide-sm">/</span>
        <b>{t(`nav.${prefs.view}`)}</b>
        {prefs.view === 'wx' && ap && <span className="muted hide-sm">· {prefs.selected} {ap.city ?? ''}</span>}
      </div>
      <div className="topbar-r">
        <RefreshStatus />
        <Clock />
        <Seg label={t('set.time')} small value={prefs.timeMode} onChange={v => patch({ timeMode: v })} options={[{ v: 'utc', label: t('time.utc') }, { v: 'local', label: t('time.local'), title: t('time.localHint') }]} />
        <Seg label={t('set.lang')} small value={prefs.lang} onChange={v => { patch({ lang: v }); document.documentElement.lang = v; }} options={[{ v: 'en', label: 'EN' }, { v: 'fr', label: 'FR' }]} />
        <button className="icon-btn hide-sm" onClick={() => patch({ theme: dark ? 'light' : 'dark' })} title={dark ? t('set.theme.light') : t('set.theme.dark')} aria-label={t('set.theme')} aria-pressed={dark}>{dark ? <Icon.sun /> : <Icon.moon />}</button>
        <button className={`icon-btn bell${alerts ? ' has' : ''}`} onClick={() => setUi({ modal: 'alerts' })} title={t('alerts')} aria-label={`${t('alerts')}: ${alerts}`}>
          <NavIcon.bell />{alerts > 0 && <span className="count">{alerts}</span>}
        </button>
      </div>
    </header>
  );
}
