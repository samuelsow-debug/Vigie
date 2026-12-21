// TAF parser: groups (BASE, FM, BECMG, TEMPO, PROBnn [TEMPO]) and a prevailing timeline.
// Temporary and probabilistic groups are never merged into the prevailing timeline.
import { categorize, ceilingOf } from './flightcat';
import { isWx, parseCloud, parseVis, parseWind, parseWindVar } from './elements';
import { normaliseRaw, tokenize } from './metar';
import { resolveDayTime } from './time';
import type { Conditions, Taf, TafGroup, TafGroupKind, TafSegment, Token } from './types';

const emptyCond = (): Conditions => ({ wind: null, vis: null, wx: [], clouds: [], ceilingFt: null, cavok: false });

function mergeCond(base: Conditions, stated: Partial<Conditions>, replaceAll: boolean): Conditions {
  if (replaceAll) {
    const c: Conditions = { ...emptyCond(), ...stated, wx: stated.wx ?? [], clouds: stated.clouds ?? [] } as Conditions;
    // FM groups that omit an element inherit nothing for wx; but keep wind/vis/clouds if not stated (rare, defensive)
    if (!stated.wind) c.wind = base.wind;
    if (!stated.vis) c.vis = base.vis;
    if (!stated.clouds) c.clouds = stated.cavok ? [] : base.clouds; // [] = SKC / NSC / CLR: a clear sky, not "not stated"
    c.ceilingFt = ceilingOf(c.clouds);
    return c;
  }
  const c: Conditions = {
    wind: stated.wind ?? base.wind,
    vis: stated.vis ?? base.vis,
    wx: stated.nsw ? [] : stated.wx && stated.wx.length ? stated.wx : base.wx,
    clouds: stated.clouds ?? (stated.cavok ? [] : base.clouds),
    ceilingFt: null,
    cavok: stated.cavok ?? false,
    ...(stated.shear ?? base.shear ? { shear: stated.shear ?? base.shear } : {}),
  };
  if (stated.cavok) c.vis = { sm: 6.2, plus: true, minus: false, raw: 'CAVOK' };
  c.ceilingFt = ceilingOf(c.clouds);
  return c;
}

interface RawGroup {
  kind: TafGroupKind;
  prob?: number;
  probTempo?: boolean;
  fromTok?: string; // DDHHMM (FM) or DDHH/DDHH
  periodTok?: string;
  toks: Array<{ text: string; start: number; end: number }>;
  headerToks: Array<{ text: string; start: number; end: number }>;
}

export function parseTaf(rawIn: string, ref: Date = new Date()): Taf | null {
  const raw = normaliseRaw(rawIn);
  const toks = tokenize(raw);
  const errors: string[] = [];
  let i = 0;
  let amended = false, corrected = false;
  if (toks[i]?.text === 'TAF') i++;
  while (toks[i] && /^(AMD|COR)$/.test(toks[i].text)) { if (toks[i].text === 'AMD') amended = true; else corrected = true; i++; }
  const station = toks[i]?.text;
  if (!station || !/^[A-Z][A-Z0-9]{3}$/.test(station)) return null;
  i++;
  const it = toks[i] && /^(\d{2})(\d{2})(\d{2})Z$/.exec(toks[i].text);
  if (!it) return null;
  const issued = resolveDayTime(Number(it[1]), Number(it[2]), Number(it[3]), ref);
  i++;
  const vt = toks[i] && /^(\d{2})(\d{2})\/(\d{2})(\d{2})$/.exec(toks[i].text);
  if (!vt) return null;
  const validFrom = resolveDayTime(Number(vt[1]), Number(vt[2]), 0, issued);
  const validTo = resolveDayTime(Number(vt[3]), Number(vt[4]), 0, validFrom);
  if (validTo <= validFrom) errors.push('validity end not after start');
  i++;
  // "TAF AMD CYXX 201530Z 2015/2112 CNL": no forecast at all, never an empty (clear) one
  if (toks[i]?.text === 'CNL') return {
    raw, station, issued: issued.toISOString(), validFrom: validFrom.toISOString(), validTo: validTo.toISOString(),
    amended, corrected, cancelled: true, groups: [], prevailing: [], remarks: '', errors: ['TAF cancelled'],
  };

  const periodToDates = (p: string): [Date, Date] | null => {
    const m = /^(\d{2})(\d{2})\/(\d{2})(\d{2})$/.exec(p);
    if (!m) return null;
    const a = resolveDayTime(Number(m[1]), Number(m[2]), 0, validFrom);
    const b = resolveDayTime(Number(m[3]), Number(m[4]), 0, a);
    return [a, b];
  };

  // Split into groups (the BASE group carries the TAF header tokens for display)
  const groups: RawGroup[] = [{ kind: 'BASE', toks: [], headerToks: toks.slice(0, i) }];
  let remarks = '';
  for (; i < toks.length; i++) {
    const s = toks[i].text;
    if (s === 'RMK') { remarks = raw.slice(toks[i].start + 4).trim(); break; }
    let m = /^FM(\d{6})$/.exec(s);
    if (m) { groups.push({ kind: 'FM', fromTok: m[1], toks: [], headerToks: [toks[i]] }); continue; }
    if (s === 'BECMG' || s === 'TEMPO') {
      const g: RawGroup = { kind: s, toks: [], headerToks: [toks[i]] };
      if (toks[i + 1] && /^\d{4}\/\d{4}$/.test(toks[i + 1].text)) { g.periodTok = toks[i + 1].text; g.headerToks.push(toks[i + 1]); i++; }
      // PROBxx TEMPO: merge into previous PROB group
      const prev = groups[groups.length - 1];
      if (s === 'TEMPO' && prev.kind === 'PROB' && !prev.periodTok && prev.toks.length === 0) {
        prev.probTempo = true; prev.periodTok = g.periodTok; prev.headerToks.push(...g.headerToks); continue;
      }
      groups.push(g);
      continue;
    }
    m = /^PROB(\d{2})$/.exec(s);
    if (m) {
      const g: RawGroup = { kind: 'PROB', prob: Number(m[1]), toks: [], headerToks: [toks[i]] };
      if (toks[i + 1] && /^\d{4}\/\d{4}$/.test(toks[i + 1].text)) { g.periodTok = toks[i + 1].text; g.headerToks.push(toks[i + 1]); i++; }
      groups.push(g);
      continue;
    }
    groups[groups.length - 1].toks.push(toks[i]);
  }

  // Parse elements of each group
  const parsedStated = groups.map(g => {
    const stated: Partial<Conditions> = {};
    const tokens: Token[] = g.headerToks.map(t => ({ ...t, kind: t.text.includes('/') ? 'period' : /^\d{6}Z$/.test(t.text) ? 'time' : /^[A-Z][A-Z0-9]{3}$/.test(t.text) && t.text !== 'TAF' && t.text !== 'BECMG' && t.text !== 'TEMPO' && !/^PROB/.test(t.text) ? 'station' : 'group' }) as Token);
    const wx: string[] = [];
    const clouds = [] as NonNullable<Conditions['clouds']>;
    for (let k = 0; k < g.toks.length; k++) {
      const t = g.toks[k];
      const s = t.text;
      const w = !stated.wind && parseWind(s);
      if (w) { stated.wind = w; tokens.push({ ...t, kind: 'wind' }); continue; }
      const wv = parseWindVar(s);
      if (wv && stated.wind) { stated.wind.varFrom = wv[0]; stated.wind.varTo = wv[1]; tokens.push({ ...t, kind: 'windvar' }); continue; }
      if (s === 'CAVOK') { stated.cavok = true; stated.vis = { sm: 6.2, plus: true, minus: false, raw: 'CAVOK' }; tokens.push({ ...t, kind: 'vis' }); continue; }
      if (!stated.vis) {
        const v = parseVis(s, g.toks[k + 1]?.text);
        if (v) {
          stated.vis = v.vis;
          if (v.consumed === 2) { tokens.push({ text: `${s} ${g.toks[k + 1].text}`, start: t.start, end: g.toks[k + 1].end, kind: 'vis' }); k++; }
          else tokens.push({ ...t, kind: 'vis' });
          continue;
        }
      }
      if (s === 'NSW') { stated.nsw = true; tokens.push({ ...t, kind: 'wx' }); continue; }
      const c = parseCloud(s);
      if (c) { if (c.cover !== 'NSC' && c.cover !== 'SKC' && c.cover !== 'CLR') clouds.push(c); else clouds.length = 0; tokens.push({ ...t, kind: 'cloud' }); if (c.cover === 'NSC' || c.cover === 'SKC' || c.cover === 'CLR') (stated as { clearSky?: boolean }).clearSky = true; continue; }
      if (/^WS\d{3}\/(?:\d{3}|VRB)\d{2,3}(?:G\d{2,3})?KT$/.test(s)) { stated.shear = s; tokens.push({ ...t, kind: 'wind' }); continue; }
      if (isWx(s)) { wx.push(s); tokens.push({ ...t, kind: 'wx' }); continue; }
      tokens.push({ ...t, kind: 'other' });
    }
    if (wx.length) stated.wx = wx;
    if (clouds.length || (stated as { clearSky?: boolean }).clearSky) stated.clouds = clouds;
    return { stated, tokens };
  });

  // Group times
  const nextChangeAfter = (idx: number): Date => {
    for (let k = idx + 1; k < groups.length; k++) {
      if (groups[k].kind === 'FM') {
        const f = groups[k].fromTok!;
        return resolveDayTime(Number(f.slice(0, 2)), Number(f.slice(2, 4)), Number(f.slice(4, 6)), validFrom);
      }
    }
    return validTo;
  };

  const out: TafGroup[] = [];
  let prevailing: ReturnType<typeof emptyCond> = emptyCond();
  const segments: TafSegment[] = [];
  const pushSeg = (from: Date, to: Date, cond: Conditions, groupIdx: number, transition = false) => {
    if (to <= from) return;
    segments.push({ from: from.toISOString(), to: to.toISOString(), cond, cat: categorize(cond), groupIdx, ...(transition ? { transition } : {}) });
  };

  // Walk groups in order to build prevailing state
  let segStart = validFrom;
  let segCond = emptyCond();
  let segGroup = 0;
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    const { stated, tokens } = parsedStated[gi];
    let from = validFrom, to = validTo;
    let cond: Conditions;
    if (g.kind === 'BASE') {
      cond = mergeCond(emptyCond(), stated, true);
      prevailing = cond;
      from = validFrom; to = nextChangeAfter(gi);
      segStart = validFrom; segCond = cond; segGroup = out.length;
    } else if (g.kind === 'FM') {
      const f = g.fromTok!;
      from = resolveDayTime(Number(f.slice(0, 2)), Number(f.slice(2, 4)), Number(f.slice(4, 6)), validFrom);
      to = nextChangeAfter(gi);
      cond = mergeCond(prevailing, stated, true);
      pushSeg(segStart, from, segCond, segGroup);
      prevailing = cond;
      segStart = from; segCond = cond; segGroup = out.length;
    } else if (g.kind === 'BECMG') {
      const p = g.periodTok ? periodToDates(g.periodTok) : null;
      if (!p) { errors.push(`BECMG without period (group ${gi})`); continue; }
      [from, to] = p;
      cond = mergeCond(prevailing, stated, false);
      pushSeg(segStart, from, segCond, segGroup);
      pushSeg(from, to, cond, out.length, true);
      prevailing = cond;
      segStart = to; segCond = cond; segGroup = out.length;
    } else {
      // TEMPO / PROB: overlays, merged onto the prevailing state at their start for depiction only
      const p = g.periodTok ? periodToDates(g.periodTok) : null;
      if (!p) { errors.push(`${g.kind} without period (group ${gi})`); continue; }
      [from, to] = p;
      cond = mergeCond(prevailing, stated, false);
    }
    out.push({
      idx: out.length,
      kind: g.kind,
      ...(g.prob ? { prob: g.prob } : {}),
      ...(g.probTempo ? { probTempo: true } : {}),
      from: from.toISOString(),
      to: to.toISOString(),
      raw: [...g.headerToks, ...g.toks].map(t => t.text).join(' '),
      stated,
      cond,
      cat: categorize(cond),
      tokens,
    });
  }
  pushSeg(segStart, validTo, segCond, segGroup);
  // Map segment groupIdx (raw group index) to output idx (identical unless groups were skipped)
  return {
    raw,
    station,
    issued: issued.toISOString(),
    validFrom: validFrom.toISOString(),
    validTo: validTo.toISOString(),
    amended,
    corrected,
    groups: out,
    prevailing: segments,
    remarks,
    errors,
  };
}

/** Prevailing conditions at time t (null outside validity). */
export function prevailingAt(taf: Taf, t: Date | string): TafSegment | null {
  const x = typeof t === 'string' ? Date.parse(t) : t.getTime();
  return taf.prevailing.find(s => Date.parse(s.from) <= x && x < Date.parse(s.to)) ?? null;
}

/** Temporary / probabilistic groups active at time t. */
export function overlaysAt(taf: Taf, t: Date | string): TafGroup[] {
  const x = typeof t === 'string' ? Date.parse(t) : t.getTime();
  return taf.groups.filter(g => (g.kind === 'TEMPO' || g.kind === 'PROB') && Date.parse(g.from) <= x && x < Date.parse(g.to));
}

/** Multi-line display: one group per line, as forecasters write them. */
export function tafLines(taf: Taf): Array<{ text: string; groupIdx: number | null }> {
  return taf.groups.map(g => ({ text: g.raw, groupIdx: g.idx }));
}
