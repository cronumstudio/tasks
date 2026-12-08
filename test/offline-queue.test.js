/**
 * The queue of changes made without a signal (public/js/offline.js, api.js, store.js), run in Node
 * over the kit's in-memory store with the network answered here: whose each change
 * is, so another account signing in on the same browser never sends it; a change sent
 * from the queue that finds no signal stops the queue instead of queueing itself again;
 * a task made offline touched once the signal is back; and dragging a
 * task to another category, drawn in its place at once.
 *
 *   node --test test/offline-queue.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';

const document = installFakeDom();
globalThis.window = globalThis;
// The notices' box, found by its id (util.js toast).
document.getElementById ??= (id) => document.body.all().find((node) => node.id === id || node.getAttribute?.('id') === id) || null;
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
};

const offline = await import('../public/js/offline.js');
const { API, sendQueued } = await import('../public/js/api.js');
const { memoryLocal } = await import('../server/suite/web/local.js');

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const realFetch = globalThis.fetch;
const sentBy = (sent) => async (method, path) => { sent.push(`${method} ${path}`); return { ok: true }; };

test('a change is its owner’s: nothing goes before the server says who is signed in, and never with someone else’s session', async () => {
  storage.clear();
  const local = memoryLocal();
  await offline.startOffline({ local });
  offline.rememberUser({ id: 1, username: 'a' });
  await offline.enqueue({ method: 'PATCH', path: '/api/tasks/7', body: { done: true } });
  assert.equal((await local.entries('outbox'))[0][1].owner, 1, 'kept with whose it is');

  // A's session ended (expired, signed out everywhere): nothing goes, nothing is lost.
  offline.forgetUser();
  const sent = [];
  let report = await offline.resendQueue(sentBy(sent));
  assert.deepEqual(sent, []);
  assert.equal(report.pending, 1);

  // B signs in on this browser: A's change never goes with B's cookie, and B is told nothing of it.
  offline.rememberUser({ id: 2, username: 'b' });
  report = await offline.resendQueue(sentBy(sent));
  assert.deepEqual(sent, []);
  assert.equal(report.pending, 0);
  assert.deepEqual(report.discarded, [], 'another account’s changes are not B’s errors');
});

test('drawn offline for whoever was here last, a change is theirs; it goes once the server says it is still them', async () => {
  storage.clear();
  storage.set('tasks.user', JSON.stringify({ id: 3, name: 'c', lang: 'auto' }));
  // A page that started without a signal: the server hasn't said who is signed in.
  const page = await import('../public/js/offline.js?page=2');
  const local = memoryLocal();
  await page.startOffline({ local });
  await page.enqueue({ method: 'PATCH', path: '/api/tasks/8', body: { done: true } });
  assert.equal((await local.entries('outbox'))[0][1].owner, 3);
  const sent = [];
  await page.resendQueue(sentBy(sent));
  assert.deepEqual(sent, [], 'not before the server has said whose the session is');
  page.rememberUser({ id: 3, username: 'c' });
  await page.resendQueue(sentBy(sent));
  assert.deepEqual(sent, ['PATCH /api/tasks/8']);

  // Someone else signed in: their copy goes, and so does what waits of the one before.
  await page.enqueue({ method: 'PATCH', path: '/api/tasks/9', body: { done: true } });
  await page.forgetCopy(4);
  assert.equal((await local.entries('outbox')).length, 0);
  assert.equal(page.pendingCount(), 0);
});

test('a change sent from the queue that finds no signal stops the queue: it doesn’t queue itself again (the endless loop)', async () => {
  storage.clear();
  const local = memoryLocal();
  await offline.startOffline({ local });
  offline.rememberUser({ id: 1, username: 'a' });
  offline.signalFound();
  await offline.enqueue({ method: 'PATCH', path: '/api/tasks/7', body: { quantity: 2 } });
  // Made before the last upload of the same task from here: it goes fresh, without a time.
  await local.put('meta', 'uploaded', { '/api/tasks/7': Date.now() + 3600_000 });
  let asked = 0;
  globalThis.fetch = async (url) => { if (!String(url).endsWith('/version')) asked++; throw new TypeError('fetch failed'); };
  try {
    const report = await Promise.race([
      offline.resendQueue(sendQueued),
      new Promise((resolve) => setTimeout(() => resolve('still going'), 1500)),
    ]);
    assert.notEqual(report, 'still going', 'the upload ends');
    assert.equal(report.uploaded, 0);
    assert.equal(report.pending, 1, 'and the change waits, once');
    assert.equal((await local.entries('outbox')).length, 1);
    assert.equal(asked, 1, 'asked once, not over and over');
  } finally {
    globalThis.fetch = async () => json({ ok: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    globalThis.fetch = realFetch;
    offline.signalFound();
    offline.stopAsking();
  }
});

test('with the signal back, a task made offline that is touched before the queue goes up waits its turn instead of failing', async () => {
  storage.clear();
  const local = memoryLocal();
  await offline.startOffline({ local });
  offline.rememberUser({ id: 1, username: 'a' });
  const added = await offline.enqueue({ method: 'POST', path: '/api/lists/1/tasks', body: { title: 'pan' } });
  assert.ok(added.tempId < 0);

  const asked = [];
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url);
    asked.push(`${init.method || 'GET'} ${path}`);
    if (path.endsWith('/version')) return json({ version: 'x' });
    if (init.method === 'POST') return json({ id: 601, list_id: 1, title: 'pan', done: false });
    return json({ id: 601, list_id: 1, title: 'pan', done: true });
  };
  try {
    offline.signalFound();
    // The signal is back, the queue hasn't gone up yet: "pan" ticked.
    const ticked = await API.updateTask(added.tempId, { done: true });
    assert.equal(asked.filter((line) => line.includes(`/api/tasks/${added.tempId}`)).length, 0, 'its provisional id never reaches the server');
    assert.ok(ticked === null || !ticked.error, 'answered as done, not refused');
    assert.equal(offline.pendingCount(), 2, 'it waits behind its creation');

    asked.length = 0;
    await offline.resendQueue(sendQueued);
    assert.deepEqual(asked, ['POST /api/lists/1/tasks', 'PATCH /api/tasks/601']);

    // Up already, still drawn with its provisional id until the refresh: it goes to its real id.
    asked.length = 0;
    await API.updateTask(added.tempId, { important: true });
    assert.deepEqual(asked, ['PATCH /api/tasks/601']);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('dragged to another category between two tasks, a task is drawn in its place at once, and offline the order stays', async () => {
  storage.clear();
  const store = await import('../public/js/store.js');
  await offline.startOffline({ local: memoryLocal() });
  offline.rememberUser({ id: 7, username: 'ada' });
  offline.saveMirrorList(1, [
    { id: 5, list_id: 1, title: 'bread', done: false, item_category_id: null, sort_order: 4 },
    { id: 6, list_id: 1, title: 'apples', done: false, item_category_id: 10, sort_order: 0 },
    { id: 8, list_id: 1, title: 'pears', done: false, item_category_id: 10, sort_order: 1 },
  ]);
  store.showKeptWorkspace({ user: { id: 7, prefs: {} }, groups: [], users: [], shared_lists: [], pending_shares: [],
    lists: [{ id: 1, name: 'Shopping', owner_id: 7, can_edit: true, settings: {}, item_categories: [{ id: 10, name: 'Fruit', icon: '🍎' }] }] });
  store.openList(1, { fromCopy: true });
  const orderOf = () => store.state.tasks.filter((task) => task.item_category_id === 10)
    .sort((a, b) => a.sort_order - b.sort_order).map((task) => task.id);

  // Online, the server slow: the PATCH answers the task with its old place.
  const asked = [];
  let releaseOrder;
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url);
    if (path.endsWith('/version')) return json({ version: 'x' });
    asked.push(`${init.method || 'GET'} ${path}`);
    if (path.endsWith('/tasks/reorder')) { await new Promise((resolve) => { releaseOrder = resolve; }); return json({ ok: true }); }
    if (init.method === 'PATCH') return json({ id: 5, list_id: 1, title: 'bread', done: false, item_category_id: 10, sort_order: 4 });
    return json({});
  };
  try {
    offline.signalFound();
    const moving = store.moveTaskToCategory(5, 10, { order: [6, 5, 8] });
    assert.deepEqual(orderOf(), [6, 5, 8], 'in its section and in its place before any answer');
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(orderOf(), [6, 5, 8], 'the PATCH’s answer doesn’t take it back to its old place');
    releaseOrder?.();
    await moving;
    assert.deepEqual(asked, ['PATCH /api/tasks/5', 'POST /api/lists/1/tasks/reorder']);
    assert.deepEqual(orderOf(), [6, 5, 8]);

    // Without a signal: the category waits in the queue, the order stays here, and no error is shown.
    globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
    await store.moveTaskToCategory(8, 10, { order: [8, 6, 5] });
    assert.deepEqual(orderOf(), [8, 6, 5]);
    const errors = document.body.all().filter((node) => /kit-toast--error/.test(node.className || ''));
    assert.equal(errors.length, 0, 'no error: nothing failed');
    const mirrored = Object.values(offline.readMirror()).flat().filter((task) => task.item_category_id === 10)
      .sort((a, b) => a.sort_order - b.sort_order).map((task) => task.id);
    assert.deepEqual(mirrored, [8, 6, 5], 'and the copy keeps it for the next start without a signal');
  } finally {
    globalThis.fetch = realFetch;
    offline.signalFound();
    offline.stopAsking();
  }
});

test('changing the language offline keeps it for the next start and confirms nobody: the queue still waits for the server', async () => {
  storage.clear();
  const local = memoryLocal();
  await offline.startOffline({ local });
  offline.rememberUser({ id: 1, username: 'a' });
  offline.forgetUser();
  // Drawn from the copy for whoever was here last, never confirmed on this page.
  storage.set('tasks.user', JSON.stringify({ id: 1, name: 'a', lang: 'es' }));
  offline.rememberLanguage('fr');
  assert.equal(offline.rememberedUser().lang, 'fr', 'kept for the next start');
  assert.equal(offline.queueOwner(), null, 'and nobody confirmed by it');
  await offline.enqueue({ method: 'PATCH', path: '/api/tasks/7', body: { done: true } });
  const sent = [];
  await offline.resendQueue(sentBy(sent));
  assert.deepEqual(sent, [], 'nothing goes until the server says who it is');
});
