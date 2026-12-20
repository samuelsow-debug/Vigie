import { useEffect, useRef, useState } from 'react';
import {
  STAFFING_HUBS, MAX_REVIEWED_CPT_PLANS, MAX_STAFFING_PERIODS, parseReviewedOperationalInputs,
  type ReviewedCptPlan, type ReviewedOperationalInputs, type StaffingPeriod, type StaffingScanRow, type StaffingStatus,
} from '../../shared/briefingInputs';
import { dayKey, tzOffsetMin, zonedParts } from '../../shared/tz';
import { blankRow, checkSheet, fields, type Row, type Sheet } from '../cpt';
import { useShift } from '../shift/Provider';
import { type Lang } from '../store';
import { Icon, Panel } from '../ui';
import { CptScreenshot, type ScreenshotControl } from './CptScreenshot';
import { StaffingScreenshot } from './StaffingScreenshot';
import './cpt.css';

const airportZones = { CYUL: 'America/Toronto', CYYZ: 'America/Toronto', CYYC: 'America/Edmonton', CYVR: 'America/Vancouver' };
type StaffDraft = {
  id: string; icao: StaffingScanRow['icao']; unit: StaffingScanRow['unit']; from: string; to: string;
  basis: '' | 'UTC' | 'local'; available: string; required: string; status: StaffingStatus; aarLimit: string;
  notes: string; source: string; printed?: string;
};
type CptDraft = Omit<ReviewedCptPlan, 'reviewedAt'>;
const newId = () => crypto.randomUUID();
const dateUTC = () => new Date().toISOString().slice(0, 10);
const localInput = (iso: string) => new Date(iso).toISOString().slice(0, 16);
const fromStaff = (r: StaffingPeriod): StaffDraft => ({ ...r, from: localInput(r.from), to: localInput(r.to), basis: 'UTC',
  available: r.available === null ? '' : String(r.available), required: r.required === null ? '' : String(r.required), aarLimit: r.aarLimit === null ? '' : String(r.aarLimit) });
const cloneCpt = (r: ReviewedCptPlan): CptDraft => ({ id: r.id, icao: 'CYYZ', dateUTC: r.dateUTC, source: r.source, rows: r.rows.map(row => ({ ...row })) });

/** Require a unique wall-clock instant. Ambiguous or skipped local times must be entered in UTC. */
export function staffingWallTime(value: string, zone: string): string | null {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return null;
  const wall = Date.parse(value + ':00Z');
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 16) !== value) return null;
  const date = value.slice(0, 10), hour = +value.slice(11, 13), minute = +value.slice(14, 16);
  try {
    const offsets = new Set([-36, -12, 0, 12, 36].map(h => tzOffsetMin(wall + h * 3_600_000, zone)));
    const matches = [...offsets].map(offset => wall - offset * 60_000).filter(at => {
      const p = zonedParts(at, zone);
      return dayKey(at, 'local', zone) === date && p.hour === hour && p.minute === minute;
    });
    return matches.length === 1 ? new Date(matches[0]).toISOString() : null;
  } catch { return null; }
}

function scanClock(value: string) {
  const clock = value.trim().replace(/Z$/i, '');
  if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(clock)) return clock;
  if (/^(?:[01]\d|2[0-3])[0-5]\d$/.test(clock)) return clock.slice(0, 2) + ':' + clock.slice(2);
  return '';
}

export function staffingScanDraft(row: StaffingScanRow, id: string): StaffDraft {
  const date = /^\d{4}-\d\d-\d\d$/.test(row.date) ? row.date : '';
  const from = scanClock(row.from), to = scanClock(row.until);
  const basis = /^(UTC|Z|ZULU)$/i.test(row.timeBasis.trim()) ? 'UTC' : /^local$/i.test(row.timeBasis.trim()) ? 'local' : '';
  return { id, icao: STAFFING_HUBS.includes(row.icao as StaffingPeriod['icao']) ? row.icao : '',
    unit: ['tower', 'terminal'].includes(row.unit) ? row.unit : '', from: date && from ? date + 'T' + from : '', to: date && to ? date + 'T' + to : '',
    basis, available: row.available, required: row.required, status: ['adequate', 'limited', 'unavailable'].includes(row.status) ? row.status as StaffingStatus : 'unknown',
    aarLimit: row.aarLimit, notes: row.notes, source: '',
    printed: [row.date, row.from + '–' + row.until, row.timeBasis].filter(Boolean).join(' · ') };
}

function inputProblem(staff: StaffDraft[], cpt: CptDraft[], language: Lang): { inputs?: ReviewedOperationalInputs; error?: string } {
  const l = (en: string, fr: string) => language === 'fr' ? fr : en;
  try {
    const staffing = staff.map((row, i) => {
      const label = l('Staffing period ', 'Période d’effectifs ') + (i + 1) + ' · ';
      if (!row.icao || !row.unit) throw Error(label + l('Choose an airport and unit.', 'Choisissez un aéroport et une unité.'));
      if (!row.basis) throw Error(label + l('Confirm the time zone shown on the source.', 'Confirmez le fuseau horaire indiqué sur la source.'));
      const zone = row.basis === 'UTC' ? 'UTC' : airportZones[row.icao];
      const from = staffingWallTime(row.from, zone), to = staffingWallTime(row.to, zone);
      if (!from || !to) throw Error(label + l('Enter complete dates and times. Use UTC for an ambiguous local time.', 'Saisissez les dates et heures complètes. Utilisez UTC pour une heure locale ambiguë.'));
      if (to <= from || Date.parse(to) - Date.parse(from) > 7 * 86_400_000) throw Error(label + l('End after the start, within seven days.', 'La fin doit suivre le début, dans les sept jours.'));
      if (!row.source.trim()) throw Error(label + l('Identify the source or screenshot.', 'Indiquez la source ou la capture.'));
      const number = (value: string) => {
        if (!value.trim()) return null;
        if (!/^\d{1,3}$/.test(value) || +value > 500) throw Error(label + l('Use whole numbers from 0–500, or leave unknown values blank.', 'Utilisez des entiers de 0 à 500, ou laissez les valeurs inconnues vides.'));
        return Number(value);
      };
      return { id: row.id, icao: row.icao, unit: row.unit, from, to, available: number(row.available), required: number(row.required),
        status: row.status, aarLimit: number(row.aarLimit), notes: row.notes, source: row.source };
    });
    for (const plan of cpt) {
      if (!plan.source.trim()) throw Error(l('YYZ CPT · Identify the source or screenshot.', 'CPT YYZ · Indiquez la source ou la capture.'));
      const check = checkSheet({ date: plan.dateUTC, rows: plan.rows }, l);
      if (check.error) throw Error('YYZ CPT · ' + check.error);
    }
    // Shared validation checks overlapping periods and the complete transport shape.
    try { return { inputs: parseReviewedOperationalInputs({ version: 1, staffing, cpt }, Date.now()) }; }
    catch { return { error: l('Check for overlapping periods, invalid source labels or unsupported field values before saving.',
      'Vérifiez les chevauchements de périodes, les libellés de sources et les valeurs des champs avant d’enregistrer.') }; }
  } catch (error) { return { error: (error as Error).message }; }
}

export function OperationalBriefingInputs({ inputs, revision, language, disabled, onSave }: {
  inputs: ReviewedOperationalInputs; revision: number; language: Lang; disabled: boolean;
  onSave: (inputs: ReviewedOperationalInputs, revision: number) => Promise<boolean>;
}) {
  const l = (en: string, fr: string) => language === 'fr' ? fr : en;
  const { cptSheets } = useShift();
  const [editing, setEditing] = useState(false), [tab, setTab] = useState<'staffing' | 'cpt'>('staffing');
  const [staff, setStaff] = useState<StaffDraft[]>([]), [cpt, setCpt] = useState<CptDraft[]>([]);
  const [selectedCpt, setSelectedCpt] = useState<string | null>(null), [baseRevision, setBaseRevision] = useState(revision);
  const [dirty, setDirty] = useState(false), [confirmed, setConfirmed] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState('');
  const screenshot = useRef<ScreenshotControl>(null);
  const restore = () => {
    setStaff(inputs.staffing.map(fromStaff)); setCpt(inputs.cpt.map(cloneCpt)); setSelectedCpt(inputs.cpt[0]?.id ?? null);
    setBaseRevision(revision); setDirty(false); setConfirmed(false); setError(''); screenshot.current?.select(null);
  };
  useEffect(() => { if (!editing || !dirty) restore(); }, [revision, editing]);
  const changed = () => { setDirty(true); setConfirmed(false); setError(''); };
  const updateStaff = (id: string, patch: Partial<StaffDraft>) => { setStaff(rows => rows.map(r => r.id === id ? { ...r, ...patch } : r)); changed(); };
  const current = cpt.find(plan => plan.id === selectedCpt) ?? cpt[0];
  const sheet: Sheet = { date: current?.dateUTC ?? dateUTC(), rows: current?.rows ?? [] };
  const updateCpt = (patch: Partial<CptDraft>) => {
    if (current) setCpt(plans => plans.map(p => p.id === current.id ? { ...p, ...patch } : p));
    else {
      const next: CptDraft = { id: newId(), icao: 'CYYZ', dateUTC: dateUTC(), rows: [], source: '', ...patch };
      setCpt(plans => [...plans, next]); setSelectedCpt(next.id);
    }
    changed();
  };
  const addCpt = () => {
    const next: CptDraft = { id: newId(), icao: 'CYYZ', dateUTC: dateUTC(), rows: [blankRow()], source: '' };
    setCpt(plans => [...plans, next]); setSelectedCpt(next.id); screenshot.current?.select(null); changed();
  };
  const save = async () => {
    if (!confirmed || disabled || saving || baseRevision !== revision) return;
    const result = inputProblem(staff, cpt, language);
    if (!result.inputs) { setError(result.error ?? ''); return; }
    setSaving(true);
    try {
      if (await onSave(result.inputs, baseRevision)) { setDirty(false); setEditing(false); setConfirmed(false); }
      else setError(l('The save could not be confirmed. Refresh and check the shared inputs before retrying.', 'L’enregistrement n’a pas pu être confirmé. Actualisez et vérifiez les données partagées avant de réessayer.'));
    } finally { setSaving(false); }
  };
  const labels: Row = { plan: l('Plan name', 'Nom du plan'), mode: 'Mode', fromZ: l('From Z', 'Début Z'), untilZ: l('Until Z', 'Fin Z'),
    aar: 'AAR', dep: 'DEP', arrRwy: 'ARR RWY', depRwy: 'DEP RWY', wind: l('Wind', 'Vent'), mrs: 'AMAN MRS',
    intervalSec: l('ARR interval (s)', 'Intervalle ARR (s)'), dpd: 'RWY DPD', primary: l('Primary spacing', 'Espacement primaire'), secondary: l('Secondary spacing', 'Espacement secondaire') };
  const cptField = (row: Row, index: number, field: keyof Row) => <label key={field}>{labels[field]}<input value={row[field]} aria-label={labels[field] + ' ' + (index + 1)}
    maxLength={field === 'fromZ' || field === 'untilZ' ? 4 : 50} placeholder={field === 'fromZ' || field === 'untilZ' ? 'HHMM' : '—'}
    inputMode={['fromZ', 'untilZ', 'aar', 'dep'].includes(field) ? 'numeric' : 'text'}
    onChange={e => updateCpt({ rows: sheet.rows.map((r, i) => i === index ? { ...r, [field]: e.target.value } : r) })} /></label>;
  const reviewed = [...inputs.staffing, ...inputs.cpt].map(row => row.reviewedAt).sort((a, b) => b - a)[0];
  return <Panel id="planning-briefing-inputs" className="wb-inputs" title={l('Reviewed operational inputs', 'Données opérationnelles vérifiées')}
    actions={!editing && <button className="btn btn-sm" type="button" disabled={disabled} onClick={() => setEditing(true)}>{l('Review inputs', 'Vérifier les données')}</button>}>
    <p className="wb-intro">{l('Add staffing screenshots or enter unit totals, and review YYZ CPT plans. Only saved, reviewed values are shared with future briefings; uncovered periods are flagged as missing.',
      'Ajoutez des captures d’effectifs ou saisissez les totaux des unités, puis vérifiez les plans CPT de YYZ. Seules les valeurs vérifiées et enregistrées alimentent les prochains briefings; les périodes sans données sont signalées.')}</p>
    <div className="wb-input-summary">{STAFFING_HUBS.map(icao => <div key={icao}><strong>{icao}</strong><span>{l('Tower', 'Tour')} · {inputs.staffing.filter(r => r.icao === icao && r.unit === 'tower').length || '—'}</span>
      <span>{l('Terminal', 'Terminal')} · {inputs.staffing.filter(r => r.icao === icao && r.unit === 'terminal').length || '—'}</span></div>)}
      <div><strong>YYZ CPT</strong><span>{inputs.cpt.length ? inputs.cpt.map(p => p.dateUTC).join(' · ') : l('No reviewed plan', 'Aucun plan vérifié')}</span></div></div>
    <p className="wb-hint">{l('Counts show saved periods, including future dates.', 'Les nombres indiquent les périodes enregistrées, y compris les dates à venir.')}
      {reviewed ? ' ' + l('Last review ', 'Dernière vérification ') + new Date(reviewed).toISOString().replace('T', ' ').slice(0, 16) + 'Z' : ''}</p>
    {editing && <div className="wb-input-editor">
      <div className="wb-form-heading"><h3>{l('Draft for review', 'Brouillon à vérifier')}</h3><button className="btn btn-sm btn-quiet" type="button" disabled={saving} onClick={() => { restore(); setEditing(false); }}>{l('Cancel', 'Annuler')}</button></div>
      {baseRevision !== revision && <div className="wb-warning" role="alert"><p>{l('Shared inputs changed on another device. Reload the saved version before making changes.', 'Les données partagées ont changé sur un autre appareil. Rechargez la version enregistrée avant de les modifier.')}</p>
        <button className="btn btn-sm" type="button" onClick={restore}>{l('Reload saved inputs', 'Recharger les données enregistrées')}</button></div>}
      <div className="wb-actions wb-input-tabs" role="group" aria-label={l('Input category', 'Catégorie de données')}>
        <button className="btn btn-sm" type="button" aria-pressed={tab === 'staffing'} onClick={() => setTab('staffing')}>{l('Tower & terminal staffing', 'Effectifs des tours et terminaux')}</button>
        <button className="btn btn-sm" type="button" aria-pressed={tab === 'cpt'} onClick={() => setTab('cpt')}>YYZ CPT</button></div>
      <fieldset className="wb-input-fieldset" disabled={disabled || saving || baseRevision !== revision}>
        {tab === 'staffing' ? <div className="cpt">
          <StaffingScreenshot language={language} disabled={disabled || saving || baseRevision !== revision} onUse={rows => {
            if (staff.length + rows.length > MAX_STAFFING_PERIODS) { setError(l('Keep up to 64 staffing periods. Remove old periods first.', 'Conservez jusqu’à 64 périodes d’effectifs. Supprimez d’abord les anciennes.')); return; }
            setStaff(prev => [...prev, ...rows.map(row => staffingScanDraft(row, newId()))]); changed();
          }} />
          <div className="wb-actions"><button className="btn btn-sm" type="button" disabled={staff.length >= MAX_STAFFING_PERIODS} onClick={() => {
            setStaff(prev => [...prev, { id: newId(), icao: 'CYUL', unit: 'tower', from: '', to: '', basis: 'UTC', available: '', required: '', status: 'unknown', aarLimit: '', notes: '', source: '' }]); changed();
          }}><Icon.plus />{l('Add staffing period', 'Ajouter une période d’effectifs')}</button></div>
          {!staff.length && <p className="wb-empty">{l('No staffing periods in this draft. Add tower and terminal coverage for each hub as available.', 'Aucune période d’effectifs dans ce brouillon. Ajoutez les données disponibles pour les tours et terminaux des quatre aéroports.')}</p>}
          {staff.map((row, index) => <section className="wb-staff-row" key={row.id} aria-label={l('Staffing period ', 'Période d’effectifs ') + (index + 1)}>
            <div className="wb-form-heading"><h4>{l('Staffing period ', 'Période d’effectifs ') + (index + 1)}</h4><button className="btn btn-sm btn-quiet" type="button" onClick={() => { setStaff(prev => prev.filter(r => r.id !== row.id)); changed(); }}>{l('Remove', 'Retirer')}</button></div>
            {row.printed && <p className="wb-hint">{l('As printed: ', 'Texte source : ')}{row.printed} · {l('Confirm dates and time zone.', 'Confirmez les dates et le fuseau.')}</p>}
            <div className="wb-staff-fields">
              <label className="wb-field"><span>{l('Airport', 'Aéroport')}</span><select aria-label={l('Airport ', 'Aéroport ') + (index + 1)} value={row.icao} onChange={e => updateStaff(row.id, { icao: e.target.value as StaffDraft['icao'] })}><option value="">{l('Select', 'Sélectionner')}</option>{STAFFING_HUBS.map(icao => <option key={icao}>{icao}</option>)}</select></label>
              <label className="wb-field"><span>{l('Unit', 'Unité')}</span><select aria-label={l('Unit ', 'Unité ') + (index + 1)} value={row.unit} onChange={e => updateStaff(row.id, { unit: e.target.value as StaffDraft['unit'] })}><option value="">{l('Select', 'Sélectionner')}</option><option value="tower">{l('Tower', 'Tour')}</option><option value="terminal">{l('Terminal', 'Terminal')}</option></select></label>
              <label className="wb-field"><span>{l('Reported status', 'État signalé')}</span><select aria-label={l('Reported status ', 'État signalé ') + (index + 1)} value={row.status} onChange={e => updateStaff(row.id, { status: e.target.value as StaffingStatus })}>
                <option value="unknown">{l('Unknown / not reported', 'Inconnu / non signalé')}</option><option value="adequate">{l('Adequate', 'Suffisant')}</option><option value="limited">{l('Limited', 'Limité')}</option><option value="unavailable">{l('Unavailable', 'Indisponible')}</option></select></label>
              <label className="wb-field"><span>{l('From', 'Du')}</span><input type="datetime-local" aria-label={l('Staffing from ', 'Début des effectifs ') + (index + 1)} value={row.from} onChange={e => updateStaff(row.id, { from: e.target.value })} /></label>
              <label className="wb-field"><span>{l('Until', 'Au')}</span><input type="datetime-local" aria-label={l('Staffing until ', 'Fin des effectifs ') + (index + 1)} value={row.to} onChange={e => updateStaff(row.id, { to: e.target.value })} /></label>
              <label className="wb-field"><span>{l('Times are in', 'Heures en')}</span><select aria-label={l('Staffing time zone ', 'Fuseau des effectifs ') + (index + 1)} value={row.basis} onChange={e => updateStaff(row.id, { basis: e.target.value as StaffDraft['basis'] })}>
                <option value="">{l('Confirm time zone', 'Confirmer le fuseau')}</option><option value="UTC">UTC / Zulu</option><option value="local">{l('Airport local time', 'Heure locale de l’aéroport')}</option></select></label>
              {(['available', 'required', 'aarLimit'] as const).map(key => <label className="wb-field" key={key}><span>{key === 'available' ? l('Available staff', 'Effectifs disponibles') : key === 'required' ? l('Required staff', 'Effectifs requis') : l('Reported AAR limit', 'Limite AAR signalée')}</span>
                <input inputMode="numeric" maxLength={3} placeholder={l('Unknown', 'Inconnu')} aria-label={(key === 'available' ? l('Available staff ', 'Effectifs disponibles ') : key === 'required' ? l('Required staff ', 'Effectifs requis ') : l('Reported AAR limit ', 'Limite AAR signalée ')) + (index + 1)} value={row[key]} onChange={e => updateStaff(row.id, { [key]: e.target.value })} /></label>)}
              <label className="wb-field wb-wide"><span>{l('Source label or screenshot filename', 'Libellé de la source ou nom de la capture')}</span><input value={row.source} maxLength={160} aria-label={l('Staffing source ', 'Source des effectifs ') + (index + 1)} onChange={e => updateStaff(row.id, { source: e.target.value })} /></label>
              <label className="wb-field wb-wide"><span>{l('Operational notes', 'Notes opérationnelles')}</span><input value={row.notes} maxLength={1000} aria-label={l('Staffing notes ', 'Notes des effectifs ') + (index + 1)} onChange={e => updateStaff(row.id, { notes: e.target.value })} /></label>
            </div>
          </section>)}
          <p className="wb-hint">{l('Leave unreported values blank. Enter an AAR limit only when the source explicitly reports one; staffing counts do not calculate capacity.', 'Laissez les valeurs non signalées vides. Saisissez une limite AAR uniquement si la source l’indique explicitement; les effectifs ne servent pas à calculer la capacité.')}</p>
        </div> : <div className="cpt">
          <div className="cp-bar"><select className="wb-cpt-select" aria-label={l('Dated YYZ CPT plan', 'Plan CPT YYZ daté')} value={current?.id ?? ''} onChange={e => { setSelectedCpt(e.target.value); screenshot.current?.select(null); }}>
            {!cpt.length && <option value="">{l('New YYZ CPT draft', 'Nouveau brouillon CPT YYZ')}</option>}{cpt.map((plan, i) => <option key={plan.id} value={plan.id}>{plan.dateUTC || '—'} UTC · {plan.source || l('Plan ', 'Plan ') + (i + 1)}</option>)}</select>
            <button className="btn btn-sm" type="button" disabled={cpt.length >= MAX_REVIEWED_CPT_PLANS} onClick={addCpt}>{l('Add dated plan', 'Ajouter un plan daté')}</button>
            <a href="https://app-cpt-qa-101.azurewebsites.net/" target="_blank" rel="noopener noreferrer">{l('Open CPT', 'Ouvrir CPT')} ↗</a></div>
          {!!cptSheets.CYYZ?.rows.length && <button className="btn btn-sm" type="button" onClick={() => updateCpt({ dateUTC: cptSheets.CYYZ.date, rows: cptSheets.CYYZ.rows.map(row => ({ ...row })), source: '' })}>{l('Load this tab’s YYZ CPT for review', 'Charger le CPT YYZ de cet onglet pour vérification')}</button>}
          <CptScreenshot ref={screenshot} icao="CYYZ" sheet={sheet} onUse={next => updateCpt({ dateUTC: next.date, rows: next.rows, source: '' })} />
          {current && <><div className="wb-cpt-meta"><label className="wb-field"><span>{l('CPT date (UTC)', 'Date CPT (UTC)')}</span><input type="date" aria-label={l('CPT date (UTC)', 'Date CPT (UTC)')} value={current.dateUTC} onChange={e => updateCpt({ dateUTC: e.target.value })} /></label>
            <label className="wb-field"><span>{l('Source label or screenshot filename', 'Libellé de la source ou nom de la capture')}</span><input aria-label={l('CPT source', 'Source CPT')} maxLength={160} value={current.source} onChange={e => updateCpt({ source: e.target.value })} /></label></div>
            {sheet.rows.map((row, index) => <div className="cp-row" key={index}><div className="cp-inputs">{fields.slice(0, 6).map(field => cptField(row, index, field))}
              <button type="button" className="btn btn-sm" aria-label={l('Remove CPT period ', 'Retirer la période CPT ') + (index + 1)} onClick={() => updateCpt({ rows: sheet.rows.filter((_, i) => i !== index) })}>×</button></div>
              <details><summary>{l('Runways, wind and spacing', 'Pistes, vent et espacement')}</summary><div className="cp-more">{fields.slice(6).map(field => cptField(row, index, field))}</div></details></div>)}
            {!!sheet.rows.length && checkSheet(sheet, l).error && <p className="wb-warning" role="status">{checkSheet(sheet, l).error}</p>}
            <div className="cp-bar"><button className="btn btn-sm" type="button" disabled={sheet.rows.length >= 40} onClick={() => updateCpt({ rows: [...sheet.rows, { ...blankRow(), fromZ: sheet.rows.at(-1)?.untilZ ?? '' }] })}>{l('Add CPT period', 'Ajouter une période CPT')}</button>
              <button className="btn btn-sm btn-quiet" type="button" onClick={() => { setCpt(plans => plans.filter(plan => plan.id !== current.id)); screenshot.current?.select(null); changed(); }}>{l('Remove dated plan', 'Retirer le plan daté')}</button></div></>}
          <p className="wb-hint">{l('CPT uses UTC dates and HHMM periods through 2400. Review AAR and DEP separately, including runway configurations. A plan is shared only after Save for briefings.', 'Le CPT utilise des dates UTC et des périodes HHMM jusqu’à 2400. Vérifiez séparément AAR et DEP, ainsi que les configurations de pistes. Le plan est partagé seulement après Enregistrer pour les briefings.')}</p>
        </div>}
      </fieldset>
      {error && <p className="wb-warning" role="alert">{error}</p>}
      <label className="wb-enabled wb-review-check"><input type="checkbox" checked={confirmed} disabled={disabled || saving || !dirty || baseRevision !== revision} onChange={e => setConfirmed(e.target.checked)} />
        <span>{l('I checked the airports, units, dates, time zones, values and sources against the originals.', 'J’ai vérifié les aéroports, unités, dates, fuseaux, valeurs et sources par rapport aux originaux.')}</span></label>
      <div className="wb-actions"><button className="btn wb-primary" type="button" disabled={disabled || saving || !dirty || !confirmed || baseRevision !== revision} onClick={() => void save()}>{saving ? l('Saving…', 'Enregistrement…') : l('Save for briefings', 'Enregistrer pour les briefings')}</button>
        <span className="wb-hint">{l('Shares reviewed values in Vigie. Images are not stored.', 'Partage les valeurs vérifiées dans Vigie. Les images ne sont pas conservées.')}</span></div>
    </div>}
  </Panel>;
}
