import { useEffect, useState } from 'react';
import { QuickFind } from './QuickFind';
import { getAirport } from '../airports';
import { refreshAll, refreshDemand, refreshOutlook } from '../api';
import { useT } from '../i18n';
import { useLive, usePersist } from '../store';
import { BrandMark, Icon, NavIcon, Seg, useMedia } from '../ui';
import { SOURCES_DOWN } from '../feedHealth';

const pad = (n: number) => String(n).padStart(2, '0');

type FeedState = 'ok' | 'failed' | 'none';
/** State of the three core feeds (weather, ATIS, NOTAM): the dot beside the clock and the refresh label show it. */
function useFeedState() {
  const t = useT();
  const wx = useLive(s => s.feeds.wx);
  const atis = useLive(s => s.feeds.atis);
  const notam = useLive(s => s.feeds.notam);
  const feeds = [wx, atis, notam];
  const loading = feeds.some(f => f.loading);
  const failed = feeds.some(f => f.error && f.error !== 'authentication required');
  const oldest = Math.min(...feeds.map(f => f.lastOk ?? 0)), newest = Math.max(...feeds.map(f => f.lastOk ?? 0));
  const fmt = (ms: number) => { const d = new Date(ms); return `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}Z`; };
  const state: FeedState = failed ? 'failed' : !oldest ? 'none' : 'ok';
  const label = failed ? (oldest ? t('refresh.failedShort', { t: fmt(oldest) }) : t('refresh.failedNone')) : !oldest ? (loading || newest ? t('loading') : t('refresh.never')) : `${t('updated')} ${fmt(newest)}`;
  const title = failed ? (oldest ? t('refresh.failed', { t: fmt(oldest) }) : t('refresh.failedNoneLong')) : label;
  // which feeds failed, and why (the server's or the browser's own words, except when it is the sources behind a feed)
  const why = ([['wx', wx], ['atis', atis], ['notam', notam]] as const).filter(([, f]) => f.error && f.error !== 'authentication required')
    .map(([k, f]) => t('feed.why', { k: t(`feed.${k}`), e: f.error === SOURCES_DOWN ? t('feed.down') : f.error ?? '' })).join(' · ');
  return { state, loading, label, title, why };
}

/** A failed refresh, in words, on every screen width (the top bar has no room for it on tablets and phones). */
export function FeedBanner() {
  const t = useT();
  const feed = useFeedState();
  if (feed.state !== 'failed') return null;
  return (
    <div className="feed-banner" role="alert" data-feed-banner>
      <span><b>{feed.title}.</b> <span className="why">{feed.why}</span></span>
      <button className={`btn btn-sm${feed.loading ? ' spin' : ''}`} onClick={() => refreshAll(true)} disabled={feed.loading}><Icon.refresh />{t('feed.retry')}</button>
    </div>
  );
}

export function Clock() {
  const [now, setNow] = useState(new Date());
  const feed = useFeedState();
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(id); }, []);
  return (
    <span className="clock" role="timer" aria-label="UTC">
      <i className={`st-${feed.state}`} role="img" aria-label={feed.title} title={feed.title} data-feed-dot={feed.state} />{pad(now.getUTCHours())}:{pad(now.getUTCMinutes())}<span className="sec">:{pad(now.getUTCSeconds())}</span>Z
    </span>
  );
}

function RefreshStatus() {
  const t = useT();
  const feed = useFeedState();
  const refreshSec = usePersist(s => s.prefs.refreshSec);
  const view = usePersist(s => s.prefs.view);
  const { loading } = feed;
  return (
    <div className={`refresh is-${feed.state}`} title={feed.state === 'failed' ? feed.title : undefined} data-feed-state={feed.state}>
      <span className="refresh-meta">
        <span className="refresh-label" role="status">{feed.label}</span>
        <span className="refresh-mode">{refreshSec ? t('refresh.every', { n: Math.round(refreshSec / 60) }) : t('refresh.manual')}</span>
      </span>
      <button className={`btn btn-sm${loading ? ' spin' : ''}`} onClick={() => { refreshAll(true); if (view === 'outlook') refreshOutlook(true); if (view === 'demand' || view === 'overview' || view === 'shift') refreshDemand(true); }} disabled={loading} aria-label={t('refresh')} title={feed.state === 'failed' ? `${feed.title} — ${t('refresh')}` : t('refresh')}>
        <Icon.refresh /><span className="hide-sm">{t('refresh')}</span>
      </button>
    </div>
  );
}

export const PHONE = '(max-width: 700px)';

function useTheme() {
  const theme = usePersist(s => s.prefs.theme);
  const patch = usePersist(s => s.patchPrefs);
  const systemDark = useMedia('(prefers-color-scheme: dark)');
  const dark = theme === 'dark' || (theme === 'auto' && systemDark);
  return { dark, toggleTheme: () => patch({ theme: dark ? 'light' : 'dark' }) };
}

function DisplaySwitches() {
  const t = useT();
  const timeMode = usePersist(s => s.prefs.timeMode);
  const lang = usePersist(s => s.prefs.lang);
  const patch = usePersist(s => s.patchPrefs);
  return <>
    <Seg label={t('set.time')} small value={timeMode} onChange={v => patch({ timeMode: v })} options={[{ v: 'utc', label: t('time.utc') }, { v: 'local', label: t('time.local'), title: t('time.localHint') }]} />
    <Seg label={t('set.lang')} small value={lang} onChange={v => { patch({ lang: v }); document.documentElement.lang = v; }} options={[{ v: 'en', label: 'EN' }, { v: 'fr', label: 'FR' }]} />
  </>;
}

/** On a phone the header keeps one row: these settings sit in the menu instead. */
export function MenuDisplay() {
  const t = useT();
  const phone = useMedia(PHONE);
  const { dark, toggleTheme } = useTheme();
  if (!phone) return null;
  return <div className="side-display" data-side-display>
    <DisplaySwitches />
    <button className="icon-btn" onClick={toggleTheme} title={dark ? t('set.theme.light') : t('set.theme.dark')} aria-label={t('set.theme')} aria-pressed={dark}>{dark ? <Icon.sun /> : <Icon.moon />}</button>
  </div>;
}

export function TopBar() {
  const t = useT();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const alerts = usePersist(s => s.alerts.length);
  const setUi = useLive(s => s.setUi);
  const menuOpen = useLive(s => s.ui.menuOpen);
  const overview = prefs.view === 'overview';
  const compact = useMedia('(max-width: 1100px)') || overview;
  const phone = useMedia(PHONE);
  const { dark, toggleTheme } = useTheme();
  const ap = getAirport(prefs.selected);
  const sections = prefs.sectionOrder.filter(id => id === prefs.view || !prefs.hiddenSections.includes(id));
  const switcher = <label className="section-picker">
    <b>{overview && phone ? 'Vigie' : t(`nav.${prefs.view}`)}</b>
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 6l5 5 5-5" stroke="currentColor" strokeWidth="1.7" fill="none" /></svg>
    <select value={prefs.view} aria-label={t('side.sections')} onChange={e => {
      const view = e.target.value;
      if (view === 'overview' || sections.some(id => id === view)) {
        setUi({ menuOpen: false });
        patch({ view: view as typeof prefs.view });
        window.scrollTo(0, 0);
      }
    }}>
      <option value="overview">{t('nav.overview')}</option>
      {sections.map(id => <option key={id} value={id}>{t(`nav.${id}`)}</option>)}
    </select>
  </label>;
  const toggleMenu = () => {
    if (compact) setUi({ menuOpen: !menuOpen });
    else patch({ sidebar: !prefs.sidebar });
  };
  if (phone) return (
    <header className="topbar tb-phone">
      <button className="icon-btn ghost" onClick={toggleMenu} aria-label={t('side.menu')} title={t('side.menu')} aria-controls="sidebar" aria-expanded={menuOpen}><Icon.menu /></button>
      <button className="home-link" aria-label={t('nav.overview')} title={t('nav.overview')}
        onClick={() => overview ? window.scrollTo(0, 0) : patch({ view: 'overview' })}><BrandMark /></button>
      <div className="tb-id">
        {switcher}
        <div className="tb-sub">
          <Clock />
          {prefs.demo && <span className="demo-flag" title={t('demo.banner')}>{t('src.fixture')}</span>}
          {prefs.timeMode === 'local' && <span className="local-flag" data-local-flag title={t('time.localHint')} aria-label={t('time.localFlag')}>LOCAL</span>}
        </div>
      </div>
      <QuickFind />
      <RefreshStatus />
      <button className={`icon-btn bell${alerts ? ' has' : ''}`} onClick={() => setUi({ modal: 'alerts' })} title={t('alerts')} aria-label={`${t('alerts')}: ${alerts}`}>
        <NavIcon.bell />{alerts > 0 && <span className="count">{alerts}</span>}
      </button>
    </header>
  );
  return (
    <header className="topbar">
      <button className="icon-btn ghost" onClick={toggleMenu} aria-label={t('side.menu')} title={t('side.menu')} aria-controls="sidebar" aria-expanded={compact ? menuOpen : prefs.sidebar}><Icon.menu /></button>
      <div className="crumb">
        <button className="home-link" aria-label={t('nav.overview')} title={t('nav.overview') + ' (0)'}
          onClick={() => overview ? window.scrollTo(0, 0) : patch({ view: 'overview' })}>
          <BrandMark /><span>Vigie</span>
        </button>
        {prefs.demo && <span className="eyebrow demo-flag" title={t('demo.banner')}>{t('src.fixture')}</span>}
        {switcher}
        {prefs.view === 'wx' && ap && <span className="muted hide-sm">· {prefs.selected} {ap.city ?? ''}</span>}
      </div>
      <QuickFind />
      <div className="topbar-r">
        <RefreshStatus />
        <Clock />
        {prefs.timeMode === 'local' && <span className="local-flag" data-local-flag title={t('time.localHint')}>{t('time.localFlag')}</span>}
        <DisplaySwitches />
        <button className="icon-btn hide-sm" onClick={toggleTheme} title={dark ? t('set.theme.light') : t('set.theme.dark')} aria-label={t('set.theme')} aria-pressed={dark}>{dark ? <Icon.sun /> : <Icon.moon />}</button>
        <button className={`icon-btn bell${alerts ? ' has' : ''}`} onClick={() => setUi({ modal: 'alerts' })} title={t('alerts')} aria-label={`${t('alerts')}: ${alerts}`}>
          <NavIcon.bell />{alerts > 0 && <span className="count">{alerts}</span>}
        </button>
      </div>
    </header>
  );
}

// Mirror the section editor. Shift desk has its own live next-call control.
export function OverviewLinks() {
  const t = useT();
  const order = usePersist(s => s.prefs.sectionOrder);
  const hidden = usePersist(s => s.prefs.hiddenSections);
  const patch = usePersist(s => s.patchPrefs);
  const items = order.filter(id => id !== 'shift' && !hidden.includes(id)).slice(0, 6);
  if (!items.length) return null;
  return <nav className="ov-links" aria-label={t('side.sections')}>
    {items.map(view => {
      const Glyph = NavIcon[view];
      const short = ['ops','wx','demand','map'].includes(view) ? 'ov.' : 'quick.';
      return <button key={view} title={t(`nav.${view}`)} onClick={() => patch({ view })}>
        <Glyph/>{t(short + view)}
      </button>;
    })}
  </nav>;
}
