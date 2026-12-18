import { ceilingOf } from '../../shared/flightcat';
import type { CatResult, Conditions, TafGroup, Token, Wind } from '../../shared/types';
import type { Summary } from '../overview';
import { fresh, z } from './model';

export type WxSlot = {
  at: number;
  main: string;
  conditional: string;
  hazard: boolean;
  possible: boolean;
  missing: boolean;
};

const quarter = 15 * 60_000;
const pad = (n: number, width = 3) => String(n).padStart(width, '0');

function wind(w?: Wind | null) {
  if (!w || w.missing) return '';
  if (w.calm) return '00000KT';
  const dir = w.variable ? 'VRB' : w.dir == null ? '///' : pad(w.dir);
  const sector = w.varFrom != null && w.varTo != null ? ' ' + pad(w.varFrom) + 'V' + pad(w.varTo) : '';
  return dir + pad(w.speed, 2) + (w.gust == null ? '' : 'G' + pad(w.gust, 2)) + 'KT' + sector;
}

// Screening cues for a NOM, never an AAR adjustment. Use the call briefing's
// visibility, ceiling, winter, convection and wind thresholds. Also retain
// heavy rain, hail, ash, sand/dust storms and explicitly coded wind shear.
function conditions(c: Partial<Conditions>, tokens: Token[], cat?: CatResult) {
  const clouds = c.clouds ?? [];
  const ceiling = ceilingOf(clouds);
  const layers = clouds.filter(l => l.type === 'CB' ||
    (['BKN', 'OVC', 'VV'].includes(l.cover) && (l.baseFt == null || l.baseFt === ceiling)));
  const shear = tokens.find(t => /^(?:LLWS|WS\d{3}\/(?:\d{3}|VRB)\d{2,3}KT)$/.test(t.text))?.text;
  const vis = c.vis;
  const alert = (vis?.sm != null && !vis.plus && vis.sm <= 3) || (ceiling != null && ceiling <= 1000) ||
    (!c.wind?.missing && Math.max(c.wind?.speed ?? 0, c.wind?.gust ?? 0) >= 25) ||
    !!c.wx?.some(w => /SN|FZ|PL|IC|SG|TS|SQ|FC|GR|GS|VA|SS|DS|^\+(?:SH)?RA/.test(w)) ||
    clouds.some(l => l.type === 'CB') || !!shear;
  const text = [
    cat?.cat && (vis?.sm != null || ceiling != null) ? cat.cat + (cat.partial ? '?' : '') : '',
    wind(c.wind), vis?.raw, ...(c.wx ?? []), c.nsw && 'NSW',
    ...layers.map(l => l.cover + (l.baseFt == null ? '///' : pad(l.baseFt / 100)) + (l.type ?? '')),
    shear,
  ].filter(Boolean).join(' ');
  return { text, alert };
}

export function observe(row: Summary | undefined): string {
  const m = row?.v.metar;
  if (!row || !m || !fresh(row, 'METAR') || row.v.metarStale || m.station !== row.v.icao ||
    !Number.isFinite(Date.parse(m.time)) || m.errors.includes('missing observation time')) return '';
  const { text } = conditions(m, m.tokens, m.cat);
  return text ? `${m.type} ${z(m.time)} · ${text}` : '';
}

function overlay(g: TafGroup) {
  // An overlay only states the elements that change. A wind-only TEMPO
  // must not repeat an inherited low ceiling as a second weather risk.
  const c = g.stated;
  const explicit = (c.vis && (c.clouds || c.cavok)) ||
    g.cat.drivers.some(d => d === 'vis' ? !!c.vis : !!c.clouds);
  const detail = conditions(c, g.tokens, explicit ? g.cat : undefined);
  const kind = g.kind === 'PROB' ? 'PROB' + (g.prob ?? '') + (g.probTempo ? ' TEMPO' : '') : g.kind;
  // A cloud-only improvement (e.g. SCT020) can remove a prevailing ceiling.
  const changes = detail.text || g.tokens.filter(t => t.kind === 'cloud').map(t => t.text).join(' ');
  const text = `${kind} ${z(g.from)}–${z(g.to)} ${changes}`.trim();
  return { text, alert: detail.alert };
}

/** Half-open UTC intervals. Inspect every intersecting group, including a
 * minute-specific FM within a quarter. Require uninterrupted TAF coverage.
 * During BECMG either endpoint may still affect the slot. */
export function wxSlots(row: Summary | undefined, start: number, count: number): WxSlot[] {
  if (!Number.isFinite(start) || !Number.isSafeInteger(count) || count < 1) return [];
  const taf = row && fresh(row, 'TAF') && !row.v.tafExpired ? row.v.taf : null;
  const slots = Array.from({ length: count }, (_, i) => ({
    at: start + i * quarter, main: '', conditional: '', hazard: false, possible: false, missing: true,
  }));
  if (!taf || taf.station !== row?.v.icao || taf.errors.length || !Number.isFinite(Date.parse(taf.issued))) return slots;
  const begin = Date.parse(taf.validFrom), end = Date.parse(taf.validTo);
  if (!(begin < end) || taf.groups.some(g => !(Date.parse(g.from) < Date.parse(g.to)))) return slots;
  const segments = taf.prevailing.map(s => {
    const group = taf.groups[s.groupIdx];
    const from = Date.parse(s.from), to = Date.parse(s.to);
    const detail = conditions(s.cond, group?.tokens ?? [], s.cat);
    const prefix = s.transition && from < to ? `BECMG ${z(from)}–${z(to)} `
      : group?.kind === 'FM' && from < to ? `FM ${z(from)} ` : '';
    return { from, to, ...detail, prefix, transition: s.transition };
  });
  const overlays = taf.groups.filter(g => g.kind === 'TEMPO' || g.kind === 'PROB')
    .map(g => ({ from: Date.parse(g.from), to: Date.parse(g.to), ...overlay(g) }));

  return slots.map(slot => {
    const { at } = slot;
    const until = at + quarter;
    if (at < begin || until > end) return slot;
    const main: string[] = [];
    let through = at, hazard = false;
    for (const [i, s] of segments.entries()) {
      if (!(s.from < until && s.to > at)) continue;
      if (!s.text || Math.max(s.from, at) !== through) return slot;
      const before = s.transition ? segments[i - 1] : undefined;
      if (before && before.to === s.from) {
        if (!main.length) main.push(before.text);
        hazard ||= before.alert;
      }
      main.push(s.prefix + s.text);
      hazard ||= s.alert;
      through = Math.min(s.to, until);
    }
    if (through !== until) return slot;
    const groups = overlays.filter(g => g.from < until && g.to > at);
    return {
      at, main: main.join(' → '), conditional: groups.map(g => g.text).join(' · '),
      hazard, possible: groups.some(g => g.alert), missing: false,
    };
  });
}
