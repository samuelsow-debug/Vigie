// Application state: persisted preferences + acknowledgements, and non-persisted live data / UI state.
import { defaultSections, restoreSections, type Section } from './sections';
import { append, emptyJournal, type Journal } from './handover';
import type { IlsLevel } from '../shared/ils';
import { create } from 'zustand';
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware';
import type { NotamCategory } from '../shared/types';
import type { TimeMode } from '../shared/tz';
import { DEFAULT_LIMITS, type LimitSettings, type SurfaceCond, type WindLimits } from '../shared/wind';
import { RANGES, type TimelineRange } from '../shared/notamTimeline';
import type { EmerMail, GdpMail, Greeting, HubMail } from '../shared/mail';
import type { AarPeriod, AarPlan } from '../shared/aadc';

export const DEFAULT_AIRPORTS = ['CYUL', 'CYYZ', 'CYYC', 'CYVR', 'CYYT', 'CYQM', 'CYHZ', 'CYOW', 'CYWG', 'CYEG', 'CYLW'];
export const HUBS = ['CYUL', 'CYYZ', 'CYYC', 'CYVR'];
export type View = 'overview' | Section;
/** Emails section: hub update fields kept between visits (the call and date are set when the page opens) */
export type HubDraft = Pick<HubMail, 'extras' | 's' | 'to' | 'cc'>;
export type Lang = 'en' | 'fr';
export type AIProvider = 'openai' | 'claude';
export type NotamWindow = TimelineRange;
export type AtisSourceKey = 'arinc' | 'aeroview' | 'custom' | 'manual';

export const NOTAM_CATS: NotamCategory[] = ['RWY_CLOSURE', 'RWY_PARTIAL', 'RWY', 'TWY', 'APRON', 'NAV', 'LIGHTING', 'AD', 'PROC', 'AIRSPACE', 'OBST', 'RSC', 'OTHER'];
const defaultFilters = Object.fromEntries(NOTAM_CATS.map(c => [c, !['OBST', 'RSC', 'OTHER'].includes(c)])) as Record<NotamCategory, boolean>;

export interface GdpEvalForm {
  start: string; end: string; rate: number; byHour: Record<string, number>;
  tier: string | null; scopeText: string; followTier?: boolean;
  source: 'aadc' | 'fsm';
  fsmText: string; hasHeader: boolean; mapping: string[] | null;
  period: 'prev' | 'since' | 'custom'; from: string; to: string;
  by: 'arr' | 'cta' | 'eta' | 'ctd' | 'etd' | 'all';
  emptyAsZero: boolean; overrides: Record<string, boolean>;
  /** program delays typed by hand, by flight key (call sign|origin) (1.48) */
  delays?: Record<string, number>;
  /** 2 = set up since 1.48 (the period is taken by arrival time by default) */
  v?: number;
  /** when the program (times, scope, AARs) was last entered — it is kept until the user starts a new program (1.54) */
  programAt?: string;
  /** the advisory the program was set from */
  adv?: { number: string | null; proposed: boolean; /** average delay advertised in the advisory (min) */ avg?: number | null } | null;
}

export interface GdpForm {
  /** program start / end (ISO, whole hours; end exclusive) */
  start: string; end: string;
  /** program rate for every hour, and per-hour changes keyed by hour ISO */
  rate: number; byHour: Record<string, number>;
  tier: string | null; scopeText: string; followTier?: boolean; popups: number;
  /** pop-up allowance: a level (share of the program rate) or a custom count per hour */
  popupLevel?: 'none' | 'low' | 'medium' | 'high' | 'custom';
  /** model the program as FSM saw it at this time (the advisory's ADL time, ISO); unset = now */
  asOf?: string | null;
  /** UDP: target delay multiplier and delay limit (min) */
  targetMult?: number; delayLimit?: number;
  /** slots after the program end: at the airport's AAR (default) or at the last program rate, for the program's flights only (1.47) */
  afterMode?: 'program' | 'aar';
  /** the advisory pasted to set up this model: what FSM anticipated, for the comparison */
  adv?: GdpAdvRef | null;
}

export interface GdpAdvRef { number: string | null; proposed: boolean; adl: string | null; mode: string | null; avg: number | null; max: number | null; limit: number | null; start: string; end: string;
  /** typed from the FSM power run, for the comparison (1.47): total flights, affected flights, total delay (min) */
  fsmFlts?: number | null; fsmAffected?: number | null; fsmTotal?: number | null }

export interface WxDiscPrefs { preset: 'n6' | 'n12' | 'n24' | 'custom'; from: string; to: string; other: string }

export interface Prefs {
  airports: string[];
  selected: string;
  view: View;
  experience: 'essential' | 'advanced';
  timeMode: TimeMode;
  lang: Lang;
  aiProvider: AIProvider;
  theme: 'light' | 'dark' | 'auto';
  refreshSec: number; // 0 = manual only
  staleMetarMin: number;
  staleAtisMin: number;
  atisSources: Record<AtisSourceKey, boolean>;
  atisOrder: AtisSourceKey[];
  magnetic: boolean;
  /** add the metres in brackets after every statute-mile distance (visibility) */
  visMetres: boolean;
  /** add the metres in brackets after RVR values in feet */
  rvrMetres: boolean;
  notamWindow: NotamWindow;
  /** span (hours) of a custom NOTAM range */
  notamSpanH: number;
  /** NOTAM timeline rows: one per notice (restriction timeline) or packed by category */
  notamRows: 'notam' | 'compact';
  /** Show the airport diagram and selected-time cursor beside the NOTAM timeline. */
  notamDiagram: boolean;
  notamFilters: Record<NotamCategory, boolean>;
  notamRelations: { AD: boolean; FIR: boolean; AREA: boolean };
  notamScope: 'all' | 'selected';
  showTransitions: boolean;
  homeTz: string;
  demo: boolean;
  outlookDay: number;
  outlookPeriod: 'day' | 'night' | 'morning' | 'afternoon' | 'evening' | 'full';
  /** airports kept in the list but not monitored (not fetched, not displayed) */
  paused: string[];
  /** desktop: side menu shown */
  sidebar: boolean;
  sectionOrder: Section[];
  hiddenSections: Section[];
  /** weather detail tab */
  wxTab: 'metar' | 'taf' | 'disc' | 'models';
  /** weather discussion by Claude: period preset (or custom times) and another airport than the selected one */
  wxDisc: WxDiscPrefs;
  /** NOTAM timeline airport groups collapsed by the user */
  notamCollapsed: string[];
  /** runway list density */
  rwDensity: 'cards' | 'compact';
  /** Airport weather: cards (list + detail) or stack (every airport full width, one under the other) */
  wxLayout: 'cards' | 'stack';
  wxStackSort: 'scope' | 'worst';
  /** demand & capacity */
  demandSel: string;
  /** Explicit context from a monitored airport outside the saved graph list. */
  demandContext?: string;
  /** airports on the Demand page, in order (unset: the monitored major hubs) */
  demandAirports?: string[];
  demandFrame: 'next3' | 'next6' | 'all' | 'custom';
  demandCustom: [number, number]; // hours from the current hour (used until times are typed)
  /** custom period typed by hand (UTC ms, end exclusive, to the minute) */
  demandCustomAt?: [number, number];
  demandGran: 60 | 30 | 15;
  demandStyle: 'aadc' | 'fsm';
  demandColor: 'status' | 'afix' | 'center';
  /** user-entered arrival rate per airport (replaces the FAA AAR in the analysis) */
  aarOverride: Record<string, number>;
  /** user-entered arrival rates by period per airport (1.39): each wins over aarOverride and the FAA AAR while in force */
  aarPlan: Record<string, AarPeriod[]>;
  /** ILS level per runway end entered by the user for airports without chart data (1.44): { CYOW: { '07': 'cat2' } } */
  ilsEquip: Record<string, Record<string, IlsLevel>>;
  /** Demand section: demand view, GDP model, GDP evaluation or capacity check */
  demandMode: 'demand' | 'gdp' | 'eval' | 'check';
  /** capacity check: table row chosen per airport (unset: from the ATIS), hours shown, winter-storm rates */
  capRow: Record<string, string>;
  capHours: 3 | 6 | 9 | 12;
  capWinter: 'auto' | 'on' | 'off';
  /** GDP evaluation inputs per airport */
  gdpEval: Record<string, GdpEvalForm>;
  /** pop-up levels for the GDP model, in % of each hour's program rate */
  popupPct: { low: number; medium: number; high: number };
  /** pop-up levels of one airport (calibrated to its advisories), used instead of popupPct there (1.47) */
  popupPctBy?: Record<string, { low: number; medium: number; high: number }>;
  /** GDP model inputs per airport (kept so a reload does not lose a modelled program) */
  gdpForm: Record<string, GdpForm>;
  /** runway wind limits (crosswind by surface condition, tailwind) and caution bands, including gusts */
  windLimits: LimitSettings;
  /** airport-specific limits on top of the global ones (missing value = global) */
  windLimitsAp: Record<string, Partial<WindLimits>>;
  /** Emails section: open tab, greeting (auto = by the local time of drafting) and the drafts kept in this browser */
  mailTab: 'gdp' | 'emer' | 'hub';
  mailGreeting: 'auto' | Greeting;
  mailGdp: GdpMail | null;
  mailEmer: EmerMail | null;
  mailHub: HubDraft | null;
  hubDismissed?: boolean;
  mailText?: Partial<Record<Prefs['mailTab'], string | null>>;
}

/** The language of a first visit: French on a device set to French, English otherwise. A saved choice always wins. */
export const deviceLang = (preferred?: string | null): Lang => (/^fr\b/i.test(preferred ?? '') ? 'fr' : 'en');
const firstLang = (): Lang => {
  try { return deviceLang(typeof navigator === 'undefined' ? null : navigator.languages?.[0] ?? navigator.language); } catch { return 'en'; }
};

export const defaultPrefs: Prefs = {
  airports: DEFAULT_AIRPORTS,
  selected: 'CYUL',
  view: 'overview',
  experience: 'essential',
  timeMode: 'utc',
  lang: firstLang(),
  aiProvider: 'openai',
  theme: 'dark',
  refreshSec: 120,
  staleMetarMin: 70,
  staleAtisMin: 75,
  atisSources: { aeroview: true, arinc: true, custom: true, manual: true },
  atisOrder: ['aeroview', 'arinc', 'custom', 'manual'],
  magnetic: true,
  visMetres: false,
  rvrMetres: false,
  notamWindow: 'tt',
  notamSpanH: 48,
  notamRows: 'notam',
  notamDiagram: false,
  notamFilters: defaultFilters,
  notamRelations: { AD: true, FIR: true, AREA: true },
  notamScope: 'all',
  showTransitions: false,
  homeTz: 'America/Toronto',
  demo: false,
  outlookDay: 0,
  outlookPeriod: 'full',
  paused: [],
  // under 1,280 px the open menu pushes the main chart of a view off the screen
  sidebar: typeof matchMedia !== 'function' || !matchMedia('(max-width: 1279px)').matches,
  sectionOrder: defaultSections,
  hiddenSections: [],
  wxTab: 'metar',
  wxDisc: { preset: 'n12', from: '', to: '', other: '' },
  notamCollapsed: [],
  rwDensity: 'cards',
  wxLayout: 'cards', wxStackSort: 'scope',
  demandSel: 'CYUL',
  demandFrame: 'next6',
  demandCustom: [0, 6],
  demandGran: 60,
  demandStyle: 'aadc',
  demandColor: 'status',
  aarOverride: {},
  aarPlan: {},
  ilsEquip: {},
  demandMode: 'demand',
  capRow: {},
  capHours: 6,
  capWinter: 'auto',
  popupPct: { low: 5, medium: 10, high: 20 },
  gdpEval: {},
  gdpForm: {},
  windLimits: DEFAULT_LIMITS,
  // Toronto runway selection criteria: 25 → 30 kt dry (NAV CANADA, April 2020), 15 → 20 kt wet (GTAA advisory 2019-A-013).
  windLimitsAp: { CYYZ: { dry: 30, wet: 20 } },
  mailTab: 'gdp',
  mailGreeting: 'auto',
  mailGdp: null,
  mailEmer: null,
  mailHub: null,
};

/** Airports in the monitoring scope (listed and not paused), in the user's order. */
export const activeAirports = (p: Pick<Prefs, 'airports' | 'paused'>) => p.airports.filter(a => !p.paused.includes(a));
export const DEMAND_MAX = 12;
/** A custom list is independent of monitoring. The default follows the active hubs in briefing order. */
export const demandAirports = (p: Pick<Prefs, 'airports' | 'paused' | 'demandAirports'>) =>
  p.demandAirports ?? HUBS.filter(a => p.airports.includes(a) && !p.paused.includes(a));

export interface Alert {
  id: string;
  kind: 'config' | 'notam-new' | 'notam-changed' | 'notam-replaced' | 'notam-removed'
    | 'proc-new' | 'proc-changed' | 'proc-replaced' | 'proc-removed' | 'cycle-soon' | 'cycle-ended';
  icao: string;
  at: string; // detection time
  title: string; // already formatted parts (language-neutral data in fields below)
  from?: string;
  to?: string;
  notamId?: string;
  letter?: string | null;
  broadcastTime?: string | null;
  /** SID/STAR alerts: the procedures named ("STAR ALOET FOUR · SID FRASER NINE"); cycle alerts: the airports */
  procs?: string;
  /** SID/STAR alerts: restricted / amended / other */
  effect?: string;
  /** cycle alerts: end of the chart cycle (ISO) */
  until?: string;
}

export interface ManualAtis { icao: string; text: string; pastedAt: string; demo?: boolean; unverified?: boolean; }

interface PersistedState {
  prefs: Prefs;
  alerts: Alert[];
  journal: Journal;
  /** Park the other workspace's drafts while the user is in demo or live mode. */
  otherMail?: Pick<Prefs, 'mailHub' | 'mailEmer' | 'mailGdp' | 'mailText' | 'hubDismissed'>;
  lastConfig: Record<string, { sig: string; letter: string | null; time: string | null; arr: string[]; dep: string[] }>;
  notamBaseline: Record<string, Record<string, string>>; // icao -> id -> signature
  /** SID/STAR NOTAMs seen last time (1.45): icao -> id -> signature */
  procBaseline: Record<string, Record<string, string>>;
  /** chart-cycle alerts already given (1.45): '<kind>:<end of cycle>' */
  cycleSeen: string[];
  /** which data the alerts and baselines above were built from (1.55): they are dropped when the mode changes, so
   *  that a change is never reported between demonstration data and live data */
  trackMode?: 'demo' | 'live';
  manualAtis: ManualAtis[];
  layerPrefs: {
    base: 'auto' | 'light' | 'dark' | 'aviation'; on: Record<string, boolean>; opacity: Record<string, number>;
    saved: Array<{ name: string; on: Record<string, boolean>; kml: Record<string, string[]>; firOn?: string[]; firNodes?: Record<string, string[]> }>;
    kmlOn: Record<string, string[]>;
    /** KML/KMZ grouping in the layer panel */
    kmlGroup: 'fir' | 'file';
    /** FIRs whose KML content is fully shown */
    kmlFirOn: string[];
    /** per file: "FIR|nodeId" ticked inside a FIR */
    kmlFirNodes: Record<string, string[]>;
    /** Restore the user's map after testing one or several built-in presets. */
    beforePreset?: Pick<PersistedState['layerPrefs'], 'on' | 'view' | 'panel' | 'kmlOn' | 'kmlFirOn' | 'kmlFirNodes'>;
    /** last map position, restored when the map is reopened */
    view?: { lat: number; lon: number; zoom: number };
    /** fly to the airport picked in the side menu (off by default) */
    follow?: boolean;
    /** arrival-fix positions typed by the user from their own CFS (kept in this browser only) */
    fixPos?: Record<string, { lat: number; lon: number }>;
    /** bedpost lists edited by the user, per airport (kept in this browser only) */
    bpLists?: Record<string, string[]>;
    /** procedures layer: every runway direction (else the runways in use), SIDs / STARs / approaches shown, SIDs for
     *  jet or non-jet aircraft only, and the SIDs / STARs / runway approaches unticked one by one (keys from procKey,
     *  e.g. 'star:CYUL:CARTR5', 'iap:CYUL:24L', 'sid:CYYZ:ANCOL5') */
    proc?: { all?: boolean; stars?: boolean; iaps?: boolean; sids?: boolean; sidAcft?: 'all' | 'jet' | 'nonjet'; off?: string[] };
    /** live traffic layer: altitude filter (high = FL180 and above), aircraft on the ground, refresh interval (s) */
    /** live traffic: level band, ground, refresh, and arrivals / departures of one airport (`ap`) */
    traffic?: { alt?: 'all' | 'high' | 'low'; ground?: boolean; every?: 15 | 30 | 60; flow?: 'all' | 'arr' | 'dep' | 'both'; ap?: string; trail?: 0 | 2 | 5 | 10 };
    /** oceanic tracks: which directions to draw */
    trkDir?: 'both' | 'east' | 'west';
    /** track messages pasted by the user (kept in this browser only) */
    pastedTracks?: Array<{ id: string; text: string; at: string }>;
    /** waypoints & navaids layer: structure shown (low, high or both), and which of the two kinds are drawn */
    /** ACC sectors layer (1.41): ticked FIR outlines, specialties and sectors, a level filter (ft) and the open tree nodes */
    sectors?: { sel?: string[]; level?: number | null; open?: string[] };
    nav?: { strata?: 'lo' | 'hi' | 'both'; points?: boolean; navaids?: boolean };
    /** layer panel shown (unset: shown on wide screens) and its groups opened or closed by the user */
    panel?: boolean;
    lpOpen?: Record<string, boolean>;
  };
}

interface Actions {
  setPref: <K extends keyof Prefs>(k: K, v: Prefs[K]) => void;
  patchPrefs: (p: Partial<Prefs>) => void;
  addAirport: (icao: string) => void;
  removeAirport: (icao: string) => void;
  togglePaused: (icao: string) => void;
  moveAirport: (from: number, to: number) => void;
  pushAlerts: (a: Alert[]) => void;
  /** Start following changes in this mode: when it differs from the one on record, alerts and baselines are dropped. */
  startTracking: (mode: 'demo' | 'live') => void;
  ackAlert: (id: string) => void;
  ackAll: (icao?: string) => void;
  setLastConfig: (icao: string, v: PersistedState['lastConfig'][string]) => void;
  setBaseline: (icao: string, v: Record<string, string>) => void;
  setProcBaseline: (icao: string, v: Record<string, string>) => void;
  markCycle: (k: string) => void;
  addManualAtis: (m: ManualAtis) => void;
  removeManualAtis: (icao: string) => void;
  setLayer: (key: string, on: boolean) => void;
  setLayerPrefs: (p: Partial<PersistedState['layerPrefs']>) => void;
  resetAll: () => void;
}

/** A paused or removed airport cannot be the subject of the weather detail or the selected NOTAMs. */
function withActiveSelection(p: Prefs): Prefs {
  if (p.airports.includes(p.selected) && !p.paused.includes(p.selected)) return p;
  const selected = activeAirports(p)[0] ?? '';
  const charts = demandAirports(p);
  const demandSel = p.selected !== p.demandSel && charts.includes(p.demandSel)
    ? p.demandSel : charts.includes(selected) ? selected : charts[0] ?? '';
  return { ...p, selected, demandSel, demandContext: undefined };
}

function updatePrefs(prefs: Prefs, patch: Partial<Prefs>): Prefs {
  const next = withActiveSelection({ ...prefs, ...patch });
  const charts = demandAirports(next);
  // Looking at a weather report or a NOTAM must not add a graph. A direct request in
  // Demand or from an airport's Demand button is temporary until the user leaves.
  if (patch.selected && next.selected === patch.selected && !patch.demandSel &&
      (charts.includes(next.selected) || next.view === 'demand')) next.demandSel = next.selected;
  if (patch.demandSel && !patch.selected && activeAirports(next).includes(patch.demandSel)) next.selected = patch.demandSel;
  if ('demandAirports' in patch || patch.selected || patch.demandSel || patch.view) {
    const temporary = next.view === 'demand' && !('demandAirports' in patch) && !!next.demandSel &&
      !charts.includes(next.demandSel) && (patch.selected === next.demandSel || next.demandContext === next.demandSel);
    next.demandContext = temporary ? next.demandSel : undefined;
    if (!temporary && !charts.includes(next.demandSel)) {
      next.demandSel = charts.includes(next.selected) ? next.selected : charts[0] ?? '';
    }
    if (next.view === 'demand' && !temporary && activeAirports(next).includes(next.demandSel)) next.selected = next.demandSel;
  }
  return next;
}

const isRecord = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x);
const codes = (v: unknown): string[] => Array.isArray(v)
  ? [...new Set(v.filter(x => typeof x === 'string').map(x => x.trim().toUpperCase()).filter(x => /^[A-Z]{4}$/.test(x)))]
  : [];

/** Recover a single broken field without discarding the other preferences. */
function restoreFields<T extends object>(defaults: T, saved?: Partial<T>): T {
  const result = { ...defaults, ...saved };
  for (const key of Object.keys(defaults) as (keyof T)[]) {
    const base = defaults[key], value = result[key];
    if (base == null) continue;
    const valid = Array.isArray(base) ? Array.isArray(value)
      : isRecord(base) ? isRecord(value) : typeof base === typeof value;
    if (!valid) result[key] = base;
  }
  return result;
}

/** Retain valid fields from older/partial snapshots, especially custom stations and user-entered forms. */
function restorePrefs(saved: Partial<Prefs> = {}): Prefs {
  const p = restoreFields(defaultPrefs, saved);
  // Existing workspaces retain their full set of controls on upgrade.
  if (saved.experience !== 'essential' && saved.experience !== 'advanced') p.experience = saved.view && saved.view !== 'overview' ? 'advanced' : 'essential';
  if (!saved.demandSel) p.demandSel = saved.selected || (p.experience === 'advanced' ? 'CYYZ' : p.selected);
  const airports = codes(p.airports);
  p.airports = airports.length ? airports : DEFAULT_AIRPORTS;
  p.paused = codes(p.paused).filter(a => p.airports.includes(a));
  p.selected = codes([p.selected])[0] ?? '';
  p.demandAirports = Array.isArray(p.demandAirports) ? codes(p.demandAirports) : undefined;
  Object.assign(p, restoreSections(p.sectionOrder, p.hiddenSections));
  if (p.view !== 'overview' && !defaultSections.includes(p.view)) p.view = 'ops'; // legacy workspaces with an obsolete section
  if (!['en', 'fr'].includes(p.lang)) p.lang = defaultPrefs.lang;
  if (p.aiProvider !== 'openai' && p.aiProvider !== 'claude') p.aiProvider = defaultPrefs.aiProvider;
  if (!['utc', 'local'].includes(p.timeMode)) p.timeMode = defaultPrefs.timeMode;
  if (!Number.isInteger(p.refreshSec) || p.refreshSec < 0 || p.refreshSec * 1000 > 2 ** 31 - 1) p.refreshSec = defaultPrefs.refreshSec;
  if (p.demandCustom.length !== 2 || !p.demandCustom.every(Number.isFinite)) p.demandCustom = defaultPrefs.demandCustom;
  if (p.demandStyle !== 'fsm' && p.demandStyle !== 'aadc') p.demandStyle = defaultPrefs.demandStyle;
  if (![15, 30, 60].includes(p.demandGran)) p.demandGran = defaultPrefs.demandGran;
  if (!RANGES.includes(p.notamWindow)) p.notamWindow = defaultPrefs.notamWindow;
  try { new Intl.DateTimeFormat('en-CA', { timeZone: p.homeTz }); }
  catch { p.homeTz = defaultPrefs.homeTz; }
  p.windLimits = restoreFields(DEFAULT_LIMITS, p.windLimits);
  p.notamFilters = restoreFields(defaultFilters, p.notamFilters);
  p.notamRelations = restoreFields(defaultPrefs.notamRelations, p.notamRelations);
  const providers = restoreFields(defaultPrefs.atisSources, p.atisSources);
  p.atisOrder = [...defaultPrefs.atisOrder];
  p.atisSources = Object.fromEntries(p.atisOrder.map(s => [s, providers[s]])) as Prefs['atisSources'];
  p.wxDisc = restoreFields(defaultPrefs.wxDisc, p.wxDisc);
  p.popupPct = restoreFields(defaultPrefs.popupPct, p.popupPct);
  // Temporary graphs never become part of the user's saved airport list.
  p.demandContext = undefined;
  return updatePrefs(p, { view: p.view });
}

// Reads can still succeed when the storage quota is full. Retry each write, retaining the last good
// snapshot on disk and the latest changes in this tab. Never overwrite an unreadable or newer snapshot.
export const useStorageIssue = create(() => ({ issue: false }));
const STORE_VERSION = 2;
let pending: StorageValue<PersistedState> | null | undefined;
let readOnly = false;
const preferencesStorage: PersistStorage<PersistedState> = {
  getItem(key) {
    if (pending !== undefined) return pending;
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) return null;
      const value = JSON.parse(raw);
      if (!isRecord(value?.state) || value.version > STORE_VERSION) throw new Error('Unreadable preferences');
      return value;
    } catch {
      readOnly = true;
      useStorageIssue.setState({ issue: true });
      return null;
    }
  },
  setItem(key, value) {
    pending = value;
    if (readOnly) return;
    try {
      localStorage.setItem(key, JSON.stringify(value));
      pending = undefined;
      if (useStorageIssue.getState().issue) useStorageIssue.setState({ issue: false });
    } catch {
      if (!useStorageIssue.getState().issue) useStorageIssue.setState({ issue: true });
    }
  },
  removeItem(key) {
    try {
      localStorage.removeItem(key);
      pending = undefined;
      readOnly = false;
      useStorageIssue.setState({ issue: false });
    } catch { pending = null; useStorageIssue.setState({ issue: true }); }
  },
};

// Isolate the sample link from the real workspace, including drafts and saved layer choices.
export const airSitTrial = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('preview') === 'airsit';
export const usePersist = create<PersistedState & Actions>()(
  persist(
    set => ({
      prefs: defaultPrefs,
      alerts: [], journal: emptyJournal(),
      lastConfig: {},
      notamBaseline: {},
      procBaseline: {},
      cycleSeen: [],
      manualAtis: [],
      layerPrefs: { base: 'auto', on: { radar: true, airports: true }, opacity: {}, saved: [], kmlOn: {}, kmlGroup: 'fir', kmlFirOn: [], kmlFirNodes: {} },
      setPref: (k, v) => set(s => ({ prefs: updatePrefs(s.prefs, { [k]: v }) })),
      patchPrefs: p => set(s => ({ prefs: updatePrefs(s.prefs, p) })),
      addAirport: input => set(s => {
        const [icao] = codes([input]);
        if (!icao || s.prefs.airports.includes(icao)) return s;
        return { prefs: withActiveSelection({ ...s.prefs, airports: [...s.prefs.airports, icao] }) };
      }),
      removeAirport: icao => set(s => {
        if (s.prefs.airports.length <= 1 || !s.prefs.airports.includes(icao)) return s;
        const airports = s.prefs.airports.filter(a => a !== icao);
        return { prefs: withActiveSelection({ ...s.prefs, airports, paused: s.prefs.paused.filter(a => a !== icao) }) };
      }),
      togglePaused: icao => set(s => {
        if (!s.prefs.airports.includes(icao)) return s;
        const paused = s.prefs.paused.includes(icao) ? s.prefs.paused.filter(a => a !== icao) : [...s.prefs.paused, icao];
        return { prefs: withActiveSelection({ ...s.prefs, paused }) };
      }),
      moveAirport: (from, to) => set(s => {
        if (from === to || [from, to].some(i => !Number.isInteger(i) || i < 0 || i >= s.prefs.airports.length)) return s;
        const a = s.prefs.airports.slice();
        const [x] = a.splice(from, 1);
        a.splice(to, 0, x);
        return { prefs: { ...s.prefs, airports: a } };
      }),
      pushAlerts: a => set(s => ({ journal: append(s.journal, a, Date.now()), alerts: [...s.alerts.filter(x => !a.some(y => y.id === x.id)), ...a].slice(-200) })),
      startTracking: mode => set(s => (s.trackMode === mode ? s
        : s.trackMode == null ? { trackMode: mode }   // first run with this version: what is on record belongs to the current mode
        : { trackMode: mode,
            otherMail: { mailHub: s.prefs.mailHub, mailEmer: s.prefs.mailEmer, mailGdp: s.prefs.mailGdp, mailText: s.prefs.mailText, hubDismissed: s.prefs.hubDismissed },
            prefs: { ...s.prefs, mailHub: s.otherMail?.mailHub ?? null, mailEmer: s.otherMail?.mailEmer ?? null,
              mailGdp: s.otherMail?.mailGdp ?? null, mailText: s.otherMail?.mailText, hubDismissed: s.otherMail?.hubDismissed },
            journal: emptyJournal(), alerts: [], lastConfig: {}, notamBaseline: {}, procBaseline: {} })),
      ackAlert: id => set(s => ({ alerts: s.alerts.filter(a => a.id !== id) })),
      ackAll: icao => set(s => ({ alerts: icao ? s.alerts.filter(a => a.icao !== icao) : [] })),
      setLastConfig: (icao, v) => set(s => ({ lastConfig: { ...s.lastConfig, [icao]: v } })),
      setBaseline: (icao, v) => set(s => ({ notamBaseline: { ...s.notamBaseline, [icao]: v } })),
      setProcBaseline: (icao, v) => set(s => ({ procBaseline: { ...(s.procBaseline ?? {}), [icao]: v } })),
      markCycle: k => set(s => ({ cycleSeen: [...new Set([...(s.cycleSeen ?? []), k])].slice(-50) })),
      addManualAtis: m => set(s => ({
        manualAtis: [...s.manualAtis.filter(x => x.icao !== m.icao || !!x.demo !== s.prefs.demo), { ...m, demo: s.prefs.demo }],
      })),
      removeManualAtis: icao => set(s => ({
        manualAtis: s.manualAtis.filter(x => x.icao !== icao || !!x.demo !== s.prefs.demo),
      })),
      setLayer: (key, on) => set(s => ({ layerPrefs: { ...s.layerPrefs, on: { ...s.layerPrefs.on, [key]: on } } })),
      setLayerPrefs: p => set(s => ({ layerPrefs: { ...s.layerPrefs, ...p } })),
      resetAll: () => set({ prefs: defaultPrefs, otherMail: undefined, trackMode: undefined, journal: emptyJournal(), alerts: [], lastConfig: {}, notamBaseline: {}, procBaseline: {}, cycleSeen: [], manualAtis: [] }),
    }),
    {
      name: 'vigie.v1',
      version: STORE_VERSION,
      // v2 (night-ops redesign): dark is the default theme; earlier "follow system" choices move to dark once.
      migrate: (persisted, from) => {
        const p = (persisted ?? {}) as Partial<PersistedState>;
        if (from < 2 && p.prefs && p.prefs.theme === 'auto') p.prefs = { ...p.prefs, theme: 'dark' };
        return p as PersistedState & Actions;
      },
      storage: airSitTrial ? { getItem: () => null, setItem: () => {}, removeItem: () => {} } : preferencesStorage,
      merge: (persisted, current) => {
        if (airSitTrial) return {
          ...current,
          prefs: { ...current.prefs, view: 'map', demo: true, sidebar: false },
          layerPrefs: { ...current.layerPrefs, base: 'aviation', follow: true, panel: false,
            on: { airports: true, airsit: true }, view: { lat: 45.47, lon: -73.74, zoom: window.innerWidth < 640 ? 8 : 9 },
            lpOpen: { wx: false, ops: false, live: true } },
        };
        const p = (persisted ?? {}) as Partial<PersistedState>;
        // Older bulletins have no reliable origin. Keep an inactive copy in the last
        // workspace so the user can review it. Never let it determine runways.
        const legacyDemo = p.trackMode == null ? p.prefs?.demo === true : p.trackMode === 'demo';
        return {
          ...current,
          prefs: restorePrefs(p.prefs ?? {}),
          layerPrefs: restoreFields(current.layerPrefs, p.layerPrefs),
          alerts: Array.isArray(p.alerts) ? p.alerts.filter(a => a?.id && a?.icao) : [],
          manualAtis: Array.isArray(p.manualAtis) ? p.manualAtis.filter(m => m?.icao && typeof m.text === 'string')
            .map(m => typeof m.demo === 'boolean' ? m : { ...m, demo: legacyDemo, unverified: true }) : [],
          cycleSeen: Array.isArray(p.cycleSeen) ? p.cycleSeen : [],
          lastConfig: p.lastConfig ?? {},
          notamBaseline: p.notamBaseline ?? {},
          procBaseline: p.procBaseline ?? {},
          trackMode: p.trackMode,
          otherMail: p.otherMail,
          journal: p.journal && isRecord(p.journal.last) && Number.isFinite(p.journal.start) && Array.isArray(p.journal.entries)
            ? { ...p.journal, entries: p.journal.entries.filter(e => e?.icao && e.kind && typeof e.at === 'string' && Number.isFinite(Date.parse(e.at))).slice(-800) }
            : emptyJournal(),
        };
      },
    },
  ),
);

export const usePrefs = () => usePersist(s => s.prefs);

/** The user's arrival rates for one airport: the single rate and the periods. */
export function aarSpecOf(prefs: Pick<Prefs, 'aarOverride' | 'aarPlan'>, icao: string | null): AarPlan {
  if (!icao) return {};
  return { base: prefs.aarOverride[icao] ?? null, periods: prefs.aarPlan?.[icao] ?? [] };
}

// ---------------------------------------------------------------- live data (not persisted)

export interface Feed<T> {
  data: T | null;
  error: string | null;
  lastOk: number | null; // when we last received a successful response
  lastAttempt: number | null;
  loading: boolean;
}
const emptyFeed = <T,>(): Feed<T> => ({ data: null, error: null, lastOk: null, lastAttempt: null, loading: false });

export type FeedKey = 'wx' | 'notam' | 'atis' | 'outlook' | 'health' | 'demand';

interface LiveState {
  feeds: Record<FeedKey, Feed<any>>;
  setFeed: (k: FeedKey, f: Partial<Feed<any>>) => void;
  /** Drop everything received (when demonstration data is switched on or off). */
  resetFeeds: () => void;
  ui: {
    compareOpen: boolean;
    overviewAirport: string | null;
    /** Temporary single-station workspace. Never replaces the saved monitoring scope. */
    airportFocus: string | null;
    /** One-shot selection when opening a detailed workspace from the overview. */
    focusAirport: string | null;
    expanded: Record<string, boolean>;
    drawer: { kind: 'notam'; id: string; icao?: string } | { kind: 'atis'; icao: string } | null;
    modal: 'handover' | 'settings' | 'alerts' | 'add' | 'about' | null;
    tafGroup: Record<string, number | null>;
    rwySel: Record<string, string | null>;
    xwOpen: string | null;
    mobileDetail: boolean;
    authRequired: boolean;
    menuOpen: boolean;
    /** TAF time cursor per airport (epoch ms); absent = now */
    tafAt: Record<string, number | null>;
    /** runway surface condition chosen in the crosswind calculator per airport (absent = automatic) */
    rwyCond: Record<string, SurfaceCond>;
    /** crosswind calculator wind per airport: observation or a manually entered wind (display reference) */
    xwCalc: Record<string, XwCalc>;
  };
  setUi: (p: Partial<LiveState['ui']>) => void;
  toggleExpanded: (k: string) => void;
}

export interface XwCalc { src: 'obs' | 'manual'; dir: string; spd: string; gust: string }

export const useLive = create<LiveState>()(set => ({
  feeds: { wx: emptyFeed(), notam: emptyFeed(), atis: emptyFeed(), outlook: emptyFeed(), health: emptyFeed(), demand: emptyFeed() },
  setFeed: (k, f) => set(s => ({ feeds: { ...s.feeds, [k]: { ...s.feeds[k], ...f } } })),
  resetFeeds: () => set({ feeds: { wx: emptyFeed(), notam: emptyFeed(), atis: emptyFeed(), outlook: emptyFeed(), health: emptyFeed(), demand: emptyFeed() } }),
  ui: { compareOpen: false, overviewAirport: null, airportFocus: null, focusAirport: null, expanded: {}, drawer: null, modal: null, tafGroup: {}, rwySel: {}, xwOpen: null, mobileDetail: false, authRequired: false, menuOpen: false, tafAt: {}, rwyCond: {}, xwCalc: {} },
  setUi: p => set(s => ({ ui: { ...s.ui, ...p } })),
  toggleExpanded: k => set(s => ({ ui: { ...s.ui, expanded: { ...s.ui.expanded, [k]: !s.ui.expanded[k] } } })),
}));
