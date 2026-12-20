import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup as render } from 'react-dom/server';
import type { WeatherBriefing } from '../shared/weatherBriefing';
import type { BriefingScheduleState } from '../shared/briefingSchedule';
import {
  BriefingScheduleForm, WeatherBriefingReader, briefingDateTime, defaultBriefingDraft,
  draftError, isBriefingScheduleState, scheduleDescription, schedulePresentation, briefingServiceMessage,
  applyPlanningPreset, PLANNING_PRESETS, preparationTimeForCall,
} from '../src/views/ScheduledWeatherBriefings';
import { staffingScanDraft, staffingWallTime } from '../src/views/OperationalBriefingInputs';

const now = Date.parse('2026-12-20T13:00:00Z');
const briefing: WeatherBriefing = {
  version: 1, title: 'NOC weather briefing', generatedAt: '2026-12-20T13:00:00Z', forecastDate: '2026-12-20', language: 'en',
  text: 'CYUL · Startup: MVFR. TEMPO 4SM -SN.\nCYVR · Forecast baseline; observation not yet due.',
  backgroundText: 'Detailed constraints: NOTAM C1234/26 runway restriction, TWR review pending.',
  warnings: ['CYVR startup observation not yet due.'], airports: [],
  sources: [{ icao: 'CYUL', kind: 'METAR', provider: 'NOAA AWC', time: '2026-12-20T12:00:00Z', fetchedAt: '2026-12-20T13:00:00Z',
    raw: 'METAR CYUL 201200Z 09007KT 15SM BKN032 M04/M07 A2993', url: 'https://aviationweather.gov/api/data/metar?ids=CYUL', stale: true }],
  operationalSources: [{ icao: 'CYYZ', kind: 'CPT', provider: 'Reviewed CPT screenshot', time: '2026-12-20T12:30:00Z', raw: 'Plan A · AAR 32 · DEP 36', stale: false }],
};
const state: BriefingScheduleState = {
  available: true, timingWindowMinutes: 15,
  reviewedInputs: { version: 1, staffing: [], cpt: [] }, inputsRevision: 0,
  schedules: [{ ...defaultBriefingDraft('en', now), id: 'schedule-1', revision: 1, createdAt: now, updatedAt: now, nextRunAt: Date.parse('2026-12-21T12:25:00Z') }],
  runs: [{ id: 'run-1', scheduleId: 'schedule-1', name: 'NOC weather briefing', scheduledFor: now, startedAt: now, completedAt: now + 1000, status: 'completed', briefing }],
};

const form = (fr = false, patch = {}, options = {}) => render(<BriefingScheduleForm
  draft={{ ...defaultBriefingDraft(fr ? 'fr' : 'en', now), ...patch }} setDraft={() => {}} language={fr ? 'fr' : 'en'}
  pending={false} unavailable={false} conflict={false} onSubmit={() => {}} onCancel={() => {}} {...options} />);

describe('weather briefing scheduling controls', () => {
  it('defaults to 07:25 Ottawa preparation for the next 07:45 call, independent of the device date', () => {
    expect(defaultBriefingDraft('en', now)).toMatchObject({ date: '2026-12-21', time: '07:25', timezone: 'America/Toronto', repeat: 'once' });
    expect(defaultBriefingDraft('en', now).name).toContain('Call 07:45');
    expect(defaultBriefingDraft('en', Date.parse('2026-12-20T11:00:00Z')).date).toBe('2026-12-20');
    expect(defaultBriefingDraft('en', Date.parse('2026-12-21T01:00:00Z')).date).toBe('2026-12-21');
    expect(defaultBriefingDraft('fr', now).language).toBe('fr');
    expect(briefingDateTime('2026-12-23T12:45:00Z', 'America/Toronto', 'en')).toMatch(/07:45 EST/);
  });

  it('requires a future valid wall time and selected weekly days before saving', () => {
    const draft = defaultBriefingDraft('en', now);
    expect(draftError(draft, 'en', now)).toBeNull();
    expect(draftError({ ...draft, date: '2026-12-20' }, 'en', now)).toContain('future');
    expect(draftError({ ...draft, date: '2027-02-30' }, 'en', now)).toContain('valid');
    expect(draftError({ ...draft, date: '2027-03-14', time: '02:30' }, 'en', now)).toContain('valid');
    expect(draftError({ ...draft, repeat: 'weekly', days: [] }, 'en', now)).toContain('at least one day');
    expect(draftError({ ...draft, time: '24:00' }, 'fr', now)).toContain('heure valide');
    expect(draftError({ ...draft, name: '  ' }, 'fr', now)).toContain('nom');
  });

  it('provides labelled local date/time, output language and timing qualification in both languages', () => {
    const en = form(), fr = form(true);
    expect(en).toContain('Scheduled preparation time');
    expect(en).toContain('Eastern — Ottawa');
    expect(en).toContain('UTC / Zulu');
    expect(en).toContain('Preparation may start up to');
    expect(en).toContain('15');
    expect(en).toContain('value="07:25"');
    expect(en).toContain('20 minutes before the call');
    expect(en).not.toContain('type="email"');
    expect(fr).toContain('Heure de préparation');
    expect(fr).toContain('Langue du briefing');
    expect(fr).toContain('Enregistrer l’horaire');
  });

  it('offers seven separately labelled weekly choices and disables unsupported or stale edits', () => {
    const weekly = form(false, { repeat: 'weekly', days: [1, 3, 5] });
    expect(weekly.match(/type="checkbox"/g)).toHaveLength(8); // seven days and active state
    expect(weekly).toContain('aria-label="Wednesday"');
    expect(weekly).not.toContain('type="date"');
    expect(form(false, {}, { unavailable: true })).toContain('<fieldset disabled=""');
    const conflicting = form(false, { id: 'schedule-1' }, { conflict: true });
    expect(conflicting).toContain('changed on another device');
    expect(conflicting).toContain('type="submit" disabled=""');
    expect(scheduleDescription({ ...defaultBriefingDraft('fr', now), repeat: 'weekly', days: [0, 3] }, 'fr')).toBe('Mer · Dim · 07:25 · Ottawa');
  });

  it('sets the 19:45 Ottawa preset to next-day planning and keeps earlier calls on the preparation day', () => {
    expect(PLANNING_PRESETS).toEqual(['07:45', '10:45', '15:00', '17:45', '19:45']);
    const draft = defaultBriefingDraft('en', now);
    expect(PLANNING_PRESETS.map(preparationTimeForCall)).toEqual(['07:25', '10:25', '14:40', '17:25', '19:25']);
    expect(applyPlanningPreset({ ...draft, timezone: 'UTC' }, '19:45')).toMatchObject({ time: '19:25', timezone: 'America/Toronto', planningDay: 'tomorrow' });
    expect(applyPlanningPreset({ ...draft, name: 'Morning NOC' }, '19:45').name).toBe('Morning NOC · Call 19:45');
    expect(applyPlanningPreset({ ...draft, planningDay: 'tomorrow' }, '10:45').planningDay).toBe('today');
    expect(form()).toContain('Following day');
  });
});

describe('staffing input review', () => {
  it('converts explicit local periods with the airport rules and rejects ambiguous or nonexistent wall times', () => {
    expect(staffingWallTime('2026-12-23T05:00', 'America/Toronto')).toBe('2026-12-23T10:00:00.000Z');
    expect(staffingWallTime('2026-12-23T05:00', 'America/Vancouver')).toBe('2026-12-23T12:00:00.000Z');
    expect(staffingWallTime('2027-03-14T02:30', 'America/Toronto')).toBeNull();
    expect(staffingWallTime('2027-11-07T01:30', 'America/Toronto')).toBeNull();
    expect(staffingWallTime('2027-02-30T05:00', 'UTC')).toBeNull();
  });

  it('leaves uncertain screenshot time bases, missing values and source labels for explicit review', () => {
    const draft = staffingScanDraft({ icao: 'CYVR', unit: 'tower', date: '2026-12-23', from: '0500', until: '1300', timeBasis: 'PST?', available: '4', required: '', status: '', aarLimit: '', notes: '' }, 'row-1');
    expect(draft).toMatchObject({ from: '2026-12-23T05:00', to: '2026-12-23T13:00', basis: '', available: '4', required: '', status: 'unknown', source: '' });
    expect(draft).not.toHaveProperty('reviewedAt');
  });
});

describe('scheduled briefing presentation', () => {
  it('marks a completed one-time occurrence finished and never offers to resume an expired time', () => {
    const schedule = { ...state.schedules[0], date: '2026-12-20', enabled: false, nextRunAt: null };
    const completed = { ...state.runs[0], scheduledFor: Date.parse('2026-12-20T12:25:00Z') };
    expect(schedulePresentation(schedule, [completed], now)).toMatchObject({ status: 'finished', canToggle: false });
    expect(schedulePresentation(schedule, state.runs, now)).toMatchObject({ status: 'paused', canToggle: false });
    expect(schedulePresentation({ ...schedule, enabled: true }, [{ ...completed, status: 'failed', briefing: undefined }], now))
      .toMatchObject({ status: 'attention', canToggle: false });
    expect(schedulePresentation({ ...schedule, date: '2026-12-23' }, [], now)).toMatchObject({ status: 'paused', canToggle: true });
  });

  it('shows only known translated scheduling failures, without exposing raw server details', () => {
    expect(briefingServiceMessage('scheduler_access', 'fr')).toContain('connexion');
    expect(briefingServiceMessage('schedule_limit', 'en')).toContain('Remove an unused schedule');
    expect(briefingServiceMessage('date_passed', 'en')).toContain('future');
    expect(briefingServiceMessage('storage_unavailable', 'en')).toContain('check the storage connection');
    expect(briefingServiceMessage('encryption_unavailable', 'fr')).toContain('stockage protégé');
    expect(briefingServiceMessage('Internal details', 'en')).toBeNull();
  });

  it('rejects malformed server state and never treats a missing briefing as completed', () => {
    expect(isBriefingScheduleState(state)).toBe(true);
    expect(isBriefingScheduleState({ ...state, available: 'yes' })).toBe(false);
    expect(isBriefingScheduleState({ ...state, timingWindowMinutes: NaN })).toBe(false);
    expect(isBriefingScheduleState({ ...state, schedules: [{ ...state.schedules[0], timezone: 'not-a-timezone' }] })).toBe(false);
    expect(isBriefingScheduleState({ ...state, runs: [{ ...state.runs[0], briefing: undefined }] })).toBe(false);
    expect(isBriefingScheduleState({ ...state, runs: [{ ...state.runs[0], status: 'running', briefing: undefined }] })).toBe(true);
    expect(isBriefingScheduleState({ ...state, runs: [{ ...state.runs[0], briefing: { ...briefing, text: null } }] })).toBe(false);
  });

  it('keeps only the briefing and copy action visible, with detailed analysis and evidence collapsed together', () => {
    const html = render(<WeatherBriefingReader briefing={briefing} language="en" />);
    const backgroundAt = html.indexOf('<details class="wb-background wb-source-details">');
    expect(backgroundAt).toBeGreaterThan(0);
    const posted = html.slice(0, backgroundAt), background = html.slice(backgroundAt);
    expect(posted).toContain('CYVR · Forecast baseline');
    expect(posted).toContain('Copy briefing');
    expect(posted).not.toContain('NOTAM C1234/26');
    expect(posted).not.toContain('METAR CYUL 201200Z');
    expect(posted).not.toContain('Plan A · AAR 32 · DEP 36');
    expect(background).toContain('Background analysis and sources');
    expect(background).toContain('Detailed analysis');
    expect(background).toContain('NOTAM C1234/26');
    expect(background).not.toMatch(/<details[^>]*\bopen(?:[ =>])/);
    expect(html).toContain('Official reports and source times');
    expect(html).toContain('Data gaps and uncertainty');
    expect(html).toContain('Operational sources and review times');
    expect(html).toContain('Plan A · AAR 32 · DEP 36');
    expect(html).toContain('Stale');
    expect(html).toContain('METAR CYUL 201200Z');
    expect(html).toContain('Observed');
    expect(html).toContain('Retrieved');
    expect(html).toContain('https://aviationweather.gov/');
    expect(html).toContain('rel="noopener noreferrer"');
    const fr = render(<WeatherBriefingReader briefing={briefing} language="fr" />);
    expect(fr).toContain('Messages officiels et heures des sources');
    expect(fr).toContain('Analyse détaillée et sources');
  });

  it('renders report text as text and never makes an unsafe source URL clickable', () => {
    const unsafe = { ...briefing, text: '<script>alert(1)</script>', sources: [{ ...briefing.sources[0], url: 'javascript:alert(1)' }] };
    const html = render(<WeatherBriefingReader briefing={unsafe} language="en" />);
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('href="javascript:');
  });
});
