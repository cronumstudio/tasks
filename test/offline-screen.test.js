/**
 * What the screen does with changes made without a signal (public/js/store.js, api.js, offline.js,
 * views.js), run in Node over the kit's in-memory store with the server answered here:
 * a tick still settling when another view opens is sent all the same; a task
 * moved to another list without a signal moves and says so, and a "no" leaves the picker where it
 * was; a task made offline takes its real id on screen the moment it goes up, and what
 * is done to it before that waits behind its creation instead of reaching the server with a
 * negative id.
 *
 *   node --test test/offline-screen.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom, FakeElement } from '../server/suite/test/fake-dom.js';
import { ROOT } from './checks.js';

const document = installFakeDom();
globalThis.window = globalThis;
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {} });
// The notices' box, found by its id (util.js toast).
document.getElementById ??= (id) => document.body.all().find((node) => node.id === id || node.getAttribute?.('id') === id) || null;
// An open dialog carries its attribute, as in a browser (the kit's questions: a copy, giving it away).
const { showModal, close } = FakeElement.prototype;
FakeElement.prototype.showModal = function showOpen() { showModal.call(this); this.setAttribute('open', ''); };
FakeElement.prototype.close = function closeOpen() { this.removeAttribute('open'); close.call(this); };
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
};

const offline = await import('../public/js/offline.js');
const { API, sendQueued, uploadFile } = await import('../public/js/api.js');
const store = await import('../public/js/store.js');
const { memoryLocal } = await import('../server/suite/web/local.js');

/* -------------------------------- the server ------------------------------- */

const ME = 7;
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const task = (id, listId, title, more = {}) => ({ id, list_id: listId, title, done: false, subtasks: [], files: [], ...more });
const lists = () => [
  { id: 1, name: 'Shopping', owner_id: ME, permission: 'owner', can_edit: true, settings: {}, item_categories: [] },
  { id: 2, name: 'Hardware', owner_id: ME, permission: 'owner', can_edit: true, settings: {}, item_categories: [] },
];
const ana = { id: 8, username: 'ana', display_name: 'Ana' };
const shared = () => [
  { id: 3, name: 'Ana’s', owner_id: ana.id, owner: ana, permission: 'edit', can_edit: true, settings: {}, item_categories: [] },
];
const workspace = () => ({ user: { id: ME, prefs: {} }, groups: [], users: [], lists: lists(), shared_lists: shared(), pending_shares: [] });

/** What the server was asked (`METHOD /path`), with the bodies; `answer(method, path, body)` overrides it. */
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
    asked.push({ line: `${method} ${where}`, body, key: init.headers?.['Idempotency-Key'] ?? null });
    const own = answer?.(method, where, body);
    if (own) return own;
    if (where === '/api/bootstrap') return json(workspace());
    if (method === 'GET') return json([]);
    const id = Number(/\/api\/tasks\/(\d+)/.exec(where)?.[1]);
    return json(task(id, body?.list_id ?? 1, 'answered', body || {}));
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

/** The signal back: the server answers, and Tasks knows it (offline.js, as its question to the server finds). */
function signalBack() {
  offlineNow = false;
  offline.signalFound();
}

const settle = (ms = 20) => new Promise((resolve) => { setTimeout(resolve, ms); });
const mirrored = (id) => Object.values(offline.readMirror()).flat().find((item) => item.id === id) || null;
const toasts = () => document.body.all().filter((node) => /\bkit-toast\b/.test(node.className || '')).map((node) => node.textContent);
const openDialogs = () => document.body.all().filter((node) => node.tagName === 'DIALOG' && node.open);
const press = (button) => Promise.all((button.listeners.click || []).map((fn) => fn({ currentTarget: button, target: button })));
/** "No" to the kit's question on top: its first button. */
async function sayNo() {
  for (let i = 0; i < 50 && !openDialogs().length; i += 1) await settle(5);
  const dialog = openDialogs().at(-1);
  assert.ok(dialog, 'a question was asked');
  const [no] = dialog.find('button').filter((b) => /kit-btn/.test(b.getAttribute('class') || ''));
  await press(no);
}

test.afterEach(() => {
  offline.signalFound();
  offline.stopAsking();
});

/* ---------------------------------- ticks ---------------------------------- */

test('a tick still settling when another view opens goes all the same, by its id, and the copy follows it', async () => {
  await fresh({ mirror: { 1: [task(5, 1, 'bread'), task(6, 1, 'milk')], 2: [task(9, 2, 'nails')] } });
  store.openList(1, { fromCopy: true });
  // The tap was held back a moment (views.js tickInPlace); meanwhile another list opened.
  store.openList(2, { fromCopy: true });
  assert.equal(store.taskById(5), null, 'the task is no longer on screen');
  await store.setTaskDone(5, true);
  const sent = asked.filter((a) => a.line === 'PATCH /api/tasks/5');
  assert.equal(sent.length, 1, 'sent, not dropped');
  assert.equal(sent[0].body.done, true, 'ticked to what it showed, not toggled from what is on screen');
  assert.equal(mirrored(5).done, true, 'and the copy has it done');

  // Without a signal: into the queue, and the copy has it for the next view drawn from it.
  offlineNow = true;
  await store.setTaskDone(6, true);
  const queued = await offline.pendingCount();
  assert.equal(queued, 1);
  assert.equal(mirrored(6).done, true);
  store.openList(1, { fromCopy: true });
  assert.equal(store.taskById(6).done, true, 'drawn done from the copy');
});

test('before another view replaces the tasks, whatever is held back is sent while they are still on screen', async () => {
  await fresh({ mirror: { 1: [task(5, 1, 'bread')], 2: [] } });
  const opens = [
    () => store.openList(2, { fromCopy: true }),
    () => store.openSmart('today', { fromCopy: true }),
    () => store.openSearch('br'),
  ];
  for (const open of opens) {
    store.openList(1, { fromCopy: true });
    let seen = null;
    const stop = store.beforeLeavingView(() => { seen = store.taskById(5); });
    open();
    stop();
    assert.equal(seen?.id, 5, 'the hook ran with the list’s tasks still there');
  }
  // views.js holds the ticks and lets them go there; the search typed away from does too (main.js).
  const views = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views.js'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  assert.match(views, /^beforeLeavingView\(settleNow\);$/m);
  assert.match(views, /tickInPlace\(tickKey, tick, ticked, \(\) => setTaskDone\(task\.id, ticked\)\)/);
  assert.match(views, /tickInPlace\(tickKey, tick, ticked, \(\) => toggleSubtask\(sub\.id, ticked, task\.id\)\)/);
  assert.match(main, /state\.view\.type === 'search'\) \{\s*settleBeforeLeaving\(\);\s*state\.view = lastView;/);
});

/* -------------------------------- moving it -------------------------------- */

test('moved to another list without a signal: it moves on screen and in the copy, and says so', async () => {
  await fresh({ mirror: { 1: [task(5, 1, 'bread'), task(6, 1, 'milk')], 2: [task(9, 2, 'nails')] } });
  store.openList(1, { fromCopy: true });
  store.openDetail(5);
  offlineNow = true;
  const before = toasts().length;
  assert.equal(await store.moveTaskToList(5, 2), true);
  assert.equal(store.taskById(5), null, 'out of the list it left');
  assert.equal(store.state.detailTaskId, null, 'its detail goes with it');
  assert.deepEqual(offline.readMirror()[1].map((t) => t.id), [6]);
  assert.deepEqual(offline.readMirror()[2].map((t) => t.id), [9, 5], 'in the copy under its new list');
  assert.equal(offline.pendingCount(), 1, 'and the move waits for the signal');
  await settle();
  assert.deepEqual(toasts().slice(before), ['app.task.movedkit.undo'], 'the same notice as with a signal, with its Undo');
  // From a view of every list it stays, with its new list.
  store.openSmart('today', { fromCopy: true });
  store.state.tasks = [{ ...mirrored(6), list: { id: 1, name: 'Shopping' } }];
  await store.moveTaskToList(6, 2);
  assert.equal(store.taskById(6).list_id, 2);
  assert.equal(store.taskById(6).list.name, 'Hardware');
});

test('a "no" to the copy, or to giving it away, leaves it where it is and the detail’s picker back on its list', async () => {
  await fresh({ mirror: { 1: [task(5, 1, 'bread')], 3: [task(30, 3, 'Ana’s cake', { created_by: ana.id })] } });
  const redrawn = [];
  const stop = store.subscribe((dirty) => { if (dirty.has('detail')) redrawn.push(true); });
  try {
    // Someone else's task out of their list: refused with a copy offered, and the copy declined.
    store.openList(3, { fromCopy: true });
    answer = (method) => (method === 'PATCH' ? json({ error: 'not_yours', copy: true, owner: 'Ana' }, 403) : null);
    redrawn.length = 0;
    const moving = store.moveTaskToList(30, 1);
    await sayNo();
    assert.equal(await moving, false);
    assert.ok(redrawn.length, 'the detail is drawn again: its picker shows the list it is in');
    assert.equal(store.taskById(30).list_id, 3);
    assert.equal(asked.filter((a) => a.line === 'PATCH /api/tasks/30').length, 1, 'no copy asked for');

    // One's own into someone else's list: "It will be Ana's", and a no sends nothing.
    store.openList(1, { fromCopy: true });
    asked.length = 0;
    const giving = store.moveTaskToList(5, 3);
    await sayNo();
    assert.equal(await giving, false);
    assert.equal(asked.filter((a) => a.line.startsWith('PATCH')).length, 0);
    assert.equal(store.taskById(5).list_id, 1);
  } finally {
    stop();
  }
  // The picker itself: back to the list the task is in when the move didn't happen.
  const views = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views.js'), 'utf8');
  assert.match(views, /if \(picker\.value && !\(await moveTaskToList\(task\.id, picker\.value\)\)\) picker\.value = '';/);
});

/* ------------------------------ made offline ------------------------------- */

test('made offline: its author’s, so in a shared list its own author may still delete it', async () => {
  await fresh({ mirror: { 3: [] } });
  store.openList(3, { fromCopy: true });
  offlineNow = true;
  const made = await store.addTask(3, { title: 'candles' });
  assert.ok(made.id < 0);
  assert.equal(made.created_by, ME);
  assert.equal(store.mayDeleteTask(store.taskById(made.id)), true);
});

test('gone up, a task made offline takes its real id at once: the detail stays open and what is typed in it goes to it', async () => {
  await fresh({ mirror: { 1: [task(5, 1, 'bread')] } });
  store.openList(1, { fromCopy: true });
  offlineNow = true;
  const made = await store.addTask(1, { title: 'pan' });
  const provisional = made.id;
  store.openDetail(provisional);
  assert.equal(store.detailTask()?.title, 'pan');

  // The signal is back and the queue goes up; the list answers with the task under its real id.
  signalBack();
  answer = (method, where) => {
    if (method === 'POST' && where === '/api/lists/1/tasks') return json(task(601, 1, 'pan', { created_by: ME, list_number: 4 }), 201);
    if (where.startsWith('/api/lists/1/tasks?')) return json([task(5, 1, 'bread'), task(601, 1, 'pan', { created_by: ME })]);
    return null;
  };
  const heard = [];
  const stop = offline.onTaskCreated((from, to) => heard.push([from, to]));
  try {
    await store.uploadPending();
  } finally {
    stop();
  }
  assert.deepEqual(heard, [[provisional, 601]]);
  assert.equal(store.state.detailTaskId, 601, 'the open detail follows it');
  assert.equal(store.detailTask()?.id, 601, 'and finds it: it isn’t closed');
  assert.equal(store.sameTask(provisional, 601), true);

  // The field left after it went up still names the provisional id: the change goes to the real one.
  asked.length = 0;
  await store.patchTask(provisional, { notes: 'the brown one' });
  assert.equal(asked[0].line, 'PATCH /api/tasks/601');
  assert.equal(asked[0].body.notes, 'the brown one');
  assert.deepEqual(asked.filter((a) => a.line.includes('/-')), [], 'nothing with the provisional id');
  assert.equal(store.detailTask().notes, 'the brown one');
  // The detail's guard against redrawing while typing knows it is the same task.
  const views = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views.js'), 'utf8');
  assert.match(views, /panel\.contains\(picking\) && sameTask\(panel\.dataset\.taskId, task\.id\)/);
});

test('before it goes up, a step, a deletion undone and a photo never reach the server with its provisional id', async () => {
  await fresh({ mirror: { 1: [] } });
  store.openList(1, { fromCopy: true });
  offlineNow = true;
  const made = await store.addTask(1, { title: 'cake' });
  const provisional = made.id;
  // The signal is back; the queue hasn't gone up yet.
  signalBack();
  asked.length = 0;

  const step = await store.addSubtask(provisional, 'flour');
  assert.ok(step && step.id < 0, 'drawn with a provisional id while it waits');
  assert.deepEqual(store.taskById(provisional).subtasks.map((s) => s.title), ['flour']);
  await assert.rejects(uploadFile(provisional, new Blob(['x']), 'a.jpg'), (err) => err.code === 'not_up_yet' && err.message === 'offline.photoNotUpYet');

  await store.removeTask(provisional);
  assert.equal(store.taskById(provisional), null);
  await settle();
  const undo = document.body.all().filter((node) => /kit-toast__action/.test(node.className || '')).at(-1);
  await press(undo);
  await settle();
  assert.equal(store.taskById(provisional)?.title, 'cake', 'brought back here at once');
  assert.ok(mirrored(provisional), 'and in the copy');
  assert.deepEqual(asked.filter((a) => a.line.includes('/-')), [], 'nothing went with a negative id');
  assert.deepEqual(asked.filter((a) => !a.line.startsWith('GET')), [], 'no change went at all: they all wait behind the creation');
  // The deletion undone left the queue: the creation and the step are what waits.
  assert.equal(offline.pendingCount(), 2);

  answer = (method, where) => {
    if (method === 'POST' && where === '/api/lists/1/tasks') return json(task(602, 1, 'cake'), 201);
    if (method === 'POST' && where === '/api/tasks/602/subtasks') return json(task(602, 1, 'cake', { subtasks: [{ id: 70, title: 'flour', done: false }] }), 201);
    return null;
  };
  asked.length = 0;
  const report = await offline.resendQueue(sendQueued);
  assert.equal(report.uploaded, 2);
  assert.deepEqual(asked.map((a) => a.line.replace(/\?client_ts=\d+$/, '')), [
    'POST /api/lists/1/tasks', 'POST /api/tasks/602/subtasks',
  ]);
  assert.equal(new Set(asked.map((a) => a.key)).size, 2, 'each with its own Idempotency-Key');
  // Up now: a step or a photo goes to its real id.
  asked.length = 0;
  await API.addSubtask(provisional, 'eggs');
  assert.deepEqual(asked.map((a) => a.line), ['POST /api/tasks/602/subtasks']);
});

test('deleted without a signal, Undo brings a task back: its deletion leaves the queue, or its restore waits behind it', async () => {
  await fresh({ mirror: { 1: [task(31, 1, 'milk'), task(32, 1, 'bread')] } });
  store.openList(1, { fromCopy: true });
  offlineNow = true;
  offline.signalLost();
  asked.length = 0;
  const undoOf = () => document.body.all().filter((node) => /kit-toast__action/.test(node.className || '')).at(-1);

  // Not sent yet: Undo takes the deletion back, and nothing ever goes.
  await store.removeTask(31);
  assert.equal(store.taskById(31), null);
  assert.equal(offline.pendingCount(), 1, 'the deletion waits');
  await settle();
  await press(undoOf());
  await settle();
  assert.equal(store.taskById(31)?.title, 'milk', 'back on screen at once');
  assert.ok(mirrored(31), 'and in the copy');
  assert.equal(offline.pendingCount(), 0, 'the deletion left the queue: nothing to send');
  assert.deepEqual(toasts().filter((text) => /errors\.offline/.test(text)), [], 'no «no connection» error');
  signalBack();
  await offline.resendQueue(sendQueued);
  assert.deepEqual(asked.filter((a) => !a.line.startsWith('GET')), [], 'the server never hears of it');

  // Sent already (the signal came and went): the restore waits in the queue and goes after it.
  offlineNow = false;
  await store.removeTask(32);
  await settle();
  const undo = undoOf();
  assert.deepEqual(asked.filter((a) => a.line.startsWith('DELETE')).map((a) => a.line.replace(/\?client_ts=\d+$/, '')), ['DELETE /api/tasks/32']);
  offlineNow = true;
  offline.signalLost();
  asked.length = 0;
  await press(undo);
  await settle();
  assert.equal(store.taskById(32)?.title, 'bread', 'back on screen without a signal');
  assert.equal(offline.pendingCount(), 1, 'its restore waits');
  answer = (method, where) => (method === 'POST' && where === '/api/tasks/32/restore' ? json(task(32, 1, 'bread')) : null);
  signalBack();
  asked.length = 0;
  const report = await offline.resendQueue(sendQueued);
  assert.equal(report.uploaded, 1);
  assert.deepEqual(asked.map((a) => a.line), ['POST /api/tasks/32/restore']);
});
