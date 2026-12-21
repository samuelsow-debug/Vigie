// People who can sign in: a username and a PIN. One private document holds them (Vercel Blob in production, or the file
// named by VIGIE_ACCOUNTS_FILE on a self-hosted server). PINs are never stored: only a slow hash keyed with
// VIGIE_PASSCODE, which is not in the document. Changing that passcode therefore voids every PIN and reopens the setup.
import { createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from '@vercel/blob';
import { env } from './http';

export interface Account {
  id: string; name: string; admin: boolean;
  salt: string; hash: string;
  /** which VIGIE_PASSCODE the PIN was set under */ key: string;
  /** raised when the PIN is changed: ends the sessions opened before */ ver: number;
  /** a PIN given by an administrator, to be replaced at the first sign-in, valid until then (ms) */ tempUntil?: number;
  fails: number; lockUntil?: number;
  created: number; last?: number;
}
export interface Book { v: 1; passcodeOff: boolean; users: Account[] }
export class AccountError extends Error { constructor(message: string, public status = 400, public code = 'invalid') { super(message); } }

export const MAX_ACCOUNTS = 200;
const TEMP_MS = 7 * 86_400_000, CACHE_MS = 60_000;
const LOCK = { every: 5, ms: 15 * 60_000, maxMs: 24 * 3_600_000 };
const blank = (): Book => ({ v: 1, passcodeOff: false, users: [] });
const pass = () => env('VIGIE_PASSCODE') ?? '';
export const passKey = () => createHmac('sha256', pass()).update('vigie-accounts').digest('hex').slice(0, 24);

// ---------------------------------------------------------------- storage

const file = () => env('VIGIE_ACCOUNTS_FILE')?.trim();
const blob = () => Boolean(env('BLOB_STORE_ID')?.trim() || env('BLOB_READ_WRITE_TOKEN')?.trim());
/** Accounts need a place that outlives the server; without one Vigie keeps the shared passcode only. */
export const accountsSupported = () => Boolean(pass() && (file() || blob()));
const blobPath = () => `vigie/accounts/${env('VERCEL_ENV') === 'production' ? 'production' : 'other'}.json`;

function parse(text: string): Book {
  const b = JSON.parse(text) as Book;
  if (b?.v !== 1 || !Array.isArray(b.users)) throw new Error('unreadable accounts');
  return b;
}
async function read(): Promise<{ book: Book; etag?: string }> {
  const f = file();
  if (f) {
    try { return { book: parse(await fs.readFile(f, 'utf8')) }; }
    catch (e) { if ((e as { code?: string }).code === 'ENOENT') return { book: blank() }; throw e; }
  }
  const abortSignal = AbortSignal.timeout(5000);
  let etag: string;
  try { etag = (await head(blobPath(), { abortSignal })).etag; }
  catch (e) { if (e instanceof BlobNotFoundError) return { book: blank() }; throw e; }
  const r = await get(blobPath(), { access: 'private', useCache: false, abortSignal });
  if (!r || r.statusCode !== 200) throw new Error('unreadable accounts');
  return { book: parse(await new Response(r.stream).text()), etag };
}

let kept: { book: Book; at: number } | null = null;
let reading: Promise<Book> | null = null;
export function forgetAccounts() { kept = null; reading = null; }

/** The accounts as known here, at most `maxAge` old. */
export async function accounts(maxAge = CACHE_MS): Promise<Book> {
  if (!accountsSupported()) return blank();
  if (kept && Date.now() - kept.at < maxAge) return kept.book;
  const from = Date.now();
  reading ??= read().then(({ book }) => {
    // a change saved here while this read was under way is newer than what it brought back
    if (kept && kept.at >= from) return kept.book;
    kept = { book, at: Date.now() };
    return book;
  }).finally(() => { reading = null; });
  return reading;
}

let queue: Promise<unknown> = Promise.resolve();
/** Change the accounts from their latest state; a change made elsewhere meanwhile is never overwritten. */
export function change<T>(fn: (b: Book) => T): Promise<T> {
  const run = async () => {
    if (!accountsSupported()) throw new AccountError('accounts need private storage on this server', 503, 'unsupported');
    for (let attempt = 0; attempt < 8; attempt++) {
      let current;
      try { current = await read(); } catch { throw new AccountError('accounts unavailable', 503, 'unavailable'); }
      const { book, etag } = current;
      const out = fn(book), text = JSON.stringify(book);
      const f = file();
      try {
        if (f) { await fs.writeFile(`${f}.tmp`, text, { mode: 0o600 }); await fs.rename(`${f}.tmp`, f); }
        else await put(blobPath(), text, { access: 'private', addRandomSuffix: false, contentType: 'application/json',
          ...(etag ? { ifMatch: etag } : { allowOverwrite: false }) });
      } catch (e) {
        // changed or created by another server since it was read: start again from the new state
        if (!f && (e instanceof BlobPreconditionFailedError || (!etag && await head(blobPath()).then(() => true, () => false)))) {
          await new Promise(r => setTimeout(r, 40 + Math.random() * 160));
          continue;
        }
        throw new AccountError('accounts unavailable', 503, 'unavailable');
      }
      kept = { book, at: Date.now() };
      return out;
    }
    throw new AccountError('accounts busy, try again', 503, 'unavailable');
  };
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}

// ---------------------------------------------------------------- rules

export const usable = (u: Account, now = Date.now()) => u.key === passKey() && !(u.tempUntil && u.tempUntil < now);
/** No administrator can sign in: the passcode is what sets the accounts up (first use, or after it was changed). */
export const setupOpen = (b: Book) => !b.users.some(u => u.admin && usable(u));
export const passcodeAllowed = (b: Book) => !b.passcodeOff || setupOpen(b);

export function cleanName(v: unknown): string {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!/^[a-z0-9][a-z0-9._-]{1,31}$/.test(s)) throw new AccountError('username: 2 to 32 letters, digits, dots or dashes', 400, 'name');
  return s;
}
export function weakPin(pin: string): boolean {
  if (/^(\d)\1+$/.test(pin) || /^(\d{2})\1+$/.test(pin) || /^(\d{3})\1+$/.test(pin)) return true;
  return '01234567890123456789'.includes(pin) || '98765432109876543210'.includes(pin);
}
export function checkPin(v: unknown): string {
  if (typeof v !== 'string' || !/^\d{6,12}$/.test(v)) throw new AccountError('PIN: 6 to 12 digits', 400, 'pin');
  if (weakPin(v)) throw new AccountError('PIN too easy to guess', 400, 'weak');
  return v;
}
export function randomPin(): string {
  for (;;) { const p = String(randomInt(0, 1_000_000)).padStart(6, '0'); if (!weakPin(p)) return p; }
}
function hashPin(pin: string, salt: string): Promise<string> {
  const keyed = createHmac('sha256', pass()).update(`${salt}:${pin}`).digest();
  return new Promise((ok, no) => scrypt(keyed, salt, 32, { N: 16384, r: 8, p: 1 }, (e, d) => e ? no(e) : ok(d.toString('hex'))));
}
async function secret(pin: string) {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: await hashPin(pin, salt), key: passKey() };
}
const find = (b: Book, id: string) => {
  const u = b.users.find(x => x.id === id);
  if (!u) throw new AccountError('no such account', 404, 'gone');
  return u;
};
const lastAdmin = (b: Book, u: Account) => u.admin && !b.users.some(x => x !== u && x.admin && !x.tempUntil && usable(x));

// ---------------------------------------------------------------- actions

const unknown = new Map<string, { n: number; until: number }>();
/** Checks a PIN. The try is counted before the check, so that guesses sent together cannot slip past the lock. */
export async function verifyPin(rawName: unknown, pin: unknown): Promise<Account | null> {
  const name = typeof rawName === 'string' ? rawName.trim().toLowerCase().slice(0, 64) : '';
  const given = typeof pin === 'string' ? pin.slice(0, 64) : '';
  const now = Date.now();
  const locked = (until: number) => Object.assign(new AccountError('account locked', 429, 'locked'), { until });
  let user: Account | null = null;
  try { user = (await accounts(0)).users.find(u => u.name === name) ?? null; }
  catch { throw new AccountError('accounts unavailable', 503, 'unavailable'); }
  if (!user) {
    // the same answers and the same work as for a real name, so that names cannot be tested
    const k = unknown.get(name);
    if (k && k.until > now) throw locked(k.until);
    const n = (k?.n ?? 0) + 1;
    if (unknown.size > 2000) unknown.clear();
    unknown.set(name, { n, until: n % LOCK.every === 0 ? now + LOCK.ms : 0 });
    await hashPin(given, 'none');
    return null;
  }
  const id = user.id;
  const tried = await change(b => {
    const u = find(b, id);
    if (u.lockUntil && u.lockUntil > now) throw locked(u.lockUntil);
    u.fails++;
    if (u.fails % LOCK.every === 0) u.lockUntil = now + Math.min(LOCK.maxMs, LOCK.ms * 2 ** (u.fails / LOCK.every - 1));
    return { ...u };
  });
  const got = Buffer.from(await hashPin(given, tried.salt), 'hex'), want = Buffer.from(tried.hash, 'hex');
  if (got.length !== want.length || !timingSafeEqual(got, want) || !usable(tried)) return null;
  return tried;
}
/** After a right PIN: clears the count and, with a new PIN, replaces the old one. */
export async function signedIn(id: string, ver: number, newPin?: string): Promise<Account> {
  const s = newPin ? await secret(newPin) : null;
  return change(b => {
    const u = find(b, id);
    if (u.ver !== ver) throw new AccountError('the PIN was changed meanwhile', 401, 'bad');
    u.fails = 0; delete u.lockUntil; u.last = Date.now();
    if (s) { Object.assign(u, s); u.ver++; delete u.tempUntil; }
    return { ...u };
  });
}
export async function setupAdmin(name: string, pin: string): Promise<Account> {
  const s = await secret(pin);
  return change(b => {
    if (!setupOpen(b)) throw new AccountError('an administrator already exists', 409, 'exists');
    let u = b.users.find(x => x.name === name);
    if (!u) { u = { id: randomBytes(8).toString('hex'), name, admin: true, ver: 0, fails: 0, created: Date.now(), ...s }; b.users.push(u); }
    Object.assign(u, s, { admin: true, fails: 0, last: Date.now() });
    u.ver++; delete u.tempUntil; delete u.lockUntil;
    return { ...u };
  });
}
/** Everything below is for an administrator, checked against the latest state in the same change. */
const asAdmin = <T>(by: { id: string; ver: number }, fn: (b: Book, me: Account) => T) => change(b => {
  const me = b.users.find(u => u.id === by.id);
  if (!me?.admin || me.ver !== by.ver || !usable(me)) throw new AccountError('administrators only', 403, 'forbidden');
  return fn(b, me);
});
export async function addAccount(by: Account, name: string, admin: boolean) {
  const pin = randomPin(), s = await secret(pin);
  await asAdmin(by, b => {
    if (b.users.some(u => u.name === name)) throw new AccountError('username already used', 409, 'exists');
    if (b.users.length >= MAX_ACCOUNTS) throw new AccountError('too many accounts', 409, 'full');
    b.users.push({ id: randomBytes(8).toString('hex'), name, admin, ver: 1, fails: 0, created: Date.now(), tempUntil: Date.now() + TEMP_MS, ...s });
  });
  return pin;
}
export async function resetPin(by: Account, id: string) {
  const pin = randomPin(), s = await secret(pin);
  await asAdmin(by, (b, me) => {
    const u = find(b, id);
    if (u === me) throw new AccountError('change your own PIN instead', 409, 'self');
    Object.assign(u, s, { fails: 0, tempUntil: Date.now() + TEMP_MS });
    u.ver++; delete u.lockUntil;
  });
  return pin;
}
export const removeAccount = (by: Account, id: string) => asAdmin(by, (b, me) => {
  const u = find(b, id);
  if (u === me) throw new AccountError('you cannot remove yourself', 409, 'self');
  b.users.splice(b.users.indexOf(u), 1);
});
export const setAdmin = (by: Account, id: string, admin: boolean) => asAdmin(by, b => {
  const u = find(b, id);
  if (!admin && lastAdmin(b, u)) throw new AccountError('the last administrator', 409, 'last');
  u.admin = admin;
});
export const setPasscodeOff = (by: Account, off: boolean) => asAdmin(by, b => { b.passcodeOff = off; });
/** What an administrator sees: never a hash. */
export const listed = (b: Book, now = Date.now()) => ({
  passcodeOff: b.passcodeOff,
  users: b.users.map(u => ({ id: u.id, name: u.name, admin: u.admin, last: u.last ?? null,
    state: u.lockUntil && u.lockUntil > now ? 'locked' as const : !usable(u, now) ? 'expired' as const : u.tempUntil ? 'new' as const : 'ok' as const }))
    .sort((a, z) => a.name.localeCompare(z.name)),
});
