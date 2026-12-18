import { isNote, type Note } from './model';

export type Pair = { secret: string; slot: 'a' | 'b' };
const hex = (bytes: Uint8Array) => Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('');
export const secret = () => hex(crypto.getRandomValues(new Uint8Array(16)));
const encode = (s: string) => new TextEncoder().encode(s);

export async function exchange(pair: Pair, notes: Note[], signal: AbortSignal) {
  if (!/^[a-f0-9]{32}$/.test(pair.secret)) throw Error('Key');
  const digest = async (purpose: string) =>
    crypto.subtle.digest('SHA-256', encode('vigie/1/' + purpose + '/' + pair.secret));
  const room = hex(new Uint8Array(await digest('room')));
  const key = await crypto.subtle.importKey('raw', await digest('key'), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = encode(JSON.stringify(notes));
  if (body.length > 95000) throw Error('Size');
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encode(pair.slot) }, key, body);
  const box = btoa(Array.from([...iv, ...new Uint8Array(ciphertext)], (n) => String.fromCharCode(n)).join(''));
  const response = await fetch('/api/health?what=shift', {
    method: 'POST',
    cache: 'no-store',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ room, slot: pair.slot, box }),
  });
  if (!response.ok) throw Error('Relay');
  const peer = (await response.json()).box;
  if (peer === null) return null;
  if (typeof peer !== 'string' || peer.length > 128000) throw Error('Envelope');
  const bytes = Uint8Array.from(atob(peer), (s) => s.charCodeAt(0));
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: encode(pair.slot === 'a' ? 'b' : 'a') },
    key,
    bytes.slice(12),
  );
  const remote: Note[] = JSON.parse(new TextDecoder().decode(plain));
  if (!Array.isArray(remote) || !remote.every(isNote)) throw Error('Data');
  return remote;
}
