// METAR / SPECI parser with token offsets for highlighting.
import { categorize, ceilingLayerIndex, ceilingOf } from './flightcat';
import { isWx, parseCloud, parseVis, parseWind, parseWindVar } from './elements';
import { resolveDayTime } from './time';
import type { CloudLayer, Metar, Token, Visibility, Wind } from './types';

/** CFPS may encode the light intensity prefix as the Unicode minus sign (−SN). */
export const normaliseRaw = (raw: string) => raw.replace(/\u2212/g, '-').replace(/\s+/g, ' ').replace(/\s*=\s*$/, '').trim();

export function tokenize(text: string): Array<{ text: string; start: number; end: number }> {
  const out: Array<{ text: string; start: number; end: number }> = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  return out;
}

export function parseMetar(rawIn: string, ref: Date = new Date()): Metar | null {
  const raw = normaliseRaw(rawIn);
  const toks = tokenize(raw);
  const tokens: Token[] = [];
  const errors: string[] = [];
  let i = 0;
  let type: 'METAR' | 'SPECI' = 'METAR';
  let cor = false;
  let auto = false;
  if (toks[i] && /^(METAR|SPECI)$/.test(toks[i].text)) {
    type = toks[i].text as 'METAR' | 'SPECI';
    tokens.push({ ...toks[i], kind: 'type' });
    i++;
  }
  const isCor = (s?: string) => s != null && /^(?:COR|CC[A-Z])$/.test(s); // CCA, CCB…: first, second correction
  if (isCor(toks[i]?.text)) { cor = true; tokens.push({ ...toks[i], kind: 'type' }); i++; }
  const stationTok = toks[i];
  if (!stationTok || !/^[A-Z][A-Z0-9]{3}$/.test(stationTok.text)) return null;
  const station = stationTok.text;
  tokens.push({ ...stationTok, kind: 'station' });
  i++;
  const tm = toks[i] && /^(\d{2})(\d{2})(\d{2})Z$/.exec(toks[i].text);
  let time = '';
  if (tm) {
    const d = resolveDayTime(Number(tm[1]), Number(tm[2]), Number(tm[3]), ref);
    time = d.toISOString();
    tokens.push({ ...toks[i], kind: 'time' });
    i++;
  } else errors.push('missing observation time');

  let wind: Wind | null = null;
  let vis: Visibility | null = null;
  const wx: string[] = [];
  const clouds: CloudLayer[] = [];
  const rvr: string[] = [];
  let tempC: number | null = null;
  let dewC: number | null = null;
  let altimInHg: number | null = null;
  let altimHpa: number | null = null;
  let cavok = false;
  let remarks = '';
  const cloudTokIdx: number[] = [];
  let visTokIdx: number[] = [];

  for (; i < toks.length; i++) {
    const t = toks[i];
    const s = t.text;
    if (s === 'RMK') {
      remarks = raw.slice(t.start + 4).trim();
      tokens.push({ text: raw.slice(t.start), start: t.start, end: raw.length, kind: 'rmk' });
      break;
    }
    if (s === 'AUTO' || isCor(s)) { if (s === 'AUTO') auto = true; else cor = true; tokens.push({ ...t, kind: 'type' }); continue; }
    if (!wind) {
      const w = parseWind(s);
      if (w) { wind = w; tokens.push({ ...t, kind: 'wind' }); continue; }
    }
    const wv = parseWindVar(s);
    if (wv && wind) { wind.varFrom = wv[0]; wind.varTo = wv[1]; tokens.push({ ...t, kind: 'windvar' }); continue; }
    if (s === 'CAVOK') { cavok = true; vis = { sm: 6.2, plus: true, minus: false, raw: s }; tokens.push({ ...t, kind: 'vis' }); visTokIdx = [tokens.length - 1]; continue; }
    if (!vis) {
      const v = parseVis(s, toks[i + 1]?.text);
      if (v) {
        vis = v.vis;
        if (v.consumed === 2) {
          tokens.push({ text: `${s} ${toks[i + 1].text}`, start: t.start, end: toks[i + 1].end, kind: 'vis' });
          i++;
        } else tokens.push({ ...t, kind: 'vis' });
        visTokIdx = [tokens.length - 1];
        continue;
      }
    }
    if (/^R\d{2}[LRC]?\//.test(s)) { rvr.push(s); tokens.push({ ...t, kind: 'rvr' }); continue; }
    const c = parseCloud(s);
    if (c) { clouds.push(c); tokens.push({ ...t, kind: 'cloud' }); cloudTokIdx.push(tokens.length - 1); continue; }
    const tdm = /^(M?\d{2})\/(M?\d{2})?$/.exec(s);
    if (tdm) {
      const num = (x?: string) => (x ? (x.startsWith('M') ? -Number(x.slice(1)) : Number(x)) : null);
      tempC = num(tdm[1]);
      dewC = num(tdm[2]);
      tokens.push({ ...t, kind: 'temp' });
      continue;
    }
    const am = /^A(\d{4})$/.exec(s);
    if (am) { altimInHg = Number(am[1]) / 100; altimHpa = Math.round(altimInHg * 33.8639 * 10) / 10; tokens.push({ ...t, kind: 'altim' }); continue; }
    const qm = /^Q(\d{4})$/.exec(s);
    if (qm) { altimHpa = Number(qm[1]); altimInHg = Math.round((altimHpa / 33.8639) * 100) / 100; tokens.push({ ...t, kind: 'altim' }); continue; }
    if (isWx(s)) { wx.push(s); tokens.push({ ...t, kind: 'wx' }); continue; }
    tokens.push({ ...t, kind: 'other' });
  }

  const ceilingFt = ceilingOf(clouds);
  const cat = categorize({ vis, ceilingFt, cavok, clouds });
  // Mark which tokens drive the category (for colour highlighting).
  if (cat.cat && cat.cat !== 'VFR') {
    if (cat.drivers.includes('vis')) for (const k of visTokIdx) tokens[k].drives = cat.cat;
    if (cat.drivers.includes('ceiling')) {
      const li = ceilingLayerIndex(clouds);
      if (li >= 0) tokens[cloudTokIdx[li]].drives = cat.cat;
    }
  }
  if (!wind) errors.push('no wind group');
  if (!vis) errors.push('no visibility group');
  return { raw, station, type, time, auto, cor, wind, vis, wx, clouds, ceilingFt, cavok, tempC, dewC, altimInHg, altimHpa, rvr, remarks, tokens, cat, errors };
}
