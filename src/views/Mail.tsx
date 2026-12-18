// Emails: NOC notification drafts — GDP / GS notice, declared emergency, hub update — in the house formats
// (English only). Built in the browser from the form; nothing is sent anywhere. Fill-ins come from the GDP
// model (Demand & capacity) and from the live ATIS, AADC and METAR data, always to be checked before sending.
import { useEffect, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { WebinarLink } from '../webinar/Webinar';
import { summarize } from '../overview';
import {
  ACTION_SENTENCES, AFTER_LANDING, ARFF_WORDS, CLOSINGS, CYYZ_MODES, DECLARATIONS, declWord, DEFAULT_CC, DEFAULT_TO, emergencyMail, emptyEmerMail, emptyGdpMail, emptyHubSection,
  GDP_REASONS, gdpFromModel, gdpMail, GREETINGS, greetingFor, HUB_EXTRAS, HUB_ORDER, hubHtml, hubMail, landingAirport, LANDING_WORDS, mailtoLink,
  NATURES, NO_IMPACT, NOTIFIED, outcomeFor, SERVICES, SESSIONS, sessionFor, type Draft, type EmerMail, type GdpMail, type HubSection,
} from '../../shared/mail';
import { emerFromOccurrence, parseOccurrence } from '../../shared/occurrence';
import { useNow, type AirportView } from '../derive';
import { useT } from '../i18n';
import { aarSpecOf, useLive, usePersist, type HubDraft, type Prefs } from '../store';
import { Icon, Panel, Seg } from '../ui';
import './mailUx.css';

function focusField(id: string) {
  const field = document.getElementById(id);
  field?.focus({ preventScroll: true });
  field?.scrollIntoView({ block: 'center' });
}

const pad = (n: number) => String(n).padStart(2, '0');
const zNow = () => { const d = new Date(); return pad(d.getUTCHours()) + pad(d.getUTCMinutes()); };
const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const emptyHub = (): HubDraft => ({ extras: [], s: {}, to: DEFAULT_TO, cc: DEFAULT_CC });

async function copyText(text: string, html?: string): Promise<boolean> {
  try {
    if (html && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
    } else await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.cssText = 'position:fixed;top:0;opacity:0';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch { return false; }
  }
}

function CopyBtn({ text, html, label, primary }: { text: () => string; html?: () => string; label: string; primary?: boolean }) {
  const t = useT();
  const [st, setSt] = useState<'idle' | 'ok' | 'fail'>('idle');
  useEffect(() => { if (st === 'idle') return; const id = setTimeout(() => setSt('idle'), 1800); return () => clearTimeout(id); }, [st]);
  return (
    <button type="button" aria-live="polite" className={primary ? 'btn mail-pri' : 'btn btn-sm'} onClick={async () => setSt((await copyText(text(), html?.())) ? 'ok' : 'fail')}>
      <Icon.copy />{st === 'ok' ? t('mail.copied') : st === 'fail' ? t('mail.copyFail') : label}
    </button>
  );
}

const F = ({ label, children, cls = '' }: { label: ReactNode; children: ReactNode; cls?: string }) => (
  <label className={`mail-f ${cls}`}><span>{label}</span>{children}</label>
);
type TxtProps = { value: string; onChange: (v: string) => void; bad?: boolean } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>;
const Txt = ({ value, onChange, bad, className = '', ...rest }: TxtProps) => (
  <input type="text" autoComplete="off" aria-invalid={bad || undefined} {...rest} className={`${className}${bad ? ' bad' : ''}`} value={value} onChange={e => onChange(e.target.value)} />
);
/** Zulu time field with a button for the current UTC time. */
function Zin({ value, onChange, bad, id }: { value: string; onChange: (v: string) => void; bad?: boolean; id: string }) {
  const t = useT();
  return (
    <span className="mail-z">
      <Txt id={id} value={value} onChange={onChange} bad={bad} inputMode="numeric" maxLength={5} placeholder="hhmm" />
      <button type="button" className="btn btn-sm" title={t('mail.nowHint')} onClick={() => onChange(zNow())}>{t('mail.now')}</button>
    </span>
  );
}
function Chips({ items, on, toggle, label }: { items: Array<{ v: string; label: string }>; on: (v: string) => boolean; toggle: (v: string) => void; label: string }) {
  return (
    <div className="mail-chips" role="group" aria-label={label}>
      {items.map(i => <button type="button" key={i.v} aria-pressed={on(i.v)} onClick={() => toggle(i.v)}>{i.label}</button>)}
    </div>
  );
}

// ---------------------------------------------------------------- GDP / GS
function GdpFields({ f, set, bad }: { f: GdpMail; set: (p: Partial<GdpMail>) => void; bad: string[] }) {
  const t = useT();
  const gdpForm = usePersist(s => s.prefs.gdpForm);
  const demandSel = usePersist(s => s.prefs.demandSel);
  const typed = f.apt.trim().toUpperCase();
  const modelIcao = gdpForm[typed] ? typed : gdpForm[demandSel] ? demandSel : Object.keys(gdpForm)[0];
  // the program kept in the GDP evaluation (entered there or taken from its advisory, 1.54)
  const gdpEval = usePersist(s => s.prefs.gdpEval);
  const kept = (a: string) => Boolean(gdpEval[a]?.programAt);
  const keptIcao = kept(typed) ? typed : kept(demandSel) ? demandSel : Object.keys(gdpEval).find(kept);
  const fr = usePersist(s => s.prefs.lang === 'fr');
  const gs = f.kind === 'gs';
  return (
    <>
      <section className="mail-sec">
        <div className="mail-row mail-kind">
          <h3>{fr ? 'Programme' : 'Program'}</h3>
          <Seg label={t('mail.kind')} value={f.kind} onChange={v => set({ kind: v })} options={[{ v: 'gdp', label: 'GDP' }, { v: 'gs', label: 'GS' }]} />
          {!gs && modelIcao && (
            <button type="button" className="btn btn-sm" title={t('mail.fromModelHint')} onClick={() => set(gdpFromModel(modelIcao, gdpForm[modelIcao], gdpForm[modelIcao].adv?.avg))}>{t('mail.fromModel', { x: modelIcao })}</button>
          )}
          {!gs && keptIcao && (
            <button type="button" className="btn btn-sm" data-mail-kept title={t('mail.fromKeptHint')} onClick={() => set(gdpFromModel(keptIcao, gdpEval[keptIcao], gdpEval[keptIcao].adv?.avg))}>{t('mail.fromKept', { x: keptIcao })}</button>
          )}
        </div>
        <div className="mail-row">
          <F label={t('mail.apt')} cls="s code"><Txt id="mail-apt" value={f.apt} onChange={v => set({ apt: v })} maxLength={4} placeholder="CYUL" /></F>
          <Chips label={t('mail.apt')} items={HUB_ORDER.map(a => ({ v: a, label: a }))} on={a => typed === a} toggle={a => set({ apt: a })} />
        </div>
        <div className="mail-row">
          <F label={gs ? t('mail.tierOpt') : t('mail.tier')} cls="s"><Txt id="mail-tier" value={f.tier} onChange={v => set({ tier: v })} maxLength={4} placeholder={gs ? '' : '2'} /></F>
          <Chips label={t('mail.tier')} items={['1', '2', '3'].map(n => ({ v: n, label: `Tier ${n}` }))} on={n => f.tier.replace(/^tier\s*/i, '') === n} toggle={n => set({ tier: f.tier === n && gs ? '' : n })} />
        </div>
        <div className="mail-blk">
          <span className="mail-lab">{t('mail.reasons')}</span>
          <Chips label={t('mail.reasons')} items={GDP_REASONS.map(r => ({ v: r, label: r }))} on={r => f.reasons.includes(r)}
            toggle={r => set({ reasons: f.reasons.includes(r) ? f.reasons.filter(x => x !== r) : [...f.reasons, r] })} />
        </div>
        <F label={t('mail.other')}><Txt id="mail-other" value={f.other} onChange={v => set({ other: v })} placeholder="LLWS" /></F>
      </section>
      <section className="mail-sec">
        <h3>{gs ? (fr ? 'Période et vols' : 'Times and flights') : (fr ? 'Période, taux et retard' : 'Times, rates and delay')}</h3>
        <div className="mail-row">
          <F label={t('mail.from')} cls="t"><Zin id="mail-from" value={f.from} onChange={v => set({ from: v })} bad={bad.includes('from')} /></F>
          <F label={t('mail.to')} cls="t"><Zin id="mail-to" value={f.to} onChange={v => set({ to: v })} bad={bad.includes('to')} /></F>
          {gs
            ? <F label={t('mail.captured')} cls="s"><Txt id="mail-captured" value={f.captured} onChange={v => set({ captured: v })} inputMode="numeric" maxLength={4} placeholder="15" /></F>
            : <F label={t('mail.rate')} cls="s"><Txt id="mail-rate" value={f.rate} onChange={v => set({ rate: v })} inputMode="numeric" maxLength={3} placeholder="26" /></F>}
        </div>
        {!gs && (
          <>
            {f.changes.map((c, i) => (
              <div className="mail-row" key={i}>
                <F label={t('mail.chgAt')} cls="t"><Zin id={`mail-chg${i}`} value={c.at} bad={bad.includes(`chg${i}`)} onChange={v => set({ changes: f.changes.map((x, j) => (j === i ? { ...x, at: v } : x)) })} /></F>
                <F label={t('mail.chgRate')} cls="s"><Txt id={`mail-chgr${i}`} value={c.rate} onChange={v => set({ changes: f.changes.map((x, j) => (j === i ? { ...x, rate: v } : x)) })} inputMode="numeric" maxLength={3} /></F>
                <button type="button" className="btn btn-sm btn-quiet" onClick={() => set({ changes: f.changes.filter((_, j) => j !== i) })}>{t('mail.remove')}</button>
              </div>
            ))}
            <div><button type="button" className="btn btn-sm" onClick={() => set({ changes: [...f.changes, { at: '', rate: '' }] })}><Icon.plus />{t('mail.addChange')}</button></div>
            <F label={t('mail.delay')} cls="s"><Txt id="mail-delay" value={f.delay} onChange={v => set({ delay: v })} inputMode="numeric" maxLength={4} placeholder="33" /></F>
          </>
        )}
      </section>
    </>
  );
}

// ---------------------------------------------------------------- emergency
/** Invented example of a pasted occurrence form (labels as the NAV CANADA bilingual form writes them). */
const OCC_EXAMPLE = [
  'Submitted by / Soumis par: noc.example@example.com',
  'FIR: Moncton',
  'Unit(s) / Unité(s): ["High Specialty"]',
  'Event Type / Type d’événement: Medical Emergency - Cockpit Crew',
  'Location of Incident / Lieu de l’Incident: YHZ',
  'Time / Heure (zulu): 0030',
  'Aircraft Ident/Civil Reg / Identification d’aéronef: TST924',
  'Aircraft Type / Type d’aéronef: B789',
  'Aircraft Details / Détails sur l’aéronef: Emergency services arranged by airline.',
  'Flight Rules / Règles de vol: IFR',
  'Phase of Flight / Phase de vol: Enroute',
  'Impact to Other Aircraft / Incidence sur un autre aéronef?: No',
  'Departure Aerodrome / Aérodrome de départ: MMUN',
  'Planned Destination / Aérodrome de destination prévu: EGCC',
  'Diversion? / Déroutement?: Yes',
  'Diversion - New Destination / Aérodrome de déroutement: CYHZ',
  'Aircraft Landed without Further Incident? / L’aéronef a-t-il atterri sans encombre?: Yes',
  'Time of Landing / Heure de l’atterrissage (zulu): 0112',
  'Injuries / Blessures: No',
  'Damage to Aircraft or Infrastructure / Dommages: None',
  'Actions Taken to Date / Mesures prises: ["Contacted ODM"]',
  'Other Details / Autres détails: TST924 declared a MAYDAY due to a sick crew member. Aircraft diverted to Halifax. Airline made arrangements for EMS on arrival.',
].join('\n');

/** Live strip: what the email is about, as on a flight strip. */
function EmerStrip({ f }: { f: EmerMail }) {
  const t = useT();
  const c = (s: string) => s.trim().toUpperCase();
  const to = f.decl === 'crash' ? '' : landingAirport(f);
  return (
    <div className={`emer-strip d-${f.decl}`} data-emer-strip>
      <span className="emer-sev">{declWord(f.decl)}</span>
      <span className="emer-id mono">{c(f.cs) || t('mail.cs')}</span>
      <span className="emer-ty mono">{c(f.type) || '—'}</span>
      <span className="emer-rt mono">{c(f.orig) || '····'}–{c(f.dest) || '····'}{to && to !== c(f.dest) && <span className="muted"> → {to}</span>}</span>
    </div>
  );
}

function EmerFields({ f, set, bad }: { f: EmerMail; set: (p: Partial<EmerMail>) => void; bad: string[] }) {
  const t = useT();
  const [paste, setPaste] = useState('');
  const [msg, setMsg] = useState('');
  const [open, setOpen] = useState(() => !f.cs && !f.occ.length);
  const txt = (k: 'cs' | 'type' | 'orig' | 'dest' | 'nature' | 'actions' | 'divert' | 'loc' | 'rwy' | 'rwyClosed' | 'impact' | 'otherNotified' | 'services' | 'to' | 'cc', extra: Omit<TxtProps, 'value' | 'onChange'> = {}) =>
    <Txt id={`mail-${k}`} value={f[k]} onChange={v => set({ [k]: v } as Partial<EmerMail>)} {...extra} />;
  const importForm = (text: string) => {
    const o = parseOccurrence(text);
    const n = Object.keys(o).length;
    if (!n) { setMsg(t('mail.occNone')); return; }
    set(emerFromOccurrence(o, f));
    setMsg(t('mail.occRead', { n }));
  };
  const append = (k: 'actions' | 'after', s: string) => set({ [k]: f[k].includes(s) ? f[k].replace(s, '').replace(/\s{2,}/g, ' ').trim() : `${f[k].trim()} ${s}`.trim() } as Partial<EmerMail>);
  const crash = f.decl === 'crash';
  const outcome = crash ? 'crash' : f.outcome;
  const optionalNature = f.decl === 'minfuel' || crash;
  return (
    <>
      <EmerStrip f={f} />
      <details className="mail-sec emer-import" open={open} onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}>
        <summary><b>{t('mail.occTitle')}</b> <span className="small muted">{t('mail.occHint')}</span></summary>
        <textarea className="emer-paste" value={paste} onChange={e => setPaste(e.target.value)} rows={5} placeholder={t('mail.occPlaceholder')} aria-label={t('mail.occTitle')} data-emer-paste />
        <div className="mail-row">
          <button type="button" className="btn btn-sm mail-pri" onClick={() => importForm(paste)} disabled={!paste.trim()} data-emer-import>{t('mail.occFill')}</button>
          <button type="button" className="btn btn-sm btn-quiet" onClick={() => { setPaste(OCC_EXAMPLE); importForm(OCC_EXAMPLE); }} data-emer-example>{t('mail.occExample')}</button>
          {msg && <span className="small muted" role="status" data-emer-msg>{msg}</span>}
        </div>
        {f.occ.length > 0 && (
          <div className="emer-occ" data-emer-occ>
            <span className="mail-lab">{t('mail.occKept')}</span>
            <dl>{f.occ.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
          </div>
        )}
      </details>
      <section className="mail-sec">
        <h3>{t('mail.flight')}</h3>
        <div className="mail-row">
          <F label={t('mail.cs')} cls="code">{txt('cs', { maxLength: 9, placeholder: 'ACA123' })}</F>
          <F label={t('mail.type')} cls="s code">{txt('type', { maxLength: 5, placeholder: 'A320' })}</F>
          <F label={t('mail.orig')} cls="s code">{txt('orig', { maxLength: 4, placeholder: 'CYYZ' })}</F>
          <F label={t('mail.dest')} cls="s code">{txt('dest', { maxLength: 4, placeholder: 'CYUL' })}</F>
        </div>
      </section>
      <section className="mail-sec">
        <h3>{t('mail.event')}</h3>
        <div className="mail-blk">
          <span className="mail-lab">{t('mail.decl')}</span>
          <Seg label={t('mail.decl')} value={f.decl} onChange={v => set({ decl: v, outcome: outcomeFor(v, f.outcome), ...(v === 'crash' && !f.services ? { services: 'Emergency services are on site.' } : {}) })}
            options={DECLARATIONS.map(v => ({ v, label: t(`mail.decl.${v}`) }))} />
        </div>
        <div className="mail-row">
          <F label={t('mail.time')} cls="t"><Zin id="mail-time" value={f.time} onChange={v => set({ time: v })} bad={bad.includes('time')} /></F>
          <label className="mail-check"><input type="checkbox" checked={f.approx} onChange={e => set({ approx: e.target.checked })} />{t('mail.approx')}</label>
        </div>
        <F label={optionalNature ? t('mail.natureOpt') : t('mail.nature')}>{txt('nature', { placeholder: 'a pressurization issue' })}</F>
        <Chips label={t('mail.nature')} items={NATURES.map(n => ({ v: n, label: n }))} on={n => f.nature === n} toggle={n => set({ nature: f.nature === n ? '' : n })} />
        <F label={t('mail.actions')}>{txt('actions', { placeholder: 'After reaching FL250, the flight crew descended the aircraft to 10,000 feet' })}</F>
        <Chips label={t('mail.actions')} items={ACTION_SENTENCES.map(n => ({ v: n, label: n.replace(/^The flight crew /, '').replace(/\.$/, '') }))} on={n => f.actions.includes(n)} toggle={n => append('actions', n)} />
      </section>
      <section className="mail-sec">
        <h3>{t('mail.after')}</h3>
        {crash ? <p className="small muted">{t('mail.out.crashHint')}</p> : (
          <div className="mail-row">
            <Seg label={t('mail.after')} value={f.outcome} onChange={v => set({ outcome: v })} options={(['return', 'continue', 'divert', 'forced', 'custom'] as const).map(v => ({ v, label: t(`mail.out.${v}`) }))} />
            {f.outcome === 'divert' && <F label={t('mail.divert')} cls="s code">{txt('divert', { maxLength: 4, placeholder: 'CYLW' })}</F>}
          </div>
        )}
        {(outcome === 'forced' || outcome === 'crash') && <F label={outcome === 'crash' ? t('mail.locRest') : t('mail.locForced')}>{txt('loc', { placeholder: 'in a field near CYXS' })}</F>}
        {outcome === 'custom' && <F label={t('mail.custom')}><textarea id="mail-custom" rows={2} value={f.custom} onChange={e => set({ custom: e.target.value })} placeholder="The flight crew elected to hold to burn fuel before returning to CYVR." /></F>}
        {outcome !== 'crash' && outcome !== 'custom' && (
          <div className="mail-row">
            <F label={t('mail.land')} cls="t"><Zin id="mail-land" value={f.land} onChange={v => set({ land: v })} bad={bad.includes('land')} /></F>
            <label className="mail-check"><input type="checkbox" checked={f.landApprox} onChange={e => set({ landApprox: e.target.checked })} />{t('mail.approx')}</label>
            {outcome !== 'forced' && (
              <>
                <F label={t('mail.rwy')} cls="xs code">{txt('rwy', { maxLength: 7, placeholder: '23' })}</F>
                <F label={t('mail.how')}><select value={f.how} onChange={e => set({ how: e.target.value })}>{LANDING_WORDS.map(w => <option key={w}>{w}</option>)}</select></F>
                <F label="ARFF" cls="s"><select value={f.arff} onChange={e => set({ arff: e.target.value })}><option value="">{t('mail.arffNone')}</option>{ARFF_WORDS.map(w => <option key={w}>{w}</option>)}</select></F>
              </>
            )}
          </div>
        )}
        <F label={t('mail.services')}>{txt('services', { placeholder: 'ARFF met the aircraft on landing.' })}</F>
        <Chips label={t('mail.services')} items={SERVICES.map(n => ({ v: n, label: n.replace(/\.$/, '') }))} on={n => f.services === n} toggle={n => set({ services: f.services === n ? '' : n })} />
        <F label={t('mail.afterLanding')}><textarea id="mail-after" rows={2} value={f.after} onChange={e => set({ after: e.target.value })} placeholder="The aircraft taxied under its own power to the gate." /></F>
        <Chips label={t('mail.afterLanding')} items={AFTER_LANDING.map(n => ({ v: n, label: n.length > 64 ? `${n.slice(0, 62)}…` : n.replace(/\.$/, '') }))} on={n => f.after.includes(n)} toggle={n => append('after', n)} />
      </section>
      <section className="mail-sec">
        <h3>{t('mail.impact')}</h3>
        <div className="mail-row">
          <F label={t('mail.rwyClosed')} cls="xs code">{txt('rwyClosed', { maxLength: 7, placeholder: '06' })}</F>
          <F label={t('mail.until')} cls="t"><Zin id="mail-until" value={f.rwyUntil} onChange={v => set({ rwyUntil: v })} bad={bad.includes('rwyUntil')} /></F>
        </div>
        <F label={t('mail.otherImpact')}>{txt('impact', { placeholder: 'WJA938 landed on runway 08 while runway 13/31 was occupied' })}</F>
        <div className="mail-row">
          <label className="mail-check"><input type="checkbox" checked={f.noImpact} onChange={e => set({ noImpact: e.target.checked })} />{t('mail.noImpact')}</label>
          {f.noImpact && <F label={t('mail.noImpactWord')}><select value={f.noImpactText} onChange={e => set({ noImpactText: e.target.value })} data-emer-noimpact>{NO_IMPACT.map(w => <option key={w} value={w}>{w.replace('{apt}', landingAirport(f) || '[ICAO]')}</option>)}</select></F>}
        </div>
        <div className="mail-blk">
          <span className="mail-lab">{t('mail.notified')}</span>
          <Chips label={t('mail.notified')} items={NOTIFIED.map(n => ({ v: n, label: n === 'TOWER' ? t('mail.tower') : n === 'AIRPORT' ? t('mail.airportAuth') : n }))} on={n => f.notified.includes(n)}
            toggle={n => set({ notified: f.notified.includes(n) ? f.notified.filter(x => x !== n) : [...f.notified, n] })} />
        </div>
        <div className="mail-row">
          <F label={t('mail.otherNotified')}>{txt('otherNotified', { placeholder: 'CYQB Tower, RCMP' })}</F>
          <F label={t('mail.closing')} cls="t"><select value={f.closing} onChange={e => set({ closing: e.target.value })}>{CLOSINGS.map(c => <option key={c}>{c}</option>)}</select></F>
        </div>
      </section>
      <section className="mail-sec">
        <h3>{t('mail.send')}</h3>
        <div className="mail-row">
          <F label={t('mail.toLine')}>{txt('to', { placeholder: t('mail.recipients') })}</F>
          <F label="Cc">{txt('cc')}</F>
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------- hub update
// Only fill empty slots, using the same freshness and airport checks as the overview.
function suggestHub(hub: HubDraft, views: AirportView[], now: number) {
  const prefs = usePersist.getState().prefs;
  const feeds = useLive.getState().feeds;
  const s = { ...hub.s };
  const sources: string[] = [];
  let n = 0;
  for (const a of [...HUB_ORDER, ...HUB_EXTRAS.filter(x => hub.extras.includes(x))]) {
    const v = views.find(w => w.icao === a);
    if (!v) continue;
    const { old, d } = summarize(v, feeds, aarSpecOf(prefs, a), now);
    const x = { ...emptyHubSection(), ...s[a] };
    const used: string[] = [];
    if (!x.cfg && v.atis && !old.includes('ATIS') && !v.atis.arrInferred && v.arr.length && !v.unknownRunways.length) {
      const arr = v.arr.join('/'), dep = v.dep.join('/');
      x.cfg = arr === dep ? arr : arr + ' arr' + (dep ? ', ' + dep + ' dep' : '');
      used.push('ATIS');
    }
    if (!x.aar && d.rate != null && (d.manual || !d.stale)) {
      x.aar = String(d.rate);
      used.push(d.manual ? 'AAR*' : 'AADC');
    }
    const cat = v.metar?.cat.cat;
    if (!x.wx && cat && !v.metar?.cat.partial && !old.includes('METAR')) {
      x.wx = cat === 'VFR' || cat === 'MVFR' ? 'VMC' : 'IMC';
      used.push('METAR');
    }
    if (used.length) {
      sources.push(a + ' · ' + used.join(' / '));
      s[a] = x;
      n += used.length;
    }
  }
  return { s, n, sources, at: new Date(now).toISOString().slice(11, 16) + 'Z' };
}
function HubFields({ hub, set, session, setSession, date, setDate, views, bad }: {
  hub: HubDraft; set: (p: Partial<HubDraft>) => void; session: string; setSession: (s: string) => void; date: string; setDate: (d: string) => void; views: AirportView[]; bad: string[];
}) {
  const t = useT();
  const [filled, setFilled] = useState<number | null>(null);
  const list = [...HUB_ORDER, ...HUB_EXTRAS.filter(x => hub.extras.includes(x))];
  const sec = (a: string): HubSection => ({ ...emptyHubSection(), ...(hub.s[a] ?? {}) });
  const setSec = (a: string, p: Partial<HubSection>) => set({ s: { ...hub.s, [a]: { ...sec(a), ...p } } });
  const fill = () => {
    const result = suggestHub(hub, views, Date.now());
    set({ s: result.s });
    setFilled(result.n);
  };
  return (
    <>
      <section className="mail-sec">
        <h3>{t('mail.send')}</h3>
        <div className="mail-row">
          <F label={t('mail.session')}><select value={session} onChange={e => setSession(e.target.value)}>{SESSIONS.map(s => <option key={s}>{s}</option>)}</select></F>
          <F label={t('mail.date')} cls="t"><input type="date" value={date} onChange={e => setDate(e.target.value)} /></F>
        </div>
        <div className="mail-row">
          <F label={t('mail.toLine')}><Txt id="mail-hto" value={hub.to} onChange={v => set({ to: v })} /></F>
          <CopyBtn text={() => hub.to} label={t('mail.copy')} />
        </div>
        <div className="mail-row">
          <F label="Cc"><Txt id="mail-hcc" value={hub.cc} onChange={v => set({ cc: v })} /></F>
          <CopyBtn text={() => hub.cc} label={t('mail.copy')} />
        </div>
        <div className="mail-row">
          <button type="button" className="btn btn-sm" onClick={fill} title={t('mail.fromVigieHint')}><Icon.refresh />{t('mail.fromVigie')}</button>
          {filled != null && <span className="small muted">{t('mail.filled', { n: filled })}</span>}
        </div>
        <p className="small muted mail-hint">{t('mail.fromVigieHint')}</p>
      </section>
      {list.map(a => {
        const x = sec(a);
        return (
          <section className="mail-sec" key={a} aria-label={a}>
            <div className="mail-sec-h">
              <h3 className="code">{a}</h3>
              {HUB_EXTRAS.includes(a) && <button type="button" className="btn btn-sm btn-quiet" onClick={() => set({ extras: hub.extras.filter(e => e !== a) })}>{t('mail.remove')}</button>}
            </div>
            <div className="mail-row">
              <F label={t('mail.cfg')}><Txt id={`mail-${a}-cfg`} value={x.cfg} onChange={v => setSec(a, { cfg: v })} placeholder="24L/24R" /></F>
              <F label="AAR" cls="xs"><Txt id={`mail-${a}-aar`} value={x.aar} onChange={v => setSec(a, { aar: v })} inputMode="numeric" maxLength={3} placeholder="40" /></F>
              {a === 'CYYZ' && <F label={t('mail.mode')} cls="s"><select value={x.mode} onChange={e => setSec(a, { mode: e.target.value })}><option value="">—</option>{CYYZ_MODES.map(m => <option key={m}>{m}</option>)}</select></F>}
              <F label={t('mail.aarNext')} cls="xs"><Txt id={`mail-${a}-aar2`} value={x.aarNext} onChange={v => setSec(a, { aarNext: v })} inputMode="numeric" maxLength={3} placeholder="44" /></F>
              <F label={t('mail.chgAt')} cls="xs"><Txt id={`mail-${a}-aar2t`} value={x.aarNextAt} onChange={v => setSec(a, { aarNextAt: v })} bad={bad.includes(`${a}.aarNextAt`)} inputMode="numeric" maxLength={5} placeholder="1800" /></F>
            </div>
            <F label={t('mail.wip')}><Txt id={`mail-${a}-wip`} value={x.wip} onChange={v => setSec(a, { wip: v })} placeholder="TWY B clsd fm 0400Z" /></F>
            <div className="mail-row">
              <div className="mail-f s"><span>{t('mail.wx')}</span>
                <Seg small label={t('mail.wx')} value={x.wx} onChange={v => setSec(a, { wx: v })} options={[{ v: '' as const, label: '—' }, { v: 'VMC' as const, label: 'VMC' }, { v: 'IMC' as const, label: 'IMC' }]} />
              </div>
              <F label={t('mail.wxText')}><Txt id={`mail-${a}-wxd`} value={x.wxText} onChange={v => setSec(a, { wxText: v })} placeholder="-SN fm 0600Z" /></F>
            </div>
            <F label={t('mail.tmi')}><Txt id={`mail-${a}-tmi`} value={x.tmi} onChange={v => setSec(a, { tmi: v })} placeholder="APREQs for arr fm CZYZ 1600Z-1900Z" /></F>
            <div className="mail-row">
              <F label={t('mail.cap')}><Txt id={`mail-${a}-cap`} value={x.cap} onChange={v => setSec(a, { cap: v })} placeholder="Capacity meets demand" /></F>
              <button type="button" className="btn btn-sm" onClick={() => setSec(a, { cap: 'Capacity meets demand' })}>Capacity meets demand</button>
            </div>
          </section>
        );
      })}
      {HUB_EXTRAS.some(a => !hub.extras.includes(a)) && (
        <div className="mail-row">
          <span className="small muted">{t('mail.addAirport')}</span>
          {HUB_EXTRAS.filter(a => !hub.extras.includes(a)).map(a => <button type="button" key={a} className="btn btn-sm" onClick={() => set({ extras: [...hub.extras, a] })}><Icon.plus />{a}</button>)}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- section
export function MailView({ views }: { views: AirportView[] }) {
  const t = useT();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const now = useNow(30_000);
  const tab = prefs.mailTab;
  const fr = prefs.lang === 'fr';
  const [clearing, setClearing] = useState(false);
  useEffect(() => setClearing(false), [tab]);
  const auto = greetingFor(new Date(now).getHours());
  const greeting = prefs.mailGreeting === 'auto' ? auto : prefs.mailGreeting;
  const autoAirport = tab === 'gdp' && !prefs.mailGdp ? prefs.selected : '';
  const jump = (target: string) => {
    const btn = document.getElementById(target);
    btn?.focus({ preventScroll: true });
    btn?.scrollIntoView({ block: 'start' });
  };
  const gdp: GdpMail = { ...emptyGdpMail(), apt: autoAirport, ...(prefs.mailGdp ?? {}) };
  const emer: EmerMail = { ...emptyEmerMail(), ...(prefs.mailEmer ?? {}) };
  const savedHub: HubDraft = { ...emptyHub(), ...(prefs.mailHub ?? {}) };
  const [suggestion, setSuggestion] = useState<ReturnType<typeof suggestHub> | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const feeds = useLive(s => s.feeds);
  useEffect(() => {
    if (tab !== 'hub' || dismissed || prefs.hubDismissed || suggestion || useLive.getState().feeds !== feeds) return;
    if ([feeds.atis, feeds.wx, feeds.demand].some(f => !f.data && !f.error)) return;
    const fill = suggestHub(savedHub, views, Date.now());
    if (fill.n) setSuggestion(fill);
  }, [tab, feeds, views, suggestion, dismissed]);
  const hub = suggestion ? { ...savedHub, s: suggestion.s } : savedHub;
  const finish = () => { setSuggestion(null); setDismissed(true); };
  const updateHub = (p: Partial<HubDraft>) => {
    patch({ mailHub: { ...hub, ...p }, hubDismissed: true });
    finish();
  };
  const [session, setSession] = useState(() => { const d = new Date(); return sessionFor(d.getHours() * 60 + d.getMinutes()); });
  const [date, setDate] = useState(() => localDate());
  const draft: Draft = tab === 'gdp' ? gdpMail(gdp, greeting) : tab === 'emer' ? emergencyMail(emer, greeting) : hubMail({ ...hub, session, date });
  // A hidden landing field can still contain an invalid time after a change of outcome.
  const invalidTime = draft.bad.some(id => id !== 'land' || !['crash','custom'].includes(emer.outcome) && emer.decl !== 'crash');
  // hand edits to the text are kept until "rebuild"; the form no longer overwrites them meanwhile
  const edited = prefs.mailText?.[tab] ?? null;
  const setEdited = (value: string | null) => patch({ mailText: { ...prefs.mailText, [tab]: value } });
  const text = edited ?? draft.body;
  const clear = () => {
    setClearing(false);
    setEdited(null);
    if (tab === 'gdp') patch({ mailGdp: emptyGdpMail() });
    else if (tab === 'emer') patch({ mailEmer: null });
    else { finish(); patch({ hubDismissed: true, mailHub: { ...emptyHub(), to: hub.to, cc: hub.cc } }); }
  };
  return (
    <Panel id="mail" className="mail-panel" title={t('nav.mail')} sub={fr ? 'Avis NOC en anglais. Vérifiez le texte avant de le copier.' : 'NOC drafts in English. Review before copying.'}
      actions={<><Seg label={t('nav.mail')} value={tab} onChange={v => patch({ mailTab: v })} options={(['gdp', 'emer', 'hub'] as const).map(v => ({ v, label: t(`mail.tab.${v}`) }))} /><WebinarLink/></>}>
      <div className="mail" onInputCapture={() => setClearing(false)}>
        <div className="mail-form">
          <button className="btn mail-jump" id="mail-to-draft" onClick={() => jump('mail-to-form')}>{t('v2.toDraft')}</button>
          {autoAirport && <div className="v2-source" data-auto-airport>{t('v2.gdp', { a: autoAirport })}</div>}
          {tab === 'hub' && suggestion && <section className="v2-source" data-hub-suggestion>
            <b>{t('v2.prefill', { n: suggestion.n, t: suggestion.at })}</b>
            <div>{suggestion.sources.join('  •  ')}</div>
            {suggestion.sources.some(s => s.includes('AAR*')) && <div>{t('v2.custom')}</div>}
            <div>{t('v2.review')}</div>
            <div className="mail-row">
              <button className="btn btn-sm" onClick={() => updateHub({})}>{t('v2.keep')}</button>
              <button className="btn btn-sm btn-quiet" onClick={() => { finish(); patch({ hubDismissed: true }); }}>{t('v2.discard')}</button>
            </div>
          </section>}
          {tab !== 'gdp' && <div className="mail-nav">
            <label>
              <span>{fr ? 'Aller à' : 'Jump to'}</span>
              <select value="" onChange={e => { if (e.target.value) focusField(e.target.value); }}>
                <option value="" disabled>{tab === 'hub' ? t('mail.apt') : 'Section'}</option>
                {tab === 'hub' ? [...HUB_ORDER, ...HUB_EXTRAS.filter(a => hub.extras.includes(a))].map(a =>
                  <option key={a} value={`mail-${a}-cfg`}>{a}</option>) :
                  [['flight','cs'],['event','time'],['after','after'],['impact','impact'],['send','to']].map(([title, id]) =>
                    <option key={id} value={'mail-' + id}>{t(`mail.${title}`)}</option>)}
              </select>
            </label>
          </div>}
          {tab === 'gdp' && <GdpFields f={gdp} set={p => patch({ mailGdp: { ...gdp, ...p } })} bad={draft.bad} />}
          {tab === 'emer' && <EmerFields f={emer} set={p => patch({ mailEmer: { ...emer, ...p } })} bad={draft.bad} />}
          {tab === 'hub' && <HubFields hub={hub} set={updateHub} session={session} setSession={setSession} date={date} setDate={setDate} views={views} bad={draft.bad} />}
        </div>
        <aside className="mail-out" aria-label={t('mail.email')}>
          <button className="btn mail-jump" id="mail-to-form" onClick={() => jump('mail-to-draft')}>{t('v2.toForm')}</button>
          <div className="mail-out-h">
            <b>{fr ? 'Brouillon' : 'Email draft'}</b>
            {tab !== 'hub' && (
              <label className="mail-greet"><span className="small muted">{t('mail.greeting')}</span>
                <select value={prefs.mailGreeting} onChange={e => patch({ mailGreeting: e.target.value as Prefs['mailGreeting'] })}>
                  <option value="auto">{t('mail.auto', { g: auto })}</option>
                  {GREETINGS.map(g => <option key={g}>{g}</option>)}
                </select>
              </label>
            )}
          </div>
          {draft.subject && (
            <div className="mail-subj"><span className="small muted">{t('mail.subject')}</span><output>{draft.subject}</output><CopyBtn text={() => draft.subject} label={t('mail.copy')} /></div>
          )}
          <textarea className="mail-body" lang="en" value={text} rows={Math.max(8, text.split('\n').length + 2)} spellCheck={false} onChange={e => setEdited(e.target.value)} aria-label={t('mail.email')} />
          {edited !== null && <p className="note small mail-note">{t('mail.edited')} <button type="button" className="linkish" onClick={() => setEdited(null)}>{t('mail.regen')}</button></p>}
          {(draft.missing.length > 0 || invalidTime) && <div className="note warn small mail-note mail-missing">
            {draft.missing.length > 0 && <>
              <b>{fr ? 'Champs à compléter' : 'Complete these fields'}</b>
              <div>{draft.missing.map(k => <button type="button" key={k}
                onClick={() => focusField(k === 'hub' ? 'mail-' + HUB_ORDER[0] + '-cfg' : k === 'div' ? 'mail-divert' : 'mail-' + k)}>
                {t(`mail.miss.${k}`)}
              </button>)}</div>
            </>}
            {invalidTime && <button type="button" onClick={() => {
              const id = document.querySelector<HTMLInputElement>('#mail .mail-form input.bad')?.id;
              if (id) focusField(id);
            }}>{fr ? 'Vérifier les heures UTC (HHMM)' : 'Check UTC times (HHMM)'}</button>}
          </div>}
          <div className="mail-acts">
            <CopyBtn primary text={() => text} html={tab === 'hub' ? () => hubHtml(text) : undefined} label={t('mail.copyEmail')} />
            {tab === 'emer' && <a className="btn" href={mailtoLink(emer.to, emer.cc, draft.subject, text)} data-emer-mailto><Icon.ext />{t('mail.openApp')}</a>}
            {!clearing && <button type="button" className="btn btn-quiet mail-clear" onClick={() => setClearing(true)}>{t('mail.clear')}</button>}
          </div>
          {clearing && <div className="mail-confirm" role="group">
            <strong>{fr ? 'Effacer ce formulaire et son brouillon ?' : 'Clear this form and its draft?'}</strong>
            <button type="button" className="btn btn-sm" onClick={() => setClearing(false)}>{fr ? 'Annuler' : 'Cancel'}</button>
            <button type="button" className="btn btn-sm mail-confirm-clear" onClick={clear}>{fr ? 'Confirmer' : 'Confirm clear'}</button>
          </div>}
          <p className="small muted mail-local">{t('mail.local')} {fr ? 'Vigie n’envoie rien.' : 'Vigie does not send email.'}</p>
        </aside>
      </div>
    </Panel>
  );
}
