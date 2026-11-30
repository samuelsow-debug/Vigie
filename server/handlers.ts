// API handlers (Web-standard Request -> Response). Used by Vercel functions (api/*.ts) and the Node dev server.
import { parseAtis } from '../shared/atis';
import { parseMetar } from '../shared/metar';
import { extractRsc, parseNotam, resolveNotamSet } from '../shared/notam';
import { parseTaf } from '../shared/taf';
import { parseTiers } from '../shared/gdp';
import { parseUtcLoose } from '../shared/time';
import type { AtisBulletin, Metar, Notam, RscReport, SourceStatus, Taf } from '../shared/types';
import { cached, env, errorJson, handleAuth, json, mapLimit, parseIds, status, VERSION, wrap } from './http';
import {
  ATIS_SOURCES, atisSourceConfigured, AtisSourceId, awcMetars, awcTafs, cfpsMetar, cfpsNotam, cfpsTaf, ECCC_CITY, ecccCity,
  faaBoundaries, NAT_FEED_URL, natTracks, fetchAtis, RawWx, wmsTimes, aadcAirport, aadcList,
} from './sources';

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const SOURCE_PRIORITY = ['cfps', 'awc']; // equal timestamps: prefer NAV CANADA

export interface StationWx {
  metar: Metar | null;
  metarSource: string | null;
  recent: Array<{ raw: string; time: string; source: string }>;
  taf: Taf | null;
  tafSource: string | null;
  alternates: Array<{ kind: 'metar' | 'taf'; source: string; raw: string; time: string }>;
  errors: string[];
}

export async function buildWx(ids: string[], force = false) {
  const now = new Date();
  const statuses: SourceStatus[] = [];
  const metarCands = new Map<string, RawWx[]>();
  const tafCands = new Map<string, RawWx[]>();
  const add = (m: Map<string, RawWx[]>, x: RawWx) => { if (!m.has(x.station)) m.set(x.station, []); m.get(x.station)!.push(x); };

  const awcM = awcMetars(ids, force).then(r => { r.value.forEach(x => add(metarCands, x)); statuses.push(status('awc-metar', r, { url: 'https://aviationweather.gov/api/data/metar' })); })
    .catch(e => statuses.push({ source: 'awc-metar', ok: false, error: errMsg(e) }));
  const awcT = awcTafs(ids, force).then(r => { r.value.forEach(x => add(tafCands, x)); statuses.push(status('awc-taf', r, { url: 'https://aviationweather.gov/api/data/taf' })); })
    .catch(e => statuses.push({ source: 'awc-taf', ok: false, error: errMsg(e) }));
  const cfpsErr: string[] = [];
  let cfpsOk = 0, cfpsLatest = 0;
  const cf = mapLimit(ids, 4, async site => {
    await Promise.all([
      cfpsMetar(site, force).then(r => { if (r.stale) cfpsErr.push(`${site} metar: upstream failed (${r.error}); last good copy from ${new Date(r.fetchedAt).toISOString()}`); else cfpsOk++; cfpsLatest = Math.max(cfpsLatest, r.fetchedAt); r.value.items.forEach(i => add(metarCands, { station: i.location ?? site, raw: i.text, source: 'cfps', time: i.startValidity ?? undefined })); }).catch(e => cfpsErr.push(`${site} metar: ${errMsg(e)}`)),
      cfpsTaf(site, force).then(r => { if (r.stale) cfpsErr.push(`${site} taf: upstream failed (${r.error}); last good copy`); else cfpsOk++; r.value.items.forEach(i => add(tafCands, { station: i.location ?? site, raw: i.text, source: 'cfps', time: i.startValidity ?? undefined })); }).catch(e => cfpsErr.push(`${site} taf: ${errMsg(e)}`)),
    ]);
  });
  await Promise.all([awcM, awcT, cf]);
  statuses.push({ source: 'cfps-wx', ok: cfpsErr.length === 0, ...(cfpsLatest ? { fetchedAt: new Date(cfpsLatest).toISOString() } : {}), ...(cfpsErr.length ? { error: cfpsErr.slice(0, 4).join('; ') } : {}), url: 'https://plan.navcanada.ca/weather/api/alpha/', note: `${cfpsOk} requests ok` });

  const stations: Record<string, StationWx> = {};
  for (const id of ids) {
    const errors: string[] = [];
    const ms = (metarCands.get(id) ?? []).map(c => ({ c, m: parseMetar(c.raw, now) })).filter(x => x.m && x.m.time) as Array<{ c: RawWx; m: Metar }>;
    // Observation time decides — never retrieval time. Ties: prefer NAV CANADA.
    ms.sort((a, b) => b.m.time.localeCompare(a.m.time) || SOURCE_PRIORITY.indexOf(a.c.source) - SOURCE_PRIORITY.indexOf(b.c.source));
    const ts = (tafCands.get(id) ?? []).map(c => ({ c, t: parseTaf(c.raw, now) })).filter(x => x.t) as Array<{ c: RawWx; t: Taf }>;
    ts.sort((a, b) => b.t.issued.localeCompare(a.t.issued) || SOURCE_PRIORITY.indexOf(a.c.source) - SOURCE_PRIORITY.indexOf(b.c.source));
    if (!ms.length) errors.push('no METAR/SPECI from any source');
    if (!ts.length) errors.push('no TAF from any source');
    const seen = new Set<string>();
    const recent: StationWx['recent'] = [];
    for (const x of ms) { const k = x.m.raw; if (seen.has(k)) continue; seen.add(k); recent.push({ raw: x.m.raw, time: x.m.time, source: x.c.source }); if (recent.length >= 6) break; }
    const alternates: StationWx['alternates'] = [];
    const top = ms[0];
    for (const x of ms) if (x !== top && x.m.time === top?.m.time && x.c.source !== top.c.source) alternates.push({ kind: 'metar', source: x.c.source, raw: x.m.raw, time: x.m.time });
    const topT = ts[0];
    for (const x of ts) if (x !== topT && x.t.issued === topT?.t.issued && x.c.source !== topT.c.source) alternates.push({ kind: 'taf', source: x.c.source, raw: x.t.raw, time: x.t.issued });
    stations[id] = { metar: top?.m ?? null, metarSource: top?.c.source ?? null, recent, taf: topT?.t ?? null, tafSource: topT?.c.source ?? null, alternates, errors };
  }
  return { generatedAt: now.toISOString(), stations, sources: statuses };
}

export const handleWx = wrap(async (_req, url) => {
  const ids = parseIds(url);
  if (!ids.length) return errorJson('ids required');
  return json(await buildWx(ids, url.searchParams.get('fresh') === '1'), { sMaxAge: 30, swr: 30 });
});

// ---------------------------------------------------------------- NOTAM

export const handleNotam = wrap(async (_req, url) => {
  const ids = parseIds(url);
  if (!ids.length) return errorJson('ids required');
  const force = url.searchParams.get('fresh') === '1';
  const now = new Date();
  const all: Notam[] = [];
  const perSite: Record<string, SourceStatus> = {};
  const parseErrors: string[] = [];
  await mapLimit(ids, 4, async site => {
    try {
      const r = await cfpsNotam(site, force);
      for (const item of r.value.items) {
        let rawText = item.text;
        try { const t = JSON.parse(item.text); if (t && typeof t.raw === 'string') rawText = t.raw; } catch { /* plain text */ }
        const n = parseNotam(rawText, { queriedFor: site, source: 'cfps', issued: parseUtcLoose(item.startValidity)?.toISOString() ?? null });
        if (n) all.push(n); else parseErrors.push(`${site}: unparsed item ${item.pk}`);
      }
      perSite[site] = status('cfps-notam', r, { note: `${r.value.items.length} items` });
    } catch (e) {
      perSite[site] = { source: 'cfps-notam', ok: false, error: errMsg(e) };
    }
  });
  const res = resolveNotamSet(all, now);
  const rsc: Record<string, RscReport[]> = {};
  for (const n of res.active) {
    const reports = extractRsc(n);
    if (!reports.length) continue;
    // Attribute surface conditions only to an airport named in the NOTAM's own A) item.
    const ad = n.locations.find(l => ids.includes(l));
    if (!ad) continue;
    rsc[ad] = [...(rsc[ad] ?? []).filter(r => !reports.some(x => x.rwy === r.rwy)), ...reports];
  }
  return json({ generatedAt: now.toISOString(), notams: res.active, removed: { expired: res.expired, cancelled: res.cancelled, replaced: res.replaced }, rsc, perSite, parseErrors: parseErrors.slice(0, 20) }, { sMaxAge: 60, swr: 60 });
});

// ---------------------------------------------------------------- ATIS

export const handleAtis = wrap(async (_req, url) => {
  const ids = parseIds(url);
  if (!ids.length) return errorJson('ids required');
  const force = url.searchParams.get('fresh') === '1';
  const requested = (url.searchParams.get('src') ?? ATIS_SOURCES.join(',')).split(',').filter((s): s is AtisSourceId => (ATIS_SOURCES as readonly string[]).includes(s));
  const enabled = requested.filter(atisSourceConfigured);
  const now = new Date();
  const stations: Record<string, { bulletins: AtisBulletin[]; errors: Record<string, string>; notes: Record<string, string> }> = {};
  for (const id of ids) stations[id] = { bulletins: [], errors: {}, notes: {} };
  const runOne = async (id: string, s: AtisSourceId) => {
    try {
      const t0 = Date.now();
      const f = await fetchAtis(s, id, force);
      if (!f) return;
      for (const raw of f.bulletins) {
        const b = parseAtis(raw, { station: id, source: s, retrievedAt: new Date(Math.min(t0, Date.now())).toISOString(), ref: now });
        // Never show a bulletin under the wrong airport: its own header must name the requested station.
        if (b.stationMismatch) {
          stations[id].notes[s] = `${s} returned a bulletin for ${b.headerStation} when ${id} was requested — discarded`;
          continue;
        }
        stations[id].bulletins.push(b);
      }
      if (f.note) stations[id].notes[s] = f.note;
    } catch (e) {
      stations[id].errors[s] = errMsg(e);
    }
  };
  // ARINC Web D-ATIS is session-based: requests sharing one session are made strictly one at a time.
  const serial = enabled.filter(s => s === 'arinc');
  const parallel = enabled.filter(s => s !== 'arinc');
  const serialRun = (async () => { for (const id of ids) for (const s of serial) await runOne(id, s); })();
  const tasks: Array<[string, AtisSourceId]> = [];
  for (const id of ids) for (const s of parallel) tasks.push([id, s]);
  await Promise.all([serialRun, mapLimit(tasks, 5, ([id, s]) => runOne(id, s))]);
  const sources = ATIS_SOURCES.map(s => ({ source: s, configured: atisSourceConfigured(s), requested: requested.includes(s) }));
  // Licensed sources (ARINC/AeroView): never let a shared CDN cache them.
  const licensed = enabled.some(s => s === 'arinc' || s === 'aeroview');
  return json({ generatedAt: now.toISOString(), stations, sources }, licensed ? {} : { sMaxAge: 30, swr: 30 });
});

// ---------------------------------------------------------------- Outlook (hubs)

export const handleOutlook = wrap(async (_req, url) => {
  const ids = parseIds(url).filter(i => ECCC_CITY[i]);
  if (!ids.length) return errorJson('no supported hub in ids (CYUL, CYYZ, CYYC, CYVR)');
  const force = url.searchParams.get('fresh') === '1';
  const wx = await buildWx(ids, force);
  const city: Record<string, { en: unknown; fr: unknown; errors: string[] }> = {};
  const sources: SourceStatus[] = [];
  await mapLimit(ids, 4, async id => {
    city[id] = { en: null, fr: null, errors: [] };
    await Promise.all((['en', 'fr'] as const).map(async lang => {
      try {
        const r = await ecccCity(id, lang, force);
        city[id][lang] = { ...r.value, fetchedAt: new Date(r.fetchedAt).toISOString(), stale: r.stale };
        if (lang === 'en') sources.push(status(`eccc-${id}`, r, { url: r.value.url }));
      } catch (e) { city[id].errors.push(`${lang}: ${errMsg(e)}`); if (lang === 'en') sources.push({ source: `eccc-${id}`, ok: false, error: errMsg(e) }); }
    }));
  });
  return json({ generatedAt: new Date().toISOString(), wx: wx.stations, city, sources: [...wx.sources, ...sources] }, { sMaxAge: 120, swr: 300 });
});

// ---------------------------------------------------------------- Demand & capacity (FAA AADC)

export const handleDemand = wrap(async (_req, url) => {
  const ids = parseIds(url);
  if (!ids.length) return errorJson('ids required');
  const force = url.searchParams.get('fresh') === '1';
  let coverage: string[] | null = null;
  let coverageError: string | undefined;
  try { coverage = (await aadcList(force)).value; } catch (e) { coverageError = errMsg(e); }
  const airports: Record<string, { ok: boolean; covered: boolean | null; error?: string; fetchedAt?: string; stale?: boolean; data?: unknown }> = {};
  await mapLimit(ids, 4, async id => {
    if (coverage && !coverage.includes(id)) { airports[id] = { ok: false, covered: false, error: 'not covered by the FAA AADC' }; return; }
    try {
      const r = await aadcAirport(id, force);
      airports[id] = { ok: true, covered: true, fetchedAt: new Date(r.fetchedAt).toISOString(), stale: r.stale, data: r.value };
    } catch (e) { airports[id] = { ok: false, covered: coverage ? true : null, error: errMsg(e) }; }
  });
  return json({ generatedAt: new Date().toISOString(), airports, coverage, coverageError, source: 'FAA ATCSCC — Airport Arrival Demand Chart (fly.faa.gov/aadc)' }, { sMaxAge: 60, swr: 120 });
});

// ---------------------------------------------------------------- Map support

export const handleAirspace = wrap(async (_req, url) => {
  const kind = url.searchParams.get('kind') === 'FIR' ? 'FIR' : 'ARTCC';
  const r = await faaBoundaries(kind);
  return json({ kind, fetchedAt: new Date(r.fetchedAt).toISOString(), stale: r.stale, source: 'FAA Aeronautical Information Services — Boundary_Airspace (ArcGIS)', data: r.value }, { sMaxAge: 86400, swr: 86400 });
});

/** GDP scope tiers (ATFM Policy Manual). They are NAV CANADA internal content, so they are not in the code
 *  repository: they come from the VIGIE_GDP_TIERS environment variable and are only served behind the passcode,
 *  never cached by the CDN. */
export const handleTiers = wrap(async () => {
  const raw = env('VIGIE_GDP_TIERS');
  if (!raw) return json({ configured: false, tiers: {} });
  try { return json({ configured: true, tiers: parseTiers(JSON.parse(raw)) }); }
  catch (e) { return json({ configured: false, tiers: {}, error: `VIGIE_GDP_TIERS is not valid: ${e instanceof Error ? e.message : String(e)}` }); }
});

/** Organised oceanic tracks. NAT: FAA NOTAM Management Service public feed (Gander + Shanwick messages).
 *  PACOTS has no public feed: the FAA publishes it through the NMS-API, which needs FAA-issued credentials. */
export const handleTracks = wrap(async (_req, url) => {
  const force = url.searchParams.get('fresh') === '1';
  const r = await natTracks(force);
  return json({
    generatedAt: new Date().toISOString(), fetchedAt: new Date(r.fetchedAt).toISOString(), stale: r.stale, error: r.error,
    source: `FAA NOTAM Management Service — NAT track messages (${NAT_FEED_URL})`, nat: r.value,
    pacots: { available: false, reason: 'No public PACOTS feed. The FAA NMS-API (OAuth client credentials issued by the FAA) carries KZAK/RJJJ track messages; paste a message in the meantime.' },
  }, { sMaxAge: 120, swr: 300 });
});

const WMS_ALLOWED = /^(RADAR_1KM_R(RAI|SNO)|HRDPS\.CONTINENTAL_(PR|RT|PN)|RDPS\.ETA_(PR|PN)|GDPS\.ETA_PN)$/;
export const handleWmsTimes = wrap(async (_req, url) => {
  const layers = (url.searchParams.get('layers') ?? '').split(',').filter(l => WMS_ALLOWED.test(l)).slice(0, 6);
  const out = await Promise.all(layers.map(async l => {
    try { const r = await wmsTimes(l); return { ...r.value, fetchedAt: new Date(r.fetchedAt).toISOString() }; }
    catch (e) { return { layer: l, error: errMsg(e) }; }
  }));
  return json({ generatedAt: new Date().toISOString(), layers: out }, { sMaxAge: 60, swr: 120 });
});

// ---------------------------------------------------------------- Health / config (no secrets)

export const handleHealth = wrap(async () => {
  const auth = Boolean(env('VIGIE_PASSCODE'));
  const atis = Object.fromEntries(ATIS_SOURCES.map(s => [s, atisSourceConfigured(s)]));
  const warnings: string[] = [];
  if ((atis.arinc || atis.aeroview) && !auth) warnings.push('licensed ATIS source configured without VIGIE_PASSCODE: anyone with the link can read it');
  const arincUrl = env('ARINC_DATIS_URL');
  if (arincUrl && !/\{icao\}/i.test(arincUrl)) warnings.push('ARINC_DATIS_URL has no {icao} placeholder: every airport would receive the same station — replace the station code with {icao}');
  // probe nothing upstream here; just report configuration
  const probe = await cached('health:boot', 3600_000, async () => new Date().toISOString());
  return json({ version: VERSION, now: new Date().toISOString(), instanceStarted: probe.value, auth, atis, warnings });
});

export const handleAuthRoute = async (req: Request) => {
  try { return await handleAuth(req); } catch (e) { return json({ error: errMsg(e) }, { status: 500 }); }
};

export const ROUTES: Record<string, (req: Request) => Promise<Response>> = {
  wx: handleWx, notam: handleNotam, atis: handleAtis, outlook: handleOutlook, demand: handleDemand, airspace: handleAirspace, tracks: handleTracks, tiers: handleTiers,
  'wms-times': handleWmsTimes, health: handleHealth, auth: handleAuthRoute,
};
