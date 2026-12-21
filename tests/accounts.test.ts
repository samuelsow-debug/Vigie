// Usernames and PINs: set-up, sign-in, locks, revocation, and what the shared passcode may still do.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as acc from '../server/accounts';
import { guard, handleAuth } from '../server/http';

const PASS = 'ops room passcode', PIN = '482915', OWN = '730264';
let file = '', ip = 0;
const url = 'http://localhost/api/auth';
const post = (body: unknown, cookie = '', from = `10.0.0.${ip}`) => handleAuth(new Request(url, { method: 'POST', body: JSON.stringify(body), headers: { cookie, 'x-forwarded-for': from, 'x-real-ip': from } }));
const cookieOf = (r: Response) => (r.headers.get('set-cookie') ?? '').split(';')[0];
const state = async (cookie = '') => (await handleAuth(new Request(url, { headers: { cookie } }))).json();
const allowed = async (cookie: string) => await guard(new Request('http://localhost/api/wx', { headers: { cookie } })) === null;
const setup = async (user = 'chief') => cookieOf(await post({ action: 'setup', passcode: PASS, user, pin: PIN }));
const person = async (admin: string, name = 'alex') => {
  const r = await (await post({ action: 'add', user: name }, admin)).json();
  const done = await post({ user: name, pin: r.pin, newPin: OWN });
  return { cookie: cookieOf(done), id: r.users.find((u: { name: string }) => u.name === name).id as string, temp: r.pin as string };
};

beforeEach(async () => {
  ip++;
  file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'vigie-acc-')), 'accounts.json');
  vi.stubEnv('VIGIE_PASSCODE', PASS); vi.stubEnv('VIGIE_ACCOUNTS_FILE', file);
  acc.forgetAccounts();
});
afterEach(async () => { vi.useRealTimers(); vi.unstubAllEnvs(); acc.forgetAccounts(); await fs.rm(path.dirname(file), { recursive: true, force: true }); });

describe('usernames and PINs', () => {
  it('changes nothing until an administrator exists', async () => {
    const r = await post({ passcode: PASS });
    expect(r.status).toBe(200);
    expect(await allowed(cookieOf(r))).toBe(true);
    expect(await state(cookieOf(r))).toMatchObject({ required: true, ok: true, user: null, supported: true, accounts: false, passcode: true });
  });
  it('stays with the passcode where nothing can store accounts', async () => {
    vi.stubEnv('VIGIE_ACCOUNTS_FILE', ''); vi.stubEnv('BLOB_STORE_ID', ''); vi.stubEnv('BLOB_READ_WRITE_TOKEN', '');
    expect(await state()).toMatchObject({ supported: false, accounts: false, passcode: true });
    expect((await post({ action: 'setup', passcode: PASS, user: 'chief', pin: PIN })).status).toBe(503);
    expect(await allowed(cookieOf(await post({ passcode: PASS })))).toBe(true);
  });
  it('lets the passcode create the first administrator, once', async () => {
    expect((await post({ action: 'setup', passcode: 'wrong', user: 'chief', pin: PIN })).status).toBe(401);
    const c = await setup(' Chief ');
    expect(await state(c)).toMatchObject({ ok: true, user: { name: 'chief', admin: true }, accounts: true });
    expect(await allowed(c)).toBe(true);
    expect((await post({ action: 'setup', passcode: PASS, user: 'other', pin: PIN })).status).toBe(409);
  });
  it('keeps neither PIN nor passcode in the file', async () => {
    const { temp } = await person(await setup());
    const text = await fs.readFile(file, 'utf8');
    for (const s of [PIN, OWN, temp, PASS]) expect(text).not.toContain(s);
  });
  it('makes a new person choose their own PIN before any session', async () => {
    const admin = await setup();
    const { pin } = await (await post({ action: 'add', user: 'Alex' }, admin)).json();
    const first = await post({ user: 'alex', pin });
    expect(first.status).toBe(409);
    expect(await first.json()).toMatchObject({ change: true });
    expect(first.headers.get('set-cookie')).toBeNull();
    expect(await (await post({ user: 'alex', pin, newPin: pin })).json()).toMatchObject({ code: 'same' });
    expect(await (await post({ user: 'alex', pin, newPin: '123456' })).json()).toMatchObject({ code: 'weak' });
    const done = await post({ user: 'ALEX', pin, newPin: OWN });
    expect(done.status).toBe(200);
    expect(await allowed(cookieOf(done))).toBe(true);
    expect((await post({ user: 'alex', pin })).status).toBe(401);
    expect((await post({ user: 'alex', pin: OWN })).status).toBe(200);
  });
  it('ends an unused temporary PIN after 7 days', async () => {
    const admin = await setup();
    const { pin } = await (await post({ action: 'add', user: 'alex' }, admin)).json();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 8 * 86_400_000 });
    expect((await post({ user: 'alex', pin, newPin: OWN })).status).toBe(401);
  });
  it('refuses weak PINs and bad names', () => {
    for (const p of ['12345', '111111', '123456', '654321', '121212', '123123', '890123', 'abcdef', '1234567890123']) expect(() => acc.checkPin(p), p).toThrow();
    expect(acc.checkPin(PIN)).toBe(PIN);
    for (const n of ['', 'a', '-ab', 'a b', 'é1', 'x'.repeat(33), 7]) expect(() => acc.cleanName(n)).toThrow();
    for (let i = 0; i < 200; i++) expect(() => acc.checkPin(acc.randomPin())).not.toThrow();
  });
  it('answers the same for an unknown name and a wrong PIN', async () => {
    await setup();
    const a = await post({ user: 'chief', pin: '000001' }, '', '10.1.0.1'), b = await post({ user: 'nobody', pin: '000001' }, '', '10.1.0.2');
    expect([a.status, await a.json()]).toEqual([b.status, await b.json()]);
  });
  it('locks an account after 5 wrong PINs, whatever the address, even sent together', async () => {
    await setup();
    const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => post({ user: 'chief', pin: '000001' }, '', `10.2.0.${i}`)));
    expect(rs.filter(r => r.status === 401)).toHaveLength(5);
    expect(rs.filter(r => r.status === 429)).toHaveLength(7);
    const right = await post({ user: 'chief', pin: PIN }, '', '10.2.1.1');
    expect(right.status).toBe(429);
    expect(await right.json()).toMatchObject({ error: 'locked' });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 16 * 60_000 });
    expect((await post({ user: 'chief', pin: PIN }, '', '10.2.1.2')).status).toBe(200);
  }, 20_000);
  it('ends the sessions of a removed person and of a reset PIN', async () => {
    const admin = await setup(), a = await person(admin), b = await person(admin, 'sam');
    expect(await allowed(a.cookie)).toBe(true);
    await post({ action: 'remove', id: a.id }, admin);
    expect(await allowed(a.cookie)).toBe(false);
    const { pin } = await (await post({ action: 'reset', id: b.id }, admin)).json();
    expect(await allowed(b.cookie)).toBe(false);
    expect((await post({ user: 'sam', pin })).status).toBe(409);
  });
  it('changes one’s own PIN and ends the other sessions', async () => {
    const old = await setup();
    expect((await post({ action: 'pin', pin: '999000', newPin: OWN }, old)).status).toBe(401);
    const r = await post({ action: 'pin', pin: PIN, newPin: OWN }, old);
    expect(r.status).toBe(200);
    expect(await allowed(cookieOf(r))).toBe(true);
    expect(await allowed(old)).toBe(false);
  });
  it('keeps administration to administrators', async () => {
    const admin = await setup(), a = await person(admin), shared = cookieOf(await post({ passcode: PASS }));
    for (const action of ['list', 'add', 'reset', 'remove', 'admin', 'passcode']) {
      expect((await post({ action, user: 'x1', id: a.id, on: true }, a.cookie)).status, action).toBe(403);
      expect((await post({ action, user: 'x1', id: a.id, on: true }, shared)).status, action).toBe(401);
      expect((await post({ action, user: 'x1', id: a.id, on: true })).status, action).toBe(401);
    }
    const list = await (await post({ action: 'list' }, admin)).json();
    expect(Object.keys(list.users[0]).sort()).toEqual(['admin', 'id', 'last', 'name', 'state']);
  });
  it('always leaves an administrator who has signed in', async () => {
    const admin = await setup(), a = await person(admin);
    const list = async () => (await (await post({ action: 'list' }, admin)).json()).users as { id: string; name: string }[];
    const chief = (await list()).find(u => u.name === 'chief')!.id;
    expect((await post({ action: 'admin', id: chief, on: false }, admin)).status).toBe(409);
    expect((await post({ action: 'remove', id: chief }, admin)).status).toBe(409);
    await post({ action: 'add', user: 'new1', admin: true }, admin);
    expect((await post({ action: 'admin', id: chief, on: false }, admin)).status).toBe(409);
    await post({ action: 'admin', id: a.id, on: true }, admin);
    expect((await post({ action: 'remove', id: chief }, a.cookie)).status).toBe(200);
    expect(await allowed(admin)).toBe(false);
  });
  it('stops the shared passcode, sessions included, and lets it back', async () => {
    const shared = cookieOf(await post({ passcode: PASS })), admin = await setup();
    expect(await allowed(shared)).toBe(true);
    await post({ action: 'passcode', on: false }, admin);
    expect(await allowed(shared)).toBe(false);
    expect((await post({ passcode: PASS })).status).toBe(403);
    expect(await state()).toMatchObject({ accounts: true, passcode: false });
    await post({ action: 'passcode', on: true }, admin);
    expect(await allowed(shared)).toBe(true);
  });
  it('reopens the setup when VIGIE_PASSCODE changes', async () => {
    const admin = await setup();
    await post({ action: 'passcode', on: false }, admin);
    vi.stubEnv('VIGIE_PASSCODE', 'a new passcode'); acc.forgetAccounts();
    expect(await allowed(admin)).toBe(false);
    expect((await post({ user: 'chief', pin: PIN })).status).toBe(401);
    expect(await state()).toMatchObject({ accounts: false, passcode: true });
    expect((await post({ action: 'setup', passcode: 'a new passcode', user: 'chief', pin: OWN })).status).toBe(200);
  });
  it('refuses forged, altered and expired sessions', async () => {
    const c = await setup(), a = await person(c);
    expect(await allowed(c.replace(/=(\d+)/, (_, n) => `=${Number(n) + 1}`))).toBe(false);
    expect(await allowed(a.cookie.replace(a.id, (await acc.accounts()).users[0].id))).toBe(false);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31 * 86_400_000 });
    expect(await allowed(c)).toBe(false);
  });
  it('keeps signed sessions when the list cannot be read, but opens none', async () => {
    const c = await setup();
    await fs.writeFile(file, 'damaged'); acc.forgetAccounts();
    expect(await allowed(c)).toBe(true);
    expect(await allowed('vigie_session=99999999999.' + 'a'.repeat(64))).toBe(false);
    expect((await post({ user: 'chief', pin: PIN })).status).toBe(503);
    expect((await post({ passcode: PASS })).status).toBe(503);
    expect((await post({ action: 'setup', passcode: PASS, user: 'evil', pin: PIN })).status).toBe(503);
    expect(await fs.readFile(file, 'utf8')).toBe('damaged');
  });
});
