/**
 * The device's copy kept up to date while Tasks is not on screen in Cronum Work (public/js/fresh.js,
 * `refreshDevice`, which main.js exports for the shell): the browser's code run in Node, over the
 * kit's in-memory store in place of IndexedDB, with the server answered here. First with Tasks never
 * started in the page (the device's store written as it is), then started (the copy in memory).
 *
 *   node --test test/fresh-device.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { ROOT } from './checks.js';

const { refreshDevice, freshLists, FRESH_LISTS } = await import('../public/js/fresh.js');
const offline = await import('../public/js/offline.js');
const { memoryLocal } = await import('../server/suite/web/local.js');

/* ------------------------------ the server ------------------------------- */

const workspaceOf = (userId, lists = [1, 2], shared = [3]) => ({
  user: { id: userId, username: `u${userId}`, prefs: {} },
  groups: [],
  lists: lists.map((id) => ({ id, name: `List ${id}` })),
  shared_lists: shared.map((id) => ({ id, name: `Shared ${id}` })),
  pending_shares: [],
  users: [],
});
let server = {};
const asked = [];
/** The changes sent (`METHOD /path`, body, Idempotency-Key); `server.write(method, path, body)` answers them. */
const written = [];
globalThis.fetch = async (url, init = {}) => {
  const where = String(url);
  const method = init.method || 'GET';
  if (method !== 'GET') {
    const body = init.body ? JSON.parse(init.body) : null;
    written.push({ line: `${method} ${where}`, body, key: init.headers?.['Idempotency-Key'] ?? null });
    asked.push(`${method} ${where}`);
    const [status, data] = server.write?.(method, where, body) ?? [200, { ok: true }];
    return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  }
  asked.push(where);
  const list = /^\/api\/lists\/(\d+)\/tasks\?include_done=true&done_days=31$/.exec(where);
  // The counters alone (GET /api/counts), for the lists the server's workspace has.
  const counts = server.workspace && {
    lists: [...server.workspace.lists, ...server.workspace.shared_lists].map(({ id }) => ({ id, pending_count: id, total_count: id * 2 })),
    smart_counts: { today: 1, tomorrow: 0, important: 0, agenda: 2 },
  };
  const data = where === '/api/bootstrap' ? server.workspace : where === '/api/counts' ? counts
    : list ? server.lists?.[list[1]] : undefined;
  return data === undefined
    ? new Response('{"error":"not_found"}', { status: 404, headers: { 'content-type': 'application/json' } })
    : new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
};

// Who was signed in last (offline.js rememberedUser): the browser's localStorage.
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
};

const task = (id, listId, title, more = {}) => ({ id, list_id: listId, title, done: false, ...more });

/** The copy a device keeps, for `userId`: list 1 with a task ticked here and one made here, list 2. */
async function deviceFor(userId, { pending = [] } = {}) {
  const local = memoryLocal();
  const ts = Date.now() - 3600_000;
  if (userId != null) await local.put('cache', 'workspace', { ts, value: workspaceOf(userId, [1, 2], []) });
  await local.put('cache', 'mirror', {
    ts,
    value: {
      1: [task(10, 1, 'bread (old)'), task(11, 1, 'milk', { done: true }), task(12, 1, 'eggs'), task(-5, 1, 'made here')],
      2: [task(20, 2, 'old title')],
    },
  });
  await local.put('cache', 'last-view', { ts, value: { type: 'list', id: 2 } });
  for (const [i, op] of pending.entries()) await local.put('outbox', `k${i}`, { id: `op${i}`, ts, body: null, ...op });
  return local;
}

const serverNow = () => ({
  workspace: workspaceOf(1, [1, 2], [3]),
  lists: {
    1: [task(10, 1, 'bread'), task(11, 1, 'milk'), task(12, 1, 'eggs'), task(13, 1, 'new elsewhere')],
    2: [task(20, 2, 'new title')],
    3: [task(30, 3, 'shared with me')],
  },
});

const cacheOf = async (local) => Object.fromEntries((await local.entries('cache')).map(([key, entry]) => [key, entry.value]));
const titles = (tasks) => (tasks || []).map((t) => `${t.id}:${t.title}${t.done ? '✓' : ''}`).join(' ');

/* -------------------------- Tasks never started --------------------------- */

test('a copy that is someone else’s, or nobody’s, is left as it is: nothing asked, nothing written, nothing wiped', async () => {
  server = serverNow();
  for (const local of [await deviceFor(2), await deviceFor(null)]) {
    const before = await cacheOf(local);
    asked.length = 0;
    assert.deepEqual(await refreshDevice({ user: { id: 1 }, local }), []);
    assert.deepEqual(asked, []);
    assert.deepEqual(await cacheOf(local), before);
  }
  // The copy is theirs, but someone else was signed in here since (tasks.user).
  storage.set('tasks.user', JSON.stringify({ id: 2, name: 'Other' }));
  const local = await deviceFor(1);
  const before = await cacheOf(local);
  assert.deepEqual(await refreshDevice({ user: { id: 1 }, local }), []);
  assert.deepEqual(await cacheOf(local), before);
  storage.clear();
  // The server answers for another person than the one the shell named: nothing written either.
  server = { ...serverNow(), workspace: workspaceOf(2) };
  assert.deepEqual(await refreshDevice({ user: { id: 1 }, local }), []);
  assert.deepEqual(await cacheOf(local), before);
});

test('without notices, the workspace and every list the person sees are brought up to date; the rest of the copy stays', async () => {
  server = serverNow();
  const local = await deviceFor(1);
  asked.length = 0;
  assert.deepEqual(await refreshDevice({ user: { id: 1 }, local }), [1, 2, 3]);
  assert.deepEqual(asked, ['/api/bootstrap', ...[1, 2, 3].map((id) => `/api/lists/${id}/tasks?include_done=true&done_days=31`)]);
  const copy = await cacheOf(local);
  assert.deepEqual(copy.workspace, server.workspace);
  // Nothing waits in the queue: the server's tasks, and a provisional one whose creation no longer waits goes.
  assert.equal(titles(copy.mirror[1]), '10:bread 11:milk 12:eggs 13:new elsewhere');
  assert.equal(titles(copy.mirror[2]), '20:new title');
  assert.equal(titles(copy.mirror[3]), '30:shared with me');
  assert.deepEqual(copy['last-view'], { type: 'list', id: 2 });
});

test('a task with a change waiting in the queue is kept as the person left it, one made here too, and one deleted here stays out', async () => {
  server = serverNow();
  const local = await deviceFor(1, {
    pending: [
      { method: 'PATCH', path: '/api/tasks/11', body: { done: true } },
      { method: 'DELETE', path: '/api/tasks/12' },
      { method: 'POST', path: '/api/lists/1/tasks', body: { title: 'made here' }, tempId: 'tmp-5' },
      { method: 'PATCH', path: '/api/tasks/tmp-5', body: { important: true } },
    ],
  });
  // Deleted here: the copy no longer has it, the server still does.
  const mirror = (await local.get('cache', 'mirror')).value;
  mirror[1] = mirror[1].filter((t) => t.id !== 12);
  await local.put('cache', 'mirror', { ts: Date.now(), value: mirror });
  await refreshDevice({ user: { id: 1 }, local });
  const copy = await cacheOf(local);
  assert.equal(titles(copy.mirror[1]), '10:bread 11:milk✓ 13:new elsewhere -5:made here');
  assert.equal(titles(copy.mirror[2]), '20:new title');
  assert.equal((await local.entries('outbox')).length, 4, 'the queue is read, never touched');
});

test('with notices, only the workspace and the lists they name; a link’s notice asks for nothing', async () => {
  server = serverNow();
  const local = await deviceFor(1);
  asked.length = 0;
  const events = [
    { event: 'change', id: 7, data: { type: 'task', list_id: 2 } },
    { event: 'change', id: 8, data: { type: 'task', list_id: 99 } },      // a list this person doesn't see
    { event: 'links', id: 9, data: { task_id: 10 } },
  ];
  assert.deepEqual(await refreshDevice({ user: { id: 1 }, events, local }), [2]);
  // Notices of tasks ask the counters alone; but list 3 came since the copy was written, so the whole workspace.
  assert.deepEqual(asked, ['/api/counts', '/api/bootstrap', '/api/lists/2/tasks?include_done=true&done_days=31']);
  const copy = await cacheOf(local);
  assert.equal(titles(copy.mirror[2]), '20:new title');
  assert.equal(titles(copy.mirror[1]), '10:bread (old) 11:milk✓ 12:eggs -5:made here');
  asked.length = 0;
  assert.deepEqual(await refreshDevice({ user: { id: 1 }, events: [{ event: 'links', id: 10, data: {} }], local }), []);
  assert.deepEqual(asked, []);
});

test('without signal, nothing is asked and nothing written', async () => {
  server = serverNow();
  const local = await deviceFor(1);
  const before = await cacheOf(local);
  asked.length = 0;
  Object.defineProperty(globalThis.navigator, 'onLine', { value: false, configurable: true });
  try {
    assert.deepEqual(await refreshDevice({ user: { id: 1 }, local }), []);
  } finally {
    delete globalThis.navigator.onLine;
  }
  assert.deepEqual(asked, []);
  assert.deepEqual(await cacheOf(local), before);
});

test(`never more than ${FRESH_LISTS} lists a call; with more, the next call goes on where the last one stopped`, () => {
  const visible = Array.from({ length: 40 }, (_, i) => i + 1);
  const kept = Object.fromEntries(visible.map((id) => [id, []]));
  const first = freshLists(visible, kept);
  const second = freshLists(visible, kept);
  assert.equal(first.length, FRESH_LISTS);
  assert.equal(second.length, FRESH_LISTS);
  assert.deepEqual(new Set([...first, ...second]).size, 40);
  // The lists the copy keeps come before those it doesn't keep yet.
  assert.deepEqual(freshLists([1, 2, 3], { 3: [] }), [3, 1, 2]);
});

/* -------------------- what Tasks left in its queue, first -------------------- */

/** A queue of `owner`'s on the device: a tick, a task made here and a change to it. */
const leftBy = (owner = 1) => [
  { method: 'PATCH', path: '/api/tasks/11', body: { done: true }, owner },
  { method: 'POST', path: '/api/lists/1/tasks', body: { title: 'made here', client_ref: 'ref-5' }, tempId: 'tmp-5', owner },
  { method: 'PATCH', path: '/api/tasks/tmp-5', body: { important: true }, owner },
];
const answersMade = (id) => (method, where, body) => (method === 'POST' && where === '/api/lists/1/tasks'
  ? [201, task(id, 1, body.title)]
  : [200, task(Number(/\/api\/tasks\/(\d+)/.exec(where)?.[1]), 1, 'answered', body)]);
test('notices of tasks alone ask the counters, not the whole workspace, and put them into the copy’s', async () => {
  server = { ...serverNow(), workspace: workspaceOf(1, [1, 2], []) };
  const local = await deviceFor(1);
  asked.length = 0;
  assert.deepEqual(await refreshDevice({ user: { id: 1 }, events: [{ event: 'change', id: 3, data: { type: 'task', list_id: 2 } }], local }), [2]);
  assert.deepEqual(asked, ['/api/counts', '/api/lists/2/tasks?include_done=true&done_days=31']);
  const { workspace } = await cacheOf(local);
  assert.deepEqual(workspace.lists.map((l) => [l.id, l.name, l.pending_count, l.total_count]), [[1, 'List 1', 1, 2], [2, 'List 2', 2, 4]]);
  assert.deepEqual(workspace.smart_counts, { today: 1, tomorrow: 0, important: 0, agenda: 2 });
  // A list's own notice (renamed, shared, a group) still asks for the whole workspace.
  asked.length = 0;
  await refreshDevice({ user: { id: 1 }, events: [{ event: 'change', id: 4, data: { type: 'list', list_id: 2 } }], local });
  assert.deepEqual(asked, ['/api/bootstrap', '/api/lists/2/tasks?include_done=true&done_days=31']);
});

/** A notice of list 2 only: list 1 of the copy is left as the queue's sending wrote it. */
const ofListTwo = [{ event: 'change', id: 1, data: { type: 'task', list_id: 2 } }];

test('what Tasks left in its queue goes up first, as Tasks sends it: its time, its key, a task made here swapped for its real id', async () => {
  server = { ...serverNow(), write: answersMade(77) };
  const local = await deviceFor(1, { pending: leftBy() });
  const { ts } = (await local.entries('outbox'))[0][1];
  asked.length = 0;
  written.length = 0;
  await refreshDevice({ user: { id: 1 }, events: ofListTwo, local });
  assert.deepEqual(written.map((w) => w.line), ['PATCH /api/tasks/11', 'POST /api/lists/1/tasks', 'PATCH /api/tasks/77'],
    'in order, the change to the task made here at its real id');
  assert.deepEqual(written.map((w) => w.key), ['op0', 'op1', 'op2'], 'each change’s id as its Idempotency-Key');
  assert.deepEqual(written.map((w) => w.body.client_ts), [ts, ts, undefined],
    'with the time it was made; the change to what was just made goes without one, as in Tasks (its upload is later)');
  assert.equal(written[1].body.client_ref, 'ref-5', 'the creation keeps its own name: made once however often it arrives');
  assert.deepEqual(asked.slice(3, 5), ['/api/counts', '/api/bootstrap'], 'and then the copy, from a server that has them');
  assert.equal((await local.entries('outbox')).length, 0);
  assert.equal(await local.get('meta', 'uploaded'), undefined, 'nothing waits: no time of the last uploads kept');
  const copy = await cacheOf(local);
  assert.equal(titles(copy.mirror[1]), '10:bread (old) 11:milk✓ 12:eggs 77:made here', 'the copy’s task made here has its real id');
  assert.equal(offline.createdId(-5), 77, 'and Tasks, started later in this page, sends a change of -5 to 77');
});

test('only what goes cleanly: a conflict stops it, it and the rest stay for Tasks; another account’s never goes, one without an owner only for whoever was here', async () => {
  server = {
    ...serverNow(),
    write: (method, where) => (where === '/api/tasks/12' ? [409, { error: 'stale_update', task: task(12, 1, 'eggs') }] : [200, { ok: true }]),
  };
  let local = await deviceFor(1, {
    pending: [
      { id: 'tick-11', method: 'PATCH', path: '/api/tasks/11', body: { done: true }, owner: 1 },
      { id: 'tick-12', method: 'PATCH', path: '/api/tasks/12', body: { done: true }, owner: 1 },
      { id: 'tick-10', method: 'PATCH', path: '/api/tasks/10', body: { done: true }, owner: 1 },
    ],
  });
  written.length = 0;
  await refreshDevice({ user: { id: 1 }, events: ofListTwo, local });
  assert.deepEqual(written.map((w) => w.line), ['PATCH /api/tasks/11', 'PATCH /api/tasks/12']);
  assert.deepEqual((await local.entries('outbox')).map(([, op]) => op.path), ['/api/tasks/12', '/api/tasks/10'],
    'the conflict and what follows it wait for Tasks, which settles it with the person in front');
  written.length = 0;
  await refreshDevice({ user: { id: 1 }, events: ofListTwo, local });
  assert.deepEqual(written, [], 'and the next notice doesn’t ask the server again');

  // Another account's (signed in here before): nothing goes with this session, nothing is dropped.
  local = await deviceFor(1, { pending: leftBy(2) });
  written.length = 0;
  await refreshDevice({ user: { id: 1 }, local });
  assert.deepEqual(written, []);
  assert.equal((await local.entries('outbox')).length, 3);

  // Kept before changes had an owner: only when whoever was signed in here last is this person.
  local = await deviceFor(1, { pending: [{ method: 'PATCH', path: '/api/tasks/11', body: { done: true } }] });
  written.length = 0;
  await refreshDevice({ user: { id: 1 }, local });
  assert.deepEqual(written, [], 'nobody known here');
  storage.set('tasks.user', JSON.stringify({ id: 1, name: 'A' }));
  try {
    await refreshDevice({ user: { id: 1 }, local });
  } finally {
    storage.clear();
  }
  assert.deepEqual(written.map((w) => w.line), ['PATCH /api/tasks/11']);
});

/* ------------------------------ Tasks started ----------------------------- */

test('with Tasks started in the page, the copy in memory is written, and the device follows it: nothing of it lost', async () => {
  server = serverNow();
  const local = await deviceFor(1, { pending: [{ method: 'PATCH', path: '/api/tasks/11', body: { done: true } }] });
  await offline.startOffline({ local });
  assert.equal(titles(offline.readMirror()[2]), '20:old title');
  // The shell's call names no storage: Tasks' own, the one in memory, is the one written.
  assert.deepEqual(await refreshDevice({ user: { id: 1 }, events: [{ event: 'change', id: 1, data: { type: 'task', list_id: 1 } }] }), [1]);
  assert.equal(titles(offline.readMirror()[1]), '10:bread 11:milk✓ 12:eggs 13:new elsewhere');
  assert.equal(titles(offline.readMirror()[2]), '20:old title', 'a list not named stays as it was');
  assert.deepEqual(offline.readCache('workspace').value, server.workspace);
  assert.deepEqual(offline.readCache('last-view').value, { type: 'list', id: 2 });
  // Tasks writes its copy afterwards as it always does: what was refreshed is in what it writes.
  offline.saveMirrorList(2, [task(20, 2, 'ticked in Tasks', { done: true })]);
  await new Promise((resolve) => { setTimeout(resolve, 120); });
  const copy = await cacheOf(local);
  assert.equal(titles(copy.mirror[1]), '10:bread 11:milk✓ 12:eggs 13:new elsewhere');
  assert.equal(titles(copy.mirror[2]), '20:ticked in Tasks✓');
  assert.deepEqual(copy.workspace, server.workspace);
});

test('with Tasks started in the page, its queue goes with its own handlers: the count follows, and the task made offline takes its id where Tasks draws it', async () => {
  server = { ...serverNow(), write: answersMade(78) };
  const local = await deviceFor(1, { pending: leftBy() });
  await offline.startOffline({ local });
  assert.equal(offline.pendingCount(), 3);
  const heard = [];
  const stop = offline.onTaskCreated((from, to) => heard.push([from, to]));
  written.length = 0;
  try {
    await refreshDevice({ user: { id: 1 }, events: ofListTwo });
  } finally {
    stop();
  }
  assert.deepEqual(written.map((w) => w.line), ['PATCH /api/tasks/11', 'POST /api/lists/1/tasks', 'PATCH /api/tasks/78']);
  assert.equal(offline.pendingCount(), 0, 'the notice of what waits follows');
  assert.deepEqual(heard, [[-5, 78]], 'the screen hears it (store.js swaps the id)');
  assert.equal(titles(offline.readMirror()[1]), '10:bread (old) 11:milk✓ 12:eggs 78:made here', 'in the copy in memory');
});

test('main.js exports refreshDevice from fresh.js, and the service worker keeps fresh.js', () => {
  const main = fs.readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  const worker = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  assert.match(main, /^export \{ refreshDevice \} from '\.\/fresh\.js';$/m);
  assert.match(worker, /'js\/fresh\.js'/);
});
