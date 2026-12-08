/**
 * A list offered by email, step by step, as the share dialog and the assistant get it: what each
 * route answers, what waits under the address and for whom, who is told (the email, the push, the
 * live channel) and what /admin › Activity notes. With an account behind the address and without,
 * changed and taken back by the offer's row, claimed by whoever signs up with the address, declined,
 * left, and past the brake. In this process, on a database of its own.
 *
 *   npm test (node --test test/offers-by-address.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-offers-'));
Object.assign(process.env, { DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false', PLANS: '' });

const { suite } = await import('../server/platform.js');
const { get, all, run } = suite.database;
const { api } = await import('../server/api.js');
const { TOOLS } = await import('../server/mcp-tools.js');
const { OFFERS_PER_HOUR } = await import('../server/share-brake.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

/* ------------------------------ who is told ------------------------------ */

/** Every notice, in the order it went: emails, pushes, the live channel and the activity log. */
let told = [];
const devices = new Set();
suite.shareMail = Object.assign((n) => {
  told.push(['email', n.to.id, n.kind, n.name, n.icon, n.permission]);
  return Promise.resolve(true);
}, {
  stranger: (n) => {
    told.push(['stranger', n.email, n.inviter.id, n.kind, n.name, n.icon, n.permission]);
    return Promise.resolve(true);
  },
});
suite.push = {
  ...suite.push,
  subscriptionsOf: (ids) => ids.filter((id) => devices.has(id)).map((id) => ({ id, user_id: id, lang: 'es', endpoint: `device-${id}` })),
  deliver: async (subscriptions, payload) => { told.push(['push', subscriptions.map((s) => s.user_id), payload.tag]); },
};
suite.live.publish = ({ audience, data }) => told.push(['live', audience, data.type, data.list_id]);
suite.audit.record = ({ action, actor, targetType, targetId, meta }) => told.push(['audit', action, actor, targetType, targetId, meta]);
/** What was told while `fn` ran. */
async function telling(fn) {
  told = [];
  const value = await fn();
  return { value, told };
}

/* -------------------------------- requests -------------------------------- */

/** A request through Tasks' routes as the server makes it. → { status, body } or { status, error, extra }. */
async function call(user, method, url, body) {
  const found = api.match(method, url);
  assert.ok(found?.handler, `${method} ${url} is a route`);
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = Readable.from(raw ? [Buffer.from(raw)] : []);
  req.headers = { 'content-type': 'application/json', 'accept-language': 'es' };
  let status = 0;
  let text = '';
  const res = { setHeader() {}, writeHead: (s) => { status = s; }, end: (b) => { text = b ?? ''; } };
  try {
    await found.handler({ req, res, params: found.params, user, url: new URL(url, 'http://127.0.0.1') });
  } catch (err) {
    if (!err?.status) throw err;
    return { status: err.status, error: err.code, ...(Object.keys(err.extra ?? {}).length ? { extra: err.extra } : {}) };
  }
  return { status, body: text ? JSON.parse(text) : null };
}

let people = 0;
const person = (name, { verified = true } = {}) => {
  people += 1;
  const { id } = suite.accounts.create({
    username: `${name.toLowerCase()}${people}`, displayName: name, email: `${name.toLowerCase()}${people}@example.com`, emailVerified: verified,
  });
  return get('SELECT * FROM users WHERE id = ?', id);
};
const newList = (owner, name, icon = '🧳') => Number(run('INSERT INTO lists (owner_id, name, icon) VALUES (?, ?, ?)', owner.id, name, icon).lastInsertRowid);
const shareWith = (listId, user, permission = 'edit') => run(
  'INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, ?, 1)', listId, user.id, permission,
);
const offersOf = (listId) => all('SELECT email, permission, invited_by FROM tasks_address_offers WHERE list_id = ? ORDER BY id', listId).map((o) => ({ ...o }));
const offerId = (listId, email) => get('SELECT id FROM tasks_address_offers WHERE list_id = ? AND email = ?', listId, email)?.id;
const sharesOf = (listId) => all('SELECT user_id, permission, accepted, by_id FROM list_shares WHERE list_id = ? ORDER BY user_id', listId).map((s) => ({ ...s }));
/** The list as its owner's workspace shows it: who has it, an offer by address by its row. */
const seenBy = async (user, listId) => (await call(user, 'GET', '/api/bootstrap')).body.lists.find((l) => l.id === listId)?.shares;
const invitationsOf = async (user) => (await call(user, 'GET', '/api/bootstrap')).body.pending_shares.map((l) => [l.id, l.permission]);
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

/* --------------------------------- steps --------------------------------- */

test('by email: the same answer and the same notice with an account behind the address and without', async () => {
  const ana = person('Ana');
  const bob = person('Bob');
  devices.add(bob.id);
  const list = newList(ana, 'Viaje');

  const toBob = await telling(() => call(ana, 'POST', `/api/lists/${list}/share`, { email: bob.email.toUpperCase(), permission: 'view' }));
  assert.deepEqual(toBob.value, { status: 200, body: { invited: true } });
  assert.deepEqual(toBob.told, [
    ['audit', 'share.offer', ana.id, 'list', list, { module: 'tasks', user: bob.id, permission: 'view' }],
    ['live', [ana.id, bob.id], 'share', list],
    ['email', bob.id, 'list', 'Viaje', '🧳', 'view'],
    ['push', [bob.id], `share-tasks-${list}`],
  ]);
  const toNobody = await telling(() => call(ana, 'POST', `/api/lists/${list}/share`, { email: 'nadie@example.com' }));
  assert.deepEqual(toNobody.value, { status: 200, body: { invited: true } });
  assert.deepEqual(toNobody.told, [
    ['live', [ana.id], 'share', list],
    ['stranger', 'nadie@example.com', ana.id, 'list', 'Viaje', '🧳', 'edit'],
    ['audit', 'share.offer', ana.id, 'list', list, { module: 'tasks', stranger: true, permission: 'edit' }],
  ]);

  // Both wait under their address, made by Ana; Bob's account has its invitation too.
  assert.deepEqual(offersOf(list), [
    { email: bob.email, permission: 'view', invited_by: ana.id },
    { email: 'nadie@example.com', permission: 'edit', invited_by: ana.id },
  ]);
  assert.match(get('SELECT created_at FROM tasks_address_offers WHERE list_id = ? LIMIT 1', list).created_at, ISO);
  assert.deepEqual(sharesOf(list), [{ user_id: bob.id, permission: 'view', accepted: 0, by_id: 0 }]);
  assert.deepEqual(await invitationsOf(bob), [[list, 'view']]);
  // Its owner sees two rows by their address, Bob's account in neither.
  assert.deepEqual(await seenBy(ana, list), [
    { user_id: -offerId(list, bob.email), permission: 'view', accepted: false, display_name: bob.email, username: null, avatar_color: null, email: bob.email },
    { user_id: -offerId(list, 'nadie@example.com'), permission: 'edit', accepted: false, display_name: 'nadie@example.com', username: null, avatar_color: null, email: 'nadie@example.com' },
  ]);

  // Typed again with another permission: the same answer, nobody told twice, both rows follow.
  const again = await telling(() => call(ana, 'POST', `/api/lists/${list}/share`, { email: bob.email, permission: 'edit' }));
  assert.deepEqual(again.value, { status: 200, body: { invited: true } });
  assert.deepEqual(again.told, [
    ['audit', 'share.offer', ana.id, 'list', list, { module: 'tasks', user: bob.id, permission: 'edit' }],
    ['live', [ana.id, bob.id], 'share', list],
  ]);
  assert.deepEqual(offersOf(list)[0], { email: bob.email, permission: 'edit', invited_by: ana.id });
  assert.deepEqual(sharesOf(list), [{ user_id: bob.id, permission: 'edit', accepted: 0, by_id: 0 }]);
});

test('by the offer’s row: a new permission, and taking it back, the same with an account behind it and without', async () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const list = newList(ana, 'Casa');
  await call(ana, 'POST', `/api/lists/${list}/share`, { email: bob.email, permission: 'edit' });
  await call(ana, 'POST', `/api/lists/${list}/share`, { email: 'nadie@example.com', permission: 'edit' });
  const bobs = offerId(list, bob.email);
  const nobodys = offerId(list, 'nadie@example.com');

  // POST …/share with the row's negative id: what the dialog sends for an address it shows masked.
  const changed = await telling(() => call(ana, 'POST', `/api/lists/${list}/share`, { user_id: -bobs, permission: 'view' }));
  assert.deepEqual(changed.value, { status: 200, body: { invited: true } });
  assert.deepEqual(changed.told, [['live', [ana.id], 'share', list]]);
  assert.deepEqual(sharesOf(list), [{ user_id: bob.id, permission: 'view', accepted: 0, by_id: 0 }], 'the account behind it follows');
  const changedNobody = await telling(() => call(ana, 'POST', `/api/lists/${list}/share`, { user_id: -nobodys, permission: 'view' }));
  assert.deepEqual(changedNobody.value, changed.value);
  assert.deepEqual(changedNobody.told, changed.told);
  assert.deepEqual(offersOf(list).map((o) => o.permission), ['view', 'view']);
  assert.deepEqual(await call(ana, 'POST', `/api/lists/${list}/share`, { user_id: -999999, permission: 'view' }), { status: 404, error: 'user_not_found' });
  assert.deepEqual(await call(ana, 'POST', `/api/lists/${list}/share`, { user_id: -bobs, permission: 'admin' }),
    { status: 400, error: 'field_invalid', extra: { field: 'permission', options: ['view', 'edit'] } });
  assert.deepEqual(await call(bob, 'POST', `/api/lists/${list}/share`, { user_id: -bobs, permission: 'edit' }), { status: 404, error: 'list_not_found' });

  // DELETE …/share/-<id>: the offer goes, with the account's invitation behind it.
  assert.deepEqual(await call(bob, 'DELETE', `/api/lists/${list}/share/-${bobs}`), { status: 404, error: 'list_not_found' }, 'only its owner');
  const back = await telling(() => call(ana, 'DELETE', `/api/lists/${list}/share/-${bobs}`));
  assert.deepEqual(back.value, { status: 200, body: { ok: true } });
  assert.deepEqual(back.told, [
    ['audit', 'share.withdraw', ana.id, 'list', list, { module: 'tasks', user: bob.id }],
    ['live', [ana.id, bob.id], 'share', null],
  ]);
  const backNobody = await telling(() => call(ana, 'DELETE', `/api/lists/${list}/share/-${nobodys}`));
  assert.deepEqual(backNobody.value, back.value);
  assert.deepEqual(backNobody.told, [['live', [ana.id], 'share', null]]);
  assert.deepEqual([offersOf(list), sharesOf(list), await invitationsOf(bob)], [[], [], []]);
  // One that isn't there (any more) is done, and tells nobody.
  assert.deepEqual(await telling(() => call(ana, 'DELETE', `/api/lists/${list}/share/-${bobs}`)), { value: { status: 200, body: { ok: true } }, told: [] });
});

test('whoever signs up with the address later finds the invitation, once it is confirmed', async () => {
  const ana = person('Ana');
  const list = newList(ana, 'Fiesta');
  await call(ana, 'POST', `/api/lists/${list}/share`, { email: `carla${people + 1}@example.com`, permission: 'view' });
  const carla = person('Carla');
  await call(ana, 'POST', `/api/lists/${list}/share`, { email: `eva${people + 1}@example.com`, permission: 'edit' });
  const eva = person('Eva', { verified: false });

  assert.deepEqual(await invitationsOf(eva), [], 'not confirmed: nothing');
  assert.deepEqual(await call(eva, 'POST', `/api/lists/${list}/accept`, {}), { status: 404, error: 'no_pending_invitation' });
  assert.deepEqual(await invitationsOf(carla), [[list, 'view']]);
  assert.deepEqual(sharesOf(list), [{ user_id: carla.id, permission: 'view', accepted: 0, by_id: 0 }]);
  assert.equal((await seenBy(ana, list)).length, 2, 'its owner still sees both addresses');

  const accepted = await telling(() => call(carla, 'POST', `/api/lists/${list}/accept`, {}));
  assert.equal(accepted.value.status, 200);
  assert.equal(accepted.value.body.id, list);
  assert.deepEqual(accepted.told, [['live', [ana.id, carla.id], 'share', null]]);
  assert.deepEqual(offersOf(list).map((o) => o.email), [eva.email], 'hers waits no more');
  assert.deepEqual((await seenBy(ana, list)).map((s) => [s.display_name, s.accepted]), [['Carla', true], [eva.email, false]]);

  // Accepting claims too, without having looked first.
  const late = newList(ana, 'Tarde');
  await call(ana, 'POST', `/api/lists/${late}/share`, { email: `dora${people + 1}@example.com` });
  const dora = person('Dora');
  assert.equal((await call(dora, 'POST', `/api/lists/${late}/accept`, {})).status, 200);
  assert.deepEqual(sharesOf(late), [{ user_id: dora.id, permission: 'edit', accepted: 1, by_id: 0 }]);
});

test('an address typed moves only with its own invitation: not when its account answers one by name, leaves or gets a new permission', async () => {
  const ana = person('Ana');
  const cid = person('Cid');
  const known = newList(ana, 'Conocidos');
  shareWith(known, cid);

  // Typed and picked by id: Cid by name, the address by its row; declining the one by name leaves the address’s.
  const both = newList(ana, 'Las dos');
  await call(ana, 'POST', `/api/lists/${both}/share`, { email: cid.email, permission: 'edit' });
  const picked = await telling(() => call(ana, 'POST', `/api/lists/${both}/share`, { user_id: cid.id, permission: 'view' }));
  assert.equal(picked.value.status, 200);
  assert.equal(picked.value.body.id, both);
  // Told once a day per pair: the email of the address typed was it.
  assert.deepEqual(picked.told, [
    ['audit', 'share.offer', ana.id, 'list', both, { module: 'tasks', user: cid.id, permission: 'view' }],
    ['live', [ana.id, cid.id], 'share', both],
  ]);
  assert.deepEqual((await seenBy(ana, both)).map((s) => [s.display_name, s.permission, s.accepted]), [['Cid', 'view', false], [cid.email, 'edit', false]]);
  const declined = await telling(() => call(cid, 'DELETE', `/api/lists/${both}/share/${cid.id}`));
  assert.deepEqual(declined.value, { status: 200, body: { ok: true } });
  assert.deepEqual(declined.told, [
    ['audit', 'share.leave', cid.id, 'list', both, { module: 'tasks', user: cid.id }],
    ['live', [ana.id, cid.id], 'share', null],
  ]);
  assert.deepEqual([offersOf(both), sharesOf(both)], [[{ email: cid.email, permission: 'edit', invited_by: ana.id }], []], 'the address waits on');
  // Accepting the one by name leaves it too.
  await call(ana, 'POST', `/api/lists/${both}/share`, { user_id: cid.id, permission: 'view' });
  await call(cid, 'POST', `/api/lists/${both}/accept`, {});
  assert.deepEqual(offersOf(both), [{ email: cid.email, permission: 'edit', invited_by: ana.id }]);
  assert.deepEqual((await seenBy(ana, both)).map((s) => [s.display_name, s.permission, s.accepted]), [['Cid', 'view', true], [cid.email, 'edit', false]]);

  // An address typed for a member: as for a new address; a permission given them by name, or leaving, leaves it as it was.
  const shadow = await telling(() => call(ana, 'POST', `/api/lists/${known}/share`, { email: cid.email, permission: 'view' }));
  assert.deepEqual(shadow.value, { status: 200, body: { invited: true } });
  assert.deepEqual(shadow.told, [
    ['live', [ana.id, cid.id], 'share', known],
    ['audit', 'share.offer', ana.id, 'list', known, { module: 'tasks', stranger: true, permission: 'view' }],
  ]);
  assert.deepEqual(sharesOf(known), [{ user_id: cid.id, permission: 'edit', accepted: 1, by_id: 0 }], 'what Cid may do stays');
  assert.deepEqual(offersOf(known), [{ email: cid.email, permission: 'view', invited_by: ana.id }]);
  await call(ana, 'POST', `/api/lists/${known}/share`, { user_id: cid.id, permission: 'view' });
  assert.deepEqual(sharesOf(known), [{ user_id: cid.id, permission: 'view', accepted: 1, by_id: 1 }]);
  assert.deepEqual(offersOf(known), [{ email: cid.email, permission: 'view', invited_by: ana.id }]);
  await call(ana, 'POST', `/api/lists/${known}/share`, { user_id: cid.id, permission: 'edit' });
  assert.deepEqual(offersOf(known).map((o) => o.permission), ['view'], 'its own permission');
  const left = await telling(() => call(cid, 'DELETE', `/api/lists/${known}/share/${cid.id}`));
  assert.deepEqual(left.value, { status: 200, body: { ok: true } });
  assert.deepEqual([offersOf(known), sharesOf(known)], [[{ email: cid.email, permission: 'view', invited_by: ana.id }], []]);

  // Taken back by its owner by name, an address typed for them stays.
  const kept = newList(ana, 'Se queda');
  shareWith(kept, cid);
  await call(ana, 'POST', `/api/lists/${kept}/share`, { email: cid.email, permission: 'view' });
  await call(ana, 'DELETE', `/api/lists/${kept}/share/${cid.id}`);
  assert.deepEqual(offersOf(kept), [{ email: cid.email, permission: 'view', invited_by: ana.id }]);
});

test('the brake: past its offers an hour, 429 share_limit, by any address and by the offer’s row', async () => {
  const dan = person('Dan');
  const list = newList(dan, 'Muchas');
  for (let i = 0; i < OFFERS_PER_HOUR; i++) {
    assert.equal((await call(dan, 'POST', `/api/lists/${list}/share`, { email: `x${i}@example.com` })).status, 200, `offer ${i}`);
  }
  const refused = await telling(() => call(dan, 'POST', `/api/lists/${list}/share`, { email: 'una-mas@example.com' }));
  assert.equal(refused.value.status, 429);
  assert.equal(refused.value.error, 'share_limit');
  assert.ok(Number.isInteger(refused.value.extra.retry_after) && refused.value.extra.retry_after > 0 && refused.value.extra.retry_after <= 3600);
  assert.deepEqual(refused.told, []);
  assert.equal(offerId(list, 'una-mas@example.com'), undefined, 'nothing waits');
  const byRow = await call(dan, 'POST', `/api/lists/${list}/share`, { user_id: -offerId(list, 'x0@example.com'), permission: 'view' });
  assert.deepEqual([byRow.status, byRow.error], [429, 'share_limit']);
  assert.equal(offersOf(list)[0].permission, 'edit', 'and nothing changed');
});

test('the assistant’s share_list answers by email whoever has the address, and by name among one’s people', async () => {
  const ana = person('Ana');
  // Named as nobody else here: with local accounts the assistant looks among everyone.
  const bob = person('Benito');
  const list = newList(ana, 'Compra');
  const friends = newList(bob, 'De Benito');
  shareWith(friends, ana);
  const tool = TOOLS.find((t) => t.name === 'share_list');
  const said = (args) => tool.handler(ana, { list: 'Compra', ...args }).content.map((c) => c.text).join('\n');

  assert.equal(said({ username: 'Nadie@Example.com' }),
    'Invitation sent to nadie@example.com for "Compra" (can edit). They will see it once they accept; an address with no account yet gets an email to create one.');
  assert.equal(said({ username: bob.email, permission: 'view' }),
    `Invitation sent to ${bob.email} for "Compra" (read only). They will see it once they accept; an address with no account yet gets an email to create one.`);
  assert.deepEqual(offersOf(list).map((o) => [o.email, o.permission]), [['nadie@example.com', 'edit'], [bob.email, 'view']]);
  assert.equal(said({ username: 'Benito' }), 'Invitation sent to Benito for "Compra" (can edit). They will see it once they accept.');
  assert.deepEqual(sharesOf(list), [{ user_id: bob.id, permission: 'edit', accepted: 0, by_id: 1 }]);
});
