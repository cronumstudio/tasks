/**
 * Life without a signal: a local copy of what was last seen and a queue of changes.
 *
 * The case this solves is a concrete one: you are in the supermarket, there is
 * no signal, and the list still has to be readable and tickable. Once you are
 * out, whatever was done uploads by itself.
 *
 * Both live in IndexedDB through the suite's web kit: the copy in `local.js`
 * (the `tasks-local` database) and the queue in its `outbox.js`, which sends
 * every change with an `Idempotency-Key` so that one sent twice is done once.
 *
 * IndexedDB only answers with promises, and the app reads the copy while it
 * draws. So the copy is read whole into memory once, by `startOffline()`
 * before anything else, and from then on it is read from memory and written
 * through to the device. The queue is the kit's: it is read from the device
 * every time, and only its length is kept here to be drawn.
 *
 * Without signal nothing waits for the server: once a request has found none,
 * reads go to the copy and changes to the queue at once, and a light question
 * to the server now and then (`askServer`) finds out when it is back.
 */

import { t } from '../suite/i18n.js';
import { BASE } from '../suite/base.js';
import { openLocal, memoryLocal, sameAccount, LOCAL_PATIENCE_MS } from '../suite/local.js';
import { createOutbox, sendWhileAway, waits } from '../suite/outbox.js';
import { Offline, SessionExpired } from '../suite/api.js';
import { watchSignal } from '../suite/signal.js';

/**
 * The queue's lock, the kit's `lockName`, in every tab: sending it, joining a change into one that
 * waits, and sending it while Tasks is away take turns under it, never two at once.
 */
const LOCK = 'tasks-queue';

/** A lack of network, which is not the same as an error from the server: the kit's Offline, with Tasks' sentence. */
export class NoConnectionError extends Offline {
  constructor() { super(t('errors.offline')); }
}

/** There is no room left to keep a change made without signal: said, rather than shown done and lost. */
export class QueueFullError extends Error {
  constructor() { super(t('offline.queueFull')); }
}

/* ------------------------------ raw storage ------------------------------- */

const storageGet = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const storageRemove = (key) => { try { localStorage.removeItem(key); } catch { /* nothing to remove */ } };

const parseJson = (raw, fallback = null) => {
  try { return raw == null ? fallback : JSON.parse(raw); } catch { return fallback; }
};

/* --------------------------------- start ---------------------------------- */

let local = null;
let outbox = null;
let waiting = 0;
/** The copy, in memory: name → { ts, value }. */
const cache = new Map();
let offset = 0;
/**
 * The device's storage, opened once for the page: a promise of the store. Each open of the kit's
 * store is a connection to `tasks-local` that stays open for as long as the page lives (the kit
 * has no close), with its request's handlers. In Cronum Work Tasks is mounted again every time its
 * window opens, and a new connection each time left one more behind, never collected.
 */
let device = null;

/**
 * The device's storage (`device`), opened by whoever asks first: the start, or the copy written from
 * outside the app. A browser that refuses IndexedDB (some private windows) gets the tab's memory. One
 * that doesn't open within the kit's patience (an upgrade another tab blocks, a browser's bug) is
 * kept, as every module that draws from its copy keeps it: the start goes on without the copy, what
 * is asked of it meanwhile gives up at once, and once it opens all is as before (local.js).
 */
const openDevice = () => (device ??= (async () => {
  const opened = openLocal('tasks', ['cache'], { patience: LOCAL_PATIENCE_MS });
  try {
    await opened.get('meta', 'clock-offset');
  } catch (err) {
    if (err?.message !== 'local_store_slow') return memoryLocal();
  }
  return opened;
})());

/** A start under way (startOffline), and a write of the copy from outside the app (updateCopy): never both. */
let starting = null;
let copyWriting = null;

/**
 * Opens the device's storage (once per page: a mount after an unmount takes the same one) and
 * reads the copy into memory. Called once, before the app
 * reads anything. A browser that refuses IndexedDB (some private windows)
 * works from memory: what is done offline lasts as long as the tab.
 * @param {object} [options]
 * @param {object} [options.local]  storage to use instead of IndexedDB (tests)
 */
export async function startOffline(options = {}) {
  // A copy being written from outside the app is let finish first: read half way, it would be lost.
  const run = (async () => {
    while (copyWriting) await copyWriting;
    await openOffline(options);
  })();
  starting = run;
  try {
    await run;
  } finally {
    if (starting === run) starting = null;
  }
}

async function openOffline({ local: given = null } = {}) {
  local = given;
  if (!local) local = await openDevice();
  outbox?.stop();
  outbox = createOutbox({
    local,
    send: sendOne,
    lockName: LOCK,
    now: serverNow,
    // Only with the session of whoever made them, once the server has said whose it is (rememberUser).
    owner: () => confirmed,
    // The kit counts after every send, even with nothing sent; the screen is
    // redrawn only when the count changes, or every refresh would flicker.
    onCount: (n) => {
      if (n === waiting) return;
      waiting = n;
      notifyListeners();
    },
    onCreated: ({ tempId: provisional, id, answer }) => adoptCreated(provisional, id, answer),
  });
  // Tasks decides when to send (at start, on `online`, before each refresh),
  // so that the screen is refreshed afterwards: not the kit on its own.
  outbox.stop();

  cache.clear();
  for (const [name, entry] of await local.entries('cache').catch(() => [])) cache.set(name, entry);
  const savedOffset = Number(await local.get('meta', 'clock-offset').catch(() => null));
  offset = Number.isFinite(savedOffset) ? savedOffset : 0;

  await outbox.count().catch(() => {});
}

/* --------------------------------- signal --------------------------------- */

/*
 * With a weak signal every request waited its patience (api.js) before the
 * copy or the queue took over: each list opened, each tick, seconds in the
 * shop. So once a request finds no signal it is known to be gone, and what
 * needs the server doesn't ask it until a light question (`/version`) gets an
 * answer: first after a moment, then less and less often, and at once when the
 * browser says it is back, the app comes to the front or a change is made.
 */
const PROBE_FIRST_MS = 3000;
const PROBE_MAX_MS = 30000;
/** How long the question waits for its answer: the same as any read. */
const PROBE_PATIENCE_MS = 8000;

let signalGone = false;
const signalListeners = new Set();
/**
 * The question is the kit's (signal.js), as every module asks it: Tasks' `/version`, any answer
 * of the server's (even an error) is a server that can be reached, waiting PROBE_PATIENCE_MS.
 */
const probe = watchSignal({
  patienceMs: PROBE_PATIENCE_MS, firstMs: PROBE_FIRST_MS, maxMs: PROBE_MAX_MS,
  onBack: () => signalFound(),
});

/** Whether the signal is known to be gone: a request found none, or the browser says so. */
export const isOffline = () => signalGone || globalThis.navigator?.onLine === false;

/** `fn(online)` when the signal goes (false) or comes back (true). */
export const onSignal = (fn) => { signalListeners.add(fn); return () => signalListeners.delete(fn); };

/** A request found no signal: from now on nothing waits for it, and the server is asked now and then. */
export function signalLost() {
  probe.lost();
  if (signalGone) return;
  signalGone = true;
  signalListeners.forEach((fn) => fn(false));
}

/** The server answered: whatever it said, it can be reached. */
export function signalFound() {
  probe.found();
  if (!signalGone) return;
  signalGone = false;
  signalListeners.forEach((fn) => fn(true));
}

/** Offline, asks now whether the signal is back (the browser says it is, the app is in front again). */
export function checkSignal() {
  if (signalGone) probe.check();
}

/**
 * Tasks put away (main.js unmount): the server is not asked again until a
 * request finds no signal once more. And what was known of the signal goes
 * with it: mounted again later, with the signal back, Tasks took itself for
 * offline and kept to the copy until the next question, up to 30 s later.
 * Its first request finds out instead.
 */
export function stopAsking() {
  probe.stop();
  signalGone = false;
}

/**
 * «Reload the app» (boot.js, against the blank screen): the worker and the copies the page came
 * from go first, so that the reload brings everything from the server again. Only with a signal:
 * without one they are all there is to open with, and the reload would find nothing.
 * On its own they are all of this app's. In a host with one worker (Cronum Work)
 * the page comes from the host's, at `/`, whose copies carry the host's id (`work-…`, suite-core
 * host.js): filtering by Tasks' path found nothing there, and the same broken copy came back. In a
 * host whose modules keep their own workers, Tasks' own, under its path, as before.
 * → whether anything could be asked (false: no signal, nothing discarded).
 */
export async function discardCopies({
  base = BASE, get = (...args) => globalThis.fetch(...args),
  workers = globalThis.navigator?.serviceWorker, store = globalThis.caches,
} = {}) {
  let host = null;
  try {
    const res = await get(`${base}api/auth/config`, { cache: 'no-store', credentials: 'same-origin' });
    if (res.ok) host = (await res.json().catch(() => null))?.app?.host ?? null;
  } catch {
    return false;
  }
  const rootWorker = Boolean(host?.worker);
  const pathOf = (scope) => new URL(scope, globalThis.location?.href || 'http://localhost/').pathname;
  const ours = (scope) => (rootWorker ? pathOf(scope) === '/' : pathOf(scope).startsWith(base));
  const copy = (key) => base === '/' || key.startsWith(base) || (rootWorker && Boolean(host.id) && key.startsWith(`${host.id}-`));
  try {
    const registrations = await workers?.getRegistrations?.() || [];
    await Promise.all(registrations.filter((r) => ours(r.scope)).map((r) => r.unregister()));
    const keys = await store?.keys?.() || [];
    await Promise.all(keys.filter(copy).map((k) => store.delete(k)));
  } catch { /* it does not matter: what counts is reloading */ }
  return true;
}

/* ---------------------------------- clock --------------------------------- */

/**
 * Difference between the server's clock and the device's.
 *
 * It matters because the time decides who wins a collision. A phone ten
 * minutes fast would always win and one running slow would always lose, and it
 * would be a bug impossible to understand from the outside. The server's time
 * comes in every response, so measuring it is free.
 */
export function syncClock(dateHeader) {
  if (!dateHeader) return;
  const server = Date.parse(dateHeader);
  if (!Number.isFinite(server)) return;
  const measured = server - Date.now();
  // The header counts whole seconds: what moves less than one is not news.
  if (Math.abs(measured - offset) < 1000) return;
  offset = measured;
  local?.put('meta', 'clock-offset', offset).catch(() => {});
}

/** The time right now, corrected with the server's. */
export const serverNow = () => Date.now() + offset;

/* -------------------------------- the copy -------------------------------- */

/**
 * The copy is kept in memory and written to the device a moment later, all
 * the names touched in that moment at once: a tick changes the mirror, and
 * writing the whole of it on every one of a dozen ticks in a row is waste.
 */
const dirty = new Set();
let saveTimer = null;

function persist(name) {
  dirty.add(name);
  saveTimer ??= setTimeout(writeDirty, 50);
}

async function writeDirty() {
  saveTimer = null;
  const names = [...dirty];
  dirty.clear();
  for (const name of names) {
    const entry = cache.get(name);
    try {
      await (entry ? local.put('cache', name, entry) : local.delete('cache', name));
    } catch { /* no room: the copy comes back from the server with the next signal */ }
  }
}

export function saveCache(key, value) {
  cache.set(key, { ts: Date.now(), value });
  persist(key);
}

export function readCache(key) {
  return cache.get(key) || null;
}

/* ----------------------------- the task mirror ---------------------------- */

/**
 * Complete copy of the tasks, list by list.
 *
 * The first version kept a snapshot per visited view, and that left a hole
 * that was hard to explain: without signal, a list that had not been opened
 * that day showed up empty, and what was added from "My Day" was nowhere to be
 * seen until syncing. With the mirror, offline you work against everything
 * there was, not against the last thing you looked at.
 *
 * With a network the server always wins: this is a backup, not a parallel
 * source of truth.
 */
const MIRROR = 'mirror';

export const readMirror = () => readCache(MIRROR)?.value || {};

/** What is done is kept in the copy this long: enough to see it offline, not years of it. */
const DONE_KEPT_MS = 30 * 24 * 3600 * 1000;

/**
 * Of a list's completed tasks, those of the last this many days are what a read for the copy asks
 * the server for (`done_days`: store.js prefetchAll, fresh.js): the copy keeps no more, so the
 * rest of a shopping list's history doesn't travel only to be dropped. A day more than it keeps,
 * for a device clock a little off the server's.
 */
export const COPY_DONE_DAYS = DONE_KEPT_MS / (24 * 3600 * 1000) + 1;

/**
 * Completed tasks never leave a list: years of them would weigh on every
 * write of the copy, and nobody looks for them in a shop without signal.
 */
const keptOf = (tasks) => {
  const since = Date.now() - DONE_KEPT_MS;
  return tasks.filter((task) => !task.done || !(Date.parse(task.completed_at) < since));
};

/**
 * `workspace` with the counters `counts` tells (GET /api/counts: { lists, smart_counts }), or null
 * when they aren't for the same lists (one came or went since it was read).
 */
export function withCounts(workspace, counts) {
  const told = new Map((counts?.lists || []).map((c) => [c.id, c]));
  const kept = [...(workspace?.lists || []), ...(workspace?.shared_lists || [])];
  if (!workspace || kept.length !== told.size || kept.some((list) => !told.has(list.id))) return null;
  const counted = (list) => ({ ...list, pending_count: told.get(list.id).pending_count, total_count: told.get(list.id).total_count });
  return {
    ...workspace, lists: (workspace.lists || []).map(counted), shared_lists: (workspace.shared_lists || []).map(counted),
    smart_counts: counts.smart_counts,
  };
}

export function saveMirrorList(listId, tasks) {
  const copy = readMirror();
  copy[listId] = keptOf(tasks);
  saveCache(MIRROR, copy);
}

/**
 * The server's tasks of some lists (`fresh`: list id → tasks) into the copy, keeping what waits in
 * the queue as the person left it (freshMirror, as fresh.js does): with the queue unable to go up,
 * a read put the server's version over what was done here, and the copy lost it until the queue
 * went. Written only when something changed: reading is no reason to write the whole
 * copy to the device again. → the copy.
 */
export async function saveFreshLists(fresh) {
  const pending = await pendingChanges();
  const before = readMirror();
  const next = freshMirror(before, fresh, pending);
  if (Object.keys(fresh).some((id) => JSON.stringify(next[id]) !== JSON.stringify(before[id]))) saveCache(MIRROR, next);
  return next;
}

/** The changes waiting in the queue, read from the device only when there are some. */
export const pendingChanges = async () => (waiting && outbox ? outbox.pending().catch(() => []) : []);

/** Puts a task into the mirror, or updates it, wherever it is. */
export function upsertMirrorTask(task) {
  if (!task || task.list_id == null) return;
  const copy = readMirror();
  // It can come from another list (when a task is moved): drop it from wherever it was.
  for (const [listId, tasks] of Object.entries(copy)) {
    if (Number(listId) !== Number(task.list_id)) {
      copy[listId] = tasks.filter((item) => item.id !== task.id);
    }
  }
  const target = copy[task.list_id] || [];
  const index = target.findIndex((item) => item.id === task.id);
  if (index >= 0) target[index] = { ...target[index], ...task };
  else target.push(task);
  copy[task.list_id] = target;
  saveCache(MIRROR, copy);
}

export function removeMirrorTask(taskId) {
  const copy = readMirror();
  for (const [listId, tasks] of Object.entries(copy)) {
    copy[listId] = tasks.filter((item) => item.id !== Number(taskId));
  }
  saveCache(MIRROR, copy);
}

/* ---------------------- the copy, from outside the app --------------------- */

/*
 * In Cronum Work the shell keeps Tasks' copy up to date while Tasks is not on
 * screen (fresh.js): mounted in a window that is paused, or never mounted in
 * the page. Once started (startOffline), the copy in memory is the one that
 * counts: it is what goes to the device a moment after every change, and a copy
 * written to the device under it would be undone by it. Never started, there is
 * no copy in memory and no queue, and starting them would open a queue for a
 * page that may never show Tasks: the device's store is read and written as it
 * is, and a start that comes meanwhile waits for that write before it reads the
 * copy (startOffline).
 */

const pendingIn = async (store) => (await store.entries('outbox')).map(([, op]) => op);

async function deviceCopy(store) {
  const [workspace, mirror] = await Promise.all([store.get('cache', 'workspace'), store.get('cache', MIRROR)]);
  return { workspace: workspace?.value ?? null, mirror: mirror?.value || {} };
}

const settled = async () => { while (starting) await starting.catch(() => {}); };

/**
 * The copy as it is now, for whoever brings it up to date from outside the app: { workspace, mirror }.
 * @param {object} [options.local]  the device's storage, when Tasks wasn't started (tests)
 */
export async function readCopy({ local: given = null } = {}) {
  await settled();
  if (local) return { workspace: readCache('workspace')?.value ?? null, mirror: readMirror() };
  return deviceCopy(given || (await openDevice()));
}

/**
 * Writes the copy from outside the app: `change({ workspace, mirror, pending })`
 * answers the copy as it should be now (`{ workspace, mirror }`), or null to
 * leave it as it is; `pending` are the changes waiting in the queue. It is
 * asked with the copy as it is at the moment of writing, not as it was when the
 * server was asked: the person's last changes are in that one.
 * → whether it was written.
 * @param {object} [options.local]  the device's storage, when Tasks wasn't started (tests)
 */
export async function updateCopy(change, options = {}) {
  await settled();
  if (local) {
    const pending = await pendingIn(local);
    // Started again meanwhile: its copy is being read back from the device.
    if (starting || !local) return updateCopy(change, options);
    const next = change({ workspace: readCache('workspace')?.value ?? null, mirror: readMirror(), pending });
    if (!next) return false;
    saveCache('workspace', next.workspace);
    saveCache(MIRROR, next.mirror);
    return true;
  }
  return writingDevice(async () => {
    const store = options.local || (await openDevice());
    const [copy, pending] = await Promise.all([deviceCopy(store), pendingIn(store)]);
    const next = change({ ...copy, pending });
    if (!next) return false;
    const ts = Date.now();
    await store.put('cache', 'workspace', { ts, value: next.workspace });
    await store.put('cache', MIRROR, { ts, value: next.mirror });
    return true;
  });
}

/** `work` writing the device's copy with Tasks not started: a start that comes meanwhile waits for it (startOffline). */
async function writingDevice(work) {
  while (copyWriting) await copyWriting;
  let done;
  copyWriting = new Promise((resolve) => { done = resolve; });
  try {
    return await work();
  } finally {
    copyWriting = null;
    done();
  }
}

/** The ids of the tasks of the copy (`mirror`) that a change waiting in the queue touches. */
export function heldTasks(pending, mirror) {
  const held = new Set();
  const steps = /^\/api\/subtasks\/(\d+)$/;
  for (const op of pending) {
    const path = String(op?.path || '');
    // A task made here and not gone up: its provisional id, a `tmp-` token in the queue.
    if (op?.tempId) held.add(fromToken(op.tempId));
    const task = /^\/api\/tasks\/(-?\d+|tmp-\d+)(?:\/|\?|$)/.exec(path);
    if (task) held.add(task[1].startsWith('tmp-') ? fromToken(task[1]) : Number(task[1]));
    // A step's change names the step, not its task: the task is the one in the copy that has it.
    const step = steps.exec(path);
    if (step) {
      for (const tasks of Object.values(mirror)) {
        for (const item of tasks) if (item.subtasks?.some((sub) => sub.id === Number(step[1]))) held.add(item.id);
      }
    }
  }
  return held;
}

/**
 * The mirror with the server's tasks of some lists (`fresh`: list id → tasks),
 * keeping what the person left here and hasn't gone up (`pending`, the queue): a
 * task with a change waiting stays as the copy has it and where it has it (out of
 * the list, if it was deleted or moved away here), and so does one made here
 * whose creation still waits (a provisional id). Those are what would be drawn offline, and the
 * changes made from them are what goes up: the server's version under them would
 * show the change undone, and a change made from it would collide with the person's own.
 */
export function freshMirror(mirror, fresh, pending) {
  const held = heldTasks(pending, mirror);
  const next = { ...mirror };
  for (const [listId, tasks] of Object.entries(fresh)) {
    const mine = new Map((mirror[listId] || [])
      .filter((task) => held.has(task.id))
      .map((task) => [task.id, task]));
    const merged = [];
    for (const task of tasks) {
      if (!held.has(task.id)) merged.push(task);
      else if (mine.has(task.id)) {
        merged.push(mine.get(task.id));
        mine.delete(task.id);
      }
    }
    next[listId] = keptOf([...merged, ...mine.values()]);
  }
  return next;
}

/* --------------------------- who the copy is for -------------------------- */

/*
 * Whoever was last signed in here, as the server confirmed them: their id, their
 * name and their language. With it the app opens drawn from the copy at once
 * (main.js), before the server has answered, and only if the copy is theirs; it
 * is checked with the server right after. It is in `localStorage` and not with
 * the copy so that it can be dropped in the same moment the session is found
 * gone, before the page reloads; it goes with the copy on signing out.
 */
const USER_KEY = 'tasks.user';

/**
 * Who the server has said is signed in, on this page: the queue goes only with their session, and
 * only their changes (the kit's `owner`). Not kept on the device: a page that started without a
 * signal draws the copy for whoever was here last, but sends nothing until the server says it is
 * still them (store.js uploadPending asks).
 */
let confirmed = null;

/** Whose the session is, as the server said on this page; null until it has. */
export const queueOwner = () => confirmed;

/** Notes who the server says is signed in here (the answer of /api/me). */
export function rememberUser(user) {
  if (!Number.isInteger(user?.id)) return;
  confirmed = user.id;
  keepUser({ id: user.id, name: user.display_name || user.username || '', lang: user.prefs?.lang ?? 'auto' });
}

/** Who was last signed in here, kept for the next start drawn from the copy. */
function keepUser(kept) {
  try { localStorage.setItem(USER_KEY, JSON.stringify(kept)); } catch { /* private mode: the start waits for the server */ }
}

/**
 * The language of whoever was last signed in here, changed (Settings): kept for the next start drawn
 * from the copy, and nothing more. rememberUser also says the server confirmed who is signed in,
 * which a page started offline from the copy hadn't: the queue then went as theirs.
 */
export function rememberLanguage(lang) {
  const kept = rememberedUser();
  if (!kept) return;
  keepUser({ ...kept, lang: lang ?? 'auto' });
}

/** Who was last signed in here, or null: never confirmed, signed out, or the session found gone. */
export function rememberedUser() {
  const kept = parseJson(storageGet(USER_KEY));
  return Number.isInteger(kept?.id) ? kept : null;
}

/** The session is gone: the next start waits for the server again, and asks to sign in. */
export function forgetUser() {
  confirmed = null;
  storageRemove(USER_KEY);
}

/**
 * Wipes the copy, on the device and in memory: someone else signed in here (a session that ended,
 * then another person), and the lists the copy has are not theirs to see. Of the queue only
 * `user`'s changes stay (the person now signed in, if they left some here before): another
 * account's never go with this session.
 */
export async function forgetCopy(user = null) {
  clearTimeout(saveTimer);
  saveTimer = null;
  dirty.clear();
  cache.clear();
  await local?.clear('cache').catch(() => {});
  if (user != null) await outbox?.keepOnly(user).catch(() => {});
}

/**
 * Wipes the copy and the queue, on the device and in memory. Called on
 * sign-out: on a shared phone, one person's lists have no business staying
 * readable for the next one. Who was signed in goes too.
 */
export async function clearOfflineData() {
  forgetUser();
  clearTimeout(saveTimer);
  saveTimer = null;
  dirty.clear();
  cache.clear();
  created.clear();
  await local?.clearAll().catch(() => {});
  waiting = 0;
  notifyListeners();
}

/* ------------------------------ provisional ids ---------------------------- */

/*
 * A task created without signal is drawn at once with a provisional id, and
 * what is done to it afterwards points at that id until the server gives its
 * own. On screen and in the copy it is a negative number: the views compare
 * ids as numbers, and a negative one can never clash with the server's, which
 * start at one. In the kit's queue it is a `tmp-` token, which is what the kit
 * swaps for the real id and recognises when its creation never went up:
 * -1791… on screen is `tmp-1791…` in the queue.
 */
const toToken = (id) => `tmp-${-id}`;
const fromToken = (token) => -Number(String(token).slice(4));

/**
 * The server's ids of what was created offline and has gone up (token → id), on this page: the
 * screen keeps the provisional one until the next refresh, and a change made to it meanwhile goes
 * to the real one (api.js), not to the server with a negative id it refuses.
 */
const created = new Map();

/** The server's id of a task created offline (`id`, provisional) once it has gone up; else null. */
export const createdId = (id) => created.get(toToken(Number(id))) ?? null;
const NEGATIVE_IN_PATH = /\/-(\d+)(?=\/|\?|$)/g;
const tokensInPath = (path) => path.replace(NEGATIVE_IN_PATH, '/tmp-$1');

/** A new provisional id: the time and a little chance, so that two tabs don't pick the same. */
const newProvisionalId = () => -(Date.now() * 1000 + Math.floor(Math.random() * 1000));

/** Only a task's creation makes something with an id of its own: a step's or a restore's POST doesn't. */
const createsTask = (method, path) => method === 'POST' && /^\/api\/lists\/-?\d+\/tasks$/.test(path);
/** The order of a list's tasks (api.js isTaskOrder): only the last one of a list is worth sending. */
const ordersTasks = (method, path) => method === 'POST' && /^\/api\/lists\/\d+\/tasks\/reorder$/.test(path);

/*
 * Whoever draws a task made offline hears when it has gone up (the store):
 * `fn(provisional, id, answer)`, the negative id on screen and the server's.
 * The screen swaps it at once, an open detail and what is being typed in it
 * included: left to the next refresh, the detail closed (its task no longer
 * found) and a change made from it meanwhile went nowhere.
 */
const createdListeners = new Set();
export const onTaskCreated = (fn) => { createdListeners.add(fn); return () => createdListeners.delete(fn); };

/** A task made offline has gone up (`provisional`, its `tmp-` token): its real id here, in the copy, and for whoever draws it. */
function adoptCreated(provisional, id, answer) {
  created.set(provisional, Number(id));
  removeMirrorTask(fromToken(provisional));
  upsertMirrorTask(answer);
  createdListeners.forEach((fn) => fn(fromToken(provisional), Number(id), answer));
}

/* -------------------------------- the queue ------------------------------- */

/** How many changes wait to be uploaded. */
export const pendingCount = () => waiting;

/**
 * Notes a change for later and returns it; one that creates a task carries
 * its provisional id as `tempId` (the negative number, for the screen).
 * `was`: the task (or step) as it was before this change, so that undoing it
 * leaves nothing to send.
 * @throws {QueueFullError} when it can't be kept
 */
export async function enqueue({ method, path, body, was = null }) {
  const provisional = createsTask(method, path) ? newProvisionalId() : null;
  const change = { method, path: tokensInPath(path), body, ...(provisional ? { tempId: toToken(provisional) } : {}) };
  const before = method === 'PATCH' ? howItWas(body, was) : {};
  if (method === 'PATCH' && await queueChange(change, before).catch(() => false)) return { method, path, body };
  // A new order of a list takes the place of the one waiting: the last one dragged is the one meant.
  if (ordersTasks(method, path)) await whileIdle(() => dropOrders(change.path)).catch(() => {});
  // Whose it is: the server's word, or, drawn offline, whoever was signed in here last.
  change.owner = confirmed ?? rememberedUser()?.id ?? null;
  let op;
  try {
    op = await outbox.add(change);
  } catch {
    // The copy can come back from the server with the next signal; the queue
    // can't come back from anywhere, so the copy gives up its room.
    cache.delete(MIRROR);
    await local?.delete('cache', MIRROR).catch(() => {});
    try { op = await outbox.add(change); } catch { throw new QueueFullError(); }
  }
  await noteHowItWas(op.id, before);
  return { method, path, body, owner: change.owner, ...(provisional ? { tempId: provisional } : {}) };
}

/**
 * The fields a change can be found undone on, by comparing it with how they
 * were: in the request they carry the task's (or the step's) own value. "My
 * Day" isn't one: `my_day: false` says nothing of a mark for tomorrow, and
 * taking it for "as it was" would have kept a mark that was removed.
 */
const COMPARABLE = ['done', 'important', 'title', 'notes', 'due_date', 'priority', 'quantity', 'unit', 'item_category_id'];
const same = (a, b) => (a ?? null) === (b ?? null);

/**
 * How the fields this change touches were before it, of those that can be
 * compared. A category by name (`item_category`) is not a field of the
 * task: before any change it was none, so that a change of category undone
 * offline is still found undone, `item_category: null` and all.
 */
const howItWas = (body, was) => (was
  ? Object.fromEntries([
    ...COMPARABLE.filter((field) => field in (body || {}) && field in was).map((field) => [field, was[field]]),
    ...('item_category' in (body || {}) ? [['item_category', null]] : []),
  ])
  : {});

/*
 * How it was is noted beside the queue (`meta`, by the change's id), not in
 * the change: a change can't be rewritten while a send may be taking it, or
 * a change already sent and gone could be written back.
 */
const WAS = 'was';
const readNotes = async () => (await local.get('meta', WAS).catch(() => null)) || {};

async function noteHowItWas(opId, before) {
  if (!Object.keys(before).length) return;
  const notes = await readNotes();
  notes[opId] = before;
  await local.put('meta', WAS, notes).catch(() => {});
}

/**
 * Two changes to the same thing as one: the last state, with the time of the
 * last change and a new id (the first's may have reached the server on a try
 * whose answer was lost, and that key would replay the old state).
 * → { op, was }, or null when what is left is how it all was before the
 * first: nothing to send.
 */
function join(first, firstWas, later, laterWas) {
  const body = { ...first.body, ...later.body };
  // How each field was before the first change to it: the older note wins.
  const was = { ...laterWas, ...firstWas };
  if (Object.keys(body).every((field) => field in was && same(body[field], was[field]))) return null;
  return {
    op: { ...first, id: globalThis.crypto.randomUUID(), body, ts: later.ts, ...(first.fresh || later.fresh ? { fresh: true } : {}) },
    was,
  };
}

/** Runs `work` holding the queue's lock, or not at all (→ false) while something is being sent. */
function whileIdle(work) {
  const locks = globalThis.navigator?.locks;
  if (!locks) return work();
  return locks.request(LOCK, { ifAvailable: true }, (lock) => (lock ? work() : false));
}

/**
 * Queues a change to something that may already have a change waiting.
 * → true when it was queued (or found undone), false to queue it plainly.
 *
 * It joins the change waiting, instead of queueing behind it: ticked,
 * unticked and ticked again in a shop without signal is one change, and
 * ticked then unticked is none.
 *
 * Never into one that may be on its way: only while nothing is being sent.
 * What arrives while something is (a weak signal keeps a try going for
 * seconds) queues plainly, and `tidyQueue` joins it before the next send.
 */
async function queueChange(change, before) {
  return whileIdle(async () => {
    const waiting = await local.entries('outbox');
    for (let i = waiting.length - 1; i >= 0; i -= 1) {
      const [key, op] = waiting[i];
      if (op.path !== change.path) continue;
      if (op.method !== 'PATCH') break;
      const notes = await readNotes();
      const joined = join(op, notes[op.id], { ...change, ts: serverNow() }, before);
      delete notes[op.id];
      if (joined) {
        await local.put('outbox', key, joined.op);
        notes[joined.op.id] = joined.was;
      } else {
        await local.delete('outbox', key);
      }
      await local.put('meta', WAS, notes);
      await outbox.count();
      return true;
    }
    return false;
  });
}

/**
 * A deletion of a task still waiting in the queue (`path`, the task's route) leaves it: the Undo of
 * a task deleted without a signal, so that nothing goes and the task stays as it was on the server.
 * Only while nothing is being sent (one on its way may already be there). → true when it left.
 */
export async function dropDeletion(path) {
  if (!local || !outbox) return false;
  const target = tokensInPath(path);
  const dropped = await whileIdle(async () => {
    const waiting = await local.entries('outbox');
    for (let i = waiting.length - 1; i >= 0; i -= 1) {
      const [key, op] = waiting[i];
      if (op.method !== 'DELETE' || op.path !== target) continue;
      await local.delete('outbox', key);
      await outbox.count();
      return true;
    }
    return false;
  }).catch(() => false);
  return dropped === true;
}

/** The orders of a list waiting in the queue (`path`, its reorder route) leave it. */
async function dropOrders(path) {
  let dropped = 0;
  for (const [key, op] of await local.entries('outbox')) {
    if (ordersTasks(op.method, op.path) && op.path === path) {
      await local.delete('outbox', key);
      dropped += 1;
    }
  }
  if (dropped) await outbox.count();
}

/**
 * Before sending, the changes that couldn't join when they were made join
 * now: each run of changes to one thing, with nothing else to it in between,
 * becomes one, in the place of the first; and one found undone leaves. The
 * notes of changes no longer waiting go too.
 */
async function tidyQueue() {
  const waiting = await local.entries('outbox');
  const notes = await readNotes();
  const open = new Map();          // path → [key, op] that later changes to it join
  let changed = false;
  for (const [key, op] of waiting) {
    if (op.method !== 'PATCH') { open.delete(op.path); continue; }
    const target = open.get(op.path);
    if (!target) { open.set(op.path, [key, op]); continue; }
    const [targetKey, first] = target;
    const joined = join(first, notes[first.id], op, notes[op.id]);
    await local.delete('outbox', key);
    if (joined) {
      await local.put('outbox', targetKey, joined.op);
      notes[joined.op.id] = joined.was;
      open.set(op.path, [targetKey, joined.op]);
    } else {
      await local.delete('outbox', targetKey);
      open.delete(op.path);
    }
    changed = true;
  }
  // Of the orders of one list queued while something was being sent, only the last one.
  const lastOrder = new Map();
  for (const [key, op] of await local.entries('outbox')) {
    if (!ordersTasks(op.method, op.path)) continue;
    if (lastOrder.has(op.path)) {
      await local.delete('outbox', lastOrder.get(op.path));
      changed = true;
    }
    lastOrder.set(op.path, key);
  }
  const left = new Set((await local.entries('outbox')).map(([, op]) => op.id));
  for (const id of Object.keys(notes)) if (!left.has(id)) delete notes[id];
  await local.put('meta', WAS, notes);
  if (changed) await outbox.count();
}

/* ------------------------------- the resending ---------------------------- */

/*
 * A task changed while an earlier change to it was on its way (two changes
 * that couldn't join): once the first is up, the server's date for that task
 * is the upload's, later than when the second was made, and most-recent-wins
 * took it for late. So the
 * time each task was last uploaded from here is kept, and a change made
 * before it goes without a time (`fresh`), as for a task just created. It is
 * kept on the device, not in memory: the signal can go between the two, or
 * the app be closed.
 */
const UPLOADED = 'uploaded';

async function noteUploaded(path, store = local, now = serverNow) {
  const uploaded = (await store.get('meta', UPLOADED).catch(() => null)) || {};
  uploaded[path] = now();
  await store.put('meta', UPLOADED, uploaded).catch(() => {});
}

/**
 * Sends one change for the kit's queue with Tasks' rules: the time it was
 * made (`client_ts`), unless it goes fresh; the kit's errors for no signal and
 * an ended session, so that it stops and waits; Tasks' own error otherwise,
 * with the server's sentence and, on a 409, the task as it is now. With Tasks
 * away (sendLeft), the same rules over the device's store and another sender.
 */
let send = null;

async function sendOne(op, { store = local, sender = send, now = serverNow } = {}) {
  const uploaded = (await store.get('meta', UPLOADED).catch(() => null)) || {};
  const fresh = op.fresh || (uploaded[op.path] != null && op.ts <= uploaded[op.path]);
  let answer;
  try {
    answer = await sender(op.method, op.path, op.body, fresh ? null : op.ts, op.id);
  } catch (err) {
    if (err instanceof NoConnectionError) throw new Offline();
    if (err?.status === 401) throw new SessionExpired(401, 'unauthorized');
    throw err;
  }
  await noteUploaded(op.tempId && answer?.id != null ? `/api/tasks/${answer.id}` : op.path, store, now);
  return answer;
}

/**
 * Uploads what is pending, in order (the kit's outbox: see its notes).
 * Several tabs share the queue: only one uploads it at a time.
 *
 * @param sender  (method, path, body, ts, key) → the server's answer
 * @returns {{uploaded:number, discarded:Array<{op:object, reason:string, task:object|null}>, pending:number}|null}
 *   null when another tab (or this one) is already uploading
 */
export async function resendQueue(sender) {
  send = sender;
  // A send that has just ended lets go of the lock once its promise settles: asked in that same
  // turn, the lock still looks taken, and what was queued meanwhile would go up unjoined.
  await null;
  await whileIdle(tidyQueue).catch(() => {});
  const report = await outbox.flush();
  if (!report) return null;
  // Nothing waits: no change left can be older than the last uploads.
  if (!report.left) await local.delete('meta', UPLOADED).catch(() => {});
  const discarded = [...report.conflicts, ...report.dropped].map(({ op, error }) => ({
    op,
    // A change to a task whose creation never went up: the kit's code, Tasks' sentence.
    reason: error?.status === 0 && error.code === 'lost_creation' ? t('offline.lostCreation') : error?.message || t('errors.generic'),
    task: error?.data?.task || null,
  }));
  return { uploaded: report.sent, discarded, pending: report.left };
}

/*
 * In Cronum Work only the module on screen is mounted, and Tasks' queue was
 * sent only by Tasks: ticks made on the phone without a signal, then Notes
 * opened, waited for days until Tasks was opened again on that phone.
 * So whoever brings the copy up to date from outside
 * (fresh.js) sends first what waits, with the kit's `sendWhileAway`: only what
 * goes cleanly, oldest first, and the first change that doesn't (no signal, a
 * conflict, a refusal) stops it, it and the rest left for Tasks to settle with
 * the person in front, as its own queue does (store.js uploadPending says what
 * was discarded and why). Only `user`'s changes: one of another account stops
 * it, and so does one kept before changes had an owner, unless whoever was
 * signed in here last is `user`. Under Tasks' lock, the one its queue and
 * its joining take: never two sending the same change.
 *
 * Tasks started in this page (mounted and paused, or put away): over its own
 * store, with its own handlers, so a task made offline that goes up swaps its
 * id on the screen it may come back to and in the copy in memory, and the
 * count of what waits follows. Never started: over the device's store as it is,
 * the copy's mirror written there.
 */

/**
 * The changes the server refused while Tasks was away (a conflict, a refusal), by their id: not
 * asked again on every notice the shell passes on, only by Tasks, which settles them.
 */
const refusedAway = new Set();

/**
 * Sends what Tasks left in its queue, with Tasks not on screen. `sender`:
 * (method, path, body, ts, key) → the server's answer, which mustn't tell the
 * page anything (fresh.js gives the kit's plain client). → the kit's report
 * ({ sent, left, stopped }).
 * @param {object} [options.local]  the device's storage, when Tasks wasn't started (tests)
 */
export async function sendLeft({ user, sender, local: given = null } = {}) {
  if (user?.id == null) return { sent: 0, left: 0, stopped: 'owner' };
  await settled();
  const started = Boolean(local);
  const store = started ? local : (given || (await openDevice()));
  let now = serverNow;
  if (!started) {
    const saved = Number(await store.get('meta', 'clock-offset').catch(() => null));
    const away = Number.isFinite(saved) ? saved : 0;
    now = () => Date.now() + away;
  }
  const ownerless = sameAccount(rememberedUser()?.id, user.id);
  if (started) await whileIdle(tidyQueue).catch(() => {});
  const report = await sendWhileAway({
    local: store,
    owner: user.id,
    lockName: LOCK,
    send: async (op) => {
      try {
        return await sendOne(op, { store, sender, now });
      } catch (err) {
        if (!waits(err)) refusedAway.add(op.id);
        throw err;
      }
    },
    skip: (op) => refusedAway.has(op.id) || (op.owner == null && !ownerless),
    // Started meanwhile, the copy in memory is the one that counts (updateCopy says why).
    onCreated: ({ tempId: provisional, id, answer }) => (local
      ? adoptCreated(provisional, id, answer)
      : writingDevice(() => swapInDevice(store, provisional, id, answer))),
  });
  if (!report.left) await store.delete('meta', UPLOADED).catch(() => {});
  if (local) await outbox?.count().catch(() => {});
  return report;
}

/** adoptCreated on the device's store as it is: Tasks not started, and the ids it would need on screen kept for when it is. */
async function swapInDevice(store, provisional, id, answer) {
  created.set(provisional, Number(id));
  const mirror = (await store.get('cache', MIRROR).catch(() => null))?.value;
  if (!mirror || answer?.list_id == null) return;
  const gone = fromToken(provisional);
  for (const [listId, tasks] of Object.entries(mirror)) {
    mirror[listId] = tasks.filter((task) => task.id !== gone && task.id !== answer.id);
  }
  mirror[answer.list_id] = [...(mirror[answer.list_id] || []), answer];
  await store.put('cache', MIRROR, { ts: Date.now(), value: mirror });
}

/* ------------------------------- who listens ------------------------------ */

const listeners = new Set();
export const onQueueChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const notifyListeners = () => listeners.forEach((fn) => fn(waiting));
