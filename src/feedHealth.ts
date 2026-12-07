// What Vigie does when a feed answers but the sources behind it failed.
//
// The server answers HTTP 200 with whatever it could get, plus the error of each source. A failed source must never
// look like "nothing to report": no METAR is not "no weather", and no NOTAM is not "no closure". So, for what could
// not be refreshed, Vigie keeps the last data it received in this session (it keeps its own times, so it ages and is
// flagged as usual) and reports the failure: in the top bar, on the runway cards and in the NOTAM list.
// Nothing is carried between demonstration and live data (src/api.ts empties the feeds when the mode changes).
import type { FeedKey } from './store';

/** Feed error text when the feed answered but none of its sources did. */
export const SOURCES_DOWN = 'sources unreachable';

interface SourceStatus { source?: string; ok?: boolean; error?: string; note?: string }
interface WxStation { metar: unknown | null; metarSource: string | null; taf: unknown | null; tafSource: string | null; recent: unknown[]; alternates: unknown[]; errors: string[]; carried?: Array<'metar' | 'taf'> }
interface WxFeed { stations: Record<string, WxStation>; sources?: SourceStatus[] }
export interface SiteStatus { ok: boolean; error?: string; fetchedAt?: string; note?: string; /** NOTAMs kept from the last refresh that worked */ carried?: boolean }
interface NotamFeedLike { notams: Array<{ id: string; queriedFor?: string }>; rsc: Record<string, unknown[]>; perSite: Record<string, SiteStatus> }

/** The feed answered, but every source behind it failed: the refresh did not work. */
export function sourcesDown(key: FeedKey, data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  if (key === 'wx') {
    // (the NAV CANADA source is asked airport by airport and reports "n requests ok": some answers = not down)
    const s = (data as WxFeed).sources ?? [];
    return s.length > 0 && s.every(x => x.ok === false && !/^[1-9]\d* requests ok/.test(x.note ?? ''));
  }
  if (key === 'notam') {
    const p = Object.values((data as NotamFeedLike).perSite ?? {});
    return p.length > 0 && p.every(x => x.ok === false);
  }
  return false;
}

/** `next` with the last data received for what its failed sources could not refresh (taken from `prev`). */
export function carryOver<T>(key: FeedKey, prev: T | null, next: T): T {
  if (!prev || !next || typeof next !== 'object') return next;
  if (key === 'wx') {
    const p = prev as unknown as WxFeed, n = next as unknown as WxFeed;
    if (!n.stations || !p.stations || !(n.sources ?? []).some(s => s.ok === false)) return next; // every source answered
    const stations: Record<string, WxStation> = {};
    for (const [id, st] of Object.entries(n.stations)) {
      const old = p.stations[id];
      const carried: Array<'metar' | 'taf'> = [];
      let s = st;
      if (!st.metar && old?.metar) { s = { ...s, metar: old.metar, metarSource: old.metarSource, recent: st.recent.length ? st.recent : old.recent }; carried.push('metar'); }
      if (!st.taf && old?.taf) { s = { ...s, taf: old.taf, tafSource: old.tafSource }; carried.push('taf'); }
      stations[id] = carried.length ? { ...s, carried, errors: [...st.errors.filter(e => !(carried.includes('metar') && /^no METAR/.test(e)) && !(carried.includes('taf') && /^no TAF/.test(e))), `${carried.map(c => c.toUpperCase()).join(' and ')} not refreshed: the last one received is shown`] } : st;
    }
    return { ...n, stations } as unknown as T;
  }
  if (key === 'notam') {
    const p = prev as unknown as NotamFeedLike, n = next as unknown as NotamFeedLike;
    if (!n.perSite || !p.perSite) return next;
    const failed = Object.entries(n.perSite).filter(([site, s]) => s.ok === false && p.perSite[site] && (p.perSite[site].ok || p.perSite[site].carried)).map(([site]) => site);
    if (!failed.length) return next;
    const have = new Set(n.notams.map(x => x.id));
    const kept = p.notams.filter(x => x.queriedFor != null && failed.includes(x.queriedFor) && !have.has(x.id));
    const perSite = { ...n.perSite }, rsc = { ...n.rsc };
    for (const site of failed) {
      perSite[site] = { ...n.perSite[site], fetchedAt: n.perSite[site].fetchedAt ?? p.perSite[site].fetchedAt, carried: true };
      if (!rsc[site] && p.rsc?.[site]) rsc[site] = p.rsc[site];
    }
    return { ...n, notams: [...n.notams, ...kept], rsc, perSite } as unknown as T;
  }
  if (key === 'demand') {
    // an arrival list that could not be retrieved again: the last one received stays, marked as not refreshed
    type Entry = { ok: boolean; covered: boolean | null; error?: string; fetchedAt?: string; stale?: boolean; data?: unknown };
    const p = prev as unknown as { airports?: Record<string, Entry> }, n = next as unknown as { airports?: Record<string, Entry> };
    if (!n.airports || !p.airports) return next;
    const airports = { ...n.airports };
    let any = false;
    for (const [id, a] of Object.entries(n.airports)) {
      const old = p.airports[id];
      if (!a.ok && a.covered !== false && old?.ok && old.data) { airports[id] = { ...old, stale: true, error: a.error }; any = true; }
    }
    return any ? { ...n, airports } as unknown as T : next;
  }
  return next;
}
