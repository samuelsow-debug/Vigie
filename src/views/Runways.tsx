// Runways in use: one card per monitored airport, driven by the selected arrival ATIS.
// Large runway numbers first; crosswind and the evidence (bulletin, selection, diagnostics) one tap away.
import { priorityAttention } from '../airportPriority';
import { AirportFocusButton } from '../components/AirportFocusButton';
import './airfieldUx.css';
import { FieldPanel } from '../components/FieldPanel';
import { TmiBadge } from '../components/Tmi';
import { AeroViewLink } from '../components/AtisSources';
import { AdmPanel } from './AdmDiagram';
import { IlsLine, IlsPanel, useIlsTodayCount } from './IlsPanel';
import { useLayoutEffect, useState } from 'react';
import { condFor, type AirportView } from '../derive';
import { rscCovers, summarizeRsc, type RscSummary } from '../../shared/rsc';
import type { RscReport } from '../../shared/types';
import { isActiveAt, needsVerification } from '../../shared/notam';
import { rvrMetresAfter, rvrText, type Rvr } from '../../shared/rvr';
import { reasonKey, useT } from '../i18n';
import { detectConfigChanges, manualAtisFor } from '../api';
import { SOURCES_DOWN } from '../feedHealth';
import { useLive, usePersist } from '../store';
import { groupAttention } from '../attention';
import { CatBadge, Fresh, Icon, Kv, Panel, Seg, SourceTag, useFmt } from '../ui';
import { CrosswindDetail, limitPills, maxTail, XwSummary } from '../components/Wind';

function RwyList({ list, qual, unknown }: { list: string[]; qual?: Record<string, string[]>; unknown: string[] }) {
  const t = useT();
  return (
    <span className="rwc-rwys">
      {list.map((r, i) => {
        const q = qual?.[r] ?? [];
        const mark = q.includes('PRI') ? 'P' : q.includes('SRY') ? 'S' : '';
        const bad = unknown.includes(r);
        return (
          <span key={r}>
            <span className={bad ? 'bad' : ''} title={bad ? t('rw.unknownRwy') : q.length ? q.join(' ') : undefined}>{r}</span>
            {mark && <span className="q" title={q.join(' ')}>{mark}</span>}
            {i < list.length - 1 && <span className="sep" aria-hidden> ·</span>}
          </span>
        );
      })}
    </span>
  );
}

/** RVR from the METAR: the runways in use first, each value coloured by band, the full reading on hover. */
function RvrLine({ v }: { v: AirportView }) {
  const t = useT();
  const lang = usePersist(s => s.prefs.lang);
  const rvrM = usePersist(s => s.prefs.rvrMetres);
  const inUse = v.rvr.filter(r => v.inUse.includes(r.rwy));
  const list = inUse.length ? inUse : v.rvr;
  const others = v.rvr.length - list.length;
  const arrow = (r: Rvr) => (r.trend === 'U' ? '↑' : r.trend === 'D' ? '↓' : r.trend === 'N' ? '→' : '');
  const flag = v.attention.find(a => a.code === 'RVR1' || a.code === 'RVR2');
  const title = [...v.rvr.map(r => `${rvrText(r, lang, rvrM)}${r.band === 'belowCat1' || r.band === 'belowCat2' ? ` — ${t(`rvr.${r.band}`)}` : ''}`), t('rvr.hint')].join('\n');
  return (
    <span className="rvr-line" title={title} data-rvr={flag?.code ?? 'ok'}>
      RVR {list.slice(0, 3).map(r => (
        <span key={r.raw} className={`rvr-v ${r.band}${inUse.length ? '' : ' muted'}`}><b>{r.rwy}</b> {r.minMod === 'M' ? '<' : r.minMod === 'P' ? '>' : ''}{r.min.toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-CA')}{r.max != null ? `–${r.max.toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-CA')}` : ''} {r.unit === 'm' ? 'm' : lang === 'fr' ? 'pi' : 'ft'}{rvrMetresAfter(r, lang, rvrM)}{arrow(r)} </span>
      ))}
      {list.length > 3 ? `+${list.length - 3} ` : ''}{others > 0 && <span className="muted">+{others}</span>}
      {flag && <span className={`tag tag-${flag.level}`}>{t(`att.${flag.code}`)}</span>}
    </span>
  );
}

type T = ReturnType<typeof useT>;

/** "Wet", "Dry snow 1/8in / slush", "Dry snow on compacted snow" — worst surface first. */
export function surfaceText(sum: RscSummary, t: T): string {
  if (!sum.items.length) return '';
  return sum.items.map(i => `${t(`rsc.c.${i.top}`)}${i.under ? ` ${t('rsc.on')} ${t(`rsc.c.${i.under}`).toLowerCase()}` : ''}${i.depth ? ` ${i.depth}` : ''}`).join(' / ');
}
/** Full report for a tooltip: codes, each third, remarks, validity, NOTAM. */
function rscTitle(r: RscReport, sum: RscSummary, t: T): string {
  const third = [t('rsc.t1'), t('rsc.t2'), t('rsc.t3')];
  return [
    `RSC ${r.rwy} ${r.codes}`.trim() + (sum.cls ? ` — ${t(`cc.surf.${sum.cls}`)}` : ''),
    // a third with wording the decoder does not know is shown as published
    ...sum.thirds.map((x, i) => `${sum.thirds.length === 3 ? third[i] : t('rsc.whole')}: ${x.layers.includes('other') ? x.raw : `${x.pct != null ? `${x.pct} % ` : ''}${x.depth ? `${x.depth} ` : ''}${x.layers.map(l => t(`rsc.c.${l}`).toLowerCase()).join(` ${t('rsc.on')} `)}`}`),
    r.remarks ?? '', r.validText ? `VALID ${r.validText}` : '', `NOTAM ${r.sourceId}`,
  ].filter(Boolean).join('\n');
}

/** Surface of the runways in use: the RSC report decoded (dry, wet or the contaminant), else what the METAR
 *  suggests, else "no report". */
function SurfaceLine({ v }: { v: AirportView }) {
  const t = useT();
  const rwys = v.inUse.length ? v.inUse : [...new Set(v.rsc.map(r => r.rwy))].slice(0, 2);
  if (!rwys.length) return null;
  const rows = rwys.map(rw => {
    const rep = v.rsc.find(r => rscCovers(r.rwy, rw)) ?? null;
    const sum = rep ? summarizeRsc(rep) : null;
    const g = condFor(v, rw, v.condOverride);
    return { rw, rep, sum, g };
  });
  const precip = (v.metar?.wx ?? []).filter(w => !/^VC/.test(w) && /(DZ|RA|SN|SG|PL|GR|GS|UP)/.test(w)).join(' ');
  // runways that read the same are shown once ("06L, 06R Dry 6/6/6")
  const groups: Array<{ rws: string[]; cls: string; label: string; codes: string; title: string; src: string; guess: boolean; wxNow: boolean }> = [];
  for (const { rw, rep, sum, g } of rows) {
    const cls = g.manual ? g.cond : sum?.cls ?? g.cond;
    const label = g.manual ? t('rw.surf.manual', { c: t(`cc.surf.${g.cond}`) })
      : sum ? surfaceText(sum, t) || t(`cc.surf.${sum.cls ?? 'dry'}`)
      : g.from === 'metar' ? t('rw.surf.probWet', { w: precip }) : t('rw.surf.noReport');
    const title = [rep && sum ? rscTitle(rep, sum, t) : '', !rep && v.atis?.rsc.length ? `ATIS: ${v.atis.rsc.join(' · ')}` : '', g.from === 'metar' && rep ? t('rw.surf.wxNow', { w: precip }) : ''].filter(Boolean).join('\n');
    const codes = rep?.codes ?? '', src = g.manual ? 'manual' : rep ? 'rsc' : g.from, wxNow = Boolean(rep && g.from === 'metar');
    const same = groups.find(x => x.label === label && x.codes === codes && x.cls === cls && x.src === src && x.wxNow === wxNow);
    if (same) { same.rws.push(rw); if (title && !same.title.includes(title)) same.title += `\n\n${title}`; }
    else groups.push({ rws: [rw], cls, label, codes, title, src, guess: !rep && !g.manual, wxNow });
  }
  return (
    <span className="surf-line" data-surface>
      <span className="muted">{t('rw.surface')}</span>
      {groups.map(x => (
        <span key={x.rws.join()} className={`surf surf-${x.cls}${x.guess ? ' surf-guess' : ''}`} title={x.title || undefined} data-surf={x.cls} data-surf-src={x.src}>
          <b>{x.rws.join(', ')}</b> {x.label}{x.codes ? <span className="mono"> {x.codes}</span> : null}
          {x.wxNow && <span className="tag tag-warn" title={t('rw.surf.wxNow', { w: precip })}>{precip}</span>}
        </span>
      ))}
      {!rows.some(r => r.rep) && v.atis && v.atis.rsc.length > 0 && <span className="small muted" title={v.atis.rsc.join('\n')}>{t('rw.surf.atis')}</span>}
    </span>
  );
}

function RestrictionButton({ a, icao, strip = false }: { a: AirportView['attention'][number]; icao: string; strip?: boolean }) {
  const fr = usePersist(s => s.prefs.lang === 'fr');
  const label = fr ? a.detailFr ?? a.detail : a.detail;
  return <button type="button" className={strip ? 'att-chip warn rw-restriction' : 'tag tag-' + a.level + ' rw-restriction'}
    data-restriction={a.notamId} aria-haspopup="dialog" title={`NOTAM ${a.notamId}`}
    onClick={() => useLive.getState().setUi({ drawer: { kind: 'notam', id: a.notamId! } })}>
    {strip && <b>{icao} </b>}<span>{label} <span aria-hidden="true">›</span></span>
    <span className="sr"> NOTAM {a.notamId}</span>
  </button>;
}

function SideInfo({ v }: { v: AirportView }) {
  const t = useT();
  const f = useFmt();
  const nowIso = new Date().toISOString();
  // XW/TW are shown on the crosswind bar of the card itself
  const tags = v.attention.filter(a => !['IFR', 'LIFR', 'CAT23', 'RVR1', 'RVR2', 'CLSD', 'XW', 'TW', 'ILS', 'NONOTAM'].includes(a.code));
  const open = (id: string) => useLive.getState().setUi({ drawer: { kind: 'notam', id } });
  return (
    <div className="rwc-side">
      {v.atis?.cat23.reported && <span><span className="cat23" title={`${v.atis.cat23.text ?? ''}\n${t('cat23.hint')}`}>CAT II/III</span></span>}
      {!v.atis?.cat23.reported && v.atis?.cat23.negative && <span className="small muted" title={v.atis.cat23.text ?? ''}>CAT II/III {t('cat23.negative')}</span>}
      <IlsLine v={v} />
      {v.rvr.length > 0 && <RvrLine v={v} />}
      <SurfaceLine v={v} />
      {v.closuresNow.length > 0 && (() => {
        const n = v.closuresNow[0];
        const iv = n.intervals.find(i => Date.parse(i.start) <= Date.now() && (!i.end || Date.parse(i.end) > Date.now()));
        return (
          <button className="linkish rwc-closure crit" onClick={() => open(n.id)}>
            <b>{t('rw.rwyX', { x: n.subjects.find(s => s.startsWith('RWY'))?.slice(4) ?? '' })} {t('rw.closedNow')}</b>
            {iv?.estEnd && <span className="src-warn"> · {t('nt.overdue')}</span>}
            {iv?.end && <span className="muted"> · {t('rw.schedEnd', { t: f.timeDay(iv.end, v.tz, nowIso) })}{n.endEst ? ' EST' : ''}</span>}
            {v.closuresNow.length > 1 && <span className="muted"> +{v.closuresNow.length - 1}</span>}
          </button>
        );
      })()}
      {!v.closuresNow.length && v.nextClosure && (
        <button className="linkish rwc-closure" onClick={() => open(v.nextClosure!.n.id)}>
          {t('rw.rwyX', { x: v.nextClosure.n.subjects.find(s => s.startsWith('RWY'))?.slice(4) ?? '' })} {t('rw.nextClosure', { t: f.timeDay(v.nextClosure.start, v.tz, nowIso) })}
          {v.nextClosure.end && <span className="muted">→{f.timeDay(v.nextClosure.end, v.tz, v.nextClosure.start)}</span>}
          {needsVerification(v.nextClosure.n) && <span className="src-warn"> · {t('nt.estVerify')}</span>}
        </button>
      )}
      {v.notamIssue && (
        <span className="small rwc-nonotam" role="status" title={v.notamIssue.error} data-rw-nonotam={v.notamIssue.since ? 'kept' : 'none'}>
          {v.notamIssue.since ? t('rw.notamKept', { t: f.timeZ(v.notamIssue.since, v.tz) }) : t('rw.notamNone')}
        </span>
      )}
      {tags.length > 0 && <span className="tags">{tags.map(a => a.code === 'ADRESTR' && a.notamId
        ? <RestrictionButton key={a.notamId} a={a} icao={v.icao} />
        : <span key={a.code} className={`tag tag-${a.level}`} title={a.detail}>{t(`att.${a.code}`)}</span>)}</span>}
    </div>
  );
}

function Evidence({ v }: { v: AirportView }) {
  const t = useT();
  const f = useFmt();
  const manual = usePersist(s => manualAtisFor(v.icao, s.manualAtis, s.prefs.demo));
  const addManual = usePersist(s => s.addManualAtis);
  const removeManual = usePersist(s => s.removeManualAtis);
  const [text, setText] = useState(manual?.unverified ? '' : manual?.text ?? '');
  const nowIso = new Date().toISOString();
  return (
    <div className="rowdetail">
      <div>
        <h4 style={{ marginTop: 0 }}>{t('rw.rawAtis')} {v.atis && <SourceTag s={v.atis.source} />}</h4>
        {v.atis ? <pre className="raw">{v.atis.raw}</pre> : <p className="muted">{t('rw.noAtis')}</p>}
        <AeroViewLink icao={v.icao} />
        {v.atis && (
          <div className="kvs">
            <Kv k={t('rw.selection')}>{t(reasonKey(v.atisReason))}</Kv>
            <Kv k={t('rw.headerStation')}>{v.atis.headerStation ?? '—'}{v.atis.headerStation === v.icao ? ' ✓' : ''}</Kv>
            {Object.keys(v.atis.qualifiers).length > 0 && <Kv k={t('rw.qualifiers')}>{Object.entries(v.atis.qualifiers).map(([r, q]) => `${r} ${q.join('/')}`).join(' · ')}</Kv>}
            <Kv k={t('rw.broadcast')}>{v.atis.broadcastTime ? `${f.timeDay(v.atis.broadcastTime, v.tz, nowIso)} ${f.zone(v.atis.broadcastTime, v.tz)}` : '—'}</Kv>
            <Kv k={t('retrieved')}>{f.timeDay(v.atis.retrievedAt, v.tz, nowIso)}</Kv>
            {v.atis.arrInferred && <Kv k={t('rw.col.arr')}>{t('rw.inferred')}</Kv>}
            {v.atis.approaches.length > 0 && <Kv k={t('rw.approaches')}>{v.atis.approaches.join(' · ')}</Kv>}
            {v.atis.notes.length > 0 && <Kv k={t('rw.notes')}>{v.atis.notes.join(' · ')}</Kv>}
            {v.atis.cat23.text && <Kv k="CAT II/III">{v.atis.cat23.text}</Kv>}
            {v.atis.warnings.length > 0 && <Kv k={t('diagnostics')}>{v.atis.warnings.join('; ')}</Kv>}
            {v.unknownRunways.length > 0 && <Kv k={t('diagnostics')}><span style={{ color: 'var(--crit)' }}>{t('rw.unknownList', { x: v.unknownRunways.join(' ') })}</span></Kv>}
          </div>
        )}
        {(v.atisConsidered.length > 0 || Object.keys(v.atisNotes).length > 0 || Object.keys(v.atisErrors).length > 0) && (
          <>
            <h4>{t('rw.considered')}</h4>
            <ul className="considered">
              {v.atisConsidered.map((c, i) => (
                <li key={i} className={c.usable ? '' : 'muted'}><SourceTag s={c.source} /> {c.kind} {c.letter ?? '?'} · {c.broadcastTime ? f.timeDay(c.broadcastTime, v.tz, nowIso) : '—'}{c.why ? ` · ${t('rw.notUsable')}: ${c.why}` : ''}</li>
              ))}
              {Object.entries(v.atisNotes).map(([s, n]) => <li key={'n' + s} className="muted"><SourceTag s={s} /> {n}</li>)}
              {Object.entries(v.atisErrors).map(([s, n]) => <li key={'e' + s} className="err"><SourceTag s={s} /> {n}</li>)}
            </ul>
          </>
        )}
      </div>
      <div>
        <h4 style={{ marginTop: 0 }}>{t('rw.col.rsc')}</h4>
        {v.rsc.length ? (
          <ul className="considered" data-rsc-list>{v.rsc.map(r => { const sum = summarizeRsc(r); return (
            <li key={r.rwy}>
              <b className="mono">{r.rwy}</b> {r.codes && <span className="mono">{r.codes} </span>}— <span className={`surf surf-${sum.cls ?? 'dry'}`}>{surfaceText(sum, t) || r.desc}</span>
              <div className="small muted">{r.desc}{r.remarks ? `. ${r.remarks}` : ''}{r.validText ? ` · VALID ${r.validText}` : ''} ({r.sourceId})</div>
            </li>); })}</ul>
        ) : <p className="muted small">{t('rw.noRsc')}</p>}
        {v.atis && v.atis.rsc.length > 0 && <p className="small">ATIS: {v.atis.rsc.join(' · ')}</p>}
        <h4>{t('rw.paste')}</h4>
        <p className="small muted">{t('rw.pasteHelp')}</p>
        {manual?.unverified && <details><summary className="small warn">{t('rw.unverified')}</summary><pre className="raw">{manual.text}</pre></details>}
        <textarea className="paste" aria-label={t('rw.paste')} rows={4} value={text} onChange={e => setText(e.target.value)} placeholder={`${v.icao} ARR ATIS K 1200Z … LDG RWY …`} spellCheck={false} />
        <div className="row-btns">
          <button className="btn btn-sm" disabled={!text.trim()} onClick={() => { addManual({ icao: v.icao, text: text.trim(), pastedAt: new Date().toISOString() }); detectConfigChanges(); }}>{t('rw.pasteSave')}</button>
          {manual && <button className="btn btn-sm btn-quiet" onClick={() => { removeManual(v.icao); setText(''); }}>{t('rw.pasteClear')}</button>}
          {manual && Number.isFinite(Date.parse(manual.pastedAt)) && <span className="small muted">{t('rw.pasted', { t: f.timeDay(manual.pastedAt, v.tz, nowIso) })}</span>}
        </div>
      </div>
    </div>
  );
}

function CompactXw({ v, open, onClick }: { v: AirportView; open: boolean; onClick: () => void }) {
  const t = useT();
  const rw = v.worstXw;
  const tw = maxTail(v.windsInUse ? v.tail : []);
  let val = '—';
  if (rw?.uncertainty === 'calm') val = t('xw.calm');
  else if (rw?.uncertainty === 'variable' && rw.worst) val = `≤${Math.round(rw.worst.cross)}`;
  else if (rw?.sustained) val = `${Math.round(rw.sustained.cross)}${rw.gust && Math.round(rw.gust.cross) > Math.round(rw.sustained.cross) ? `G${Math.round(rw.gust.cross)}` : ''}`;
  const pills = v.windsInUse ? limitPills(v.assess, t) : [];
  return (
    <button className={`rwc-cxw st-${v.windStatus}`} aria-expanded={open} onClick={onClick} title={pills.map(p => p.title).join('\n') || t('xw.title')}>
      <span className="eyebrow">{t('xw.title')}{v.metar && ' · METAR'}</span>
      <span><b className="mono">{val}</b>{rw?.sustained ? <small> kt {rw.runway}{rw.sustained.side ? ` ${t(`xw.${rw.sustained.side}`)}` : ''}</small> : null}</span>
      {tw && <span className="tw">TW {tw.kt} {tw.runway}</span>}
      {pills.length > 0 && <span className="lim-pills">{pills.map(p => <span key={p.key} className={`lim-pill st-${p.status}`}>{p.text}</span>)}</span>}
    </button>
  );
}

function FlightPath({ arrival = false }: { arrival?: boolean }) {
  return <svg aria-hidden className="flight-path" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M2 17h16" />
    <path transform={`rotate(${arrival ? 17 : -20} 10 9)`} d="M2 6.5v3.8l3 1h11c2 0 2.4-2.8-.2-3l-4.3-.2L7 3H5.5L8 8.1H4.6L3 6.5Z"/>
  </svg>;
}

function RunwayCard({ v, selected, compact, onNotams }: { v: AirportView; selected: boolean; compact: boolean; onNotams?: () => void }) {
  const t = useT();
  const f = useFmt();
  const focused = !!onNotams;
  const shared = useLive(s => s.ui.expanded);
  const toggleShared = useLive(s => s.toggleExpanded);
  const [local, setLocal] = useState<Record<string, boolean>>(() => ({ ['adm:' + v.icao]: !!v.ap }));
  const expanded = focused ? local : shared;
  const toggle = focused ? (k: string) => setLocal(state => ({ ...state, [k]: !state[k] })) : toggleShared;
  const setPref = usePersist(s => s.setPref);
  const ackAll = usePersist(s => s.ackAll);
  const demo = usePersist(s => s.prefs.demo);
  const simple = usePersist(s => s.prefs.experience === 'essential') && !focused;
  const [more, setMore] = useState(false);
  const xwOpen = Boolean(expanded[`xw:${v.icao}`]);
  const detOpen = Boolean(expanded[`rw:${v.icao}`]);
  const admOpen = Boolean(expanded[`adm:${v.icao}`]);
  const ilsOpen = Boolean(expanded[`ils:${v.icao}`]);
  const ilsToday = useIlsTodayCount(v);
  const twyClosed = v.movement.filter(n => n.category === 'TWY' && /\bCLSD\b/.test(n.text.toUpperCase()) && isActiveAt(n, Date.now())).length;
  const notices = `${t('nav.notams')} · ${v.icao}`;
  const cfg = v.alerts.find(a => a.kind === 'config');
  const dot = !v.atis ? 'none' : v.atisStale ? 'stale' : '';
  const obs = v.metar ? `METAR ${f.timeZ(v.metar.time, v.tz)}` : undefined;
  return (
    <article id={`${focused ? 'focus-' : ''}rw-${v.icao}`} data-severity={priorityAttention(v).some(a => a.level === 'crit') ? 'critical' : undefined} className={`rwcard${selected ? ' sel' : ''}${cfg ? ' changed' : ''}${compact ? ' compact' : ''}`} aria-label={`${v.icao} ${v.ap?.name ?? ''}`}>
      <div className="rwc-top">
        <button type="button" className="rwc-id" aria-pressed={selected} disabled={focused} onClick={() => setPref('selected', v.icao)}>
          <span className="rwc-code"><i className={`dot ${dot}`} aria-hidden /><b>{v.icao}</b><CatBadge cat={v.metar?.cat.cat} partial={v.metar?.cat.partial} small stale={v.metarStale} /></span>
          <span className="rwc-city">{v.ap?.city ?? v.ap?.name ?? ''} <TmiBadge icao={v.icao} /></span>
          {v.atis ? (
            <span className={`rwc-atis${v.atisStale ? ' stale' : ''}`}>
              <Fresh stale={v.atisStale} label={<>ATIS {v.atis.letter ?? '?'} · {v.atis.broadcastTime ? f.timeZ(v.atis.broadcastTime, v.tz) : '—'} <span className="age">{f.age(v.atisAge)}</span></>} />
              <SourceTag s={v.atis.source} />
            </span>
          ) : v.pending ? <span className="rwc-atis muted" data-rw-pending>{t('rw.loading')}</span>
            : <span className="rwc-atis stale">{t('rw.noAtis')}</span>}
        </button>
        <div className="rwc-field">
          <span className="eyebrow"><FlightPath arrival />{t('rw.col.arr')}{v.atis?.arrInferred ? ' *' : ''}</span>
          {v.arr.length ? <RwyList list={v.arr} qual={v.atis?.qualifiers} unknown={v.unknownRunways} /> : <span className="rwc-rwys none">—</span>}
        </div>
        <div className="rwc-field">
          <span className="eyebrow"><FlightPath />{t('rw.col.dep')}</span>
          {v.dep.length ? <RwyList list={v.dep} qual={v.atis?.qualifiers} unknown={v.unknownRunways} /> : <span className="rwc-rwys none" title={t('rw.depNotStatedHint')}>{v.atis ? t('rw.depNotStated') : '—'}</span>}
        </div>
        {compact && <CompactXw v={v} open={xwOpen} onClick={() => toggle(`xw:${v.icao}`)} />}
        <SideInfo v={v} />
        <div className="rwc-actions">
          {!focused && <AirportFocusButton icao={v.icao} />}
          {cfg && <button className="btn btn-sm btn-ack" onClick={() => ackAll(v.icao)}>{t('ack')}</button>}
          {simple && <button className="btn btn-sm v2-more" data-rw-more={v.icao} aria-expanded={more || admOpen || ilsOpen || detOpen}
            onClick={() => {
              if (admOpen) toggle(`adm:${v.icao}`);
              if (ilsOpen) toggle(`ils:${v.icao}`);
              if (detOpen) toggle(`rw:${v.icao}`);
              setMore(!(more || admOpen || ilsOpen || detOpen));
            }}>{t('v2.tools')}<Icon.chevron /></button>}
          {(!simple || more || admOpen || ilsOpen || detOpen) && <>
          <button className={`btn btn-sm${ilsOpen ? '' : ' btn-quiet'}`} aria-expanded={ilsOpen} onClick={() => toggle(`ils:${v.icao}`)} data-ils-toggle={v.icao} title={t('ils.toggleHint')}>
            ILS{ilsToday > 0 && <span className="adm-badge" title={t('ils.badge', { n: ilsToday })}>{ilsToday}</span>}
          </button>
          <button className={`btn btn-sm${admOpen ? '' : ' btn-quiet'}`} aria-expanded={admOpen} onClick={() => toggle(`adm:${v.icao}`)} data-adm-toggle={v.icao} title={t('adm.toggleHint')}>
            {t('adm.btn')}{(v.closuresNow.length + twyClosed) > 0 && <span className="adm-badge" title={t('adm.badge', { r: v.closuresNow.length, w: twyClosed })}>{v.closuresNow.length + twyClosed}</span>}
          </button>
          <button className={`btn btn-sm${detOpen ? '' : ' btn-quiet'}`} aria-expanded={detOpen} onClick={() => toggle(`rw:${v.icao}`)} aria-label={t('rw.evidence')} title={t('rw.evidence')}><span className="lbl-long">{t('rw.evidence')}</span><span className="lbl-short" aria-hidden>ATIS</span></button>
          <button className="btn btn-sm btn-quiet rwc-notams" aria-label={notices} title={notices}
            onClick={onNotams ?? (() => usePersist.getState().patchPrefs({ selected: v.icao, view: 'notams', notamScope: 'selected' }))}>
            NOTAM <Icon.chevron />
          </button>
          </>}
        </div>
      </div>
      <FieldPanel icao={v.icao} v={v} runwayCard />
      {!demo && !detOpen && (!v.atis || v.atisStale) && /^C[A-Z]{3}$/.test(v.icao) && (
        <div style={{ padding: '0 14px 10px' }}><AeroViewLink icao={v.icao} /></div>
      )}
      {cfg && (
        <div className="cfg-banner" role="status">
          <b>{t('al.config')}</b>
          <span className="mono">{cfg.from || '—'}</span> → <b className="mono">{cfg.to}</b>
          {cfg.letter && <span className="muted">ATIS {cfg.letter}</span>}
        </div>
      )}
      {!compact && (
        <button className={`rwc-xw st-${v.windStatus}`} aria-expanded={xwOpen} onClick={() => toggle(`xw:${v.icao}`)}>
          <XwSummary rw={v.worstXw} tail={v.windsInUse ? v.tail : []} allEnds={!v.windsInUse} obsLabel={obs} assess={v.assess} />
        </button>
      )}
      {xwOpen && (
        <div className="rwc-panel">
          <CrosswindDetail v={v} wind={v.metar?.wind ?? null} caption="METAR" note={
            <span className="small">{t('xw.obs')}: {v.metar ? <Fresh stale={v.metarStale} label={`${f.timeZ(v.metar.time, v.tz)} (${f.age(v.metarAge)})`} /> : '—'} · ATIS: {v.atis ? <Fresh stale={v.atisStale} label={`${v.atis.letter} ${v.atis.broadcastTime ? f.timeZ(v.atis.broadcastTime, v.tz) : '—'} (${f.age(v.atisAge)})`} /> : '—'}</span>
          } />
          {v.metarStale && v.metar && <p className="note warn">{t('xw.staleObs')}</p>}
        </div>
      )}
      {ilsOpen && <div className="rwc-panel"><IlsPanel v={v} /></div>}
      {admOpen && <div className="rwc-panel"><AdmPanel v={v} /></div>}
      {detOpen && <div className="rwc-panel"><Evidence key={demo ? 'demo' : 'live'} v={v} /></div>}
    </article>
  );
}

function AttentionStrip({ views }: { views: AirportView[] }) {
  const t = useT();
  const { wx, atis, notam } = useLive(s => s.feeds);
  const [open, setOpen] = useState<string[]>([]);
  if (!views.length) return null;
  const items = views.flatMap(v => priorityAttention(v).filter(a => a.level !== 'info').map(a => ({ v, a })));
  if (!items.length) {
    if (views.some(v => v.attention.some(a => a.level !== 'info'))) return null;
    // A previous good observation or an empty feed cannot rule out a new hazard.
    if ([wx, atis, notam].some(f => !f.data || f.error || f.loading)) return null;
    if (views.some(v => !v.metar?.cat.cat || v.metar.cat.partial || !v.atis ||
      !notam.data.perSite?.[v.icao]?.ok || wx.data.stations?.[v.icao]?.carried?.includes('metar'))) return null;
    return <p className="att-strip calm">{t('rw.allClear')}</p>;
  }
  const go = (icao: string) => {
    usePersist.getState().patchPrefs({ selected: icao });
    document.getElementById(`rw-${icao}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  const order = { crit: 0, warn: 1, info: 2 } as const;
  const chip = ({ v, a }: (typeof items)[number]) => a.code === 'ADRESTR' && a.notamId
    ? <RestrictionButton key={v.icao + a.notamId} a={a} icao={v.icao} strip /> : (
    <button key={v.icao + a.code} className={`att-chip ${a.level}`} onClick={() => go(v.icao)} title={a.detail}>
      <b>{v.icao}</b> {t(`att.${a.code}`)}
    </button>
  );
  const sorted = items.sort((x, y) => order[x.a.level] - order[y.a.level]).map(it => ({ ...it, code: it.a.code }));
  return (
    <div className="att-strip" role="group" aria-label={t('rw.attention')}>
      <span className="eyebrow">{t('rw.attention')}</span>
      {groupAttention(sorted).map(e => {
        if (e.kind === 'one') return chip(e.item);
        // the same data problem at many airports (a source is down): one chip for all, opened on demand
        const on = open.includes(e.code), level = e.items.some(i => i.a.level === 'crit') ? 'crit' : 'warn';
        return [
          <button key={`g-${e.code}`} className={`att-chip ${level} group`} data-att-group={e.code} aria-expanded={on}
            onClick={() => setOpen(on ? open.filter(c => c !== e.code) : [...open, e.code])} title={e.items.map(i => i.v.icao).join(' ')}>
            <b>{t('att.group', { n: e.items.length })}</b> {t(`att.${e.code}`)} <span aria-hidden>{on ? '▾' : '▸'}</span>
          </button>,
          ...(on ? e.items.map(chip) : []),
        ];
      })}
    </div>
  );
}

export function RunwaysPanel({ views, onNotams }: { views: AirportView[]; onNotams?: () => void }) {
  if (onNotams) return <div id="focus-runways" className="rw-list">
    {views.map(v => <RunwayCard key={v.icao} v={v} selected compact={false} onNotams={onNotams} />)}
  </div>;
  return <RunwaysList views={views} />;
}

function RunwaysList({ views }: { views: AirportView[] }) {
  const t = useT();
  const selected = usePersist(s => s.prefs.selected);
  const simple = usePersist(s => s.prefs.experience === 'essential');
  const savedDensity = usePersist(s => s.prefs.rwDensity);
  const [simpleDensity, setDensity] = useState<'compact' | 'cards'>('compact');
  const density = simple ? simpleDensity : savedDensity;
  const [priority, setPriority] = useState(false);
  const fr = usePersist(s => s.prefs.lang === 'fr');
  // Keep every monitored airport visible. Equal severity preserves the user's chosen order.
  const rank = (v: AirportView) => priorityAttention(v).some(a => a.level === 'crit') ? 0 :
    priorityAttention(v).some(a => a.level === 'warn') ? 1 : 2;
  const ordered = priority ? [...views].sort((a, b) => rank(a) - rank(b)) : views;
  useLayoutEffect(() => {
    const { ui, setUi } = useLive.getState();
    if (!ui.focusAirport) return;
    document.getElementById('rw-' + ui.focusAirport)?.scrollIntoView({ block: 'start' });
    setUi({ focusAirport: null });
  }, []);
  const setPref = usePersist(s => s.setPref);
  const feed = useLive(s => s.feeds.atis);
  const changed = views.filter(v => v.alerts.some(a => a.kind === 'config')).length;
  return (
    <Panel id="runways" fold foldOn={priority || density === 'compact'} title={t('rw.title')} actions={
      <>
        {changed > 0 && <span className="tag tag-warn">{t('rw.changedN', { n: changed })}</span>}
        {feed.error && <span className="tag tag-warn">ATIS: {feed.error === SOURCES_DOWN ? t('feed.down') : feed.error}</span>}
        {views.length > 1 && <button className="btn btn-sm rw-priority" aria-pressed={priority} onClick={() => setPriority(!priority)}
          title={fr ? 'Trier les aéroports par niveau d’alerte' : 'Sort airports by alert severity'}>
          <svg width="17" height="17" viewBox="0 0 18 18" aria-hidden fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6">
            <path d="M2 6.5 5 3l3 3.5M5 3v12M10 4h6M10 9h4M10 14h2" />
          </svg>
          {fr ? 'Alertes en tête' : 'Alerts first'}
        </button>}
        <Seg label={t('rw.density')} small value={density} onChange={d => simple ? setDensity(d) : setPref('rwDensity', d)} options={[{ v: 'cards', label: t('rw.cards') }, { v: 'compact', label: t('rw.compact') }]} />
        <button className="btn btn-sm btn-quiet hide-sm rw-to-notams" onClick={() => setPref('view', 'notams')}>{t('rw.toNotams')} →</button>
      </>
    }>
      <AttentionStrip views={views} />
      {views.length ? (
        <div className={`rw-list${density === 'compact' ? ' compact' : ''}`}>
          {ordered.map(v => <RunwayCard key={v.icao} v={v} selected={selected === v.icao} compact={density === 'compact'} />)}
        </div>
      ) : <p className="empty">{t('side.noneMonitored')}</p>}
    </Panel>
  );
}
