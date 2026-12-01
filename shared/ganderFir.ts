// Gander FIR boundaries (CZQX) — not in the FAA Boundary_Airspace data, so taken from the official Canadian source:
// Transport Canada / NAV CANADA, Designated Airspace Handbook (TP 1820E), edition effective 0901Z 29 OCTOBER 2026
// to 0901Z 24 DECEMBER 2026, sections 3.7.1-1 (Gander Oceanic FIR) and 3.7.2-1 (Gander Domestic FIR).
// The points below are copied verbatim from that edition; "thence along latitude / longitude" segments are straight
// lines on the map (a parallel or a meridian), so no extra points are needed. Display only — not for navigation.
// FIR limits rarely change, but re-check them against the current DAH (navcanada.ca, 56-day cycle) when it does.

export const GANDER_SOURCE = 'NAV CANADA DAH (TP 1820), 29 OCT 2026';
export const GANDER_SOURCE_LONG = 'Transport Canada / NAV CANADA — Designated Airspace Handbook (TP 1820E), effective 0901Z 29 OCT 2026 to 0901Z 24 DEC 2026, §3.7.1-1 and §3.7.2-1';

/** DAH §3.7.1-1 — Gander Oceanic Flight Information Region. */
export const GANDER_OCEANIC_DAH = [
  `N45°00'00.00" W030°00'00.00"`, // thence westerly along latitude N45°00'00.00"
  `N45°00'00.00" W051°00'00.00"`,
  `N49°00'00.00" W051°00'00.00"`,
  `N53°00'00.00" W054°00'00.00"`,
  `N57°00'00.00" W059°00'00.00"`,
  `N58°28'16.00" W060°21'04.00"`,
  `N61°00'00.00" W063°00'00.00"`,
  `N64°00'00.00" W063°00'00.00"`,
  `N65°00'00.00" W060°00'00.00"`,
  `N65°00'00.00" W057°45'00.00"`,
  `N58°30'00.00" W050°00'00.00"`, // thence easterly along latitude N58°30'00.00"
  `N58°30'00.00" W043°00'00.00"`,
  `N63°30'00.00" W039°00'00.00"`,
  `N61°00'00.00" W030°00'00.00"`,
  `N45°00'00.00" W030°00'00.00"`, // point of beginning
];

/** DAH §3.7.2-1 — Gander Domestic Flight Information Region. */
export const GANDER_DOMESTIC_DAH = [
  `N45°00'00.00" W051°00'00.00"`,
  `N45°00'00.00" W053°00'00.00"`,
  `N44°26'48.00" W056°03'06.00"`,
  `N45°36'43.00" W056°28'25.00"`,
  `N48°30'00.00" W062°00'00.00"`,
  `N49°18'00.00" W061°00'00.00"`, // thence northerly along longitude W061°00'00.00"
  `N49°32'00.00" W061°00'00.00"`,
  `N51°00'00.00" W058°00'00.00"`,
  `N51°17'00.00" W057°00'00.00"`, // thence northerly along longitude W057°00'00.00"
  `N51°44'06.00" W057°00'00.00"`,
  `N52°11'47.00" W058°08'34.00"`,
  `N51°38'00.00" W059°30'00.00"`,
  `N51°20'00.00" W059°30'00.00"`,
  `N50°50'00.00" W060°00'00.00"`,
  `N50°50'00.00" W062°05'00.00"`,
  `N51°25'00.00" W064°00'00.00"`,
  `N53°42'00.00" W064°55'00.00"`,
  `N54°25'00.00" W065°20'00.00"`,
  `N55°05'00.00" W065°05'00.00"`,
  `N55°21'20.00" W064°00'00.00"`, // thence northerly along longitude W064°00'00.00"
  `N57°33'00.00" W064°00'00.00"`,
  `N58°28'16.00" W060°21'04.00"`,
  `N57°00'00.00" W059°00'00.00"`,
  `N53°00'00.00" W054°00'00.00"`,
  `N49°00'00.00" W051°00'00.00"`,
  `N45°00'00.00" W051°00'00.00"`, // point of beginning
];

const DMS = /^([NS])(\d{2})°(\d{2})'(\d{2}(?:\.\d+)?)"\s+([EW])(\d{3})°(\d{2})'(\d{2}(?:\.\d+)?)"$/;

/** `N58°28'16.00" W060°21'04.00"` → [lon, lat] in decimal degrees (GeoJSON order). */
export function dahPoint(s: string): [number, number] {
  const m = DMS.exec(s.trim());
  if (!m) throw new Error(`bad DAH coordinate: ${s}`);
  const dd = (d: string, mi: string, se: string) => Number(d) + Number(mi) / 60 + Number(se) / 3600;
  const lat = dd(m[2], m[3], m[4]) * (m[1] === 'S' ? -1 : 1);
  const lon = dd(m[6], m[7], m[8]) * (m[5] === 'W' ? -1 : 1);
  return [Math.round(lon * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6];
}

const feature = (name: string, pts: string[]): GeoJSON.Feature<GeoJSON.Polygon> => ({
  type: 'Feature',
  properties: { IDENT: 'CZQX', NAME: name, TYPE_CODE: 'FIR', COUNTRY: 'CANADA', SOURCE: GANDER_SOURCE },
  geometry: { type: 'Polygon', coordinates: [pts.map(dahPoint)] },
});

/** Gander Oceanic and Gander Domestic FIRs as GeoJSON features shaped like the FAA Boundary_Airspace records. */
export function ganderFirFeatures(): GeoJSON.Feature<GeoJSON.Polygon>[] {
  return [feature('GANDER OCEANIC FIR', GANDER_OCEANIC_DAH), feature('GANDER DOMESTIC FIR', GANDER_DOMESTIC_DAH)];
}

/** FAA FIR collection + Gander from the DAH. Any CZQX FIR the FAA might publish later is replaced, never doubled. */
export function withGander(fc: GeoJSON.FeatureCollection): GeoJSON.FeatureCollection {
  const keep = (fc.features ?? []).filter(f => !(String(f.properties?.IDENT ?? '').toUpperCase() === 'CZQX' && f.properties?.TYPE_CODE === 'FIR'));
  return { ...fc, features: [...keep, ...ganderFirFeatures()] };
}
