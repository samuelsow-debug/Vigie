// Build-time check: does VIGIE_DATA_KEY open the sealed files in data/? Prints only the result and the top-level
// keys, never the key or the data. Never fails the build (a deploy without the key still works: the features say
// "not configured"), so a wrong key shows in the build log instead.
import { createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const FILES = [['procedures.sealed.json', d => Object.keys(d)], ['atfm.sealed.json', d => Object.keys(d.airports ?? {})], ['sectors.sealed.json', d => (d.firs ?? []).map(f => f.id)], ['navdah.sealed.json', d => [`issue ${d.issue}`, `${d.fixes?.length ?? 0} fixes`, `${d.navaids?.length ?? 0} navaids`]], ['admfix.sealed.json', d => Object.keys(d)]];
const keyB64 = process.env.VIGIE_DATA_KEY;
if (!keyB64) {
  console.log('[data-key] VIGIE_DATA_KEY not set: the procedures layer and the capacity check will say they are not configured');
} else {
  for (const [file, keys] of FILES) {
    try {
      const s = JSON.parse(readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8'));
      const key = Buffer.from(keyB64, 'base64');
      if (key.length !== 32) throw new Error('not 32 bytes (base64)');
      const d = createDecipheriv('aes-256-gcm', key, Buffer.from(s.iv, 'base64'));
      d.setAuthTag(Buffer.from(s.tag, 'base64'));
      const raw = Buffer.concat([d.update(Buffer.from(s.data, 'base64')), d.final()]);
      const data = JSON.parse((s.z === 'gzip' ? gunzipSync(raw) : raw).toString('utf8'));
      console.log(`[data-key] VIGIE_DATA_KEY opens data/${file}: ${keys(data).sort().join(', ')}`);
    } catch (e) {
      console.log(`[data-key] WARNING: VIGIE_DATA_KEY does not open data/${file} (${e instanceof Error ? e.message : e})`);
    }
  }
}
