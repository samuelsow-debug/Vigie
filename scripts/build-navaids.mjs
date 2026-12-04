// Builds src/data/navaids-ca.json: Canadian radio navaids from OurAirports (public domain, community-maintained, not
// an official source), for the map's "Waypoints & navaids" layer. US navaids come live from the FAA instead.
// Usage: node scripts/build-navaids.mjs path/to/navaids.csv [YYYY-MM-DD read date]
// Source CSV: https://github.com/davidmegginson/ourairports-data (navaids.csv)
import fs from 'node:fs';

const [src = '../data-src/navaids.csv', read = new Date().toISOString().slice(0, 10)] = process.argv.slice(2);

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

// OurAirports type → Vigie type; anything else (markers, …) is left out
const TYPE = { VOR: 'VOR', 'VOR-DME': 'VORDME', VORTAC: 'VORTAC', TACAN: 'TACAN', DME: 'DME', NDB: 'NDB', 'NDB-DME': 'NDBDME' };
// OurAirports usage → structure: 1 low, 2 high, 3 both (terminal and unknown aids are drawn with the low structure)
const USE = { LO: 1, HI: 2, BOTH: 3, TERMINAL: 1, RNAV: 1, '': 1 };
const r5 = v => Math.round(Number(v) * 1e5) / 1e5;
/** VOR/DME frequencies are in kHz in the file: 116300 → "116.30"; NDB stays in kHz. */
const freq = (type, khz) => {
  const k = Number(khz);
  if (!k) return null;
  return type.startsWith('NDB') ? String(k) : (k / 1000).toFixed(2);
};

const rows = parseCsv(fs.readFileSync(src, 'utf8')).filter(r => r.iso_country === 'CA' && TYPE[r.type] && r.latitude_deg && r.longitude_deg);
const navaids = rows
  .map(r => {
    const type = TYPE[r.type];
    // [ident, name, type, lat, lon, structure, frequency, DME channel]
    return [r.ident, r.name, type, r5(r.latitude_deg), r5(r.longitude_deg), USE[r.usageType] ?? 1, freq(type, r.frequency_khz), r.dme_channel || null];
  })
  .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
fs.writeFileSync(new URL('../src/data/navaids-ca.json', import.meta.url), JSON.stringify({ source: 'OurAirports navaids.csv', read, navaids }) + '\n');
console.log(`navaids-ca.json: ${navaids.length} Canadian navaids (read ${read})`);
