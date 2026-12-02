// Plain-language decoding of observed / forecast conditions (EN/FR).
// The raw source message is always shown next to these lines; nothing here replaces it.
import { describeWx } from '../shared/elements';
import type { CloudLayer, Conditions, FlightCat, Taf, Visibility, Wind } from '../shared/types';
import { displayHeading, fmtHdg, type Airport } from './airports';
import type { Lang } from './store';

const L = (lang: Lang, en: string, fr: string) => (lang === 'fr' ? fr : en);
const nf = (lang: Lang) => new Intl.NumberFormat(lang === 'fr' ? 'fr-CA' : 'en-CA');

export const fmtSm = (v: number) => {
  if (v >= 1) {
    const whole = Math.floor(v), frac = v - whole;
    const f = Math.abs(frac - 0.5) < 0.01 ? '½' : Math.abs(frac - 0.25) < 0.01 ? '¼' : Math.abs(frac - 0.75) < 0.01 ? '¾' : '';
    return f ? `${whole}${f}` : Number.isInteger(v) ? String(v) : v.toFixed(1);
  }
  return v === 0.25 ? '¼' : v === 0.5 ? '½' : v === 0.75 ? '¾' : v === 0.125 ? '⅛' : v === 0.375 ? '⅜' : v === 0.625 ? '⅝' : v === 0 ? '0' : v.toFixed(2);
};

export const feet = (ft: number, lang: Lang) => `${nf(lang).format(ft)} ${L(lang, 'ft', 'pi')}`;

/** Statute miles in metres, rounded as visibilities are quoted: nearest 100 m under 5 km ("400 m", "4,800 m"), then km ("9.7 km", "24 km"). */
export function smMetres(sm: number, lang: Lang): string {
  const m = sm * 1609.344;
  if (m < 50) return '0 m';
  if (m < 5000) return `${nf(lang).format(Math.round(m / 100) * 100)} m`;
  const km = m / 1000;
  return `${new Intl.NumberFormat(lang === 'fr' ? 'fr-CA' : 'en-CA', { maximumFractionDigits: km < 10 ? 1 : 0 }).format(km)} km`;
}
/** " (400 m)" after a statute-mile value when the metres option is on (Settings → Visibility), else nothing. */
export const metresAfter = (sm: number, lang: Lang, on: boolean) => (on ? ` (${smMetres(sm, lang)})` : '');

/** Short wind for lists: "240°M 12 kt G19" */
export function windShort(w: Wind | null, ap: Airport | null, magnetic: boolean, lang: Lang): string {
  if (!w || w.missing) return '—';
  if (w.calm || w.speed === 0) return L(lang, 'Calm', 'Calme');
  const g = w.gust ? ` G${w.gust}` : '';
  if (w.variable || w.dir == null) return `VRB ${w.speed} kt${g}`;
  return `${fmtHdg(displayHeading(w.dir, ap, magnetic))}°${magnetic ? 'M' : 'T'} ${w.speed} kt${g}`;
}

/** Sentence-style wind: "From 240° magnetic at 12 kt, gusting 19 kt; varying 210°–270°" */
export function windLong(w: Wind | null, ap: Airport | null, magnetic: boolean, lang: Lang): string {
  if (!w || w.missing) return L(lang, 'Wind not reported', 'Vent non signalé');
  if (w.calm || w.speed === 0) return L(lang, 'Calm', 'Calme');
  const ref = magnetic ? L(lang, 'magnetic', 'magnétique') : L(lang, 'true', 'vrai');
  const gust = w.gust ? L(lang, `, gusting ${w.gust} kt`, `, rafales à ${w.gust} kt`) : '';
  if (w.variable || w.dir == null) return L(lang, `Variable direction at ${w.speed} kt${gust}`, `Direction variable, ${w.speed} kt${gust}`);
  const d = fmtHdg(displayHeading(w.dir, ap, magnetic));
  let s = L(lang, `From ${d}° ${ref} at ${w.speed} kt${gust}`, `Du ${d}° ${ref} à ${w.speed} kt${gust}`);
  if (w.varFrom != null && w.varTo != null) {
    const a = fmtHdg(displayHeading(w.varFrom, ap, magnetic)), b = fmtHdg(displayHeading(w.varTo, ap, magnetic));
    s += L(lang, `; varying ${a}°–${b}°`, ` ; variant de ${a}° à ${b}°`);
  }
  return s;
}

/** Visibility in plain words: "6 SM or more", "less than ¼ SM", "1½ SM" — with "(400 m)" after it when `metres` is on */
export function visText(v: Visibility | null, cavok: boolean, lang: Lang, metres = false): string {
  if (cavok) return L(lang, 'CAVOK (10 km or more)', 'CAVOK (10 km ou plus)');
  if (!v || v.sm == null) return L(lang, 'not reported', 'non signalée');
  const n = fmtSm(v.sm), m = metresAfter(v.sm, lang, metres);
  if (v.plus) return L(lang, `${n} SM or more${m}`, `${n} SM ou plus${m}`);
  if (v.minus) return L(lang, `less than ${n} SM${m}`, `moins de ${n} SM${m}`);
  return `${n} SM${m}`;
}

/** Compact visibility for cards: "6+ SM", "<¼ SM" — "¼ SM (400 m)" when `metres` is on */
export function visShort(c: Pick<Conditions, 'vis' | 'cavok'> | null, lang: Lang = 'en', metres = false): string {
  if (!c) return '—';
  if (c.cavok) return 'CAVOK';
  if (!c.vis || c.vis.sm == null) return '—';
  return `${c.vis.minus ? '<' : ''}${fmtSm(c.vis.sm)}${c.vis.plus ? '+' : ''} SM${metresAfter(c.vis.sm, lang, metres)}`;
}

const COVER: Record<string, [string, string]> = {
  FEW: ['Few', 'Quelques nuages'], SCT: ['Scattered', 'Épars'], BKN: ['Broken', 'Fragmentés'], OVC: ['Overcast', 'Couvert'],
  VV: ['Sky obscured', 'Ciel obscurci'], SKC: ['Sky clear', 'Ciel dégagé'], CLR: ['Clear below 12,000 ft', 'Dégagé sous 12 000 pi'],
  NSC: ['No significant cloud', 'Aucun nuage significatif'], NCD: ['No cloud detected', 'Aucun nuage détecté'],
};
export const coverName = (c: string, lang: Lang) => (COVER[c] ? COVER[c][lang === 'fr' ? 1 : 0] : c);
export const oktas: Record<string, string> = { FEW: '1–2/8', SCT: '3–4/8', BKN: '5–7/8', OVC: '8/8', VV: '8/8' };

export function isCeilingLayer(l: CloudLayer, ceilingFt: number | null) {
  return ceilingFt != null && l.baseFt === ceilingFt && /^(BKN|OVC|VV)$/.test(l.cover);
}

/** "Ceiling 800 ft (broken)" / "No ceiling" */
export function ceilingText(c: Pick<Conditions, 'ceilingFt' | 'clouds'> | null, lang: Lang): string {
  if (!c) return '—';
  if (c.ceilingFt == null) return L(lang, 'No ceiling', 'Aucun plafond');
  const layer = c.clouds.find(l => isCeilingLayer(l, c.ceilingFt));
  const kind = layer?.cover === 'VV' ? L(lang, 'vertical visibility', 'visibilité verticale') : layer ? coverName(layer.cover, lang).toLowerCase() : '';
  return L(lang, `Ceiling ${feet(c.ceilingFt, lang)}${kind ? ` (${kind})` : ''}`, `Plafond ${feet(c.ceilingFt, lang)}${kind ? ` (${kind})` : ''}`);
}

/** Weather phenomena: "Light snow, mist" / "No significant weather" */
export function wxText(c: Pick<Conditions, 'wx' | 'nsw'> | null, lang: Lang, emptyLabel = true): string {
  if (!c) return '';
  if (c.wx.length) {
    const s = c.wx.map(w => describeWx(w, lang)).join(', ');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  if (c.nsw) return L(lang, 'No significant weather (NSW)', 'Aucun temps significatif (NSW)');
  return emptyLabel ? L(lang, 'No significant weather reported', 'Aucun phénomène significatif signalé') : '';
}

/** One-line forecast/observation summary: "2 SM · CIG 800 ft · light snow" */
export function condSummary(c: Conditions | null, lang: Lang, metres = false): string {
  if (!c) return '—';
  const parts = [visShort(c, lang, metres), c.ceilingFt != null ? `CIG ${nf(lang).format(c.ceilingFt)} ${L(lang, 'ft', 'pi')}` : L(lang, 'no CIG', 'sans plafond')];
  const w = wxText(c, lang, false);
  if (w) parts.push(w.toLowerCase());
  return parts.join(' · ');
}

/** Cloud glyph count for the cloud-base schematic. */
export const coverGlyphs = (c: string) => ({ FEW: 1, SCT: 3, BKN: 6 }[c] ?? 0);

const RANK: Record<FlightCat, number> = { VFR: 0, MVFR: 1, IFR: 2, LIFR: 3 };

/** What the TAF says about the next few hours: prevailing category changes and the worst temporary (TEMPO/PROB) group. */
export function tafNext(taf: Taf | null, now: number, hours = 6): {
  seq: Array<{ cat: FlightCat | null; at: string }>;
  temp: { cat: FlightCat; label: string; from: string; to: string } | null;
  endsBefore: string | null;
} | null {
  if (!taf) return null;
  const end = now + hours * 3600_000;
  const v1 = Date.parse(taf.validTo);
  if (v1 <= now) return null;
  const seq: Array<{ cat: FlightCat | null; at: string }> = [];
  for (const s of taf.prevailing) {
    const f = Date.parse(s.from), t = Date.parse(s.to);
    if (t <= now || f >= end) continue;
    const c = s.cat.cat;
    if (!seq.length || seq[seq.length - 1].cat !== c) seq.push({ cat: c, at: new Date(Math.max(f, now)).toISOString() });
  }
  let temp: { cat: FlightCat; label: string; from: string; to: string } | null = null;
  for (const g of taf.groups) {
    if (g.kind !== 'TEMPO' && g.kind !== 'PROB') continue;
    const f = Date.parse(g.from), t = Date.parse(g.to);
    if (t <= now || f >= end || !g.cat.cat) continue;
    if (!temp || RANK[g.cat.cat] > RANK[temp.cat]) temp = { cat: g.cat.cat, label: g.kind === 'PROB' ? `PROB${g.prob}${g.probTempo ? ' TEMPO' : ''}` : 'TEMPO', from: g.from, to: g.to };
  }
  // A temporary group no worse than every prevailing category adds nothing.
  if (temp && seq.every(x => x.cat && RANK[x.cat] >= RANK[temp!.cat])) temp = null;
  return { seq, temp, endsBefore: v1 < end ? taf.validTo : null };
}
