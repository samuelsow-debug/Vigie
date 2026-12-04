// Weather discussion by Claude for one airport and the period the user chose. The server gathers the sources itself
// (METAR/SPECI and TAF from NAV CANADA CFPS and NOAA AWC; for Canadian airports the GFA charts covering the period,
// NAV CANADA AIRMETs and upper winds; SIGMETs and PIREPs near the airport from AWC; the ECCC public forecast for the
// hubs that have one), the browser adds what only it knows (ATIS, runways in use, runway headings), and Claude writes
// the discussion. The answer streams back as plain text.
import { awcAround, awcPireps, awcStation, awcWarnings, cfpsAirmet, cfpsGfa, cfpsImage, cfpsUpperWind, ECCC_CITY, ecccCity } from './sources';
import { around, framesFor, hhmmZ, parseGfa, parseUpperWind, upperWindText, warningsNear, zSpan, type GfaFrame } from '../shared/wxdisc';

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface WxDiscBody {
  icao?: string; lang?: 'en' | 'fr'; from?: string; to?: string; tz?: string; fresh?: boolean;
  /** what only the browser has: ATIS, runways in use, runway headings, runway surface condition */
  context?: { name?: string; lat?: number; lon?: number; atis?: string | null; arr?: string[]; dep?: string[]; runways?: Array<{ id: string; hdg: number | null }>; rsc?: string[]; limits?: { dry?: number; wet?: number; contam?: number; tail?: number } };
}

export interface SourceNote { k: string; label: string; ok: boolean; note?: string }

type Block = { type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };

interface StationWxLike { metar: { raw: string; time: string } | null; metarSource: string | null; recent: Array<{ raw: string; time: string; source: string }>; taf: { raw: string; issued: string; validFrom: string; validTo: string } | null; tafSource: string | null; errors: string[] }

/** Local clock label for a UTC instant in the airport's zone ("1200 EST"); null when the zone is unknown. */
export function localLabel(ms: number, tz: string | undefined): string | null {
  if (!tz || tz === 'UTC') return null;
  try {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).formatToParts(new Date(ms));
    const g = (k: string) => p.find(x => x.type === k)?.value ?? '';
    return `${g('hour')}${g('minute')} ${g('timeZoneName')}`;
  } catch { return null; }
}

const SRC = (s: string | null) => (s === 'cfps' ? 'NAV CANADA CFPS' : s === 'awc' ? 'NOAA AWC' : s ?? '?');

/** Gathers every source for the discussion. Never throws: a source that fails is listed as unavailable. */
export async function gatherWx(o: { icao: string; from: number; to: number; now: number; body: WxDiscBody; buildWx: (ids: string[]) => Promise<{ stations: Record<string, StationWxLike> }> }) {
  const { icao, from, to, now } = o;
  const notes: SourceNote[] = [];
  const text: string[] = [];
  const images: Array<{ label: string; frame: GfaFrame; product: string }> = [];
  const tz = o.body.tz;

  const [wxR, stR, pirR, warnR] = await Promise.allSettled([o.buildWx([icao]), awcStation(icao), awcPireps(icao), awcWarnings()]);
  const ctx = o.body.context ?? {};
  // AWC station info, or the position Vigie's airport list gives (the station look-up can time out)
  const st = stR.status === 'fulfilled' && stR.value.value ? stR.value.value
    : Number.isFinite(ctx.lat) && Number.isFinite(ctx.lon) ? { icao, name: ctx.name ?? icao, lat: Number(ctx.lat), lon: Number(ctx.lon), elevM: null, state: null, country: /^C[YZ]/.test(icao) ? 'CA' : null } : null;
  const canada = st?.country ? st.country === 'CA' : /^C[YZ]/.test(icao);
  const name = ctx.name || st?.name || icao;

  text.push(`Airport: ${icao} — ${name}${st ? ` (${st.lat.toFixed(2)}, ${st.lon.toFixed(2)}${st.elevM != null ? `, elevation ${Math.round(st.elevM * 3.281)} ft` : ''}${st.country ? `, ${st.country}` : ''})` : ''}`);
  text.push(`Now: ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')}Z${localLabel(now, tz) ? ` (${localLabel(now, tz)})` : ''}`);
  text.push(`PERIOD TO DISCUSS: ${zSpan(from, to)}${tz && localLabel(from, tz) ? ` = ${localLabel(from, tz)} to ${localLabel(to - 60_000, tz)} local` : ''}, ${Math.round(((to - from) / 3600_000) * 10) / 10} h.`);

  // runways and ATIS (from the browser)
  if (ctx.runways?.length) text.push(`Runways (true heading): ${ctx.runways.map(r => `${r.id}${r.hdg != null ? ` ${String(Math.round(r.hdg)).padStart(3, '0')}°` : ''}`).join(', ')}`);
  if (ctx.arr?.length || ctx.dep?.length) text.push(`Runways in use (ATIS): arrivals ${ctx.arr?.join(' ') || '—'}, departures ${ctx.dep?.join(' ') || '—'}`);
  if (ctx.atis) { text.push(`ATIS: ${ctx.atis.slice(0, 900)}`); notes.push({ k: 'atis', label: 'ATIS', ok: true }); }
  if (ctx.rsc?.length) text.push(`Runway surface condition reports: ${ctx.rsc.slice(0, 6).join(' | ')}`);
  const L = ctx.limits;
  if (L && [L.dry, L.wet, L.contam, L.tail].every(x => typeof x === 'number')) text.push(`Runway wind limits used in Vigie: crosswind ${L.dry} kt dry, ${L.wet} kt wet, ${L.contam} kt contaminated; tailwind ${L.tail} kt.`);

  // METAR / TAF
  const wx = wxR.status === 'fulfilled' ? wxR.value.stations[icao] : null;
  if (wx?.metar) {
    text.push('', `METAR/SPECI, latest first (${SRC(wx.metarSource)}; older ones show the trend):`, ...wx.recent.map(r => `- ${r.raw}`));
    notes.push({ k: 'metar', label: `METAR ${hhmmZ(Date.parse(wx.metar.time))} (${SRC(wx.metarSource)})`, ok: true });
  } else notes.push({ k: 'metar', label: 'METAR', ok: false, note: wxR.status === 'rejected' ? errMsg(wxR.reason) : 'none' });
  if (wx?.taf) {
    const tv0 = Date.parse(wx.taf.validFrom), tv1 = Date.parse(wx.taf.validTo);
    const cover = tv1 >= to ? 'covers the whole period' : tv1 <= from ? 'ENDS BEFORE the period' : `ends at ${hhmmZ(tv1)}, before the end of the period`;
    text.push('', `TAF (${SRC(wx.tafSource)}, issued ${hhmmZ(Date.parse(wx.taf.issued))}, valid ${zSpan(tv0, tv1)}; ${cover}):`, wx.taf.raw);
    notes.push({ k: 'taf', label: `TAF ${hhmmZ(Date.parse(wx.taf.issued))} (${SRC(wx.tafSource)})`, ok: true });
  } else notes.push({ k: 'taf', label: 'TAF', ok: false, note: 'none for this airport' });

  // the terminal area: the other stations within 60 NM (latest METAR, TAF)
  const aroundP = st ? awcAround(st.lat, st.lon, 60) : Promise.reject(new Error('airport position unknown'));
  const [arR] = await Promise.allSettled([aroundP]);
  if (arR.status === 'fulfilled' && st) {
    const me = { id: icao, lat: st.lat, lon: st.lon };
    const ms = around(me, arR.value.value.metars, 60, 8);
    const ts = around(me, arR.value.value.tafs, 60, 3);
    if (ms.length) text.push('', 'Terminal area — latest METAR of the stations within 60 NM, nearest first (upstream ones show what is coming):', ...ms.map(m => `- ${m.id} ${m.name} (${m.where}${m.cat ? `, ${m.cat}` : ''}): ${m.raw}`));
    if (ts.length) text.push('', 'Terminal area — TAFs within 60 NM:', ...ts.map(t => `- ${t.id} (${t.where}): ${t.raw.replace(/\s+/g, ' ')}`));
    notes.push({ k: 'area', label: `${ms.length} nearby METAR, ${ts.length} TAF`, ok: true });
  } else notes.push({ k: 'area', label: 'Nearby stations', ok: false, note: arR.status === 'rejected' ? errMsg(arR.reason) : 'none' });

  // Canadian products: GFA, AIRMET, upper winds
  if (canada) {
    const [gfaR, airR, uwR] = await Promise.allSettled([cfpsGfa(icao), cfpsAirmet(icao), cfpsUpperWind(icao)]);
    if (gfaR.status === 'fulfilled') {
      const sets = gfaR.value.value.items.map(i => parseGfa(i.text)).filter(Boolean) as NonNullable<ReturnType<typeof parseGfa>>[];
      for (const s of sets) for (const f of framesFor(s, from, to)) images.push({ label: `GFA ${s.region} ${s.product === 'CLDWX' ? 'clouds and weather' : s.product === 'TURBC' ? 'icing, turbulence and freezing level' : s.product} — issued ${hhmmZ(Date.parse(s.issued))}, chart valid ${hhmmZ(Date.parse(f.sv))}`, frame: f, product: s.product });
      const region = sets[0]?.region;
      if (!sets.length) notes.push({ k: 'gfa', label: 'GFA', ok: false, note: 'no chart for this site' });
      else if (!images.length) notes.push({ k: 'gfa', label: `GFA ${region}`, ok: false, note: 'no chart covers the period' });
    } else notes.push({ k: 'gfa', label: 'GFA', ok: false, note: errMsg(gfaR.reason) });
    if (airR.status === 'fulfilled') {
      const items = airR.value.value.items.filter(i => !i.endValidity || Date.parse(`${i.endValidity}Z`) > from);
      if (items.length) text.push('', 'AIRMETs (NAV CANADA, for this site):', ...items.map(i => `- ${plain(i.text)}`));
      notes.push({ k: 'airmet', label: `AIRMET ${items.length}`, ok: true });
    } else notes.push({ k: 'airmet', label: 'AIRMET', ok: false, note: errMsg(airR.reason) });
    if (uwR.status === 'fulfilled') {
      const uws = uwR.value.value.items.map(i => parseUpperWind(i.text)).filter(Boolean) as NonNullable<ReturnType<typeof parseUpperWind>>[];
      const use = uws.filter(u => !u.useFrom || !u.useTo || (Date.parse(u.useFrom) < to && Date.parse(u.useTo) > from));
      if (use.length) text.push('', 'Upper winds and temperatures (FB, nearest station):', ...use.map(u => `- for use ${u.useFrom && u.useTo ? zSpan(Date.parse(u.useFrom), Date.parse(u.useTo) + 60_000) : '?'}: ${upperWindText(u)}`));
      notes.push({ k: 'fb', label: `Upper winds ${use.length}`, ok: use.length > 0, ...(use.length ? {} : { note: 'none for the period' }) });
    } else notes.push({ k: 'fb', label: 'Upper winds', ok: false, note: errMsg(uwR.reason) });
  }

  // SIGMETs and PIREPs (AWC)
  if (warnR.status === 'fulfilled' && st) {
    const near = warningsNear(warnR.value.value, { lat: st.lat, lon: st.lon }, from, to, 100);
    if (near.length) text.push('', 'SIGMETs/AIRMETs valid in the period within 100 NM (AWC):', ...near.slice(0, 8).map(w => `- (${Math.round(w.nm)} NM away; valid ${zSpan(w.from, w.to + 60_000)}) ${w.raw.replace(/\s+/g, ' ')}`));
    notes.push({ k: 'sigmet', label: `SIGMET ${near.length}`, ok: true });
  } else notes.push({ k: 'sigmet', label: 'SIGMET', ok: false, note: warnR.status === 'rejected' ? errMsg(warnR.reason) : 'airport position unknown' });
  if (pirR.status === 'fulfilled') {
    const ps = pirR.value.value.slice(0, 12);
    if (ps.length) text.push('', 'PIREPs within 100 NM, last 3 h (AWC):', ...ps.map(p => `- ${p.raw.replace(/\s+/g, ' ')}`));
    notes.push({ k: 'pirep', label: `PIREP ${pirR.value.value.length}`, ok: true });
  } else notes.push({ k: 'pirep', label: 'PIREP', ok: false, note: errMsg(pirR.reason) });

  // ECCC public forecast (hubs with a city page)
  if (ECCC_CITY[icao]) {
    try {
      const r = await ecccCity(icao, 'en');
      const c = r.value;
      text.push('', `ECCC public forecast for ${c.city} (issued ${c.issued ?? '?'}):`, ...c.periods.slice(0, 4).map(p => `- ${p.name}: ${p.summary ?? ''}`), ...c.warnings.filter(w => w.description).map(w => `- Warning: ${w.description}`));
      notes.push({ k: 'eccc', label: `ECCC ${c.city}`, ok: true });
    } catch (e) { notes.push({ k: 'eccc', label: 'ECCC', ok: false, note: errMsg(e) }); }
  }

  // the charts themselves
  const blocks: Block[] = [];
  let got = 0;
  const imgs = await Promise.allSettled(images.slice(0, 8).map(i => cfpsImage(i.frame.image)));
  imgs.forEach((r, i) => {
    if (r.status !== 'fulfilled') return;
    got++;
    blocks.push({ type: 'text', text: images[i].label }, { type: 'image', source: { type: 'base64', media_type: r.value.value.mediaType, data: r.value.value.data } });
  });
  if (images.length) {
    const region = images[0].label.split(' ')[1];
    const frames = [...new Set(images.map(i => hhmmZ(Date.parse(i.frame.sv))))];
    notes.push({ k: 'gfa', label: `GFA ${region} ${frames.join(', ')}`, ok: got > 0, ...(got < images.length ? { note: `${images.length - got} chart(s) could not be read` } : {}) });
    text.push('', `GFA charts attached (${got}): ${images.filter((_, i) => imgs[i].status === 'fulfilled').map(i => i.label).join(' | ')}. The airport is at ${st ? `${st.lat.toFixed(2)}N ${Math.abs(st.lon).toFixed(2)}W` : icao}.`);
  }
  const missing = notes.filter(n => !n.ok).map(n => `${n.label}${n.note ? ` (${n.note})` : ''}`);
  if (missing.length) text.push('', `Not available: ${missing.join('; ')}.`);
  return { text: text.join('\n'), blocks, notes, canada, name };
}

/** CFPS bulletins are plain text or a small JSON with the text in "raw" or "text". */
function plain(t: string): string {
  try { const j = JSON.parse(t); if (j && typeof j.raw === 'string') return j.raw; if (j && typeof j.text === 'string') return j.text; } catch { /* plain */ }
  return t.replace(/\s+/g, ' ').trim();
}

export function wxDiscPrompt(lang: 'en' | 'fr'): string {
  return [
    'You are the aviation meteorologist supporting NAV CANADA\'s National Operations Centre (NOC). Write the terminal weather discussion for one airport and its vicinity (the terminal area, about 50 NM around it) for ONLY the period the user chose ("PERIOD TO DISCUSS"). The reader is a National Operations Manager who needs to know which weather will affect airport operations, and when.',
    '',
    'Work it out in this order before writing:',
    '1. The weather pattern. Which systems affect the terminal area in the period: warm, cold, occluded or stationary fronts, troughs, lows, highs and ridges, lake-effect or upslope flow. Where they are, which way and how fast they move, when they reach and clear the airport. Read them on the GFA clouds-and-weather charts (frontal symbols, pressure centres, movement arrows, cloud and weather areas, the IFR outlook on the last chart); check them against the METAR trend at the airport and at the nearby stations (an upstream station shows what is coming: wind shift, pressure fall, precipitation onset, lowering ceilings), the TAFs and the public forecast.',
    '2. Flight conditions through the period: the category (VFR, MVFR, IFR, LIFR) with times; ceilings and visibility; which cloud brings the precipitation (stratiform deck, convective cells, embedded CB) and the precipitation type and intensity; obstructions (fog, mist, haze, blowing snow). Categories: LIFR ceiling < 500 ft and/or visibility < 1 SM; IFR 500 to < 1000 ft and/or 1 to < 3 SM; MVFR 1000 to 3000 ft and/or 3 to 5 SM; VFR above.',
    '3. Winds and runways: direction, speed and gusts, and the shifts with their times. Compare with the runways in use and the runway headings given: crosswind and tailwind components against the limits given (wet or contaminated limits when precipitation is falling or the runway is reported wet or contaminated). Say whether the wind will favour another runway direction, when the change is likely and why; if no runway data is given, say which direction the wind favours.',
    '4. Significant weather that could affect operations: thunderstorms (CB, TCU, embedded or line), freezing rain or drizzle, snow and blowing snow (runway contamination, snow clearing, de-icing), fog, low-level wind shear (strong low-level winds in the upper winds, frontal passage, gusts), strong gusts, icing and turbulence in the terminal area during climb and descent, the freezing level. Say where each comes from (GFA, SIGMET, AIRMET, PIREP, upper winds, TAF).',
    '',
    'Write exactly these sections, each title on its own line starting with "## ":',
    '## Summary — two or three sentences: the bottom line for operations (for example: VFR until 2000Z, then IFR in rain with a cold front; runway change to the west likely after 0200Z).',
    '## Weather pattern — the systems affecting the terminal area and their timing, in two to four sentences.',
    '## Conditions through the period — "- " bullets in time order, each starting with the time span and the category: ceiling, visibility, cloud and precipitation. TEMPO and PROB groups are risks: say so.',
    '## Winds and runways — the wind through the period, the runways in use now, whether a runway change is likely (when and why) or not, crosswind and tailwind where they matter.',
    '## Significant weather — "- " bullets, one per hazard with its timing and source; or one line: none expected.',
    '## Confidence and watch — two or three "- " bullets: how well the sources agree, which part of the period is less certain (beyond the TAF validity, say the GFA or public forecast is all there is), and what to watch for and when (next TAF, a front or wind shift, a SPECI trend, upstream stations).',
    lang === 'fr' ? 'Translate the section titles into French (Résumé, Situation météorologique, Conditions au fil de la période, Vents et pistes, Temps significatif, Confiance et points à surveiller).' : '',
    '',
    'Rules: stay inside the period (mention what happens right after it only if it changes the plan). Times as HHMMZ with the local time in parentheses the first time each span appears, e.g. 1800Z (1300 EST). Use the data as given; never invent values; when a source is missing, stale or contradicts another, say so in one clause. Do not recommend traffic management initiatives (the capacity check does that); state the likely operational effect (for example: IFR approaches, de-icing, snow clearing, a runway change).',
    'Style: formal, plain and short, like a briefing between experienced operations people. Complete sentences, no filler, no hedging boilerplate, no restating of the raw messages, no tables, no bold. About 300 to 400 words.',
    `Language: ${lang === 'fr' ? 'French as written at NAV CANADA (Canadian usage; keep the usual abbreviations such as TAF, METAR, GFA, VFR, IFR, SIGMET, PIREP, CB)' : 'English'}.`,
  ].filter(Boolean).join('\n');
}
