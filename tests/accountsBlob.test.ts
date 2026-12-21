// The accounts document on Vercel Blob: two servers changing it at once must not lose a change.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const store = vi.hoisted(() => ({ doc: null as null | { text: string; etag: string }, n: 0, race: null as null | (() => void), down: false, access: [] as unknown[] }));
vi.mock('@vercel/blob', () => {
  class BlobNotFoundError extends Error {}
  class BlobPreconditionFailedError extends Error {}
  return {
    BlobNotFoundError, BlobPreconditionFailedError,
    head: async () => { if (store.down) throw new Error('down'); if (!store.doc) throw new BlobNotFoundError(); return { etag: store.doc.etag }; },
    get: async () => ({ statusCode: 200, stream: new Response(store.doc!.text).body }),
    put: async (_: string, text: string, o: { access: string; ifMatch?: string; allowOverwrite?: boolean }) => {
      const race = store.race; store.race = null; race?.();
      store.access.push(o.access);
      if (o.ifMatch ? store.doc?.etag !== o.ifMatch : store.doc) { if (o.ifMatch) throw new BlobPreconditionFailedError(); throw new Error('This blob already exists'); }
      store.doc = { text, etag: `e${++store.n}` };
    },
  };
});
import * as acc from '../server/accounts';

beforeEach(() => { vi.stubEnv('VIGIE_PASSCODE', 'p'); vi.stubEnv('VIGIE_ACCOUNTS_FILE', ''); vi.stubEnv('BLOB_STORE_ID', 'store_x'); Object.assign(store, { doc: null, race: null, down: false, access: [] }); acc.forgetAccounts(); });
afterEach(() => { vi.unstubAllEnvs(); acc.forgetAccounts(); });

it('creates, changes and always writes privately', async () => {
  const a = await acc.setupAdmin('chief', '482915');
  await acc.addAccount(a, 'alex', false);
  expect((await acc.accounts(0)).users.map(u => u.name)).toEqual(['chief', 'alex']);
  expect(new Set(store.access)).toEqual(new Set(['private']));
});
it('keeps a change made by another server between the read and the write', async () => {
  const a = await acc.setupAdmin('chief', '482915');
  store.race = () => { const b = JSON.parse(store.doc!.text); b.passcodeOff = true; store.doc = { text: JSON.stringify(b), etag: 'other' }; };
  await acc.addAccount(a, 'alex', false);
  const b = await acc.accounts(0);
  expect([b.passcodeOff, b.users.length]).toEqual([true, 2]);
});
it('lets only one of two simultaneous first administrators in', async () => {
  const other = { v: 1, passcodeOff: false, users: [{ id: 'ffffffffffffffff', name: 'first', admin: true, salt: '', hash: '', key: acc.passKey(), ver: 1, fails: 0, created: 1 }] };
  store.race = () => { store.doc = { text: JSON.stringify(other), etag: 'other' }; };
  await expect(acc.setupAdmin('second', '482915')).rejects.toMatchObject({ code: 'exists' });
});
it('says when the store is out of reach', async () => {
  store.down = true;
  await expect(acc.setupAdmin('chief', '482915')).rejects.toMatchObject({ status: 503 });
});
