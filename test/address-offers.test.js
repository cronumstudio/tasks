/**
 * A list offered by email looks the same to its owner whether the address has an account
 * or not: the same pending row, by the address, the same notice on the live
 * channel, and the same way to take it back. Whoever signs up with that address later finds the
 * invitation. With WorkOS, so the directory is closed and every email is confirmed.
 *
 *   node --test test/address-offers.test.js
 */
import test from 'node:test';
import { startApp, fakeWorkos } from '../server/suite/tools/test-kit.mjs';
import { checks, SERVER } from './checks.js';

/** The live channel of whoever holds `cookie`: the ids of the notices it got, as they come. */
async function channel(base, cookie) {
  const controller = new AbortController();
  const res = await fetch(`${base}/api/events`, { headers: { Cookie: cookie }, signal: controller.signal });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
    } catch { /* closed */ }
  })();
  const changes = () => [...text.matchAll(/id: [\w-]+\.(\d+)\nevent: change\n/g)].map((m) => Number(m[1]));
  const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  return {
    changes,
    async hello() {
      for (let i = 0; i < 50 && !/event: hello/.test(text); i++) await sleep(50);
    },
    /** The notices that came while `fn` ran, once the channel has been quiet a moment. */
    async during(fn) {
      const before = changes().length;
      await fn();
      await sleep(300);
      return changes().slice(before);
    },
    close: () => controller.abort(),
  };
}

test('A list offered by email, with or without an account', (t) => checks(t, async ({ check, started }) => {
  const workos = await fakeWorkos({
    accounts: {
      user_ana: { id: 'user_ana', email: 'ana@example.com', email_verified: true, first_name: 'Ana' },
      user_luis: { id: 'user_luis', email: 'luis@example.com', email_verified: true, first_name: 'Luis' },
      // Signs up only after the list was offered to her address.
      user_marta: { id: 'user_marta', email: 'marta@example.com', email_verified: true, first_name: 'Marta' },
      // Signs up with an address someone was offered a list at, without confirming it.
      user_eve: { id: 'user_eve', email: 'rosa@example.com', email_verified: false, first_name: 'Eve' },
    },
  });
  t.after(() => workos.close());
  const app = await startApp(SERVER, {
    prefix: 'tasks-address-',
    env: {
      DEFAULT_LANGUAGE: 'es', AUTH_PROVIDER: 'workos', WORKOS_API_URL: workos.url, WORKOS_AUTHKIT_DOMAIN: workos.url,
      WORKOS_CLIENT_ID: workos.clientId, WORKOS_API_KEY: workos.apiKey, ADMIN_EMAIL: 'admin@example.com',
    },
  });
  t.after(() => app.stop());
  started('The server starts in WorkOS mode', app.down, app.log);

  const signIn = async (id) => workos.signIn(app.base, id, { app: 'tasks' });
  const ana = await signIn('user_ana');
  const luis = await signIn('user_luis');
  const luisId = (await luis.client('GET', '/api/me')).data?.user?.id;
  const list = (await ana.client('POST', '/api/lists', { name: 'Viaje' })).data ?? {};
  const shares = async () => (await ana.client('GET', '/api/bootstrap')).data?.lists?.find((l) => l.id === list.id)?.shares ?? [];
  const live = await channel(app.base, ana.cookie);
  t.after(() => live.close());
  await live.hello();

  // The same offer to an address with an account and to one without.
  const toAccount = await live.during(() => ana.client('POST', `/api/lists/${list.id}/share`, { email: 'luis@example.com', permission: 'edit' }));
  const toNobody = await live.during(() => ana.client('POST', `/api/lists/${list.id}/share`, { email: 'nadie@example.com', permission: 'edit' }));
  check('The owner’s tabs get one notice for each offer, with or without an account',
    toAccount.length === 1 && toNobody.length === 1, JSON.stringify([toAccount, toNobody]));
  check('…numbered one after the other: no notice went elsewhere for the account alone',
    toNobody[0] === toAccount[0] + 1, JSON.stringify([toAccount, toNobody]));

  const pending = await shares();
  const byAddress = (email) => pending.find((s) => s.email === email);
  const luisRow = byAddress('luis@example.com');
  const nobodyRow = byAddress('nadie@example.com');
  const shape = (row) => row && JSON.stringify({ ...row, user_id: Math.sign(row.user_id), email: null, display_name: null });
  check('The owner sees a pending row for each address', pending.length === 2 && !!luisRow && !!nobodyRow, JSON.stringify(pending));
  check('…the same row, but for the address itself',
    !!luisRow && shape(luisRow) === shape(nobodyRow) && luisRow.display_name === 'luis@example.com'
    && nobodyRow.display_name === 'nadie@example.com', JSON.stringify(pending));
  check('…with no id, name, username or colour of the account behind it',
    luisRow?.user_id < 0 && luisRow.user_id !== -luisId && luisRow.username === null && luisRow.avatar_color === null
    && !JSON.stringify(pending).includes('Luis'), JSON.stringify(luisRow));
  const anaBoot = (await ana.client('GET', '/api/bootstrap')).data;
  check('Nor is the account among the people the owner sees before it accepts',
    !anaBoot?.users?.some((u) => u.id === luisId), JSON.stringify(anaBoot?.users));
  const chips = (await ana.client('GET', '/api/sharing/people')).data?.people ?? [];
  check('…nor among the share dialog’s chips', !chips.some((p) => p.id === luisId), JSON.stringify(chips));
  check('The account has its invitation', (await luis.client('GET', '/api/bootstrap')).data?.pending_shares?.some((l) => l.id === list.id));

  // Taking either back: by the id the row shows, the same answer and the same one notice.
  let takeBack = [];
  const backFromAccount = await live.during(async () => {
    takeBack.push(await ana.client('DELETE', `/api/lists/${list.id}/share/${luisRow?.user_id}`));
  });
  const backFromNobody = await live.during(async () => {
    takeBack.push(await ana.client('DELETE', `/api/lists/${list.id}/share/${nobodyRow?.user_id}`));
  });
  takeBack = takeBack.map((r) => [r.status, r.data]);
  check('A pending offer is taken back the same way with or without an account',
    JSON.stringify(takeBack) === JSON.stringify([[200, { ok: true }], [200, { ok: true }]]) && (await shares()).length === 0,
    JSON.stringify(takeBack));
  check('…with one notice each, one after the other',
    backFromAccount.length === 1 && backFromNobody.length === 1 && backFromNobody[0] === backFromAccount[0] + 1,
    JSON.stringify([backFromAccount, backFromNobody]));
  check('…and the invitation is gone for the account',
    !(await luis.client('GET', '/api/bootstrap')).data?.pending_shares?.some((l) => l.id === list.id));
  check('Only its owner takes one back',
    (await luis.client('DELETE', `/api/lists/${list.id}/share/-1`)).status === 404);

  // Accepted, the account shows by its name.
  await ana.client('POST', `/api/lists/${list.id}/share`, { email: 'luis@example.com', permission: 'view' });
  const accepted = await luis.client('POST', `/api/lists/${list.id}/accept`, {});
  const afterAccept = await shares();
  check('Accepting still works, and then the owner sees who accepted',
    accepted.status === 200 && afterAccept.length === 1 && afterAccept[0].user_id === luisId
    && afterAccept[0].display_name === 'Luis' && afterAccept[0].accepted === true && afterAccept[0].permission === 'view',
    JSON.stringify(afterAccept));

  // An address that gets an account only later.
  await ana.client('POST', `/api/lists/${list.id}/share`, { email: 'Marta@Example.com', permission: 'edit' });
  await ana.client('POST', `/api/lists/${list.id}/share`, { email: 'rosa@example.com', permission: 'edit' });
  const marta = await signIn('user_marta');
  const martaBoot = (await marta.client('GET', '/api/bootstrap')).data;
  check('Whoever signs up later with the address finds the invitation',
    martaBoot?.pending_shares?.some((l) => l.id === list.id && l.permission === 'edit'), JSON.stringify(martaBoot?.pending_shares));
  check('…and the owner still sees the same pending row', (await shares()).some((s) => s.email === 'marta@example.com' && s.user_id < 0 && !s.accepted));
  const martaAccepts = await marta.client('POST', `/api/lists/${list.id}/accept`, {});
  check('…and can accept it', martaAccepts.status === 200
    && (await shares()).some((s) => s.display_name === 'Marta' && s.accepted), JSON.stringify(martaAccepts.data));
  const eve = await signIn('user_eve');
  check('An address not confirmed brings nothing',
    (await eve.client('GET', '/api/bootstrap')).data?.pending_shares?.length === 0
    && (await eve.client('POST', `/api/lists/${list.id}/accept`, {})).status === 404);
}));
