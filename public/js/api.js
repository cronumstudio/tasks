/**
 * Tasks' client over the REST API: the suite's (suite/api.js) with Tasks'
 * rules for life without a signal (offline.js).
 *
 * Its errors are the kit's — no signal is Tasks' `NoConnectionError`, which is
 * the kit's `Offline`; a 401 is `SessionExpired`; anything else `ApiError`, with
 * the server's code and details in `data` — and each carries its sentence in
 * the interface language as its message, which is what the screens show.
 */
import {
  NoConnectionError, syncClock, enqueue, isOffline, signalLost, signalFound, checkSignal, onSignal, createdId, dropDeletion,
  queueOwner, rememberedUser,
} from './offline.js';
import { today, addDays } from './util.js';
import { t } from '../suite/i18n.js';
// Where the app is: / on its own, /tasks/ as a module of a host (suite-core host.js).
import { at } from '../suite/base.js';
import {
  api as kit, setPatience, Offline, SessionExpired, ApiError, errorMessage,
} from '../suite/api.js';

export { ApiError };

/**
 * The sentence of an error, in the interface language: `errors.<code>` from
 * the catalog (Tasks' own texts over the suite's), with the rest of what the
 * server sent as its placeholders and the field named in the language too.
 */
function sentenceOf(err) {
  if (err instanceof SessionExpired) return t('errors.unauthorized');
  if (!err.data?.error) return t('app.httpError', { status: err.status });
  // Changing or sharing a list only its owner may: who that is, in Tasks' words;
  // with nobody to name, as the server said it before (list_owner_only_*).
  const action = err.code === 'not_yours' ? err.data.action : null;
  if (OWNER_ONLY.includes(action)) {
    return err.data.owner ? t(`errors.not_yours_${action}`, { owner: err.data.owner }) : t(`errors.list_owner_only_${action}`);
  }
  return errorMessage(err);
}
const OWNER_ONLY = ['edit', 'share'];

/** The kit's errors as Tasks throws them: no signal is NoConnectionError, and each says its sentence. */
function asTasks(err) {
  if (err instanceof Offline && !(err instanceof NoConnectionError)) return new NoConnectionError();
  if (err instanceof ApiError) err.message = sentenceOf(err);
  return err;
}

/**
 * Changes that can be made without signal: those of tasks, and ticking or
 * renaming their steps.
 *
 * At the supermarket you tick, add and delete; you do not create lists or share
 * with anyone. And it is precisely those structural changes that would do the
 * most harm if replayed late, so the border stays here, where it is also easy
 * to explain: tasks yes, everything else needs a network. A step is ticked in
 * the shop too, so that goes as well; adding or deleting one needs a network
 * (a step made offline would need a provisional id of its own inside its task).
 * And the order of a list's tasks, dragged in the shop: drawn and kept in the copy, it came back
 * to the server's without a word once the signal returned. The queue keeps the last
 * one of each list (offline.js enqueue).
 */
const createsTask = (method, path) => method === 'POST' && /^\/api\/lists\/-?\d+\/tasks$/.test(path);
const isTaskOrder = (method, path) => method === 'POST' && /^\/api\/lists\/\d+\/tasks\/reorder$/.test(path);
/** A task brought back from the trash: its deletion's Undo, which without a signal waits in the queue behind it. */
const restoresTask = (method, path) => method === 'POST' && /^\/api\/tasks\/-?\d+\/restore$/.test(path);
const isTaskChange = (method, path) => createsTask(method, path) || isTaskOrder(method, path) || restoresTask(method, path)
  || ((method === 'PATCH' || method === 'DELETE') && /^\/api\/tasks\/-?\d+/.test(path))
  || (method === 'PATCH' && /^\/api\/subtasks\/\d+$/.test(path));

/** What a creation made without signal answers, so that it can be drawn right away. */
function provisionalTask(op, listId) {
  const data = op.body || {};
  return {
    id: op.tempId,
    list_id: Number(listId),
    title: data.title || '',
    done: false,
    important: !!data.important,
    quantity: data.quantity ?? null,
    unit: data.unit ?? null,
    my_day: data.my_day === true,
    my_day_tomorrow: data.my_day === 'tomorrow',
    // The date, not just the flag: "My Day" is built by looking at the day it
    // was noted for, and without it a task just created did not show up in the
    // view it was created from.
    my_day_date: data.my_day === 'tomorrow' ? addDays(1) : (data.my_day ? today() : null),
    item_category_id: data.item_category_id ?? null,
    notes: data.notes ?? null,
    due_date: data.due_date ?? null,
    priority: data.priority || 'none',
    sort_order: 0,
    // Its author's, as the server will say: in a shared list, whoever may delete it is who made it,
    // and without it its own author lost the swipe and the delete until it went up (mayDeleteTask).
    created_by: op.owner ?? queueOwner() ?? rememberedUser()?.id ?? null,
    updated_by: null,
    created_via: null,
    updated_via: null,
    completed_at: null,
    subtasks: [],
    subtask_count: 0,
    subtask_done: 0,
    // Photos cannot be uploaded without signal, so a task created like this
    // never has any; the field is there anyway so that drawing it does not fail.
    files: [],
    file_count: 0,
    unsynced: true,
  };
}

/**
 * How long a request waits for an answer before it counts as no network.
 *
 * With a weak signal a request can hang for minutes: a change already drawn
 * stayed out of the queue all that time, and was lost if the phone closed the
 * app; the start waited on the bootstrap with the screen blank. Reads, changes
 * and deletions give up after a while and go to the copy or the queue: sending
 * them again is harmless (a change carries its time, a deletion done twice is
 * only reported). A task's creation carries a name of its own (`client_ref`)
 * and the server makes it once however many times it arrives; other creations
 * (a list, a share) wait as long as it takes. The kit's own requests (the
 * Linked row, Settings) give up after the same while.
 */
export const PATIENCE_MS = 8000;
setPatience(PATIENCE_MS);

/**
 * What doesn't ask the server once the signal is known to be gone: reads,
 * which have the copy, and changes of tasks, which have the queue. The rest
 * (signing in, a new list, a share) tries anyway: it has nowhere else to go,
 * and its answer is news of the signal too.
 */
const waitsForSignal = (method, path) => method === 'GET' || isTaskChange(method, path);

/** Those of them still waiting: when one finds no signal, the rest give up at once too. */
const stillWaiting = new Set();
onSignal((online) => { if (!online) for (const stop of stillWaiting) stop(); });

/**
 * The request's patience, for the kit: how long it waits (none for a creation
 * that isn't a task's, unless it goes with a key: one from the queue, a step
 * added behind a task made offline, is done once however often it arrives),
 * and the `signal` that stops it at once when another request finds no
 * signal; `done()` once it has its answer.
 */
function patience(method, path, keyed = false) {
  if (method === 'POST' && !isTaskChange(method, path) && !keyed) return { ms: 0, signal: null, done: () => {} };
  if (!waitsForSignal(method, path)) return { ms: PATIENCE_MS, signal: null, done: () => {} };
  const controller = new AbortController();
  const stop = () => controller.abort(new DOMException('timeout', 'TimeoutError'));
  stillWaiting.add(stop);
  return { ms: PATIENCE_MS, signal: controller.signal, done: () => stillWaiting.delete(stop) };
}

/** What a change of a task made without signal answers: queued, and drawn as if done. */
async function queued(method, path, body, was) {
  const op = await enqueue({ method, path, body, was });
  // A change made: the moment to ask whether the signal is back.
  checkSignal();
  if (op.tempId) return provisionalTask(op, path.match(/lists\/(-?\d+)/)[1]);
  if (method === 'DELETE') return { deleted: true, id: Number(path.match(/tasks\/(-?\d+)/)[1]) };
  // The change is already drawn (a step added or a task brought back behind its creation: by
  // the store); it is uploaded when the signal is back.
  return null;
}

/** A 401 that isn't signing in: the session is gone, and main.js forgets who it was. */
const unauthorized = (res, path) => {
  if (res.status === 401 && !path.includes('/auth/login')) window.dispatchEvent(new CustomEvent('app:unauthorized'));
};

/**
 * Every request of Tasks, through the kit: known to be without signal, a read
 * or a change of a task doesn't even ask (`beforeSend`); any answer is news of
 * the signal and of the server's clock (`onAnswer`); without signal, a change
 * of a task goes to the queue and is answered as done (`onNoSignal`).
 */
const net = kit.with({
  beforeSend: ({ method, path }) => {
    if (isOffline() && waitsForSignal(method, path)) throw new Offline();
  },
  onAnswer: (res, { path }) => {
    signalFound();
    syncClock(res.headers.get('date'));
    unauthorized(res, path);
  },
});

/** A task created offline, in a path: `/api/tasks/-1791…`. */
const PROVISIONAL = /^\/api\/tasks\/(-\d+)(?=\/|\?|$)/;

/**
 * A path with a task created offline in it: its real id once it has gone up (the screen keeps the
 * provisional one until it hears it, and an open detail longer); else the path as it was.
 */
const realPath = (path) => {
  const provisional = PROVISIONAL.exec(path);
  const real = provisional ? createdId(provisional[1]) : null;
  return real != null ? path.replace(PROVISIONAL, `/api/tasks/${real}`) : path;
};

/**
 * What is done to a task made offline whose creation hasn't gone up yet: a change of it, a step added
 * to it, its deletion undone. It waits behind its creation in the queue, which then points it at the
 * real id, with a signal or without: sent now, the server refuses the negative id (400 invalid_id).
 */
const waitsForCreation = (method, path) => method !== 'GET' && PROVISIONAL.test(path);

async function request(method, path, body, { clientTs = null, key = null, was = null, fromQueue = false } = {}) {
  if (!fromQueue) {
    path = realPath(path);
    if (waitsForCreation(method, path)) return queued(method, path, body, was);
  }
  // Changes that come from the queue carry the time they were made; with it
  // the server knows whether they arrived late. And their id as an
  // Idempotency-Key: if the answer is lost and the change goes again, the
  // server answers what it did the first time instead of doing it twice.
  let route = path;
  // A task created here is named here, and keeps that name in the queue.
  if (createsTask(method, path) && !body?.client_ref) {
    body = { ...(body || {}), client_ref: crypto.randomUUID() };
  }
  // An order made offline names the tasks made offline by their provisional ids: the real ones
  // of those that went up since (the server skips an id it doesn't know).
  if (isTaskOrder(method, path) && Array.isArray(body?.ids)) {
    body = { ...body, ids: body.ids.map((id) => (Number(id) < 0 ? createdId(id) ?? id : id)) };
  }
  let payloadBody = body;
  if (clientTs != null) {
    if (method === 'DELETE') route += `${path.includes('?') ? '&' : '?'}client_ts=${clientTs}`;
    else payloadBody = { ...(body || {}), client_ts: clientTs };
  }

  const wait = patience(method, path, key != null);
  if (method !== 'GET') changedAt = Date.now();
  try {
    // The app's path at its base: the same on its own, under the module's path in a host.
    // What goes to the queue keeps the app's path, wherever the app is when it goes up.
    return await net.request(method, route, payloadBody, {
      key,
      patience: wait.ms,
      signal: wait.signal,
      // No network, an answer that took too long or came cut half way: all the same.
      onNoSignal: () => {
        wait.done();
        signalLost();
        // A change made now goes to the queue. One sent from the queue says so, and the queue stops
        // and waits: queued again, it went round and round while there was no signal.
        if (!fromQueue && isTaskChange(method, path)) return queued(method, path, body, was);
        throw new NoConnectionError();
      },
    });
  } catch (err) {
    throw asTasks(err);
  } finally {
    wait.done();
  }
}

/**
 * Uploads a file to a task: its bytes as the body, not JSON. Never queued: a
 * photo kept on the phone for later is megabytes beside the few bytes of a
 * tick, and the queue exists to save the shopping changes. Without signal
 * this fails, and says so plainly; so it does for a task made offline that
 * hasn't gone up yet (the photo stays where it was picked from).
 */
export async function uploadFile(taskId, blob, name) {
  const path = realPath(`/api/tasks/${taskId}/files?name=${encodeURIComponent(name)}`);
  if (PROVISIONAL.test(path)) {
    const err = new ApiError(0, 'not_up_yet');
    err.message = t('offline.photoNotUpYet');
    throw err;
  }
  try {
    return await kit.upload(path, blob, {
      onAnswer: (res, { path }) => { syncClock(res.headers.get('date')); unauthorized(res, path); },
    });
  } catch (err) {
    throw asTasks(err);
  }
}

/** When this tab last changed something on the server (main.js refreshFor: its own notices). */
let changedAt = 0;
/** Whether this tab changed something on the server in the last `ms`. */
export const changedHereWithin = (ms) => Date.now() - changedAt < ms;

/** Direct send, without the queue: the resending uses it so as not to queue itself (`fromQueue`, even when it goes fresh). */
export const sendQueued = (method, path, body, ts, key) => request(method, path, body, { clientTs: ts ?? null, key: key ?? null, fromQueue: true });

export const api = {
  get: (path) => request('GET', path),
  // `key`: an Idempotency-Key, so a creation sent again after a lost answer is made once (a dialog's, one per opening).
  post: (path, body = {}, { key = null } = {}) => request('POST', path, body, { key }),
  // `was`: how it was before the change, for the offline queue (see enqueue in offline.js).
  patch: (path, body = {}, { was = null } = {}) => request('PATCH', path, body, { was }),
  del: (path) => request('DELETE', path),
};

/* --------------------------- domain shortcuts ---------------------------- */

// Signing in, two steps, the account's data, MCP tokens, the push devices and the people of an install
// are the kit's screens, which make their own requests (suite/settings.js, signin.js, admin): only
// what Tasks itself asks for is here.
export const API = {
  authConfig: () => api.get('/api/auth/config'),
  /** The apps this install can bring lists from (server/import-page.js). */
  importSources: () => api.get('/api/import/sources'),
  bootstrap: () => api.get('/api/bootstrap'),
  /** The sidebar's counters alone (server/api.js /api/counts): { lists: [{ id, pending_count, total_count }], smart_counts }. */
  counts: () => api.get('/api/counts'),
  me: () => api.get('/api/me'),
  updateMe: (patch) => api.patch('/api/me', patch),
  subscribePush: (data) => api.post('/api/push/subscribe', data),
  unsubscribePush: (endpoint) => api.del(`/api/push/subscribe?endpoint=${encodeURIComponent(endpoint)}`),
  setListNotifications: (listId, enabled) =>
    api.post(`/api/lists/${listId}/notifications`, { enabled }),

  createGroup: (data, options) => api.post('/api/groups', data, options),
  updateGroup: (id, data) => api.patch(`/api/groups/${id}`, data),
  deleteGroup: (id, force) => api.del(`/api/groups/${id}${force ? '?force=true' : ''}`),
  restoreGroup: (id) => api.post(`/api/groups/${id}/restore`),
  purgeGroup: (id) => api.del(`/api/trash/groups/${id}`),

  reorderGroups: (ids) => api.post('/api/groups/reorder', { ids }),
  reorderLists: (ids) => api.post('/api/lists/reorder', { ids }),

  createList: (data, options) => api.post('/api/lists', data, options),
  updateList: (id, data) => api.patch(`/api/lists/${id}`, data),
  deleteList: (id) => api.del(`/api/lists/${id}`),
  restoreList: (id) => api.post(`/api/lists/${id}/restore`),
  purgeList: (id) => api.del(`/api/trash/lists/${id}`),
  shareList: (id, data) => api.post(`/api/lists/${id}/share`, data),
  unshareList: (id, userId) => api.del(`/api/lists/${id}/share/${userId}`),
  acceptShare: (id, groupId = null) =>
    api.post(`/api/lists/${id}/accept`, groupId ? { group_id: groupId } : {}),
  // Its public page (server/public-page.js) → { url, since, embed }: read as it is (url null when
  // off), turned on, turned off.
  readPublic: (id) => api.get(`/api/lists/${id}/public`),
  publishList: (id) => api.post(`/api/lists/${id}/public`, {}),
  unpublishList: (id) => api.del(`/api/lists/${id}/public`),

  // `doneDays`: of the completed ones, only those of the last that many days (the device's copy, the
  // list on screen). `doneTotal`: answered { tasks, done_total }, with how many completed it has in all.
  listTasks: (id, includeDone = true, { doneDays = null, doneTotal = false } = {}) =>
    api.get(`/api/lists/${id}/tasks?include_done=${includeDone}${doneDays ? `&done_days=${doneDays}` : ''}${
      doneTotal ? '&done_total=true' : ''}`),
  createTask: (listId, data) => api.post(`/api/lists/${listId}/tasks`, data),
  updateTask: (id, data, options) => api.patch(`/api/tasks/${id}`, data, options),
  /** One day of a repeating task's series: { day, scope: 'this'|'following', action: 'change'|'skip'|'stop', changes }. */
  repeatDay: (id, body) => api.post(`/api/tasks/${id}/repeat-day`, body),
  deleteTask: (id) => api.del(`/api/tasks/${id}`),
  reorderTasks: (listId, ids) => api.post(`/api/lists/${listId}/tasks/reorder`, { ids }),

  // The upload is not here: it has its own function because it does not send JSON.
  deleteFile: (fileId) => api.del(`/api/files/${fileId}`),
  restoreFile: (fileId) => api.post(`/api/files/${fileId}/restore`),
  purgeFile: (fileId) => api.del(`/api/trash/files/${fileId}`),
  listFileCount: (listId) => api.get(`/api/lists/${listId}/files/count`),
  /** Where an attachment is fetched from, at the app's base. With `download`, the browser saves it. */
  fileUrl: (fileId, { download = false } = {}) => at(`/api/files/${fileId}${download ? '?download=1' : ''}`),

  addSubtask: (taskId, title) => api.post(`/api/tasks/${taskId}/subtasks`, { title }),
  updateSubtask: (id, data, options) => api.patch(`/api/subtasks/${id}`, data, options),
  deleteSubtask: (id) => api.del(`/api/subtasks/${id}`),

  itemCategories: (listId) => api.get(`/api/lists/${listId}/item-categories`),
  createItemCategory: (listId, data) => api.post(`/api/lists/${listId}/item-categories`, data),
  updateItemCategory: (id, data) => api.patch(`/api/item-categories/${id}`, data),
  deleteItemCategory: (id) => api.del(`/api/item-categories/${id}`),
  reorderItemCategories: (listId, ids) => api.post(`/api/lists/${listId}/item-categories/reorder`, { ids }),
  // `names`: only those (the ones the new-list dialog kept); without it, all of them.
  copyItemCategories: (listId, fromListId, names = null) =>
    api.post(`/api/lists/${listId}/item-categories/copy`, { from_list_id: fromListId, ...(names ? { names } : {}) }),
  // A template's categories into a list that exists: `{ template }` or `{ template_id }`, and
  // `categories`, the names kept of them ("supermarket" only in a list without categories).
  applyCategoryTemplate: (listId, which) => api.post(`/api/lists/${listId}/item-categories`, which),

  categoryTemplates: () => api.get('/api/category-templates'),
  saveCategoryTemplate: (data, options) => api.post('/api/category-templates', data, options),
  updateCategoryTemplate: (id, data) => api.patch(`/api/category-templates/${id}`, data),
  deleteCategoryTemplate: (id) => api.del(`/api/category-templates/${id}`),

  suggestions: (listId, q = '', limit = 8) =>
    api.get(`/api/lists/${listId}/suggestions?q=${encodeURIComponent(q)}&limit=${limit}`),
  forgetSuggestion: (listId, title) =>
    api.del(`/api/lists/${listId}/suggestions?title=${encodeURIComponent(title)}`),
  trash: () => api.get('/api/trash'),
  restoreTask: (id) => api.post(`/api/tasks/${id}/restore`, {}),
  /** A deletion of the task made without a signal and not sent yet, taken back: → true when it was waiting. */
  unqueueDelete: (id) => dropDeletion(realPath(`/api/tasks/${id}`)),
  purgeTask: (id) => api.del(`/api/trash/${id}`),
  emptyTrash: () => api.del('/api/trash'),

  important: () => api.get('/api/important'),
  myDay: () => api.get('/api/my-day'),
  tomorrow: () => api.get('/api/tomorrow'),
  agenda: (days = 7) => api.get(`/api/agenda?days=${days}`),
  search: (q) => api.get(`/api/search?q=${encodeURIComponent(q)}`),
};
