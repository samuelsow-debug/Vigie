// NAV CANADA chart data read by the NOC (procedures) is licensed, and this repository is public: the data is kept
// here only encrypted (AES-256-GCM). The key is the VIGIE_DATA_KEY server setting (32 bytes, base64); the decrypted
// data is only served behind the passcode, never cached by the CDN. See scripts/data-crypt.mjs to update it.
import { createDecipheriv } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

/** z: 'gzip' when the plain JSON was gzipped before encryption (large files) */
export interface Sealed { v: 1; alg: 'aes-256-gcm'; z?: 'gzip'; iv: string; tag: string; data: string }

export function unseal(sealed: Sealed, keyB64: string): unknown {
  const key = Buffer.from(keyB64, 'base64');
  if (key.length !== 32) throw new Error('VIGIE_DATA_KEY must be 32 bytes, base64');
  if (sealed?.v !== 1 || sealed.alg !== 'aes-256-gcm') throw new Error('unknown sealed format');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
  d.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  const out = Buffer.concat([d.update(Buffer.from(sealed.data, 'base64')), d.final()]);
  return JSON.parse((sealed.z === 'gzip' ? gunzipSync(out) : out).toString('utf8'));
}
