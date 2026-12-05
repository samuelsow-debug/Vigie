// Seal / unseal the private chart data (data/*.sealed.json) with VIGIE_DATA_KEY (32 bytes, base64).
//   VIGIE_DATA_KEY=… node scripts/data-crypt.mjs seal   plain.json  data/procedures.sealed.json
//   VIGIE_DATA_KEY=… node scripts/data-crypt.mjs unseal data/procedures.sealed.json  plain.json
//   seal-gz: the same, gzipped before encryption (large files such as data/sectors.sealed.json)
// Never commit the plain file: it is NAV CANADA chart data.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
const [cmd, src, dst] = process.argv.slice(2);
const key = Buffer.from(process.env.VIGIE_DATA_KEY ?? '', 'base64');
if (key.length !== 32 || !cmd || !src || !dst) { console.error('usage: VIGIE_DATA_KEY=<base64 32 bytes> node scripts/data-crypt.mjs seal|seal-gz|unseal <in> <out>'); process.exit(2); }
if (cmd === 'seal' || cmd === 'seal-gz') {
  const json = Buffer.from(JSON.stringify(JSON.parse(fs.readFileSync(src, 'utf8'))));
  const plain = cmd === 'seal-gz' ? gzipSync(json, { level: 9 }) : json;
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(plain), c.final()]);
  fs.writeFileSync(dst, JSON.stringify({ v: 1, alg: 'aes-256-gcm', ...(cmd === 'seal-gz' ? { z: 'gzip' } : {}), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') }) + '\n');
} else if (cmd === 'unseal') {
  const s = JSON.parse(fs.readFileSync(src, 'utf8'));
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(s.iv, 'base64'));
  d.setAuthTag(Buffer.from(s.tag, 'base64'));
  const out = Buffer.concat([d.update(Buffer.from(s.data, 'base64')), d.final()]);
  fs.writeFileSync(dst, s.z === 'gzip' ? gunzipSync(out) : out);
} else { console.error('seal or unseal'); process.exit(2); }
console.log(cmd, src, '→', dst);
