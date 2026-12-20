import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { BRIEFING_TIMEZONES, briefingWallTime, nextBriefingRun, type BriefingRun, type BriefingSchedule, type BriefingScheduleInput, type BriefingScheduleState } from '../../shared/briefingSchedule';
import type { WeatherBriefing } from '../../shared/weatherBriefing';
import { isReviewedOperationalInputs, type ReviewedOperationalInputs } from '../../shared/briefingInputs';
import { addDays, dayKey, shortTime, startOfDay, tzAbbrev, zonedParts } from '../../shared/tz';
import { useLive, usePersist, type Lang } from '../store';
import { Icon, Panel } from '../ui';
import { OperationalBriefingInputs } from './OperationalBriefingInputs';
import './scheduledWeatherBriefings.css';

const endpoint = '/api/wx?what=briefings';
const timezones: readonly string[] = BRIEFING_TIMEZONES;
const weekOrder = [1, 2, 3, 4, 5, 6, 0];
const weekdays = { en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], fr: ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'] };
const weekdayNames = { en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], fr: ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'] };
type Draft = BriefingScheduleInput & { revision?: number };
type Notice = 'saved' | 'inputs' | 'deleted' | 'paused' | 'resumed' | 'generated' | 'error' | 'conflict' | 'limited' | null;
export const PLANNING_PRESETS = ['07:45', '10:45', '15:00', '17:45', '19:45'] as const;
export function preparationTimeForCall(time: string): string {
  const [hour, minute] = time.split(':').map(Number);
  const preparation = hour * 60 + minute - 20;
  return String(Math.floor(preparation / 60)).padStart(2, '0') + ':' + String(preparation % 60).padStart(2, '0');
}

export function defaultBriefingDraft(language: Lang, now = Date.now()): Draft {
  const timezone = 'America/Toronto';
  const p = zonedParts(now, timezone);
  const target = addDays(startOfDay(now, 'local', timezone), p.hour * 60 + p.minute >= 7 * 60 + 25 ? 1 : 0, 'local', timezone);
  return { name: language === 'fr' ? 'Briefing de planification CNO · Appel 07:45' : 'NOC planning briefing · Call 07:45', timezone, time: '07:25', repeat: 'once',
    date: dayKey(target, 'local', timezone), days: [zonedParts(target, timezone).weekday], language, planningDay: 'today', enabled: true };
}

export function applyPlanningPreset(draft: Draft, time: string): Draft {
  const suffix = ' · ' + (draft.language === 'fr' ? 'Appel ' : 'Call ') + time;
  const name = draft.name.replace(/ · (?:Call|Appel) \d{2}:\d{2}$/, '').trim().slice(0, 80 - suffix.length).trim() + suffix;
  return { ...draft, name, time: preparationTimeForCall(time), timezone: 'America/Toronto', planningDay: time === '19:45' ? 'tomorrow' : 'today' };
}

export function briefingDateTime(at: number | string, timezone: string, language: Lang): string {
  const ms = typeof at === 'number' ? at : Date.parse(at);
  if (!Number.isFinite(ms)) return '—';
  try {
    const calendar = dayKey(ms, 'local', timezone);
    const date = new Intl.DateTimeFormat(language === 'fr' ? 'fr-CA' : 'en-CA', {
      timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
    }).format(new Date(calendar + 'T12:00:00Z'));
    return date + ' · ' + shortTime(ms, 'local', timezone) + ' ' + tzAbbrev(ms, timezone, language === 'fr' ? 'fr-CA' : 'en-CA');
  } catch { return '—'; }
}

export function scheduleDescription(s: BriefingScheduleInput, language: Lang): string {
  const fr = language === 'fr';
  const recurrence = s.repeat === 'daily' ? (fr ? 'Chaque jour' : 'Every day')
    : s.repeat === 'weekly' ? weekOrder.filter(d => s.days?.includes(d)).map(d => weekdays[language][d]).join(' · ')
    : s.date ?? '';
  const city = s.timezone === 'America/Toronto' ? 'Ottawa' : s.timezone.split('/').at(-1)?.replace(/_/g, ' ') ?? s.timezone;
  return [recurrence, s.time, city].filter(Boolean).join(' · ');
}

export function draftError(draft: Draft, language: Lang, now = Date.now()): string | null {
  const fr = language === 'fr';
  if (!draft.name.trim()) return fr ? 'Donnez un nom au briefing.' : 'Give the briefing a name.';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time)) return fr ? 'Saisissez une heure valide.' : 'Enter a valid time.';
  if (draft.repeat === 'once' && briefingWallTime(draft.date ?? '', draft.time, draft.timezone) === null) return fr ? 'Choisissez une date et une heure valides dans ce fuseau.' : 'Choose a valid date and time in this time zone.';
  if (draft.repeat === 'weekly' && !draft.days?.length) return fr ? 'Choisissez au moins un jour.' : 'Choose at least one day.';
  if (draft.enabled && nextBriefingRun(draft, now) === null) return fr ? 'Choisissez une heure de préparation à venir.' : 'Choose a preparation time in the future.';
  return null;
}

function isBriefing(value: unknown): value is WeatherBriefing {
  if (!value || typeof value !== 'object') return false;
  const b = value as WeatherBriefing;
  return b.version === 1 && typeof b.title === 'string' && typeof b.text === 'string' && b.text.length <= 100_000 &&
    ['en', 'fr'].includes(b.language) && typeof b.forecastDate === 'string' && /^\d{4}-\d\d-\d\d$/.test(b.forecastDate) &&
    typeof b.generatedAt === 'string' && Number.isFinite(Date.parse(b.generatedAt)) &&
    Array.isArray(b.warnings) && b.warnings.every(w => typeof w === 'string') && Array.isArray(b.sources) &&
    b.sources.every(s => s && typeof s.icao === 'string' && ['METAR', 'TAF'].includes(s.kind) &&
      typeof s.provider === 'string' && typeof s.raw === 'string' && typeof s.url === 'string' && typeof s.stale === 'boolean') &&
    (b.operationalSources === undefined || Array.isArray(b.operationalSources) && b.operationalSources.every(s => s &&
      typeof s.icao === 'string' && ['ATIS', 'NOTAM', 'AADC', 'STAFFING', 'CPT'].includes(s.kind) && typeof s.provider === 'string' &&
      typeof s.raw === 'string' && (s.time === null || typeof s.time === 'string') && (s.url === undefined || typeof s.url === 'string') && typeof s.stale === 'boolean'));
}

export function isBriefingScheduleState(value: unknown): value is BriefingScheduleState {
  if (!value || typeof value !== 'object') return false;
  const state = value as BriefingScheduleState;
  return typeof state.available === 'boolean' && Number.isInteger(state.inputsRevision) && state.inputsRevision >= 0 &&
    isReviewedOperationalInputs(state.reviewedInputs, Number.MAX_SAFE_INTEGER) &&
    Number.isFinite(state.timingWindowMinutes) && state.timingWindowMinutes >= 0 && state.timingWindowMinutes <= 60 && Array.isArray(state.schedules) && state.schedules.length <= 50 &&
    Array.isArray(state.runs) && state.runs.length <= 500 &&
    state.schedules.every(s => s && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.time === 'string' &&
      timezones.includes(s.timezone) && ['once', 'daily', 'weekly'].includes(s.repeat) && ['en', 'fr'].includes(s.language) &&
      (s.planningDay === undefined || ['today', 'tomorrow'].includes(s.planningDay)) &&
      typeof s.enabled === 'boolean' && Number.isInteger(s.revision) && (s.nextRunAt === null || Number.isFinite(s.nextRunAt)) &&
      (s.days === undefined || Array.isArray(s.days) && s.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6))) &&
    state.runs.every(r => r && typeof r.id === 'string' && typeof r.name === 'string' && Number.isFinite(r.startedAt) &&
      Number.isFinite(r.scheduledFor) && ['running', 'completed', 'failed', 'missed'].includes(r.status) &&
      (!r.briefing || isBriefing(r.briefing)) && (r.status !== 'completed' || isBriefing(r.briefing)));
}

export function schedulePresentation(schedule: BriefingSchedule, runs: BriefingRun[], now = Date.now()) {
  const planned = schedule.repeat === 'once' ? briefingWallTime(schedule.date ?? '', schedule.time, schedule.timezone) : null;
  const pastOnce = planned !== null && planned <= now;
  const occurrence = pastOnce ? runs.find(run => run.scheduleId === schedule.id && Math.abs(run.scheduledFor - planned!) < 1000) : undefined;
  const finished = pastOnce && occurrence?.status === 'completed';
  const attention = !!schedule.error || pastOnce && ['failed', 'missed'].includes(occurrence?.status ?? '') || schedule.enabled && schedule.nextRunAt === null;
  return { status: finished ? 'finished' : attention ? 'attention' : schedule.enabled ? 'active' : 'paused',
    pastOnce, canToggle: !finished && (!pastOnce || schedule.enabled && schedule.nextRunAt !== null) };
}

export function briefingServiceMessage(code: string | null | undefined, language: Lang): string | null {
  const pair: Record<string, [string, string]> = {
    scheduler_not_enabled: ['Scheduled briefings need to be enabled for Vigie. Ask the site administrator to activate scheduling.', 'Les briefings programmés doivent être activés pour Vigie. Demandez à l’administrateur du site d’activer la programmation.'],
    scheduler_access: ['The scheduling connection needs attention. Ask the site administrator to reconnect it.', 'La connexion du service de programmation doit être vérifiée. Demandez à l’administrateur du site de la rétablir.'],
    storage_unavailable: ['Shared briefing storage is unavailable. Ask the site administrator to check the storage connection, then refresh.', 'Le stockage partagé des briefings est indisponible. Demandez à l’administrateur du site de vérifier sa connexion, puis actualisez.'],
    encryption_unavailable: ['Protected briefing storage needs to be configured. Ask the site administrator to finish the storage setup.', 'Le stockage protégé des briefings doit être configuré. Demandez à l’administrateur du site de terminer sa configuration.'],
    schedule_limit: ['The schedule limit has been reached. Remove an unused schedule before adding another.', 'Le nombre maximal d’horaires est atteint. Supprimez un horaire inutilisé avant d’en ajouter un.'],
    date_passed: ['Choose a future preparation time that exists in the selected time zone.', 'Choisissez une heure de préparation à venir qui existe dans le fuseau sélectionné.'],
    not_found: ['This schedule no longer exists. Refresh the list.', 'Cet horaire n’existe plus. Actualisez la liste.'],
    invalid_revision: ['Refresh the list and reopen this schedule before editing it.', 'Actualisez la liste et rouvrez cet horaire avant de le modifier.'],
    cleanup_pending: ['A previous schedule change is still finishing. Refresh and try again shortly.', 'Une modification précédente est en cours. Actualisez et réessayez dans un instant.'],
    setup_pending: ['Schedule setup is still in progress. Refresh to check its status.', 'La programmation est en cours. Actualisez pour vérifier son état.'],
    run_in_progress: ['This briefing is already being prepared. Refresh to check its result.', 'Ce briefing est déjà en préparation. Actualisez pour vérifier le résultat.'],
    generation_failed: ['The briefing could not be prepared. Refresh the history before trying Generate now again.', 'Le briefing n’a pas pu être préparé. Actualisez l’historique avant de relancer la préparation.'],
    scheduler_unavailable: ['The scheduling service is temporarily unavailable. Refresh and try again.', 'Le service de programmation est temporairement indisponible. Actualisez et réessayez.'],
  };
  const message = code ? pair[code] : null;
  return message?.[language === 'fr' ? 1 : 0] ?? null;
}

class RequestFailure extends Error { constructor(public status: number, public code?: string) { super('Briefing request failed'); } }
async function requestState(signal: AbortSignal, body?: unknown): Promise<BriefingScheduleState> {
  const ac = new AbortController();
  const cancel = () => ac.abort();
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) ac.abort();
  const timer = setTimeout(cancel, body ? 120_000 : 30_000);
  try {
    const response = await fetch(endpoint, {
      credentials: 'same-origin', cache: 'no-store', signal: ac.signal,
      headers: body ? { accept: 'application/json', 'Content-Type': 'application/json', 'X-Vigie-Briefing': '1' } : { accept: 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
    if (response.status === 401) useLive.getState().setUi({ authRequired: true });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new RequestFailure(response.status, typeof data?.code === 'string' ? data.code : undefined);
    }
    const state: unknown = await response.json();
    if (!isBriefingScheduleState(state)) throw new RequestFailure(502);
    return state;
  } finally { clearTimeout(timer); signal.removeEventListener('abort', cancel); }
}

export function BriefingScheduleForm({ draft, setDraft, language, pending, unavailable, conflict, onSubmit, onCancel, timingWindowMinutes = 15 }: {
  draft: Draft; setDraft: (draft: Draft) => void; language: Lang; pending: boolean; unavailable: boolean; conflict: boolean;
  onSubmit: () => void; onCancel: () => void; timingWindowMinutes?: number;
}) {
  const id = useId();
  const fr = language === 'fr';
  const l = (en: string, french: string) => fr ? french : en;
  const [submitted, setSubmitted] = useState(false);
  const problem = draftError(draft, language);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft({ ...draft, [key]: value });
  const zones = timezones.includes(draft.timezone) ? timezones : [...timezones, draft.timezone];
  const submit = (e: FormEvent) => { e.preventDefault(); setSubmitted(true); if (!problem && !pending && !unavailable && !conflict) onSubmit(); };
  return <form className="wb-form" onSubmit={submit} aria-label={l('Planning briefing schedule', 'Horaire du briefing de planification')}>
    <div className="wb-form-heading"><h3>{draft.id ? l('Edit schedule', 'Modifier l’horaire') : l('New schedule', 'Nouvel horaire')}</h3>
      <button type="button" className="btn btn-sm btn-quiet" onClick={onCancel} disabled={pending}>{l('Cancel', 'Annuler')}</button></div>
    <fieldset disabled={pending || unavailable}>
      <div className="wb-presets wb-wide" role="group" aria-label={l('Ottawa time presets', 'Heures prédéfinies d’Ottawa')}>
        <span>{l('Ottawa call times', 'Heures des appels à Ottawa')}</span>
        <div>{PLANNING_PRESETS.map(time => <button className="btn btn-sm" type="button" key={time}
          aria-pressed={draft.time === preparationTimeForCall(time) && draft.timezone === 'America/Toronto'} onClick={() => setDraft(applyPlanningPreset(draft, time))}>{time}{time === '19:45' && <small>{l('Next day', 'Lendemain')}</small>}</button>)}</div>
      </div>
      <label className="wb-field wb-wide" htmlFor={id + '-name'}><span>{l('Name', 'Nom')}</span>
        <input id={id + '-name'} value={draft.name} onChange={e => set('name', e.target.value)} maxLength={80} required autoComplete="off" /></label>
      <label className="wb-field" htmlFor={id + '-repeat'}><span>{l('Repeat', 'Répéter')}</span>
        <select id={id + '-repeat'} aria-label={l('Repeat', 'Répéter')} value={draft.repeat} onChange={e => set('repeat', e.target.value as Draft['repeat'])}>
          <option value="once">{l('Once', 'Une seule fois')}</option><option value="daily">{l('Every day', 'Chaque jour')}</option><option value="weekly">{l('Selected days', 'Certains jours')}</option>
        </select></label>
      {draft.repeat === 'once' && <label className="wb-field" htmlFor={id + '-date'}><span>{l('Date', 'Date')}</span>
        <input id={id + '-date'} type="date" value={draft.date ?? ''} min={dayKey(Date.now(), 'local', draft.timezone)} required onChange={e => set('date', e.target.value)} /></label>}
      {draft.repeat === 'weekly' && <div className="wb-week wb-wide" role="group" aria-label={l('Days of the week', 'Jours de la semaine')}>
        {weekOrder.map(day => <label key={day} className={draft.days?.includes(day) ? 'on' : ''}>
          <input type="checkbox" checked={draft.days?.includes(day) ?? false} aria-label={weekdayNames[language][day]}
            onChange={e => set('days', e.target.checked ? [...(draft.days ?? []), day].sort() : (draft.days ?? []).filter(d => d !== day))} />
          <span>{weekdays[language][day]}</span></label>)}
      </div>}
      <label className="wb-field" htmlFor={id + '-time'}><span>{l('Scheduled preparation time', 'Heure de préparation')}</span>
        <input id={id + '-time'} type="time" step="60" value={draft.time} required onChange={e => set('time', e.target.value)} /></label>
      <label className="wb-field" htmlFor={id + '-zone'}><span>{l('Time zone', 'Fuseau horaire')}</span>
        <select id={id + '-zone'} aria-label={l('Time zone', 'Fuseau horaire')} value={draft.timezone} onChange={e => set('timezone', e.target.value)}>
          {zones.map(zone => <option key={zone} value={zone}>{zone === 'America/Toronto' ? l('Eastern — Ottawa', 'Est — Ottawa')
            : zone === 'America/Edmonton' ? l('Calgary / Edmonton', 'Calgary / Edmonton') : zone === 'America/Vancouver' ? 'Vancouver' : zone === 'UTC' ? 'UTC / Zulu' : zone}</option>)}
        </select></label>
      <label className="wb-field" htmlFor={id + '-planning-day'}><span>{l('Planning day', 'Journée visée')}</span>
        <select id={id + '-planning-day'} aria-label={l('Planning day', 'Journée visée')} value={draft.planningDay ?? 'today'} onChange={e => set('planningDay', e.target.value as 'today' | 'tomorrow')}>
          <option value="today">{l('Day of preparation', 'Jour de préparation')}</option><option value="tomorrow">{l('Following day', 'Lendemain')}</option>
        </select></label>
      <label className="wb-field" htmlFor={id + '-language'}><span>{l('Briefing language', 'Langue du briefing')}</span>
        <select id={id + '-language'} aria-label={l('Briefing language', 'Langue du briefing')} value={draft.language} onChange={e => set('language', e.target.value as Lang)}><option value="en">English</option><option value="fr">Français</option></select></label>
      <label className="wb-enabled"><input type="checkbox" checked={draft.enabled} onChange={e => set('enabled', e.target.checked)} />{l('Schedule active', 'Horaire actif')}</label>
    </fieldset>
    <p className="wb-hint">{l('Call presets choose a preparation time 20 minutes before the call. Preparation may start up to ', 'Les heures prédéfinies prévoient la préparation 20 minutes avant l’appel. Elle peut commencer jusqu’à ')}
      {timingWindowMinutes}{l(' minutes later. The briefing is marked ready when generated.', ' minutes plus tard. Le briefing est indiqué prêt une fois préparé.')}</p>
    {submitted && problem && <p className="wb-warning" role="alert">{problem}</p>}
    {conflict && <p className="wb-warning" role="alert">{l('This schedule changed on another device. Cancel editing and open the latest version.', 'Cet horaire a été modifié sur un autre appareil. Annulez la modification et ouvrez la version actuelle.')}</p>}
    <button className="btn wb-primary" type="submit" disabled={pending || unavailable || conflict}>{pending ? l('Saving…', 'Enregistrement…') : draft.id ? l('Save changes', 'Enregistrer les modifications') : l('Save schedule', 'Enregistrer l’horaire')}</button>
  </form>;
}

async function copyBriefing(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    try {
      const field = document.createElement('textarea');
      field.value = text; field.style.cssText = 'position:fixed;top:0;opacity:0';
      document.body.appendChild(field); field.focus(); field.select(); field.setSelectionRange(0, text.length);
      const copied = document.execCommand('copy'); field.remove(); return copied;
    } catch { return false; }
  }
}

function safeLink(url: string): string | undefined {
  try { const u = new URL(url); return u.protocol === 'https:' ? u.href : undefined; } catch { return undefined; }
}

export function WeatherBriefingReader({ briefing, language }: { briefing: WeatherBriefing; language: Lang }) {
  const fr = language === 'fr';
  const l = (en: string, french: string) => fr ? french : en;
  const [copy, setCopy] = useState<'idle' | 'ok' | 'failed'>('idle');
  useEffect(() => { setCopy('idle'); }, [briefing.generatedAt, briefing.text]);
  return <article className="wb-reader" lang={briefing.language}>
    <header><div><h3>{briefing.title}</h3><p>{l('Planning date ', 'Journée visée ')}{briefing.forecastDate}<br />
      {l('Prepared ', 'Préparé le ')}{briefingDateTime(briefing.generatedAt, 'UTC', language)}</p></div>
      <button className="btn btn-sm" type="button" onClick={async () => setCopy(await copyBriefing(briefing.text) ? 'ok' : 'failed')}><Icon.copy />{copy === 'ok' ? l('Copied', 'Copié') : l('Copy briefing', 'Copier le briefing')}</button></header>
    {copy === 'failed' && <p className="wb-warning" role="status">{l('Copy was unavailable. Select and copy the briefing text below.', 'Copie indisponible. Sélectionnez et copiez le texte ci-dessous.')}</p>}
    <div className="wb-text" tabIndex={0}>{briefing.text}</div>
    <details className="wb-background wb-source-details" key={briefing.generatedAt}>
      <summary>{l('Background analysis and sources', 'Analyse détaillée et sources')}</summary>
      {briefing.backgroundText && <details className="wb-source-details"><summary>{l('Detailed analysis', 'Analyse complète')}</summary>
        <div className="wb-text" tabIndex={0}>{briefing.backgroundText}</div></details>}
      {!!briefing.warnings.length && <details className="wb-source-details"><summary>{l('Data gaps and uncertainty', 'Données manquantes et incertitudes')} <span className="tag tag-warn">{briefing.warnings.length}</span></summary>
        <ul>{briefing.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
      <details className="wb-source-details"><summary>{l('Official reports and source times', 'Messages officiels et heures des sources')} <span className="muted">{briefing.sources.length}</span></summary>
        <div className="wb-sources">{briefing.sources.map((source, index) => <section key={source.icao + source.kind + index}>
          <div className="wb-source-title"><strong>{source.icao} · {source.kind}</strong>{source.stale && <span className="tag tag-warn">{l('Stale', 'Périmé')}</span>}
            {safeLink(source.url) && <a href={safeLink(source.url)} target="_blank" rel="noopener noreferrer">{source.provider} <Icon.ext /></a>}</div>
          <p>{source.time ? (source.kind === 'TAF' ? l('Issued ', 'Émis le ') : l('Observed ', 'Observé le ')) + briefingDateTime(source.time, 'UTC', language) : l('Source time unavailable', 'Heure de la source indisponible')}
            {source.fetchedAt && <><br />{l('Retrieved ', 'Récupéré le ')}{briefingDateTime(source.fetchedAt, 'UTC', language)}</>}</p>
          {source.validFrom && source.validTo && <p>{l('Valid ', 'Valide du ')}{briefingDateTime(source.validFrom, 'UTC', language)} → {briefingDateTime(source.validTo, 'UTC', language)}</p>}
          <pre>{source.raw || l('Report unavailable', 'Message indisponible')}</pre>
        </section>)}</div>
      </details>
      {!!briefing.operationalSources?.length && <details className="wb-source-details"><summary>{l('Operational sources and review times', 'Sources opérationnelles et heures de vérification')} <span className="muted">{briefing.operationalSources.length}</span></summary>
        <div className="wb-sources">{briefing.operationalSources.map((source, index) => <section key={source.icao + source.kind + index}>
          <div className="wb-source-title"><strong>{source.icao} · {source.kind}</strong>{source.stale && <span className="tag tag-warn">{l('Stale', 'Périmé')}</span>}
            {source.url && safeLink(source.url) ? <a href={safeLink(source.url)} target="_blank" rel="noopener noreferrer">{source.provider} <Icon.ext /></a> : <span className="muted">{source.provider}</span>}</div>
          <p>{source.time ? (source.kind === 'STAFFING' || source.kind === 'CPT' ? l('Reviewed ', 'Vérifié le ') : l('Source time ', 'Heure de la source ')) + briefingDateTime(source.time, 'UTC', language) : l('Source time unavailable', 'Heure de la source indisponible')}</p>
          <pre>{source.raw || l('Source details unavailable', 'Détails de la source indisponibles')}</pre>
        </section>)}</div>
      </details>}
    </details>
  </article>;
}

export function PlanningBriefings() {
  const language = usePersist(s => s.prefs.lang);
  const demo = usePersist(s => s.prefs.demo);
  const locked = useLive(s => s.ui.authRequired);
  const fr = language === 'fr';
  const l = (en: string, french: string) => fr ? french : en;
  const [state, setState] = useState<BriefingScheduleState | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selectedRun, setSelectedRun] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [serviceCode, setServiceCode] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [manualDay, setManualDay] = useState<'today' | 'tomorrow'>('today');
  const formRef = useRef<HTMLDivElement>(null);
  const sequence = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const busy = useRef(false);
  const unavailable = !state?.available || demo || locked;

  const load = async (initial = false) => {
    if (demo || locked || busy.current) return;
    const key = ++sequence.current;
    controller.current?.abort();
    const ac = new AbortController(); controller.current = ac;
    if (initial) setLoading(true);
    try {
      const next = await requestState(ac.signal);
      if (key === sequence.current) { setState(next); setLoadFailed(false); }
    } catch (error) {
      if (!ac.signal.aborted && key === sequence.current) { setLoadFailed(true); setServiceCode(error instanceof RequestFailure ? error.code ?? null : null); }
    } finally { if (key === sequence.current) setLoading(false); }
  };

  useEffect(() => {
    setState(null); setDraft(null); setNotice(null); setSelectedRun(null); setLoadFailed(false);
    setPending(null); busy.current = false; setConflict(false); setConfirmDelete(null);
    if (demo || locked) { setLoading(false); return; }
    void load(true);
    const refresh = () => { if (!document.hidden) void load(); };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => { ++sequence.current; controller.current?.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [demo, locked]);

  useEffect(() => {
    if (draft) formRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [draft?.id, Boolean(draft)]);

  const mutate = async (key: string, body: unknown, success: Notice): Promise<boolean> => {
    if (busy.current || unavailable) return false;
    busy.current = true; setPending(key); setNotice(null); setServiceCode(null);
    const request = ++sequence.current;
    controller.current?.abort();
    const ac = new AbortController(); controller.current = ac;
    try {
      const next = await requestState(ac.signal, body);
      if (request !== sequence.current) return false;
      setState(next); setLoadFailed(false); setNotice(success); setConfirmDelete(null);
      if (key === 'save') { setDraft(null); setConflict(false); }
      if (key.startsWith('run')) setSelectedRun([...next.runs].sort((a, b) => b.startedAt - a.startedAt)[0]?.id ?? null);
      return true;
    } catch (error) {
      if (!ac.signal.aborted && request === sequence.current) {
        const code = error instanceof RequestFailure ? error.status : 0;
        const reason = error instanceof RequestFailure ? error.code : undefined;
        const staleEdit = reason === 'revision_conflict' || code === 409 && !reason;
        setServiceCode(reason ?? null);
        setNotice(staleEdit ? 'conflict' : code === 429 ? 'limited' : 'error');
        if (staleEdit) setConflict(key === 'save');
      }
      return false;
    } finally {
      if (request === sequence.current) { busy.current = false; setPending(null); setLoading(false); }
    }
  };

  const edit = (schedule?: BriefingSchedule) => {
    setConflict(false); setNotice(null); setConfirmDelete(null);
    setDraft(schedule ? { id: schedule.id, name: schedule.name, timezone: schedule.timezone, time: schedule.time, repeat: schedule.repeat,
      date: schedule.date, days: schedule.days, language: schedule.language, planningDay: schedule.planningDay ?? 'today', enabled: schedule.enabled, revision: schedule.revision } : defaultBriefingDraft(language));
  };
  const runs = [...(state?.runs ?? [])].sort((a, b) => b.startedAt - a.startedAt);
  const activeRun = runs.find(run => run.id === selectedRun) ?? runs[0];
  const showStatus = (run: BriefingRun) => run.status === 'completed' ? l('Ready', 'Prêt') : run.status === 'running' ? l('Preparing', 'Préparation')
    : run.status === 'missed' ? l('Missed', 'Non exécuté') : l('Failed', 'Échec');
  const timingWindow = Math.min(60, Math.max(0, state?.timingWindowMinutes ?? 15));
  const noticeText = notice === 'saved' ? l('Schedule saved.', 'Horaire enregistré.') : notice === 'inputs' ? l('Reviewed inputs saved for future briefings.', 'Données vérifiées enregistrées pour les prochains briefings.') : notice === 'deleted' ? l('Schedule deleted.', 'Horaire supprimé.')
    : notice === 'paused' ? l('Schedule paused.', 'Horaire suspendu.') : notice === 'resumed' ? l('Schedule resumed.', 'Horaire réactivé.')
    : notice === 'generated' ? l('Briefing request completed. Check its status below.', 'Demande terminée. Vérifiez l’état du briefing ci-dessous.')
    : notice === 'conflict' ? l('These settings changed on another device. Refresh to see the latest version before saving again.', 'Ces paramètres ont été modifiés sur un autre appareil. Actualisez la version actuelle avant d’enregistrer de nouveau.')
    : notice === 'limited' ? l('Please wait before preparing another briefing.', 'Veuillez patienter avant de préparer un autre briefing.')
    : notice === 'error' ? briefingServiceMessage(serviceCode, language) ?? l('The change could not be confirmed. Refresh to check its status before trying again.', 'La modification n’a pas pu être confirmée. Actualisez pour vérifier son état avant de réessayer.') : null;

  return <div className="wb-workspace" data-planning-briefings>
    <Panel id="planning-briefing-schedules" className="wb-schedules" title={l('Planning briefings', 'Briefings de planification')}
      sub="CYUL · CYYZ · CYYC · CYVR"
      actions={<button type="button" className="btn btn-sm" disabled={loading || !!pending || demo || locked} onClick={() => void load(true)}><Icon.refresh />{l('Refresh', 'Actualiser')}</button>}>
      <p className="wb-intro">{l('See the weather forecast, planned hourly arrival limits and expected arrivals at each of the four hubs. The briefing takes runway restrictions, staffing and Toronto’s capacity plan into account.',
        'Météo prévue, AAR attendu et comparaison demande/capacité pour les quatre grands aéroports. Les restrictions de pistes, les effectifs et le CPT de YYZ alimentent l’analyse; les détails restent en arrière-plan.')}</p>
      {state?.available && !demo && !locked && <p className="wb-hint">{l('Scheduled briefings are posted here in NOM Shift, even when Vigie is closed. Staffing and CPT use the reviewed inputs saved below.', 'Les briefings programmés sont publiés ici dans NOM Shift, même lorsque Vigie est fermé. Les effectifs et le CPT utilisent les données vérifiées ci-dessous.')}</p>}
      {demo ? <div className="wb-banner" role="status"><p>{l('Scheduled briefings use live official weather. Leave demo mode to manage them.', 'Les briefings programmés utilisent la météo officielle en direct. Quittez le mode démo pour les gérer.')}</p>
        <button type="button" className="btn btn-sm" onClick={() => usePersist.getState().setPref('demo', false)}>{l('Use live data', 'Utiliser les données en direct')}</button></div>
        : locked ? <p className="wb-warning" role="status">{l('Unlock Vigie to manage your briefings.', 'Déverrouillez Vigie pour gérer vos briefings.')}</p>
        : loading && !state ? <p className="wb-empty" role="status">{l('Loading schedules…', 'Chargement des horaires…')}</p>
        : state && !state.available ? <p className="wb-warning" role="status">{state.reason === 'Scheduling is available on the protected live Vigie site.'
          ? <>{l('Open the protected live Vigie site to manage schedules.', 'Ouvrez le site Vigie protégé en ligne pour gérer les horaires.')} <a href="https://vigieaero.ca/" target="_blank" rel="noopener noreferrer">Vigie <Icon.ext /></a></>
          : briefingServiceMessage(state.code ?? state.reason, language) ?? l('Scheduled preparation is not available. Refresh to check the scheduling service again.', 'La préparation programmée n’est pas disponible. Actualisez pour vérifier de nouveau le service.')}</p> : null}
      {loadFailed && !demo && !locked && <p className="wb-warning" role="alert">{briefingServiceMessage(serviceCode, language) ?? l('Could not refresh schedules. Displayed results may be out of date. Try Refresh.', 'Impossible d’actualiser les horaires. Les résultats affichés peuvent être anciens. Réessayez avec Actualiser.')}</p>}
      {noticeText && <p className={['error', 'conflict', 'limited'].includes(notice ?? '') ? 'wb-warning' : 'wb-success'} role="status">{noticeText}</p>}
      <div className="wb-actions"><button type="button" className="btn wb-primary" onClick={() => edit()} disabled={unavailable || !!pending}><Icon.plus />{l('New schedule', 'Nouvel horaire')}</button>
        <div className="wb-manual"><select aria-label={l('Generate for', 'Préparer pour')} value={manualDay} disabled={unavailable || !!pending} onChange={e => setManualDay(e.target.value as 'today' | 'tomorrow')}>
          <option value="today">{l('Today', 'Aujourd’hui')}</option><option value="tomorrow">{l('Tomorrow', 'Demain')}</option></select>
          <button type="button" className="btn" onClick={() => void mutate('run-manual', { action: 'run', language, planningDay: manualDay }, 'generated')} disabled={unavailable || !!pending}>{pending === 'run-manual' ? l('Preparing…', 'Préparation…') : l('Generate now', 'Préparer maintenant')}</button></div></div>
      {draft && <div ref={formRef}><BriefingScheduleForm key={draft.id ?? 'new'} draft={draft} setDraft={setDraft} language={language} pending={!!pending}
        unavailable={unavailable} conflict={conflict} timingWindowMinutes={timingWindow} onCancel={() => { setDraft(null); setConflict(false); }}
        onSubmit={() => { const { revision, ...schedule } = draft; void mutate('save', { action: 'save', schedule, ...(draft.id ? { expectedRevision: revision } : {}) }, 'saved'); }} /></div>}
      {!!state?.schedules.length && <div className="wb-schedule-list">{state.schedules.map(schedule => { const presentation = schedulePresentation(schedule, runs); return <section className="wb-schedule" key={schedule.id}>
        <div className="wb-schedule-top"><h3>{schedule.name}</h3><span className={'wb-state ' + (presentation.status === 'attention' ? 'is-error' : presentation.status === 'active' ? 'is-active' : 'is-paused')}>{presentation.status === 'attention' ? l('Needs attention', 'À vérifier') : presentation.status === 'finished' ? l('Finished', 'Terminé') : presentation.status === 'active' ? l('Active', 'Actif') : l('Paused', 'Suspendu')}</span></div>
        <p className="wb-schedule-description">{l('Preparation: ', 'Préparation : ')}{scheduleDescription(schedule, language)} <span>· {schedule.language === 'fr' ? 'Français' : 'English'}</span><br />
          {schedule.planningDay === 'tomorrow' ? l('Plans for the following day', 'Planification du lendemain') : l('Plans for the day of preparation', 'Planification du jour de préparation')}</p>
        {schedule.error && <p className="wb-warning">{l('The preparation could not be scheduled. Edit and save this schedule to retry.', 'La préparation n’a pas pu être programmée. Modifiez et enregistrez cet horaire pour réessayer.')}</p>}
        {schedule.nextRunAt && schedule.enabled && !schedule.error ? <p className="wb-next"><span>{schedule.nextRunAt <= Date.now() ? l('Scheduled preparation', 'Préparation prévue') : l('Next preparation', 'Prochaine préparation')}</span><strong>{briefingDateTime(schedule.nextRunAt, schedule.timezone, language)}</strong></p>
          : <p className="wb-hint">{presentation.status === 'finished' ? l('Completed. The briefing remains in the history below.', 'Terminé. Le briefing reste dans l’historique ci-dessous.') : presentation.pastOnce ? l('Edit this schedule and choose a future date to prepare it again.', 'Modifiez cet horaire et choisissez une date à venir pour le préparer de nouveau.') : !schedule.enabled ? l('No new briefing will be prepared while paused.', 'Aucun nouveau briefing ne sera préparé pendant la pause.') : l('No upcoming preparation.', 'Aucune préparation à venir.')}</p>}
        <div className="wb-actions"><button className="btn btn-sm" type="button" disabled={unavailable || !!pending} onClick={() => edit(schedule)}>{l('Edit', 'Modifier')}</button>
          {presentation.canToggle && <button className="btn btn-sm" type="button" disabled={unavailable || !!pending}
            onClick={() => void mutate('pause-' + schedule.id, { action: 'pause', id: schedule.id, enabled: !schedule.enabled, expectedRevision: schedule.revision }, schedule.enabled ? 'paused' : 'resumed')}>{schedule.enabled ? l('Pause', 'Suspendre') : l('Resume', 'Réactiver')}</button>}
          <button className="btn btn-sm" type="button" disabled={unavailable || !!pending} onClick={() => void mutate('run-' + schedule.id, { action: 'run', id: schedule.id, expectedRevision: schedule.revision }, 'generated')}>{pending === 'run-' + schedule.id ? l('Preparing…', 'Préparation…') : l('Run now', 'Préparer maintenant')}</button>
          <button className="btn btn-sm btn-quiet" type="button" disabled={unavailable || !!pending} onClick={() => setConfirmDelete(confirmDelete === schedule.id ? null : schedule.id)} aria-expanded={confirmDelete === schedule.id}>{l('Delete', 'Supprimer')}</button></div>
        {confirmDelete === schedule.id && <div className="wb-delete-confirm"><p>{l('Delete this schedule? Completed briefings stay in the history.', 'Supprimer cet horaire? Les briefings déjà préparés restent dans l’historique.')}</p>
          <button className="btn btn-sm" type="button" disabled={!!pending} onClick={() => void mutate('delete-' + schedule.id, { action: 'delete', id: schedule.id, expectedRevision: schedule.revision }, 'deleted')}>{l('Delete schedule', 'Supprimer l’horaire')}</button>
          <button className="btn btn-sm btn-quiet" type="button" onClick={() => setConfirmDelete(null)} disabled={!!pending}>{l('Keep', 'Conserver')}</button></div>}
      </section>; })}</div>}
      {state?.available && !state.schedules.length && !draft && <p className="wb-empty">{l('No schedules yet. Choose a date and time, or repeat on your selected days.', 'Aucun horaire pour le moment. Choisissez une date et une heure, ou les jours de répétition.')}</p>}
    </Panel>
    {state && <OperationalBriefingInputs inputs={state.reviewedInputs} revision={state.inputsRevision} language={language} disabled={unavailable || !!pending}
      onSave={(inputs: ReviewedOperationalInputs, revision: number) => mutate('inputs', { action: 'saveInputs', inputs, expectedRevision: revision, confirmed: true }, 'inputs')} />}
    <Panel id="planning-briefing-history" className="wb-history" title={l('Posted briefings', 'Briefings publiés')}>
      {!runs.length ? <p className="wb-empty">{l('Your completed briefings will appear here, with their source times and any missing data.', 'Vos briefings apparaîtront ici avec les heures des sources et les données manquantes.')}</p>
        : <div className="wb-history-layout"><nav className="wb-run-list" aria-label={l('Briefing history', 'Historique des briefings')}>{runs.map(run => <button type="button" key={run.id} onClick={() => setSelectedRun(run.id)} aria-pressed={activeRun?.id === run.id}>
          <span className="wb-run-name">{run.name}</span><span>{briefingDateTime(run.startedAt, 'America/Toronto', language)}</span>
          <span className={'wb-run-status is-' + run.status}>{showStatus(run)}</span></button>)}</nav>
          <div className="wb-run-detail">{activeRun?.briefing ? <WeatherBriefingReader briefing={activeRun.briefing} language={language} />
            : activeRun && <div className={activeRun.status === 'running' ? 'wb-empty' : 'wb-warning'} role="status"><strong>{showStatus(activeRun)}</strong>
              <p>{activeRun.status === 'running' ? l('The briefing is being prepared. This page checks for its result automatically.', 'Le briefing est en préparation. Cette page vérifie automatiquement le résultat.')
                : activeRun.status === 'missed' ? l('This briefing was not prepared in its scheduled window. Generate a fresh briefing when you need it.', 'Ce briefing n’a pas été préparé pendant la période prévue. Préparez un nouveau briefing au besoin.')
                  : l('The briefing could not be completed. Generate now to try again with fresh reports.', 'Le briefing n’a pas pu être terminé. Choisissez Préparer maintenant pour réessayer avec les messages actuels.')}</p></div>}</div>
        </div>}
    </Panel>
  </div>;
}
