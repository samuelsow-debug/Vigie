// Time-limited changes are supplied separately from the standing, server-held scope table.
// The actual facility sets and dispatch prefixes are never bundled with the application.
import { modelGdp, parseScope, type GdpTier, type GdpParams } from './gdp';
import type { DemandAirport } from './aadc';
import { advisoryProgram, tierFor, type Advisory } from './advisory';

export interface GdpUpdate {
  id: string; from: string; until: string;
  extra: string; operators: string[];
  ul: { id: string; from: string; until: string; north: number; one: string[]; two: string[] };
  base: string[]; steps: string[][]; target: [number, number];
}

export function parseUpdate(raw: unknown): GdpUpdate {
  const v = raw as GdpUpdate;
  const fail = (): never => { throw Error('Invalid GDP update configuration'); };
  const unique = (a: unknown, re: RegExp) => Array.isArray(a) && a.length > 0
    && a.every(s => typeof s === 'string' && re.test(s)) && new Set(a).size === a.length;
  const utc = (s: string) => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s)
    && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s.replace('Z', '.000Z');
  const center = /^(?:CZ[A-Z]|Z[A-Z]{2})$/;
  if (!v || typeof v.id !== 'string' || !/^[A-Z0-9-]{3,42}$/.test(v.id)
    || !utc(v.from) || !utc(v.until) || v.until <= v.from || !unique([v.extra], center)
    || !unique(v.operators, /^[A-Z]{3}$/) || !unique(v.base, center)
    || !Array.isArray(v.steps) || v.steps.length !== 5 || !v.steps.every(g => unique(g, center))
    || !unique([...v.base, ...v.steps.flat()], center)
    || !Array.isArray(v.target) || v.target.length !== 2 || !v.target.every(Number.isSafeInteger)
    || v.target[0] <= 0 || v.target[0] > v.target[1]) fail();
  const { id, from, until, extra, operators, base, steps, target, ul } = v;
  if (!ul || typeof ul.id !== 'string' || !/^[A-Z0-9-]{3,42}$/.test(ul.id) || ul.id === id
    || !utc(ul.from) || !utc(ul.until) || ul.until <= ul.from
    || !Number.isFinite(ul.north) || ul.north <= 0 || ul.north >= 90
    || !unique(ul.one, center) || !unique(ul.two, center) || !ul.one.includes(extra)
    || !ul.one.every(c => ul.two.includes(c))) fail();
  return { id, from, until, extra, operators, base, steps, target,
    ul: { id: ul.id, from: ul.from, until: ul.until, north: ul.north, one: ul.one, two: ul.two } };
}

export function activeUpdate(update: GdpUpdate | undefined, icao: string, at: number) {
  if (!update || !['CYYZ', 'CYUL'].includes(icao)) return;
  const { id, from, until } = update.ul;
  if (icao === 'CYUL' && at >= Date.parse(from) && at < Date.parse(until)) return { ...update, id, from, until };
  // The general directive can still require the extra centre after the local trial has ended.
  return at >= Date.parse(update.from) && at < Date.parse(update.until) ? update : undefined;
}

export const distanceTrial = (u?: GdpUpdate) => !!u && u.id === u.ul.id;
const name = (s?: string | null) => (s ?? '').trim().replace(/^tier\s*/i, '').toUpperCase();
export const isFirst = (s?: string | null) => name(s) === '1';
export const isTrialTier = (s?: string | null) => isFirst(s) || name(s) === '2';
const isSecond = (s: string) => /^2(?:[.]\d+|\+)?$/.test(name(s));
export const isAll = (s: string) => name(s) === 'ALL';
export const comparisonTier = (s: string) => isSecond(s) || isAll(s);
export const programKey = (start: number, end: number) => [start, end].join('/');
export function publishedTiers(original: GdpTier[], icao: string, update?: GdpUpdate): GdpTier[] {
  if (!update) return original;
  if (icao === 'CYUL' && distanceTrial(update)) return [
    { name: 'Tier 1', scope: update.ul.one.join(' ') }, { name: 'Tier 2', scope: update.ul.two.join(' ') },
    { name: 'ALL', scope: 'ALL' }, ...original.filter(t => !isTrialTier(t.name) && !isAll(t.name)),
  ];
  if (icao === 'CYUL') return original.map(t => isFirst(t.name) && !parseScope(t.scope).centers.has(update.extra)
    ? { ...t, scope: (t.scope + ' ' + update.extra).trim() } : t);
  if (icao !== 'CYYZ') return original;
  const combined = [...update.base];
  const family = [{ name: 'Tier 2', scope: combined.join(' ') }];
  update.steps.forEach((add, i) => {
    combined.push(...add);
    family.push({ name: 'Tier 2.' + (i + 1), scope: combined.join(' ') });
  });
  return [...original.filter(t => !isSecond(t.name) && !isAll(t.name)), ...family,
    original.find(t => isAll(t.name)) ?? { name: 'ALL', scope: 'ALL' }];
}

// Keep an advisory's supplied facilities intact. An explicitly labelled Tier 1 with a missing
// mandatory centre needs a visible correction, even when it differs from the saved preset.
export function datedAdvisory(a: Advisory, standing: GdpTier[], icao: string, configuration?: GdpUpdate) {
  const update = activeUpdate(configuration, icao, Date.parse(a.start));
  const tiers = publishedTiers(standing, icao, update);
  const result = advisoryProgram(a, tiers);
  const claimed = tierFor(a.tier, tiers.map(t => t.name));
  if (icao === 'CYUL' && update && isFirst(claimed) && !parseScope(result.scopeText).centers.has(update.extra)) {
    result.tier = claimed;
  }
  return result;
}

const words = (s: string) => [...new Set(s.toUpperCase().split(/[\s,;/]+/).filter(Boolean))].sort().join(' ');
export const sameScope = (a: string, b: string) => words(a) === words(b);

// Remember whether a saved scope followed a preset. Never silently rewrite a pasted advisory or custom list.
export function formScope(form: { tier: string | null; scopeText: string; adv?: unknown; followTier?: boolean },
  current: GdpTier[], original: GdpTier[], icao: string, update?: GdpUpdate) {
  const preset = current.find(t => t.name === form.tier)?.scope;
  const old = original.find(t => t.name === form.tier)?.scope;
  const follows = form.followTier ?? (!form.adv && old != null && sameScope(old, form.scopeText));
  const retired = !!current.length && icao === 'CYYZ' && !!form.tier && isSecond(form.tier) && !preset;
  const text = follows && preset != null ? preset : form.scopeText;
  const missing = !!update && icao === 'CYUL' && isFirst(form.tier) && !parseScope(text).centers.has(update.extra);
  const edited = preset != null && !sameScope(text, preset);
  return { text, retired, missing, edited, preset, follows };
}

export type Latitude = (origin: string) => number | undefined;
export interface DispatchFlight { acid: string; origin: string; etd: string; eta: string; unverified: boolean }
export const flightRef = (f: { acid: string; origin: string }) => (f.acid.trim() + ' ' + f.origin.trim()).toUpperCase();
export const dispatchLine = (f: DispatchFlight) => [flightRef(f), f.etd, f.eta].join(' ');
export function northernRule(limit: number, latitude: Latitude, confirmed: DispatchFlight[]) {
  const manual = new Set(confirmed.map(flightRef));
  return (f: { acid: string; origin: string }) => {
    const lat = latitude(f.origin.trim().toUpperCase());
    return lat == null ? manual.has(flightRef(f)) : lat > limit;
  };
}

// Customer emails use UTC clock times. Associate the ETA with the program, including a UTC midnight crossing.
export function dispatchList(text: string, start: number, end: number, limit: number, latitude: Latitude) {
  const valid: DispatchFlight[] = [], invalid: number[] = [], south: number[] = [], outside: number[] = [];
  const seen = new Set<string>();
  const clock = (s: string) => /^(?:[01]\d|2[0-3])[0-5]\d$/.test(s);
  const day = 86400_000;
  text.toUpperCase().split(/\r?\n/).forEach((line, i) => {
    if (!line.trim() || /^\s*ACID\b.*\bETD\b.*\bETA\b/.test(line)) return;
    const [acid, origin, dep, arr, extra] = line.trim().split(/[\s,;|]+/);
    const etd = dep?.replace(':', '').replace(/Z$/, ''), eta = arr?.replace(':', '').replace(/Z$/, '');
    if (!/^[A-Z0-9]{2,7}$/.test(acid) || !/^[A-Z][A-Z0-9]{3}$/.test(origin) || !clock(etd) || !clock(eta) || extra) {
      invalid.push(i + 1); return;
    }
    const lat = latitude(origin);
    if (lat != null && lat <= limit) { south.push(i + 1); return; }
    let time = Math.floor(start / day) * day + (+eta.slice(0, 2) * 60 + +eta.slice(2)) * 60_000;
    if (time < start) time += day;
    if (time >= end) { outside.push(i + 1); return; }
    const row = { acid, origin, etd, eta, unverified: lat == null };
    if (seen.has(dispatchLine(row))) return;
    if (valid.some(f => f.acid === acid)) { invalid.push(i + 1); return; }
    seen.add(dispatchLine(row)); valid.push(row);
  });
  return { valid, invalid, south, outside };
}

export interface Scenario {
  scopeName: string; controlled: number; avgDelay: number | null; maxDelay: number; incomplete?: boolean;
}
export function targetStatus(s: Scenario, range: GdpUpdate['target']) {
  if (s.incomplete || !s.controlled || s.avgDelay == null || !Number.isFinite(s.avgDelay)) return 'unknown';
  return s.avgDelay < range[0] ? 'below' : s.avgDelay > range[1] ? 'above' : 'inside';
}
// Compare the ordered family only. ALL is a separate reference, never an automatic next step.
// Do not jump past missing data or widen a scope just to increase average delay.
export function firstMatch<T extends Scenario>(rows: T[], range: GdpUpdate['target']): T | null {
  for (const row of rows) {
    if (!isSecond(row.scopeName)) continue;
    const status = targetStatus(row, range);
    if (status === 'inside') return row;
    if (status !== 'above') break;
  }
  return null;
}
export function comparePrograms(d: DemandAirport, params: GdpParams, tiers: GdpTier[]): Scenario[] {
  return tiers.filter(t => comparisonTier(t.name)).map(t => {
    const r = modelGdp(d, { ...params, scope: parseScope(t.scope) });
    return { scopeName: t.name, controlled: r.controlled, avgDelay: r.avgDelay, maxDelay: r.maxDelay,
      incomplete: r.warnings.some(w => w.code === 'unplaced') };
  });
}
