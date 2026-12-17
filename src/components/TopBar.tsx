import { useEffect, useState } from 'react';
import { getAirport } from '../airports';
import { refreshAll, refreshDemand, refreshOutlook } from '../api';
import { useT } from '../i18n';
import { useLive, usePersist } from '../store';
import { BrandMark, Icon, NavIcon, Seg } from '../ui';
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
  const label = failed ? (oldest ? t('refresh.failedShort', { t: fmt(oldest) }) : t('refresh.failedNone')) : !oldest ? t('refresh.never') : `${t('updated')} ${fmt(newest)}`;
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

function Clock() {
  const [now, setNow] = useState(new Date());
  const feed = useFeedState();
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 1000); return () => clearInterval(id); }, []);
  return (
    <span className="clock" role="timer" aria-label="UTC">
      <i className={`st-${feed.state}`} role="img" aria-label={feed.title} title={feed.title} data-feed-dot={feed.state} />{pad(now.getUTCHours())}:{pad(now.getUTCMinutes())}:{pad(now.getUTCSeconds())}Z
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
      <button className={`btn btn-sm${loading ? ' spin' : ''}`} onClick={() => { refreshAll(true); if (view === 'outlook') refreshOutlook(true); if (view === 'demand' || view === 'overview') refreshDemand(true); }} disabled={loading} aria-label={t('refresh')} title={feed.state === 'failed' ? `${feed.title} — ${t('refresh')}` : t('refresh')}>
        <Icon.refresh /><span className="hide-sm">{t('refresh')}</span>
      </button>
    </div>
  );
}

function useMedia(query: string) {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const sync = () => setMatch(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, [query]);
  return match;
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
  const systemDark = useMedia('(prefers-color-scheme: dark)');
  const dark = prefs.theme === 'dark' || (prefs.theme === 'auto' && systemDark);
  const ap = getAirport(prefs.selected);
  const toggleMenu = () => {
    if (compact) setUi({ menuOpen: !menuOpen });
    else patch({ sidebar: !prefs.sidebar });
  };
  return (
    <header className="topbar">
      <button className="icon-btn ghost" onClick={toggleMenu} aria-label={t('side.menu')} title={t('side.menu')} aria-controls="sidebar" aria-expanded={compact ? menuOpen : prefs.sidebar}><Icon.menu /></button>
      <div className="crumb">
        <button className="home-link" aria-label={t('nav.overview')} title={t('nav.overview') + ' (0)'}
          onClick={() => overview ? window.scrollTo(0, 0) : patch({ view: 'overview' })}>
          <BrandMark /><span>Vigie</span>
        </button>
        {prefs.demo && <span className="eyebrow demo-flag" title={t('demo.banner')}>{t('src.fixture')}</span>}
        {!overview && <><span className="muted hide-sm">/</span><b>{t(`nav.${prefs.view}`)}</b></>}
        {prefs.view === 'wx' && ap && <span className="muted hide-sm">· {prefs.selected} {ap.city ?? ''}</span>}
      </div>
      {overview && <nav className="ov-links" aria-label={t('side.sections')}>
        {(['ops', 'wx', 'demand', 'map'] as const).map(view => {
          const Glyph = NavIcon[view];
          return <button key={view} title={t(`nav.${view}`)} onClick={() => patch({ view })}><Glyph />{t(`ov.${view}`)}</button>;
        })}
      </nav>}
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
