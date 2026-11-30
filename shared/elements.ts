// Parsers for individual METAR/TAF elements, shared by the METAR and TAF parsers.
import type { CloudLayer, CloudCover, Visibility, Wind } from './types';

const WIND_RE = /^(VRB|\d{3}|\/{3})(\d{2,3}|\/\/)(?:G(\d{2,3}))?(KT|MPS|KMH)$/;
export function parseWind(tok: string): Wind | null {
  const m = WIND_RE.exec(tok);
  if (!m) return null;
  if (m[1] === '///' || m[2] === '//') return { dir: null, variable: false, speed: 0, gust: null, calm: false, missing: true };
  const factor = m[4] === 'MPS' ? 1.943844 : m[4] === 'KMH' ? 0.539957 : 1;
  const speed = Math.round(Number(m[2]) * factor);
  const gust = m[3] ? Math.round(Number(m[3]) * factor) : null;
  const variable = m[1] === 'VRB';
  const dir = variable ? null : Number(m[1]);
  const calm = !variable && dir === 0 && speed === 0;
  return { dir: calm ? null : dir, variable, speed, gust, calm };
}

const WINDVAR_RE = /^(\d{3})V(\d{3})$/;
export function parseWindVar(tok: string): [number, number] | null {
  const m = WINDVAR_RE.exec(tok);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Visibility in statute miles: "15SM", "1/2SM", "M1/4SM", "P6SM", "2 1/2SM" (two tokens), or metres "9999"/"0800". */
export function parseVis(tok: string, next?: string): { vis: Visibility; consumed: number } | null {
  if (/^\d$/.test(tok) && next && /^\d\/\d{1,2}SM$/.test(next)) {
    const [n, d] = next.replace('SM', '').split('/').map(Number);
    return { vis: { sm: Number(tok) + n / d, plus: false, minus: false, raw: `${tok} ${next}` }, consumed: 2 };
  }
  let m = /^(M|P)?(\d{1,2})?(?:(\d)\/(\d{1,2}))?SM$/.exec(tok);
  if (m && (m[2] || m[3])) {
    let v = 0;
    if (m[3]) v = Number(m[3]) / Number(m[4]);
    if (m[2]) v = m[3] ? Number(m[2]) + v : Number(m[2]);
    return { vis: { sm: v, plus: m[1] === 'P', minus: m[1] === 'M', raw: tok }, consumed: 1 };
  }
  m = /^(\d{4})(NDV)?$/.exec(tok);
  if (m) {
    const metres = Number(m[1]);
    const sm = metres >= 9999 ? 6.2 : metres / 1609.344;
    return { vis: { sm: Math.round(sm * 100) / 100, plus: metres >= 9999, minus: false, raw: tok }, consumed: 1 };
  }
  if (tok === '////SM' || tok === '////') return { vis: { sm: null, plus: false, minus: false, raw: tok }, consumed: 1 };
  return null;
}

const WX_RE = /^(-|\+|VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?((?:DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)+)?$/;
export function isWx(tok: string): boolean {
  if (!tok || tok.length < 2) return false;
  const m = WX_RE.exec(tok);
  if (!m) return false;
  // must have a phenomenon, or be a descriptor that can stand alone (TS, VCSH, VCTS)
  return Boolean(m[3]) || m[2] === 'TS' || (m[1] === 'VC' && Boolean(m[2]));
}

const CLOUD_RE = /^(FEW|SCT|BKN|OVC)(\d{3}|\/{3})(CB|TCU|\/{3})?$/;
export function parseCloud(tok: string): CloudLayer | null {
  let m = CLOUD_RE.exec(tok);
  if (m) {
    const base = m[2] === '///' ? null : Number(m[2]) * 100;
    const type = m[3] === 'CB' || m[3] === 'TCU' ? m[3] : undefined;
    return { cover: m[1] as CloudCover, baseFt: base, ...(type ? { type } : {}) };
  }
  m = /^VV(\d{3}|\/{3})$/.exec(tok);
  if (m) return { cover: 'VV', baseFt: m[1] === '///' ? null : Number(m[1]) * 100 };
  if (/^(SKC|CLR|NSC|NCD)$/.test(tok)) return { cover: tok as CloudCover, baseFt: null };
  return null;
}

/** Human-readable decoding of a weather group, EN/FR. */
const WX_DICT: Record<string, [string, string]> = {
  DZ: ['drizzle', 'bruine'], RA: ['rain', 'pluie'], SN: ['snow', 'neige'], SG: ['snow grains', 'neige en grains'],
  IC: ['ice crystals', 'cristaux de glace'], PL: ['ice pellets', 'granules de glace'], GR: ['hail', 'grêle'],
  GS: ['small hail', 'grésil'], UP: ['unknown precipitation', 'précipitations inconnues'], BR: ['mist', 'brume'],
  FG: ['fog', 'brouillard'], FU: ['smoke', 'fumée'], VA: ['volcanic ash', 'cendres volcaniques'], DU: ['dust', 'poussière'],
  SA: ['sand', 'sable'], HZ: ['haze', 'brume sèche'], PY: ['spray', 'embruns'], PO: ['dust whirls', 'tourbillons de poussière'],
  SQ: ['squalls', 'grains'], FC: ['funnel cloud', 'entonnoir'], SS: ['sandstorm', 'tempête de sable'], DS: ['duststorm', 'tempête de poussière'],
};
export function describeWx(tok: string, lang: 'en' | 'fr' = 'en'): string {
  const m = WX_RE.exec(tok);
  if (!m) return tok;
  const fr = lang === 'fr';
  const L = fr ? 1 : 0;
  const ph = (m[3]?.match(/.{2}/g) ?? []).map(p => WX_DICT[p]?.[L] ?? p);
  const phen = ph.join(fr ? ' et ' : ' and ');
  const d = m[2];
  let core: string;
  if (d === 'SH') core = phen ? (fr ? `averses de ${phen}` : `${phen} showers`) : (fr ? 'averses' : 'showers');
  else if (d === 'FZ') core = fr ? `${phen} verglaçante` : `freezing ${phen}`;
  else if (d === 'BL') core = m[3] === 'SN' ? (fr ? 'poudrerie élevée' : 'blowing snow') : fr ? `${phen} soulevé(e)` : `blowing ${phen}`;
  else if (d === 'DR') core = m[3] === 'SN' ? (fr ? 'poudrerie basse' : 'drifting snow') : fr ? `${phen} chassé(e)` : `drifting ${phen}`;
  else if (d === 'TS') core = phen ? (fr ? `orage avec ${phen}` : `thunderstorm with ${phen}`) : (fr ? 'orage' : 'thunderstorm');
  else if (d === 'MI') core = fr ? `${phen} mince` : `shallow ${phen}`;
  else if (d === 'BC') core = fr ? `bancs de ${phen}` : `${phen} patches`;
  else if (d === 'PR') core = fr ? `${phen} partiel` : `partial ${phen}`;
  else core = phen;
  if (m[1] === '-') core = fr ? `${core} faible` : `light ${core}`;
  if (m[1] === '+') core = fr ? `${core} forte` : `heavy ${core}`;
  if (m[1] === 'VC') core = fr ? `${core} au voisinage` : `${core} in the vicinity`;
  return core;
}

export const isConvective = (wx: string[], clouds: CloudLayer[]) =>
  wx.some(w => /TS/.test(w)) || clouds.some(c => c.type === 'CB');
export const isFreezing = (wx: string[]) => wx.some(w => /FZ|PL/.test(w));
export const isSnow = (wx: string[]) => wx.some(w => /SN|SG/.test(w));
