/**
 * The notices of a shared list's changes, grouped (notify.js noteChange): what goes, to whom and
 * when. A change waits 25 s for more under its list and whoever made it, each one starting the
 * wait again; then one notice tells the others what piled up. Stopping sends what waits.
 *
 * In this process on a throwaway database, with node:test's clock and the suite's push replaced
 * by one that keeps what would be sent.
 *
 *   node --test test/grouped-notices.test.js
 */
import test, { after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './checks.js';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-grouped-notices-'));
process.env.DATA_DIR = DATA_DIR;
process.env.PORT = '0';
const load = (file) => import(pathToFileURL(path.join(ROOT, 'server', file)).href);

const { database, run, createUser } = await load('db.js');
const { suite } = await load('platform.js');
const notify = await load('notify.js');

const push = suite.push;
const sent = [];
/** Each person's devices, by user id: one in English unless a test says. */
const devices = new Map();
suite.push = {
  subscriptionsOf: (ids) => ids.flatMap((id) => devices.get(Number(id)) || []),
  deliver: async (subscriptions, payload) => {
    sent.push({ to: [...new Set(subscriptions.map((s) => s.user_id))].sort(), ...payload });
    return { sent: subscriptions.length, gone: 0, failed: 0 };
  },
};
after(() => {
  suite.push = push;
  database.db.close?.();
  try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* left for the system */ }
});

const person = (username, name) => {
  const user = createUser({ username, display_name: name });
  devices.set(user.id, [{ id: user.id, user_id: user.id, endpoint: `https://push.example/${username}`, lang: 'en' }]);
  return user;
};
const ana = person('ana', 'Ana');
const bob = person('bob', 'Bob');
const cleo = person('cleo', 'Cleo');
const list = (owner, name, members = []) => {
  const id = Number(run('INSERT INTO lists (owner_id, name) VALUES (?, ?)', owner.id, name).lastInsertRowid);
  for (const user of members) {
    run('INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, ?, 1)', id, user.id, 'edit');
  }
  return id;
};
const shop = list(ana, 'Shop', [bob, cleo]);
const home = list(ana, 'Home', [bob]);
const alone = list(ana, 'Alone');

const change = (listId, actor, kind, title) => notify.noteChange({ listId, actorId: actor.id, kind, title });
const settled = () => new Promise((resolve) => setImmediate(resolve));
/** What went since the last look, and nothing left waiting for the next test. */
async function take() {
  await settled();
  const out = sent.splice(0);
  await notify.flushPending();
  sent.length = 0;
  return out;
}

test('a change waits 25 s for more, each one starting the wait again, then one notice tells the others', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  change(shop, ana, 'add', 'Bread');
  t.mock.timers.tick(20_000);
  change(shop, ana, 'add', 'Milk');
  t.mock.timers.tick(24_999);
  await settled();
  assert.deepEqual(sent, [], 'not before the list has been quiet for 25 s');
  t.mock.timers.tick(1);
  const out = await take();
  assert.deepEqual(out, [{
    to: [bob.id, cleo.id].sort(), title: '📋 Shop', body: 'Ana added Bread, Milk', tag: `lista-${shop}`, list_id: shop, url: `/?list=${shop}`,
  }]);
});

test('one notice per list and per whoever made the changes, never to them', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  change(shop, ana, 'add', 'Eggs');
  change(shop, bob, 'done', 'Eggs');
  change(home, ana, 'delete', 'Old mop');
  t.mock.timers.tick(25_000);
  const out = await take();
  const of = (tag, body) => out.find((n) => n.tag === tag && n.body === body);
  assert.equal(out.length, 3, JSON.stringify(out));
  assert.deepEqual(of(`lista-${shop}`, 'Ana added Eggs')?.to, [bob.id, cleo.id].sort());
  assert.deepEqual(of(`lista-${shop}`, 'Bob checked off Eggs')?.to, [ana.id, cleo.id].sort());
  assert.deepEqual(of(`lista-${home}`, 'Ana deleted Old mop')?.to, [bob.id]);
});

test('what piled up is counted, with names only while they are three at most and all of them', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const title of ['A', 'B', 'C', 'D', 'E']) change(shop, ana, 'add', title);
  change(home, ana, 'add', 'One');
  change(home, ana, 'done', 'Two');
  t.mock.timers.tick(25_000);
  const out = await take();
  assert.equal(out.find((n) => n.tag === `lista-${shop}`)?.body, 'Ana added 5 items');
  assert.equal(out.find((n) => n.tag === `lista-${home}`)?.body, 'Ana added 1 item and checked off 1 item: One, Two');
});

test('nobody else to tell, the list\'s notices turned off, or no push: nothing waits and nothing goes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  change(alone, ana, 'add', 'Only mine');
  notify.setNotifications(shop, cleo.id, false);
  change(shop, ana, 'add', 'Quiet');
  const withPush = suite.push;
  suite.push = null;
  change(home, ana, 'add', 'Without push');
  suite.push = withPush;
  t.mock.timers.tick(25_000);
  const out = await take();
  notify.setNotifications(shop, cleo.id, true);
  assert.deepEqual(out.map((n) => [n.tag, n.to]), [[`lista-${shop}`, [bob.id]]]);
});

test('flushPending sends what waits at once, and its wait is over', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  change(shop, ana, 'add', 'Now');
  change(home, ana, 'add', 'Now too');
  await notify.flushPending();
  assert.deepEqual(sent.map((n) => n.tag).sort(), [`lista-${home}`, `lista-${shop}`].sort());
  t.mock.timers.tick(25_000);
  await settled();
  assert.equal(sent.length, 2, 'not a second time');
  await take();
});

test('a group that fails to go is let go without a word, and throws nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  const logged = mock.method(console, 'error', () => {});
  t.after(() => logged.mock.restore());
  const deliver = suite.push.deliver;
  suite.push.deliver = () => Promise.reject(new Error('push down'));
  t.after(() => { suite.push.deliver = deliver; });
  change(shop, ana, 'add', 'Lost');
  t.mock.timers.tick(25_000);
  await settled();
  await settled();
  assert.equal(logged.mock.callCount(), 0);
  assert.deepEqual(unhandled, []);
  suite.push.deliver = deliver;
  await notify.flushPending();
  assert.deepEqual(sent, [], 'and it is gone');
});
