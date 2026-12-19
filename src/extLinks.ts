// Links that open the current map view in outside chart viewers. Nothing is fetched or embedded: the button opens
// the other site in a new tab, at the same place, under the user's own account there (FR24 Gold, FltPlan).

const r = (x: number, d: number) => Number(x.toFixed(d));
/** Longitude folded into −180…180 (Leaflet keeps counting past the antimeridian with worldCopyJump). */
export const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

/** SkyVector chart ids: 301 World VFR, 302 World Lo (IFR low), 304 World Hi (IFR high). */
export const SKYVECTOR_CHART = { vfr: 301, lo: 302, hi: 304 } as const;

/**
 * SkyVector's zoom runs the other way from a web map's (1 = most detailed; each step about ×1.4).
 * Two SkyVector steps make one web-map zoom level; web zoom 10 ≈ SkyVector 1.
 */
export function skyVectorZoom(webZoom: number): number {
  return Math.max(1, Math.min(14, Math.round(2 * (10 - webZoom)) + 1));
}

export function skyVectorUrl(lat: number, lon: number, webZoom: number, chart: keyof typeof SKYVECTOR_CHART): string {
  return `https://skyvector.com/?ll=${r(lat, 4)},${r(wrapLon(lon), 4)}&chart=${SKYVECTOR_CHART[chart]}&zoom=${skyVectorZoom(webZoom)}`;
}

/** Flightradar24 takes the centre and zoom in the path: /lat,lon/zoom (same zoom scale as a web map). */
export function fr24Url(lat: number, lon: number, webZoom: number): string {
  return `https://www.flightradar24.com/${r(lat, 2)},${r(wrapLon(lon), 2)}/${Math.max(3, Math.min(14, Math.round(webZoom)))}`;
}

/** FltPlan publishes no link that centres its maps on a position: open the site (Navigation → Digital Charts). */
export const FLTPLAN_URL = 'https://www.fltplan.com/';

/** Open the workspace directly. NC-SPACES handles sign-in and the map position stays in Vigie. */
export const AIRSIT_URL = 'https://spaces.navcanada.ca/workspace/airsit';

/** ADS-B Exchange Map Help: icao selects and follows one aircraft, lat/lon/zoom centre a view. */
export function adsbExchangeUrl(lat: number, lon: number, zoom: number, hex?: string): string {
  const base = 'https://globe.adsbexchange.com/';
  if (hex && /^[a-f0-9]{6}$/i.test(hex)) return base + '?icao=' + hex.toLowerCase();
  return base + `?lat=${r(lat, 4)}&lon=${r(wrapLon(lon), 4)}&zoom=${Math.max(1, Math.min(20, Math.round(zoom)))}`;
}
