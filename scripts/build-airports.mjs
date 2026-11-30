// Builds src/data/airports.json from OurAirports (public domain) + WMM2025 declination + IANA time zones.
// Usage: node scripts/build-airports.mjs [path/to/airports.csv] [path/to/runways.csv]
// Source CSVs: https://github.com/davidmegginson/ourairports-data (airports.csv, runways.csv)
import fs from 'node:fs';
import path from 'node:path';
import geomagnetism from 'geomagnetism';
import tzlookup from '@photostructure/tz-lookup';

const [aPath = '../data-src/airports.csv', rPath = '../data-src/runways.csv'] = process.argv.slice(2);

function parseCsv(text) {
  const rows = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [h, ...rest] = rows;
  return rest.filter(r => r.length === h.length).map(r => Object.fromEntries(h.map((k, i) => [k, r[i]])));
}
const num = v => (v === '' || v == null ? null : Number(v));
const toRad = d => (d * Math.PI) / 180;
const toDeg = r => (r * 180) / Math.PI;
function bearing(lat1, lon1, lat2, lon2) {
  const p1 = toRad(lat1), p2 = toRad(lat2), dl = toRad(lon2 - lon1);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}
const round = (v, d) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

const airports = parseCsv(fs.readFileSync(aPath, 'utf8'));
const runways = parseCsv(fs.readFileSync(rPath, 'utf8'));
const byAirport = new Map();
for (const r of runways) {
  if (!byAirport.has(r.airport_ident)) byAirport.set(r.airport_ident, []);
  byAirport.get(r.airport_ident).push(r);
}
const now = new Date();
const model = geomagnetism.model(now);
const out = [];
for (const a of airports) {
  if (a.iso_country !== 'CA') continue;
  if (!['large_airport', 'medium_airport', 'small_airport'].includes(a.type)) continue;
  if (!/^C[A-Z]{3}$/.test(a.ident)) continue;
  const rws = (byAirport.get(a.ident) || []).filter(r => r.closed !== '1' && r.le_ident && !/^H/.test(r.le_ident));
  if (!rws.length) continue;
  const lat = Number(a.latitude_deg), lon = Number(a.longitude_deg);
  const decl = model.point([lat, lon]).decl; // degrees, east positive
  const rwOut = rws.map(r => {
    const le = { id: r.le_ident, lat: num(r.le_latitude_deg), lon: num(r.le_longitude_deg), elevFt: num(r.le_elevation_ft), dispFt: num(r.le_displaced_threshold_ft), hdgTrue: null, hdgSrc: null };
    const he = { id: r.he_ident, lat: num(r.he_latitude_deg), lon: num(r.he_longitude_deg), elevFt: num(r.he_elevation_ft), dispFt: num(r.he_displaced_threshold_ft), hdgTrue: null, hdgSrc: null };
    if (le.lat != null && he.lat != null && le.lon != null && he.lon != null) {
      le.hdgTrue = round(bearing(le.lat, le.lon, he.lat, he.lon), 1); le.hdgSrc = 'geometry';
      he.hdgTrue = round(bearing(he.lat, he.lon, le.lat, le.lon), 1); he.hdgSrc = 'geometry';
    } else {
      if (r.le_heading_degT) { le.hdgTrue = Number(r.le_heading_degT); le.hdgSrc = 'database'; }
      if (r.he_heading_degT) { he.hdgTrue = Number(r.he_heading_degT); he.hdgSrc = 'database'; }
      if (le.hdgTrue != null && he.hdgTrue == null && he.id) { he.hdgTrue = (le.hdgTrue + 180) % 360; he.hdgSrc = 'database'; }
    }
    for (const e of [le, he]) { e.lat = round(e.lat, 6); e.lon = round(e.lon, 6); }
    return { ends: he.id ? [le, he] : [le], lengthFt: num(r.length_ft), widthFt: num(r.width_ft), surface: r.surface || null, lighted: r.lighted === '1' };
  });
  out.push({
    icao: a.ident, iata: a.iata_code || null, name: a.name, city: a.municipality || null, region: a.iso_region,
    type: a.type, sched: a.scheduled_service === 'yes', lat: round(lat, 5), lon: round(lon, 5), elevFt: num(a.elevation_ft),
    tz: tzlookup(lat, lon), magVar: round(decl, 1), runways: rwOut,
  });
}
out.sort((x, y) => x.icao.localeCompare(y.icao));
const meta = {
  generated: now.toISOString(),
  sources: {
    airports: 'OurAirports (public domain, community-maintained) https://ourairports.com/data/',
    magVar: `NOAA/BGS World Magnetic Model WMM2025, evaluated ${now.toISOString().slice(0, 10)} (east positive)`,
    tz: 'IANA tz via @photostructure/tz-lookup',
  },
  count: out.length,
};
const target = path.resolve('src/data/airports.json');
fs.writeFileSync(target, JSON.stringify({ meta, airports: out }));
console.log('wrote', target, out.length, 'airports', (fs.statSync(target).size / 1024).toFixed(0) + ' KB');
for (const id of ['CYUL', 'CYYZ', 'CYYC', 'CYVR', 'CYYT', 'CYQM', 'CYHZ', 'CYOW', 'CYWG', 'CYEG', 'CYLW']) {
  const a = out.find(x => x.icao === id);
  console.log(id, a?.tz, 'var', a?.magVar, a?.runways.map(r => r.ends.map(e => `${e.id}:${e.hdgTrue}T/${e.hdgTrue == null ? '-' : Math.round(((e.hdgTrue - a.magVar) + 360) % 360)}M`).join(' ')).join(' | '));
}
