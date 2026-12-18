import { useEffect, useRef, useState } from 'react';
import { HOUR } from '../overview';
import { HUBS } from '../store';
import { type L, when, z } from './model';
import { callWindow } from './schedule';

// Times are epoch milliseconds. A blank main is missing TAF coverage. Within a
// covered slot a blank conditional means no TEMPO / PROB, not missing weather.
type Slot = { at: number; demand: number | null; fsm: number | null; main: string; conditional: string };
export type BaselineRow = { id: string; config: string; slots: Slot[] };
export type Snapshot = { at: number; call: number | null; rows: BaselineRow[] };
const step = HOUR / 4;
const keyOf = (demo: boolean) => 'vigie.shift.impact.v1.' + (demo ? 'demo' : 'live');
const validTime = (at: number) => Number.isSafeInteger(at) && at > 0 && at < 8.64e15;
const quantity = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
const code = (v: unknown) => typeof v === 'string' && v.length <= 512 ? v.trim() : '';

function quarters(slots: Slot[]) {
  const unique = new Map<number, Slot | null>();
  for (const slot of slots) {
    if (slot && validTime(slot.at) && slot.at % step === 0)
      unique.set(slot.at, unique.has(slot.at) ? null : slot);
  }
  return unique;
}

// Copy only the four hubs' operational fields. Never serialize a source row,
// live feed, manual plan, ATIS text, notes or briefing draft.
export function snapshot(rows: BaselineRow[], at: number, manual = false): Snapshot | null {
  if (!validTime(at) || !Array.isArray(rows)) return null;
  const call = manual ? null : callWindow(at).last;
  // The provider ticks every 15 seconds. Capture the actual first available
  // observation within the scheduled minute, never on a late wake or login.
  if (call !== null && at - call >= 60_000) return null;
  const start = Math.floor(at / step) * step;
  const clean: BaselineRow[] = [];
  for (const id of HUBS) {
    const source = rows.find(row => row?.id === id);
    if (!source || !Array.isArray(source.slots)) continue;
    const config = code(source.config);
    const slots: Slot[] = [];
    for (const s of quarters(source.slots).values()) {
      if (!s || s.at < start || s.at >= start + 12 * HOUR) continue;
      // Missing/malformed overlay input cannot establish "no conditional WX".
      const main = typeof s.conditional === 'string' && s.conditional.length <= 512 ? code(s.main) : '';
      slots.push({ at: s.at, demand: quantity(s.demand), fsm: quantity(s.fsm),
        main, conditional: main ? code(s.conditional) : '' });
    }
    if (config || slots.some(s => s.demand !== null || s.fsm !== null || s.main)) clean.push({ id, config, slots });
  }
  return clean.length ? { at, call, rows: clean } : null;
}

// Missing a scheduled call invalidates an older automatic point. A manual
// mark has its own visible time and can be retained for the 12-hour horizon.
export function currentPoint(point: Snapshot | null, now: number): Snapshot | null {
  if (!point || point.at > now || !validTime(now)) return null;
  if (point.call === null) return now - point.at < 12 * HOUR ? point : null;
  return point.call === callWindow(now).last ? point : null;
}

export function restorePoint(raw: string | null, now: number): Snapshot | null {
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as Snapshot;
    const copy = snapshot(saved.rows, saved.at, saved.call === null);
    return copy && copy.call === saved.call ? currentPoint(copy, now) : null;
  } catch {
    return null;
  }
}

type Local = { key: string; point: Snapshot | null; volatile: boolean };

export function useImpactHistory(rows: BaselineRow[], now: number, ready: boolean, demo: boolean) {
  const key = keyOf(demo);
  const [state, set] = useState<Local>();
  const skip = useRef<number | null>(null);

  useEffect(() => {
    function clear() {
      // Do not recreate data during the same minute as a settings reset.
      skip.current = callWindow(Date.now()).last;
      set({ key, point: null, volatile: false });
    }
    function reset() {
      clear();
      try {
        localStorage.removeItem(keyOf(false));
        localStorage.removeItem(keyOf(true));
      } catch { set({ key, point: null, volatile: true }); }
    }
    function update(e: StorageEvent) {
      if (e.key !== key && e.key !== null) return;
      if (!e.newValue) clear();
      else if (ready) set({ key, point: restorePoint(e.newValue, Date.now()), volatile: false });
    }
    if (ready) {
      try {
        const point = restorePoint(localStorage.getItem(key), Date.now());
        set(previous => previous?.key === key && previous.volatile ? previous : { key, point, volatile: false });
      } catch {
        set(previous => ({ key, point: previous?.key === key ? previous.point : null, volatile: true }));
      }
    }
    window.addEventListener('storage', update);
    window.addEventListener('vigie:reset-shift', reset);
    return () => {
      window.removeEventListener('storage', update);
      window.removeEventListener('vigie:reset-shift', reset);
    };
  }, [key, ready]);

  function save(point: Snapshot) {
    let volatile = false;
    try {
      // Another tab may already have marked this call before its storage
      // event arrives. Only an explicit mark may replace that observation.
      if (point.call !== null) {
        const existing = restorePoint(localStorage.getItem(key), point.at);
        if (existing && existing.at >= point.call) {
          set({ key, point: existing, volatile: false });
          return;
        }
      }
      localStorage.setItem(key, JSON.stringify(point));
    }
    catch { volatile = true; }
    set({ key, point, volatile });
  }

  useEffect(() => {
    if (!ready || state?.key !== key) return;
    const call = callWindow(now).last;
    if (now - call >= 60_000 || skip.current === call || (state.point && state.point.at >= call)) return;
    const point = snapshot(rows, Date.now());
    if (point?.call === call) save(point);
  }, [state, key, now, ready, rows]);

  const mark = () => {
    if (!ready || state?.key !== key) return;
    const point = snapshot(rows, Date.now(), true);
    if (point) save(point);
  };
  // A manual click can be a few seconds ahead of the provider's last tick.
  const baseline = ready && state?.key === key && state.point
    ? currentPoint(state.point, Math.max(state.point.at, now)) : null;
  return { baseline, mark, volatile: state?.key === key && state.volatile };
}

type Pair = { at: number; old: Slot; next: Slot };
// Use explicit FM/BECMG/TEMPO/PROB timing, including minute-specific changes
// within the same quarter-hour. Do not match repeated or ambiguous events.
function timedGroups(pairs: Pair[], field: 'main' | 'conditional', side: 'old' | 'next') {
  const times = new Map<string, string>();
  for (const p of pairs) {
    for (const group of p[side][field].split(/ [→·] /)) {
      const m = /^(FM|BECMG|TEMPO|PROB\d{2}(?: TEMPO)?) (\d{4}Z(?:–\d{4}Z)?) (.+)$/.exec(group);
      if (!m) continue;
      const id = m[1] + ' ' + m[3];
      times.set(id, times.has(id) && times.get(id) !== m[2] ? '' : m[2]);
    }
  }
  return times;
}

function weatherChange(pairs: Pair[], field: 'main' | 'conditional', stamp: (at: number) => string, l: L) {
  const changed = pairs.filter(p => p.old[field] !== p.next[field]);
  if (!changed.length) return '';
  const label = field === 'main' ? 'TAF' : l('TAF conditional', 'TAF conditionnel');
  if (pairs.at(-1)!.at - pairs[0].at === step * (pairs.length - 1)) {
    const updated = timedGroups(pairs, field, 'next');
    for (const [group, time] of timedGroups(pairs, field, 'old')) {
      const next = updated.get(group);
      if (time && next && next !== time) return label + ' · ' + group + ' · ' + time + ' → ' + next;
    }
  }
  // Only compare starts inside contiguous, shared coverage. The first slot
  // after a gap (or at the horizon edge) is not evidence of a shifted onset.
  const starts = (side: 'old' | 'next') => pairs.filter((p, i) => i && p[side][field] &&
    p.at === pairs[i - 1].at + step && p[side][field] !== pairs[i - 1][side][field]);
  const before = starts('old'), after = starts('next');
  for (const p of before) {
    const value = p.old[field];
    const matches = after.filter(q => q.next[field] === value);
    if (matches.length !== 1 || before.filter(q => q.old[field] === value).length !== 1) continue;
    const next = matches[0];
    if (next.at === p.at || Math.abs(pairs.indexOf(next) - pairs.indexOf(p)) * step !== Math.abs(next.at - p.at)) continue;
    return label + ' · ' + value + ' · ' + stamp(p.at) + ' → ' + stamp(next.at);
  }
  const first = changed[0];
  const none = l('none', 'aucun');
  return label + ' · ' + stamp(first.at) + ' · ' + (first.old[field] || none) + ' → ' + (first.next[field] || none);
}

// One representative change per measure. Compare matching UTC quarter-hours,
// never array positions, partial totals or the same clock time on another day.
export function changes(previous: BaselineRow | undefined, current: BaselineRow, from: number, until: number, l: L): string[] {
  const unavailable = l('Comparison unavailable', 'Comparaison indisponible');
  if (!previous || previous.id !== current.id || !validTime(from) || !validTime(until) || until <= from)
    return [unavailable];
  const lines: string[] = [];
  const missing: string[] = [];
  const start = Math.floor(from / step) * step;
  const expected = Math.ceil((until - start) / step);
  const stamp = Math.floor(start / (24 * HOUR)) === Math.floor((until - 1) / (24 * HOUR)) ? z : when;
  const old = quarters(previous.slots);
  const pairs: Pair[] = [];
  for (const next of quarters(current.slots).values()) {
    if (!next) continue;
    const earlier = old.get(next.at);
    if (earlier && next.at >= start && next.at < until) pairs.push({ at: next.at, old: earlier, next });
  }
  pairs.sort((a, b) => a.at - b.at);
  if (!previous.config || !current.config) missing.push('RWY');
  else if (previous.config !== current.config) lines.push('RWY · ' + previous.config + ' → ' + current.config);

  let partial = false;
  for (const field of ['demand', 'fsm'] as const) {
    const label = field === 'fsm' ? 'AAR FSM' : l('Demand', 'Demande');
    const comparable = pairs.filter(p => quantity(p.old[field]) !== null && quantity(p.next[field]) !== null);
    if (!comparable.length) missing.push(label);
    else if (comparable.length < expected) partial = true;
    const changed = comparable.filter(p => p.old[field] !== p.next[field]);
    if (!changed.length) continue;
    const delta = (p: Pair) => Math.abs(p.next[field]! - p.old[field]!);
    const largest = changed.reduce((a, b) => delta(b) > delta(a) ? b : a);
    const count = changed.length > 1 ? ' · ' + changed.length + l(' intervals', ' intervalles') : '';
    lines.push(label + ' · ' + stamp(largest.at) + ' · ' + largest.old[field] + ' → ' + largest.next[field] + count);
  }
  const wx = pairs.filter(p => p.old.main && p.next.main);
  if (!wx.length) missing.push('TAF');
  for (const field of ['main', 'conditional'] as const) {
    const detail = weatherChange(wx, field, stamp, l);
    if (detail) lines.push(detail);
  }
  if (missing.length) lines.push(unavailable + ' · ' + missing.join(', '));
  if (partial || (wx.length && wx.length < expected)) lines.push(l('Partial coverage', 'Couverture partielle'));
  return lines;
}
