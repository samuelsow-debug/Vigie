// Small shared UI building blocks.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { FlightCat } from '../shared/types';
import { ageLabel, dayKey, shortTime, timeWithDayIfNeeded, tzAbbrev } from '../shared/tz';
import { useT } from './i18n';
import { useLive, usePersist } from './store';

export function useMedia(query: string) {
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

// A saved Layers choice takes precedence over the display mode, even after resizing.
export function useModeControlsLayers() {
  const wide = useMedia('(min-width: 900px)');
  const panel = usePersist(s => s.layerPrefs.panel);
  return wide && panel == null;
}

// ---------------------------------------------------------------- icons (inline, 16px)
const P = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
export const Icon = {
  copy: () => <svg {...P}><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" /></svg>,
  refresh: () => <svg {...P}><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" /><path d="M13.5 2.5v3h-3" /></svg>,
  expand: () => <svg {...P}><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" /></svg>,
  collapse: () => <svg {...P}><path d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5" /></svg>,
  gear: () => <svg {...P}><circle cx="8" cy="8" r="2.2" /><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" /></svg>,
  bell: () => <svg {...P}><path d="M4 11V7a4 4 0 0 1 8 0v4l1 1.5H3L4 11Z" /><path d="M6.5 14h3" /></svg>,
  plus: () => <svg {...P}><path d="M8 3v10M3 8h10" /></svg>,
  x: () => <svg {...P}><path d="M4 4l8 8M12 4l-8 8" /></svg>,
  chevron: () => <svg {...P}><path d="M6 4l4 4-4 4" /></svg>,
  sun: () => <svg {...P}><circle cx="8" cy="8" r="3" /><path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1" /></svg>,
  moon: () => <svg {...P}><path d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5Z" /></svg>,
  grip: () => <svg {...P} strokeWidth={2}><path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" /></svg>,
  info: () => <svg {...P}><circle cx="8" cy="8" r="6" /><path d="M8 7.2V11M8 5h.01" /></svg>,
  menu: () => <svg {...P}><path d="M2.5 4h11M2.5 8h11M2.5 12h11" /></svg>,
  ext: () => <svg {...P}><path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5v4H2.5V4h4" /></svg>,
  back: () => <svg {...P}><path d="M10 3.5 5.5 8l4.5 4.5" /></svg>,
  calendar: () => <svg {...P}><path d="M2.5 4h11v9.5h-11zM2.5 7h11M5.5 2.5v3M10.5 2.5v3" /></svg>,
};

// 20px navigation glyphs
const N = { width: 20, height: 20, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
export const NavIcon = {
  shift: () => <svg {...N}><rect x="2" y="3" width="16" height="14" rx="2" /><path d="M2 8h16M8 8v9M11 11h4M11 14h2" /></svg>,
  notams: () => <svg {...N}><path d="M3 3v14M6 6h7M10 10h7M6 14h4" /><circle cx="3" cy="3" r="1" /></svg>,
  ops: () => <svg {...N}><path d="M7.5 2.5 5 17.5M12.5 2.5l2.5 15" /><path d="M10 4v2M10 9v2M10 14v2" /></svg>,
  wx: () => <svg {...N}><path d="M6 15.5h8.2a3.3 3.3 0 0 0 .4-6.6A4.8 4.8 0 0 0 5.4 8 3.8 3.8 0 0 0 6 15.5Z" /></svg>,
  outlook: () => <svg {...N}><rect x="2.5" y="4" width="15" height="13" rx="2" /><path d="M2.5 8h15M6.5 2.5v3M13.5 2.5v3M6 11.5h2M6 14h2M11 11.5h2" /></svg>,
  map: () => <svg {...N}><path d="m2.5 5 5-2 5 2 5-2v12l-5 2-5-2-5 2V5Z" /><path d="M7.5 3v12M12.5 5v12" /></svg>,
  mail: () => <svg {...N}><rect x="2.5" y="4.5" width="15" height="11" rx="2" /><path d="m3.2 5.6 6.8 5.4 6.8-5.4" /></svg>,
  liveatc: () => <svg {...N}><path d="M3.5 11V9a6.5 6.5 0 0 1 13 0v2" /><rect x="2.5" y="10" width="4" height="6" rx="1.5" /><rect x="13.5" y="10" width="4" height="6" rx="1.5" /></svg>,
  flightaware: () => <svg {...N}><path d="M10 2.5 11.2 8l5.8 3v2l-5.8-1.5V16l2 1.5H6.8L8.8 16v-4.5L3 13v-2l5.8-3L10 2.5Z" /></svg>,
  demand: () => <svg {...N}><path d="M3 17.5h14" /><path d="M5 15V9.5M8.5 15V6M12 15V8M15.5 15V11" strokeWidth={2.4} /><path d="M3 7.5h14" strokeDasharray="2 2" /></svg>,
  bell: () => <svg {...N}><path d="M5 13.5V9a5 5 0 0 1 10 0v4.5l1.3 1.5H3.7L5 13.5Z" /><path d="M8.2 17.5h3.6" /></svg>,
  gear: () => <svg {...N}><circle cx="10" cy="10" r="2.6" /><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" /></svg>,
  info: () => <svg {...N}><circle cx="10" cy="10" r="7.5" /><path d="M10 9v5M10 6.2h.01" /></svg>,
  ext: () => <svg {...N}><path d="M11.5 3.5h5v5M16.5 3.5 9.5 10.5M14.5 12v4.5h-11v-11H8" /></svg>,
};

export function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 36 36" aria-hidden>
      <circle cx="18" cy="18" r="15.5" fill="none" stroke="currentColor" strokeWidth="1.6" opacity=".5" />
      <circle cx="18" cy="18" r="9.5" fill="none" stroke="currentColor" strokeWidth="1.2" opacity=".35" />
      <path d="M18 2.5v4M18 29.5v4M2.5 18h4M29.5 18h4" stroke="currentColor" strokeWidth="1.6" opacity=".6" />
      <path d="M18 18 28 9" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="18" cy="18" r="2.4" fill="currentColor" />
    </svg>
  );
}

// ---------------------------------------------------------------- formatting
export function useFmt() {
  const mode = usePersist(s => s.prefs.timeMode);
  const lang = usePersist(s => s.prefs.lang);
  return {
    mode,
    lang,
    /** short time in UTC or the airport's local zone */
    time: (iso: string | null | undefined, tz: string) => (iso ? shortTime(iso, mode, tz) : '—'),
    /** short time, prefixed with day when not the reference day */
    timeDay: (iso: string | null | undefined, tz: string, refIso?: string | null) => (iso ? timeWithDayIfNeeded(iso, refIso ? dayKey(refIso, mode, tz) : null, mode, tz) : '—'),
    zone: (iso: string, tz: string) => (mode === 'utc' ? 'UTC' : tzAbbrev(iso, tz, lang === 'fr' ? 'fr-CA' : 'en-CA')),
    /** short time with its zone: "2200Z" in UTC (the Z says it), "17:00 EST" in local time */
    timeZ: (iso: string, tz: string) => (mode === 'utc' ? shortTime(iso, mode, tz) : `${shortTime(iso, mode, tz)} ${tzAbbrev(iso, tz, lang === 'fr' ? 'fr-CA' : 'en-CA')}`),
    age: (min: number | null) => ageLabel(min),
    date: (iso: string, tz: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short' }) =>
      new Intl.DateTimeFormat(lang === 'fr' ? 'fr-CA' : 'en-CA', { timeZone: mode === 'utc' ? 'UTC' : tz, ...opts }).format(new Date(iso)),
  };
}

// ---------------------------------------------------------------- badges
export function CatBadge({ cat, partial, stale, small, large }: { cat: FlightCat | null | undefined; partial?: boolean; /** from an observation that is out of date */ stale?: boolean; small?: boolean; large?: boolean }) {
  const t = useT();
  const size = small ? ' sm' : large ? ' xl' : '';
  if (!cat) return <span className={`cat cat-none${size}`} title={t('cat.none')}>—</span>;
  return <span className={`cat cat-${cat}${size}${stale ? ' cat-old' : ''}`} title={[partial ? `${cat} (${t('cat.partial')})` : cat, stale && t('stale')].filter(Boolean).join(' · ')}>{cat}{partial ? '?' : ''}</span>;
}

export function Fresh({ stale, missing, label, title }: { stale: boolean; missing?: boolean; label: ReactNode; title?: string }) {
  const t = useT();
  const cls = missing ? 'fresh-none' : stale ? 'fresh-stale' : 'fresh-ok';
  return (
    <span className={`fresh ${cls}`} title={title ?? (missing ? t('unavailable') : stale ? t('stale') : t('current'))}>
      <i aria-hidden />
      {label}
      <span className="sr">{missing ? t('unavailable') : stale ? t('stale') : t('current')}</span>
    </span>
  );
}

export const SourceTag = ({ s }: { s: string | null | undefined }) => {
  const t = useT();
  if (!s) return null;
  const k = `src.${s}`;
  const label = t(k);
  return <span className="srctag">{label === k ? s : label}</span>;
};

// ---------------------------------------------------------------- full-screen panel
/** A panel with its own independent full-screen control (Fullscreen API, CSS fallback on iPhone). */
/** `fold`: on a phone the panel's controls wait behind an "Options" button, except those marked `keep`. `foldOn`: one of
 *  them is not at its usual setting, which the button then shows. */
export function Panel({ id, title, sub, actions, children, className = '', fold, foldOn }: { fold?: boolean; foldOn?: boolean; id: string; title: ReactNode; sub?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  const t = useT();
  const ref = useRef<HTMLElement>(null);
  const [fs, setFs] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onChange = () => {
      const el = (document.fullscreenElement ?? (document as unknown as { webkitFullscreenElement?: Element }).webkitFullscreenElement) ?? null;
      setFs(el === ref.current);
    };
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('webkitfullscreenchange', onChange);
    return () => { document.removeEventListener('fullscreenchange', onChange); document.removeEventListener('webkitfullscreenchange', onChange); };
  }, []);
  useEffect(() => {
    if (!fallback) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) setFallback(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fallback]);
  const toggle = useCallback(async () => {
    const el = ref.current as (HTMLElement & { webkitRequestFullscreen?: () => Promise<void> }) | null;
    if (!el) return;
    if (fallback) { setFallback(false); return; }
    const d = document as Document & { webkitExitFullscreen?: () => Promise<void>; webkitFullscreenElement?: Element };
    if ((document.fullscreenElement ?? d.webkitFullscreenElement) === el) { await (document.exitFullscreen?.() ?? d.webkitExitFullscreen?.()); return; }
    try {
      if (el.requestFullscreen) await el.requestFullscreen();
      else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen();
      else setFallback(true);
    } catch { setFallback(true); }
  }, [fallback]);
  const active = fs || fallback;
  return (
    <section ref={ref} className={`panel ${className}${fold ? ` folds${open ? ' fold-open' : ''}` : ''}${active ? ' is-full' : ''}${fallback ? ' is-max' : ''}`} id={id} aria-label={typeof title === 'string' ? title : undefined}>
      {active && <PanelNotice />}
      <header className="panel-h">
        <div>
          <h2>{title}</h2>
          {sub && <div className="panel-sub">{sub}</div>}
        </div>
        <div className="panel-actions">
          {fold && <button type="button" className={`btn btn-sm panel-options${foldOn ? ' changed' : ''}`} aria-expanded={open} data-panel-options onClick={() => setOpen(!open)}
            title={foldOn ? t('panel.optionsOn') : undefined}>{t('panel.options')}{foldOn && <i aria-hidden />}<Icon.chevron /></button>}
          {actions}
          <button className="icon-btn panel-fullscreen" onClick={toggle} aria-pressed={active} title={active ? t('fullscreen.exit') : t('fullscreen')} aria-label={active ? t('fullscreen.exit') : t('fullscreen')}>
            {active ? <Icon.collapse /> : <Icon.expand />}
          </button>
        </div>
      </header>
      <div className="panel-b">{children}</div>
    </section>
  );
}

// A native full-screen element hides the global demo and feed banners.
function PanelNotice() {
  const t = useT();
  const demo = usePersist(s => s.prefs.demo);
  const failed = useLive(s => [s.feeds.wx, s.feeds.atis, s.feeds.notam].some(f => f.error && f.error !== 'authentication required'));
  if (demo) return <div className="demo-banner panel-notice" role="status">{t('demo.banner')}</div>;
  if (failed) return <div className="feed-banner panel-notice" role="alert"><b>{t('feed.failure')}</b></div>;
  return null;
}

// ---------------------------------------------------------------- segmented control
export function Seg<T extends string | number>({ value, options, onChange, label, small }: { value: T; options: Array<{ v: T; label: ReactNode; title?: string }>; onChange: (v: T) => void; label: string; small?: boolean }) {
  return (
    <div className={`seg${small ? ' sm' : ''}`} role="radiogroup" aria-label={label}>
      {options.map((o, i) => (
        <button type="button" key={String(o.v)} role="radio" aria-checked={o.v === value}
          tabIndex={o.v === value || (i === 0 && !options.some(x => x.v === value)) ? 0 : -1}
          className={o.v === value ? 'on' : ''} onClick={() => onChange(o.v)} title={o.title}
          onKeyDown={e => {
            const step = ['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(e.key) ? -1 : 0;
            if (!step || e.altKey || e.metaKey || e.ctrlKey) return;
            e.preventDefault();
            e.stopPropagation();
            const next = (i + step + options.length) % options.length;
            (e.currentTarget.parentElement?.children[next] as HTMLButtonElement)?.focus();
            onChange(options[next].v);
          }}>{o.label}</button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- overlay containers
// showModal keeps the dialog above a full-screen panel, makes the background inert and restores
// focus on close. Only mount/unmount should move focus, never a new callback after a feed update.
export function ModalLayer({ labelledBy, onClose, children }: {
  labelledBy: string; onClose?: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const opener = document.activeElement as HTMLElement | null;
    el.showModal();
    el.querySelector<HTMLElement>('[data-initial-focus]')?.focus({ preventScroll: true });
    return () => {
      el.close();
      // React may reconcile the opener and remove the dialog in the same commit.
      queueMicrotask(() => {
        if (document.querySelector('dialog[open]')) return;
        const target = opener?.isConnected && opener.getClientRects().length ? opener
          : document.querySelector<HTMLElement>('[aria-controls="sidebar"]');
        target?.focus({ preventScroll: true });
      });
    };
  }, []);
  return (
    <dialog className="overlay" role="dialog" aria-modal="true" aria-labelledby={labelledBy} ref={ref}
      onCancel={e => { e.preventDefault(); onClose?.(); }}
      onClick={e => { if (e.target === e.currentTarget) onClose?.(); }}>
      {children}
    </dialog>
  );
}

/** wide: 780 px; full: the whole screen up to 1,500 px (a diagram, a map). */
export function Drawer({ title, onClose, children, wide, full }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean; full?: boolean }) {
  const t = useT();
  const id = useId();
  return (
    <ModalLayer labelledBy={id} onClose={onClose}>
      <div className={`drawer${wide ? ' wide' : ''}${full ? ' full' : ''}`}>
        <header className="drawer-h">
          <h2 id={id}>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('close')} title={t('close')}><Icon.x /></button>
        </header>
        <div className="drawer-b">{children}</div>
      </div>
    </ModalLayer>
  );
}

export function Disclosure({ summary, children, open, onToggle, className = '' }: { summary: ReactNode; children: ReactNode; open?: boolean; onToggle?: (o: boolean) => void; className?: string }) {
  return (
    <details className={`disc ${className}`} open={open} onToggle={e => onToggle?.((e.currentTarget as HTMLDetailsElement).open)}>
      <summary><Icon.chevron />{summary}</summary>
      <div className="disc-b">{children}</div>
    </details>
  );
}

export const Kv = ({ k, children }: { k: ReactNode; children: ReactNode }) => (
  <div className="kv"><span className="k">{k}</span><span className="v">{children}</span></div>
);
