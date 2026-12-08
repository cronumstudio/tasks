/**
 * What the screen reads while changes wait (public/js/store.js, offline.js, api.js), run in Node
 * over the kit's in-memory store with the server answered here: My Day without a
 * signal shows what carries over from the day before; a read while the queue can't
 * go up keeps on screen and in the copy what was done here; an order dragged offline
 * waits in the queue, the last one of each list, and goes up with the signal; the
 * agenda drawn from the copy ranks priority as the server; and Tasks mounted again
 * after being put away without a signal asks the server at once.
 *
 *   node --test test/offline-reads.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';

const document = installFakeDom();
globalThis.window = globalThis;
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {} });
document.getElementById ??= (id) => document.body.all().find((node) => node.id === id || node.getAttribute?.('id') === id) || null;
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
};

const offline = await import('../public/js/offline.js');
const store = await import('../public/js/store.js');
const { today, addDays } = await import('../public/js/util.js');
const { memoryLocal } = await import('../server/suite/web/local.js');

const ME = 7;
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const task = (id, listId, title, more = {}) => ({ id, list_id: listId, title, done: false, subtasks: [], files: [], sort_order: id, ...more });
const lists = () => [
  { id: 1, name: 'Shopping', owner_id: ME, permission: 'owner', can_edit: true, settings: {}, item_categories: [] },
  { id: 2, name: 'Daily', owner_id: ME, permission: 'owner', can_edit: true, settings: { carry_over: false }, item_categories: [] },
];
const workspace = () => ({ user: { id: ME, prefs: {} }, groups: [], users: [], lists: lists(), shared_lists: [], pending_shares: [] });

const asked = [];
let answer = null;
let offlineNow = false;
function serve() {
  globalThis.fetch = async (url, init = {}) => {
    const where = String(url);
    const method = init.method || 'GET';
    if (where.endsWith('/version')) return json({ version: 'x' });
    if (offlineNow) throw new TypeError('fetch failed');
    const body = init.body ? JSON.parse(init.body) : null;
    asked.push({ line: `${method} ${where}`, body });
    const own = answer?.(method, where, body);
    if (own) return own;
    if (where === '/api/bootstrap') return json(workspace());
    if (method === 'GET') return json([]);
    return json({ ok: true });
  };
}

async function fresh({ mirror = {} } = {}) {
  storage.clear();
  asked.length = 0;
  answer = null;
  offlineNow = false;
  serve();
  await offline.startOffline({ local: memoryLocal() });
  offline.rememberUser({ id: ME, username: 'ada' });
  offline.signalFound();
  for (const [listId, tasks] of Object.entries(mirror)) offline.saveMirrorList(Number(listId), tasks);
  store.showKeptWorkspace(workspace());
}
const goOffline = () => { offlineNow = true; offline.signalLost(); };
const signalBack = () => { offlineNow = false; offline.signalFound(); };
const mirrored = (id) => Object.values(offline.readMirror()).flat().find((item) => item.id === id) || null;

test.afterEach(() => {
  offline.signalFound();
  offline.stopAsking();
});

test('My Day without a signal shows yesterday’s mark where the list carries it over', async () => {
  const yesterday = addDays(-1);
  await fresh({ mirror: {
    1: [task(5, 1, 'bread', { my_day_date: yesterday }), task(6, 1, 'milk', { my_day_date: today() })],
    2: [task(9, 2, 'stretch', { my_day_date: yesterday })],
  } });
  goOffline();
  store.openSmart('today');
  await store.loadTasks();
  const shown = store.state.tasks.map((t) => [t.title, t.my_day]).sort();
  assert.deepEqual(shown, [['bread', true], ['milk', true]], 'not the one of a list that doesn’t carry over');
});

test('the agenda from the copy ranks priority high, medium, low, none', async () => {
  const day = addDays(1);
  await fresh({ mirror: { 1: ['low', 'none', 'high', 'medium'].map((priority, i) => task(20 + i, 1, priority, { priority, due_date: day })) } });
  goOffline();
  store.openSmart('agenda');
  await store.loadTasks();
  assert.deepEqual(store.state.tasks.map((t) => t.title), ['high', 'medium', 'low', 'none']);
});

test('with the queue unable to go up, a read keeps what was done here, on screen and in the copy', async () => {
  await fresh({ mirror: { 1: [task(5, 1, 'milk'), task(6, 1, 'eggs')] } });
  store.openList(1, { fromCopy: true });
  goOffline();
  await store.setTaskDone(5, true);
  const made = await store.addTask(1, { title: 'bread' });
  assert.equal(offline.pendingCount(), 2);
  // The signal is back, but the server refuses the changes for now (a 503): the queue stays.
  signalBack();
  answer = (method, where) => {
    if (method !== 'GET') return json({ error: 'unavailable' }, 503);
    if (where.startsWith('/api/lists/1/tasks?')) return json([task(5, 1, 'milk'), task(6, 1, 'eggs')]);
    return null;
  };
  await store.loadTasks({ silent: true });
  assert.equal(store.taskById(5)?.done, true, 'the tick stays on screen');
  assert.equal(store.taskById(made.id)?.title, 'bread', 'and the task made offline');
  assert.equal(mirrored(5)?.done, true, 'and in the copy');
  assert.ok(mirrored(made.id), 'both of them');
  await store.prefetchAll();
  assert.equal(mirrored(5)?.done, true, 'the copy filled in the background keeps them too');
  assert.ok(mirrored(made.id));
  assert.equal(store.taskById(6)?.done, false, 'what nobody touched is the server’s');
});

test('an order dragged offline waits, the last one of each list, and goes up with the signal', async () => {
  await fresh({ mirror: { 1: [task(5, 1, 'milk'), task(6, 1, 'eggs'), task(7, 1, 'rice')] } });
  store.openList(1, { fromCopy: true });
  goOffline();
  await store.reorderTasks(1, [6, 5, 7]);
  await store.reorderTasks(1, [7, 6, 5]);
  assert.equal(offline.pendingCount(), 1, 'one order of the list waits: the last one');
  assert.deepEqual(store.state.tasks.map((t) => t.id), [7, 6, 5], 'drawn as dragged');
  signalBack();
  asked.length = 0;
  answer = (method, where) => (where.startsWith('/api/lists/1/tasks?')
    ? json([task(7, 1, 'rice', { sort_order: 0 }), task(6, 1, 'eggs', { sort_order: 1 }), task(5, 1, 'milk', { sort_order: 2 })])
    : null);
  await store.uploadPending();
  const sent = asked.filter((a) => a.line === 'POST /api/lists/1/tasks/reorder');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body.ids, [7, 6, 5]);
  assert.equal(offline.pendingCount(), 0);
  assert.deepEqual(store.state.tasks.map((t) => t.id), [7, 6, 5], 'and the server’s order is the one dragged');
});

test('put away without a signal, Tasks mounted again asks the server instead of keeping to the copy', async () => {
  await fresh();
  goOffline();
  assert.equal(offline.isOffline(), true);
  // main.js unmount
  offline.stopAsking();
  assert.equal(offline.isOffline(), false, 'its first request finds out');
  // The signal back, which nothing has told Tasks yet.
  offlineNow = false;
  store.openList(1);
  await store.loadTasks();
  assert.ok(asked.some((a) => a.line.startsWith('GET /api/lists/1/tasks')), 'and asks the server');
});
