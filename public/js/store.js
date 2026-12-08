/** Application state and actions over the API. */
import { API, sendQueued, uploadFile } from './api.js';
import {
  NoConnectionError, saveCache, readCache, resendQueue, pendingCount,
  readMirror, saveFreshLists, pendingChanges, heldTasks, upsertMirrorTask, removeMirrorTask,
  isOffline, onSignal, queueOwner, rememberUser, createdId, onTaskCreated, withCounts, COPY_DONE_DAYS,
} from './offline.js';
import { toast, undoToast, today, addDays, suggestedColor, formatDue } from './util.js';
import { uploadLimit } from '../suite/images.js';
import { t } from '../suite/i18n.js';
import { frame } from './frame.js';
import { moving, confirmGive, tellNotYours } from '../suite/ownership.js';

export const state = {
  user: null,
  groups: [],         // sidebar groups (Home, Work…)
  lists: [],          // the person's own
  shared: [],         // shared with me and already accepted
  pending: [],        // invitations not yet answered
  users: [],
  // 'open' when `users` is the whole household, picked by username; else they are one's own people.
  directory: null,
  push: { enabled: false },
  notifications: {},                     // list_id → notifications turned on
  view: { type: 'smart', key: 'today' },  // {type:'list', id} | {type:'smart', key} | {type:'search', q}
  tasks: [],
  // Of the list open, the completed ones its read left out (older than RECENT_DONE_DAYS): counted in
  // «Completed (N)», brought by «Show more» (views.js). 0 in any other view.
  olderDone: 0,
  detailTaskId: null,
  loading: false,
  ready: false,
  // Without a network: what is shown is the last saved copy, not what is there now.
  offline: false,
  /**
   * Product category pinned for whatever is added next, per list.
   *
   * It lives in memory and is lost on reload, on purpose: it is a convenience
   * for a batch —pin "Bakery" and add four things in a row—, not a setting.
   * Saving it would make everything land in Bakery three weeks from now and
   * nobody would remember why.
   */
  pinnedCategory: {},
};

/** Pins (or releases, with null) the category that what you add will be born with. */
export function pinCategory(listId, categoryId) {
  if (categoryId == null) delete state.pinnedCategory[listId];
  else state.pinnedCategory[listId] = categoryId;
  notify('main');
}

/** The pinned category of a list, if it still exists in it. */
export function pinnedCategoryOf(listId) {
  const chosen = state.pinnedCategory[listId];
  // One made on the spot and not yet on the server can't be pinned: a
  // task is born pointing at a category the server already has.
  if (chosen == null || chosen < 0) return null;
  // If the category was deleted while pinned, it lets go by itself: otherwise
  // the server would reject every task with "that category is not in this list".
  const list = listById(listId);
  if (!list?.item_categories?.some((c) => c.id === chosen)) {
    delete state.pinnedCategory[listId];
    return null;
  }
  return chosen;
}

const subscribers = new Set();
export const subscribe = (fn) => { subscribers.add(fn); return () => subscribers.delete(fn); };
export function notify(...regions) {
  const dirty = new Set(regions.length ? regions : ['sidebar', 'main', 'detail']);
  subscribers.forEach((fn) => fn(dirty));
}

/* -------------------------------- getters -------------------------------- */

export const allLists = () => [...state.lists, ...state.shared];
export const listById = (id) => allLists().find((l) => l.id === Number(id)) || null;
export const currentList = () => (state.view.type === 'list' ? listById(state.view.id) : null);
/**
 * A task on screen by its id, or by the provisional one it had when it was made offline: a field of
 * its detail drawn before it went up still says that one when it is left.
 */
export const taskById = (id) => {
  const asked = Number(id);
  const real = asked < 0 ? createdId(asked) : null;
  return state.tasks.find((task) => task.id === asked || (real != null && task.id === real)) || null;
};
export const detailTask = () => (state.detailTaskId ? taskById(state.detailTaskId) : null);

/** Whether two ids are the same task: equal, or the provisional one it was made with offline and its real one. */
export const sameTask = (a, b) => Number(a) === Number(b)
  || (Number(a) < 0 && createdId(a) === Number(b)) || (Number(b) < 0 && createdId(b) === Number(a));

/**
 * Whose it is (the server's ownership.js decides; these only say it before asking):
 * a list is its owner's, and so is all in it. Whoever edits it deletes only the
 * tasks they made, and the files they uploaded. The delete buttons are there for
 * everyone who edits it; pressed by someone who may not, they say whom to ask
 * (`tellWhose`), as the server would (as in Projects).
 */
export const ownsList = (listId) => listById(listId)?.permission === 'owner';
export const mayDeleteTask = (task) => Boolean(task) && (ownsList(task.list_id)
  || (task.created_by != null && task.created_by === state.user?.id));
export const mayRemoveFile = (task, file) => ownsList(task?.list_id) || (file?.user_id != null && file.user_id === state.user?.id);
/** «This isn't yours: ask Ana to remove it or delete it», Ana being the list's owner. */
export function tellWhose(listId) {
  const owner = listById(listId)?.owner;
  tellNotYours(owner?.display_name || owner?.username || '');
}

/** Effective settings of the current view (the smart views show everything). */
export function viewSettings() {
  const list = currentList();
  if (list) return list.settings;
  return {
    show_due_dates: true, show_notes: true, show_subtasks: true, show_priority: true,
    completed_position: 'bottom', default_sort: 'manual',
  };
}

/**
 * Pulls the quantity out of what is typed when adding: "3 aubergines",
 * "200g ham" or "ham 200 g" → {title, quantity, unit}.
 * It only applies if the list uses quantities and the unit is one of its own.
 * When no unit is typed the list's first one is taken, which is the default the
 * settings screen promises and what the server fills in too; a list without any
 * unit gets the quantity alone (no unit is ever invented: its name would be a
 * word of one language).
 * Between the amount and the thing a linking word is allowed ("1,5 kg de
 * patatas", "2 kg of potatoes", "1 l d'eau").
 */
export function parseQuantity(text, settings) {
  const raw = String(text || '').trim();
  if (!settings?.show_quantities) return { title: raw };
  const units = settings.units || [];
  // With no units the group is empty: it matches nothing and captures ''.
  const unitGroup = units.length
    ? `(${units.map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})?`
    : '()';

  const matchUnit = (value) => units.find((u) => u.toLowerCase() === String(value || '').toLowerCase());
  const num = (value) => Number(String(value).replace(',', '.'));
  const result = (title, quantity, typedUnit) => {
    const unit = matchUnit(typedUnit) || units[0];
    return unit ? { title, quantity, unit } : { title, quantity };
  };

  // "3 aubergines" · "200g ham" · "1,5 kg de patatas"
  const leading = raw.match(new RegExp(`^(\\d+(?:[.,]\\d+)?)\\s*${unitGroup}\\s+(?:(?:de|of)\\s+|d['’])?(.+)$`, 'i'));
  if (leading && leading[3].trim()) return result(leading[3].trim(), num(leading[1]), leading[2]);

  // "ham 200 g" · "aubergines 3"
  const trailing = raw.match(new RegExp(`^(.+?)\\s+(\\d+(?:[.,]\\d+)?)\\s*${unitGroup}$`, 'i'));
  if (trailing && trailing[1].trim()) return result(trailing[1].trim(), num(trailing[2]), trailing[3]);

  return { title: raw };
}

/** The list where tasks created from a dynamic view land. */
export function defaultList() {
  const chosen = state.user?.prefs?.default_list_id;
  return (chosen && state.lists.find((l) => l.id === chosen && l.can_edit))
    || state.lists.find((l) => l.can_edit)
    || null;
}

/**
 * Where and how a task is added from the current view.
 * In "My Day", "Tomorrow" and "Important" it goes to the default list, already
 * marked; in the agenda and in search it makes no sense, so it is not offered.
 */
export function addTarget() {
  const list = currentList();
  if (list) return list.can_edit ? { list, extra: {} } : null;
  if (state.view.type !== 'smart') return null;
  const fallback = defaultList();
  if (!fallback) return null;
  if (state.view.key === 'today') return { list: fallback, extra: { my_day: true } };
  if (state.view.key === 'tomorrow') return { list: fallback, extra: { my_day: 'tomorrow' } };
  if (state.view.key === 'important') return { list: fallback, extra: { important: true } };
  return null;
}

/**
 * The smart views of the sidebar. The label is read when it is drawn (a getter),
 * so it is always in the interface language, even after it changes.
 */
/**
 * The views that gather tasks from every list. `iconName` is the suite's icon
 * (web kit, icons.js) the sidebar and the header draw; "My Day" is Tasks' "now",
 * so it is yolk there.
 */
export const SMART_VIEWS = {
  today: { get label() { return t('views.smart.today'); }, iconName: 'sun', days: 0 },
  tomorrow: { get label() { return t('views.smart.tomorrow'); }, iconName: 'clock' },
  important: { get label() { return t('views.smart.important'); }, iconName: 'star' },
  agenda: { get label() { return t('views.smart.agenda'); }, iconName: 'calendar', days: 7 },
};

/* -------------------------------- loading -------------------------------- */

let workspaceSignature = '';
let countsSignature = '';

/**
 * How long a screen waits for the server before it shows the copy this device
 * has. With a weak signal every list opened waited the request's whole
 * patience; now the copy is drawn after this, and the server's answer over it
 * when it comes.
 */
export const PROMPT_MS = 700;

const settle = (promise) => promise.then((data) => ({ data }), (error) => ({ error }));
const pause = (ms) => new Promise((resolve) => { setTimeout(() => resolve(null), ms); });

/*
 * One read of the workspace at a time: asked for again while one is on its way (a tick, its
 * notice, a dozen ticks in a row), it is read once more when that one ends, and everyone who
 * asked waits for that one. Each asked for its own bootstrap, whole.
 */
let workspaceRead = null;

/**
 * The workspace asked for now, to be drawn later (`loadWorkspace(early)`): the start asks it beside
 * who is signed in, instead of after them (main.js startFromCopy).
 */
export const askWorkspace = () => settle(API.bootstrap());

/**
 * What this installation is (/api/auth/config: the shortest password, two steps, the uploads'
 * limit, whether it is Cronum Work), asked when something first needs it —Settings, a photo
 * uploaded— and not on every start. Not answered, null, and asked
 * again next time.
 */
let configRead = null;
export function loadAuthConfig() {
  if (state.authConfig) return Promise.resolve(state.authConfig);
  configRead ??= API.authConfig().then((config) => {
    state.authConfig = config;
    return config;
  }, () => null).finally(() => { configRead = null; });
  return configRead;
}
let readAgain = false;

export function loadWorkspace(early = null) {
  if (workspaceRead) {
    readAgain = true;
    return workspaceRead;
  }
  workspaceRead = (async () => {
    try {
      do {
        readAgain = false;
        await readWorkspace(early);
        early = null;
      } while (readAgain);
    } finally {
      workspaceRead = null;
    }
  })();
  return workspaceRead;
}

/** `early`: the server's answer already asked for (askWorkspace), instead of asking again. */
async function readWorkspace(early = null) {
  const copy = readCache('workspace');
  const network = early ?? settle(API.bootstrap());
  // Without a copy (the first time on this device) the server is waited for.
  const first = copy ? await Promise.race([network, pause(PROMPT_MS)]) : await network;
  if (!first) {
    // The server is slow: the copy now, its answer when it comes.
    putWorkspace(copy.value);
    network.then(({ data, error }) => {
      if (data) {
        saveCache('workspace', data);
        markOffline(false);
        putWorkspace(data);
      } else if (error instanceof NoConnectionError) markOffline(true);
    });
    return;
  }
  if (first.error) {
    // Without a network the copy is used. If there is none either, nothing
    // can be done: it is the first time the app is opened on this device.
    if (!(first.error instanceof NoConnectionError)) throw first.error;
    markOffline(true);
    if (!copy) throw first.error;
    putWorkspace(copy.value);
    return;
  }
  saveCache('workspace', first.data);
  markOffline(false);
  putWorkspace(first.data);
}

/**
 * After a notice of tasks only the sidebar's counters change in the workspace: they alone are
 * asked (GET /api/counts, a few statements) and put into the workspace this device keeps, which is
 * the last one drawn, instead of the whole bootstrap. Anything else —no copy yet, a list that
 * came or went since— asks for the whole workspace, as before.
 */
export async function loadCounts() {
  const copy = readCache('workspace')?.value;
  if (!copy || !state.ready) return loadWorkspace();
  let data;
  try {
    data = await API.counts();
  } catch (err) {
    if (err instanceof NoConnectionError) markOffline(true);
    throw err;
  }
  const fresh = withCounts(copy, data);
  if (!fresh) return loadWorkspace();
  saveCache('workspace', fresh);
  markOffline(false);
  putWorkspace(fresh);
  return undefined;
}

/**
 * The workspace this device keeps, drawn at once: the start, before the server
 * has answered (main.js). `loadWorkspace` brings the server's over it after.
 */
export const showKeptWorkspace = (copy) => putWorkspace(copy);

/** The workspace (the server's or the copy's) into the state, redrawn only if it changed. */
function putWorkspace(data) {
  state.user = data.user;
  state.groups = data.groups || [];
  state.lists = data.lists;
  state.shared = data.shared_lists;
  state.pending = data.pending_shares || [];
  state.users = data.users;
  state.directory = data.directory || null;
  state.push = data.push || { enabled: false };
  state.notifications = data.notifications || {};
  // How many tasks each smart view has, for the sidebar to leave out the empty ones (a copy from before 1.86.0 has none).
  state.smartCounts = data.smart_counts || null;
  state.ready = true;
  // If the open list no longer exists, back to "My Day".
  if (state.view.type === 'list' && !listById(state.view.id)) {
    state.view = { type: 'smart', key: 'today' };
  }
  // Only redraw if something has really changed: rebuilding the sidebar in the
  // middle of a tap makes the browser lose that click.
  //
  // And the task area is redrawn too, not just the sidebar: a list's name,
  // colours and settings come from the list, and the settings decide the
  // sections and their order. Without this, changing any setting left the open
  // view showing the old thing until one switched lists.
  const signature = JSON.stringify([data.user.prefs, state.groups, data.lists, data.shared_lists,
    data.pending_shares, data.users]);
  // The smart views' counts only change the sidebar, and only if it hides the empty ones.
  const counts = data.user.prefs?.hide_empty_views
    ? JSON.stringify(Object.keys(SMART_VIEWS).map((key) => data.smart_counts?.[key] === 0))
    : '';
  if (signature !== workspaceSignature) {
    workspaceSignature = signature;
    countsSignature = counts;
    notify('sidebar', 'main');
  } else if (counts !== countsSignature) {
    countsSignature = counts;
    notify('sidebar');
  }
}

/** Switches the "offline" mode and redraws only if it really changed. */
function markOffline(value) {
  if (state.offline === value) return;
  state.offline = value;
  notify('main', 'sidebar');
}

// Any request finding the signal gone, or the question to the server finding it back.
onSignal((online) => markOffline(!online));

/** Without signal, known or as the browser says: an invitation is answered only with the server (views.js). */
export const offlineNow = () => state.offline || isOffline();

/**
 * An invitation gone meanwhile (taken back, or its list to the trash: the server answered 404): off
 * the sidebar at once, and off the copy the next start draws first, instead of staying there to be
 * pressed again.
 */
export function dropInvitation(listId) {
  state.pending = (state.pending || []).filter((i) => i.id !== listId);
  const copy = readCache('workspace');
  if (copy?.value?.pending_shares?.some((i) => i.id === listId)) {
    copy.value.pending_shares = copy.value.pending_shares.filter((i) => i.id !== listId);
    saveCache('workspace', copy.value);
  }
  notify('sidebar');
}

/**
 * Forces the sidebar to be redrawn on the next `loadWorkspace`, even if the
 * workspace comes back the same: a list dragged has already moved its row in
 * the page, and if the server said no, only drawing it again puts it back. The
 * sidebar is otherwise left alone when nothing it shows changed (views.js),
 * so the epoch it reads counts the times it was asked for.
 */
let epoch = 0;
export const sidebarEpoch = () => epoch;
export const invalidateWorkspace = () => { workspaceSignature = ''; epoch += 1; };

/**
 * A list on screen brings its pending tasks and the completed ones of these last days, not years of
 * them: a shopping list used daily were 1.9 MB and ~80 ms per read, read again on every notice of it.
 * «Completed (N)» still counts them all (the server says how many),
 * and «Show more» brings the rest (showAllDone).
 */
export const RECENT_DONE_DAYS = 30;

/** The list whose completed ones were all asked for («Show more»): all of them, while it stays open. */
let allDoneOf = null;

/** «Show more»: every completed task of the list open, now and on every read until another view opens. */
export function showAllDone() {
  if (state.view.type !== 'list') return Promise.resolve();
  allDoneOf = state.view.id;
  return loadTasks({ silent: true });
}

/** Reloads the tasks of the current view. `silent` avoids the flicker of polling. */
export async function loadTasks({ silent = false } = {}) {
  const view = state.view;
  if (!silent) {
    state.loading = true;
    notify('main');
  }
  const since = changeCount;
  // The server slow to answer: the copy this device has, and its answer over it when it comes.
  const early = silent ? null : setTimeout(() => {
    if (!state.loading || !sameView(view) || !hasLocalCopy(view)) return;
    state.tasks = fromLocalCopy(view);
    state.loading = false;
    notify('main', 'detail');
  }, PROMPT_MS);
  // A list brings its pending and its recent completed ones, unless «Show more» was pressed for it.
  const whole = view.type === 'list' && allDoneOf === view.id;
  try {
    let tasks = [];
    let olderDone = 0;
    if (view.type === 'list') {
      const read = await API.listTasks(view.id, true, whole ? {} : { doneDays: RECENT_DONE_DAYS, doneTotal: true });
      // An answer of the tasks alone (a server from before, a test's fake): all of them, as before.
      tasks = Array.isArray(read) ? read : read.tasks;
      if (!Array.isArray(read)) olderDone = Math.max(0, Number(read.done_total || 0) - tasks.filter((task) => task.done).length);
    } else if (view.type === 'smart' && view.key === 'important') {
      tasks = await API.important();
    } else if (view.type === 'smart' && view.key === 'today') {
      const day = await API.myDay();
      tasks = [...day.my_day, ...day.overdue, ...day.today];
    } else if (view.type === 'smart' && view.key === 'tomorrow') {
      const day = await API.tomorrow();
      tasks = [...day.planned, ...day.due];
    } else if (view.type === 'smart') {
      const days = SMART_VIEWS[view.key]?.days ?? 7;
      const agenda = await API.agenda(days);
      tasks = [...agenda.overdue, ...agenda.today, ...agenda.upcoming];
    } else if (view.type === 'search') {
      tasks = view.q?.trim() ? await API.search(view.q.trim()) : [];
    }
    tasks = keepLocalChanges(await withQueued(tasks, view), state.tasks, since);
    // When a list is opened it is saved whole; that way the mirror fills itself
    // with what is really used, besides the preload at start-up.
    if (view.type === 'list') await saveFreshLists({ [view.id]: tasks });
    markOffline(false);
    // Ignores answers for a view that is no longer the current one, and the recent ones' answer
    // arriving after «Show more» was pressed (that one's own comes too).
    if (!sameView(view) || whole !== (view.type === 'list' && allDoneOf === view.id)) return;
    const changed = JSON.stringify(tasks) !== JSON.stringify(state.tasks) || olderDone !== state.olderDone;
    state.tasks = tasks;
    state.olderDone = olderDone;
    const wasLoading = state.loading;
    state.loading = false;
    if (changed || wasLoading || !silent) notify('main', 'detail');
  } catch (err) {
    if (err instanceof NoConnectionError) {
      markOffline(true);
      // Nor the copy of a view that is no longer the current one.
      if (!sameView(view)) return;
      const tasks = fromLocalCopy(view);
      const changed = JSON.stringify(tasks) !== JSON.stringify(state.tasks);
      state.tasks = tasks;
      const wasLoading = state.loading;
      state.loading = false;
      // Offline, the polling draws the same copy every time: only what changed.
      if (changed || wasLoading) notify('main', 'detail');
      return;
    }
    if (!sameView(view)) return;
    state.loading = false;
    if (!silent) {
      toast(err.message, { error: true });
      notify('main');
    }
  } finally {
    clearTimeout(early);
  }
}

const sameView = (view) => JSON.stringify(view) === JSON.stringify(state.view);

/**
 * What the server answered for a view, with what waits in the queue as the person left it: a task
 * with a change waiting is drawn as the copy has it (and not at all if it was deleted or moved away
 * here), and one made here that hasn't gone up stays. With the queue unable to go up (a 5xx, another
 * tab sending it), the read undid on screen what was done without signal. With
 * nothing waiting, the answer as it came.
 */
async function withQueued(tasks, view) {
  const pending = await pendingChanges();
  if (!pending.length) return tasks;
  const held = heldTasks(pending, readMirror());
  if (!held.size) return tasks;
  const mine = new Map(fromLocalCopy(view).filter((task) => held.has(task.id))
    .map((task) => [task.id, view.type === 'list' ? withoutList(task) : task]));
  const kept = [];
  for (const task of tasks) {
    if (!held.has(task.id)) kept.push(task);
    else if (mine.has(task.id)) {
      kept.push(mine.get(task.id));
      mine.delete(task.id);
    }
  }
  return [...kept, ...mine.values()];
}
/** A task as a list's own read has it, without the list a view's carries. */
const withoutList = ({ list: _list, ...task }) => task;

/** Whether the copy has something for this view: a list never opened nor fetched has nothing yet. */
function hasLocalCopy(view) {
  const copy = readMirror();
  return view.type === 'list' ? Array.isArray(copy[view.id]) : Object.keys(copy).length > 0;
}

/* ------------------------------ offline views ----------------------------- */

/** How the server ranks a priority (store.js PRIORITY_RANK): by name, «low» came before «medium». */
const PRIORITY_RANK = { high: 0, medium: 1, low: 2, none: 3 };

/**
 * Builds a view from the local mirror.
 *
 * It repeats what the server does, and that has a cost: two places that can
 * drift apart over time. It is accepted knowingly, because the alternative
 * —showing empty until the signal is back— is exactly the problem this comes
 * to solve. With a network it is never used: the server's answer always wins.
 */
function fromLocalCopy(view) {
  const copy = readMirror();
  const lists = new Map(allLists().map((l) => [l.id, l]));
  const withList = (task) => {
    const list = lists.get(Number(task.list_id));
    return list
      ? { ...task, list: { id: list.id, name: list.name, color: list.color, icon: list.icon,
        is_shared_with_me: list.owner_id !== state.user?.id } }
      : task;
  };
  const all = Object.entries(copy)
    .filter(([listId]) => lists.has(Number(listId)))     // lists that are no longer visible
    .flatMap(([listId, tasks]) => tasks.map((task) => withList({ ...task, list_id: Number(listId) })));

  const setting = (task, key) => lists.get(Number(task.list_id))?.settings?.[key] !== false;
  const todayIso = today();

  if (view.type === 'list') {
    return (copy[view.id] || []).map((task) => withList({ ...task, list_id: Number(view.id) }));
  }
  if (view.type === 'search') {
    const q = view.q?.trim().toLowerCase();
    if (!q || q.length < 2) return [];
    return all.filter((task) => `${task.title} ${task.notes || ''}`.toLowerCase().includes(q));
  }
  if (view.key === 'important') {
    return all.filter((task) => task.important && !task.done && setting(task, 'in_important'));
  }
  // The marks are recalculated from the date: the copy may be from yesterday,
  // and what was then planned for tomorrow is today's My Day.
  // And a mark of an earlier day is today's where the list carries My Day over (the default since
  // 1.133.0): the server moves it only when My Day is opened with a signal, so the copy still has
  // yesterday's date. Whether the owner carries over is known of one's own lists only.
  if (view.key === 'today') {
    const carries = (task) => {
      const list = lists.get(Number(task.list_id));
      return list?.settings?.carry_over !== false
        && (list?.owner_id !== state.user?.id || state.user?.prefs?.carry_over_my_day !== false);
    };
    const marked = (task) => task.my_day_date === todayIso
      || Boolean(task.my_day_date && task.my_day_date < todayIso && carries(task));
    return all.filter((task) => !task.done && setting(task, 'in_my_day')
      && (marked(task) || (task.due_date && task.due_date <= todayIso)))
      .map((task) => ({ ...task, my_day: marked(task) }));
  }
  if (view.key === 'tomorrow') {
    const tomorrow = addDays(1);
    return all.filter((task) => !task.done && setting(task, 'in_my_day')
      && (task.my_day_date === tomorrow || task.due_date === tomorrow))
      .map((task) => ({ ...task, my_day_tomorrow: task.my_day_date === tomorrow }));
  }
  // Agenda: what is due from now until a few days ahead.
  const limit = addDays(SMART_VIEWS[view.key]?.days ?? 7);
  // By date and then by priority, as the server's (store.js getAgenda: high before medium, then low).
  return all.filter((task) => !task.done && task.due_date && task.due_date <= limit)
    .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date))
      || (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3) || a.id - b.id);
}

/** The most lists one prefetch asks for (as fresh.js FRESH_LISTS), and how many at a time. */
export const PREFETCH_LISTS = 25;
const PREFETCH_AT_ONCE = 2;

/** Where the next prefetch goes on among the lists the copy already keeps, when there are more than it asks for. */
let prefetchTurn = 0;

/**
 * The lists a prefetch asks for, of `ids` (every list the person sees): first those the copy
 * doesn't keep yet (without signal they would show empty), then the ones it keeps, from where the
 * last prefetch stopped. Never more than PREFETCH_LISTS.
 */
export function prefetchOrder(ids, kept) {
  const missing = ids.filter((id) => !Object.hasOwn(kept, String(id)));
  const keeps = ids.filter((id) => Object.hasOwn(kept, String(id)));
  const room = Math.max(0, PREFETCH_LISTS - missing.length);
  if (keeps.length <= room) return [...missing, ...keeps].slice(0, PREFETCH_LISTS);
  const from = prefetchTurn % keeps.length;
  prefetchTurn = from + room;
  return [...missing, ...[...keeps, ...keeps].slice(from, from + room)].slice(0, PREFETCH_LISTS);
}

/**
 * Fetches the tasks of the lists to have them available without signal. Without
 * hurry: it is background work, it cannot compete with what the person is
 * looking at, so two at a time and at most PREFETCH_LISTS (prefetchOrder); and of
 * the completed ones only what the copy keeps (offline.js COPY_DONE_DAYS), not a
 * shopping list's whole history only to drop it there.
 */
export async function prefetchAll() {
  if (isOffline()) return;
  const queue = prefetchOrder(allLists().map((list) => list.id), readMirror());
  // Written once at the end, keeping what waits in the queue (saveFreshLists): once per list wrote
  // the whole copy as many times.
  const fresh = {};
  let stopped = false;
  const worker = async () => {
    while (!stopped && queue.length) {
      const id = queue.shift();
      try {
        fresh[id] = await API.listTasks(id, true, { doneDays: COPY_DONE_DAYS });
      } catch (err) {
        // Gone since the workspace was read: the others still count. Anything
        // else is the network gone: what came is kept, and what was there already counts.
        if (err?.status !== 404) stopped = true;
      }
    }
  };
  await Promise.all(Array.from({ length: PREFETCH_AT_ONCE }, worker));
  if (Object.keys(fresh).length) await saveFreshLists(fresh);
}

export async function refreshAll({ silent = true } = {}) {
  await loadWorkspace();
  await loadTasks({ silent });
}

/**
 * Uploads what was left pending without signal and reports how it went.
 *
 * What is discarded is said out loud. A change that vanishes without a word
 * leaves whoever made it believing they ticked something that is still there,
 * and on a shopping list that means going back for the bread.
 *
 * It looks at the queue on the device even when this tab counts none: another
 * tab, closed before its signal came back, may have left changes there.
 */
export async function uploadPending() {
  // Known to be without signal: nothing would go (the question to the server
  // finds out when it is back, and then this runs).
  if (isOffline()) return null;
  // Started without a signal, from the copy of whoever was here last: the queue goes with the
  // session only once the server has said whose it is. Someone else's: main.js starts again for them.
  if (queueOwner() == null) {
    let user;
    try { ({ user } = await API.me()); } catch { return null; }
    if (state.user && user?.id !== state.user.id) {
      window.dispatchEvent(new CustomEvent('tasks:someone-else', { detail: { user } }));
      return null;
    }
    rememberUser(user);
  }
  const result = await resendQueue(sendQueued);
  if (!result) return null;

  if (result.uploaded) {
    await refreshAll({ silent: true }).catch(() => {});
    toast(t('kit.offline.sent', { n: result.uploaded }));
  }
  for (const { reason } of result.discarded.slice(0, 3)) {
    toast(reason, { error: true, duration: 7000 });
  }
  if (result.discarded.length > 3) {
    toast(t('offline.discardedMore', { n: result.discarded.length - 3 }), { error: true });
  }
  return result;
}

export const unsyncedChanges = () => pendingCount();

/* ------------------------------- navigation ------------------------------- */

/**
 * It remembers where you were so as to go back there on opening.
 *
 * Searches are not saved: a search is something you do, not a place where you
 * are, and getting it back the next day would be disconcerting.
 */
const rememberView = (view) => saveCache('last-view', view);

/** The view to start with: the one from last time, if it still exists. */
export function rememberedView() {
  const view = readCache('last-view')?.value;
  if (!view) return null;
  if (view.type === 'list') return listById(view.id) ? view : null;
  if (view.type === 'smart' && SMART_VIEWS[view.key]) return view;
  return null;
}

/*
 * `fromCopy`: the start drawn from what this device keeps (main.js). The view
 * shows the copy's tasks at once and asks the server nothing: the caller does,
 * once the session is confirmed (`loadTasks`, silent when the copy had the
 * view). Without a copy of it, it says it is loading, as always.
 */
export function openList(id, { fromCopy = false } = {}) {
  settleBeforeLeaving();
  if (Number(id) !== allDoneOf) allDoneOf = null;
  state.view = { type: 'list', id: Number(id) };
  openView(fromCopy);
}

export function openSmart(key, { fromCopy = false } = {}) {
  settleBeforeLeaving();
  allDoneOf = null;
  state.view = { type: 'smart', key };
  openView(fromCopy);
}

/*
 * A tick is sent a moment after the tap (views.js tickInPlace), and a view
 * opened in that moment replaced the tasks it was then looked for in: it went
 * nowhere, neither to the server nor to the queue.
 * Whatever is held back like that is sent before anything
 * replaces the tasks on screen: `fn` of beforeLeavingView, called by every way
 * to another view.
 */
const leaving = new Set();
export const beforeLeavingView = (fn) => { leaving.add(fn); return () => leaving.delete(fn); };
export const settleBeforeLeaving = () => leaving.forEach((fn) => fn());

function openView(fromCopy) {
  state.detailTaskId = null;
  // A list or a view opened from the sidebar leaves the search, as in every module.
  frame()?.clearSearch?.();
  const kept = fromCopy && hasLocalCopy(state.view);
  state.tasks = kept ? fromLocalCopy(state.view) : [];
  state.olderDone = 0;
  if (fromCopy) state.loading = !kept;
  rememberView(state.view);
  notify('sidebar', 'main', 'detail');
  if (!fromCopy) loadTasks();
}

export function openSearch(q) {
  settleBeforeLeaving();
  state.view = { type: 'search', q };
  state.detailTaskId = null;
  notify('sidebar', 'main', 'detail');
  loadTasks();
}

export function openDetail(taskId) {
  state.detailTaskId = taskId ? Number(taskId) : null;
  notify('detail');
}

/* -------------------------------- actions --------------------------------- */

/**
 * Applies a change locally and confirms it against the server (optimistic).
 * `redraw: false` leaves the detail as it is: a change made from one of its own
 * date fields must not replace that field while its calendar is open. A failure
 * redraws it all the same, to show what is really saved.
 */
/**
 * The tasks changed here, for the reads that cross them. A read asked for
 * before a change reached the server and answered after it was drawn brings
 * the task as it was: the reminder just picked went from the screen as if it
 * had never been saved, though the server had it. Each change is counted when
 * it starts and when its answer arrives (`changeCount` and the task's last
 * count in `changedAt`); `inFlight` holds those still waiting.
 */
let changeCount = 0;
const changedAt = new Map();
const inFlight = new Map();

/** A task's id as it is now: the real one of one made offline that has gone up since. */
const ownId = (taskId) => (Number(taskId) < 0 ? createdId(taskId) ?? Number(taskId) : Number(taskId));

function changeStarts(taskId) {
  const id = ownId(taskId);
  inFlight.set(id, (inFlight.get(id) || 0) + 1);
  changedAt.set(id, ++changeCount);
}

// A change that started before its task went up ends under its real id (the counts moved with it).
function changeEnds(taskId) {
  const id = ownId(taskId);
  const left = (inFlight.get(id) || 1) - 1;
  if (left) inFlight.set(id, left);
  else inFlight.delete(id);
  changedAt.set(id, ++changeCount);
}

/**
 * What a read brings, but with the tasks changed here since it was asked for
 * (`since`, the count then) or still waiting for their answer kept as the
 * screen has them (`local`): what the read says of those may be older.
 */
export function keepLocalChanges(fresh, local, since, { changed = changedAt, waiting = inFlight } = {}) {
  return fresh.map((task) => {
    if (!waiting.has(task.id) && !((changed.get(task.id) || 0) > since)) return task;
    return local.find((mine) => mine.id === task.id) || task;
  });
}

/*
 * A task made offline has gone up (offline.js): its real id, at once, on screen
 * and in the detail open on it, and its changes counted under it. Only the id
 * and what the server alone knows: what the person did to it offline is still
 * on its way up, behind its creation, and the server's answer to the creation
 * would show it undone. The detail stays open, and a field being typed in keeps
 * what it has (views.js renderDetail knows it is the same task).
 */
onTaskCreated((provisional, id, answer) => {
  let found = false;
  for (const task of state.tasks) {
    if (task.id !== provisional) continue;
    found = true;
    task.id = id;
    delete task.unsynced;
    for (const field of ['list_number', 'created_at', 'created_by']) if (answer?.[field] != null) task[field] = answer[field];
  }
  for (const counts of [changedAt, inFlight]) {
    if (counts.has(provisional)) { counts.set(id, counts.get(provisional)); counts.delete(provisional); }
  }
  if (state.detailTaskId === provisional) {
    state.detailTaskId = id;
    found = true;
  }
  if (found) notify('main', 'detail');
});

async function optimistic(taskId, patch, apply, { redraw = true } = {}) {
  const task = taskById(taskId);
  if (!task) return null;
  const backup = { ...task };
  // The task's own id: a provisional one asked for may have become its real one (taskById).
  const id = task.id;
  changeStarts(id);
  Object.assign(task, patch);
  upsertMirrorTask(task);              // the mirror has to see the same as the screen
  notify(...(redraw ? ['main', 'detail'] : ['main']));
  try {
    // How it was before: undone offline, the change leaves the queue.
    const updated = await apply(backup);
    const index = state.tasks.findIndex((item) => sameTask(item.id, id));
    if (index >= 0) {
      if (updated?.deleted) state.tasks.splice(index, 1);
      else if (updated) state.tasks[index] = updated;
    }
    if (updated?.deleted) removeMirrorTask(id);
    else if (updated) upsertMirrorTask(updated);
    notify(...(redraw ? ['main', 'detail', 'sidebar'] : ['main', 'sidebar']));
    return updated;
  } catch (err) {
    const index = state.tasks.findIndex((item) => sameTask(item.id, id));
    if (index >= 0) state.tasks[index] = backup;
    upsertMirrorTask(backup);
    toast(err.message, { error: true });
    notify('main', 'detail');
    return null;
  } finally {
    changeEnds(id);
  }
}

export async function toggleTask(taskId) {
  const task = taskById(taskId);
  if (!task) return;
  await setTaskDone(taskId, !task.done);
}

/**
 * Done (or not done again), by its id and what it was ticked to, on screen or
 * not: a tick sent a moment after the tap (views.js) finds the task gone from
 * the screen when another view was opened meanwhile, and it goes all the same,
 * with the copy on this device following it. Already so on screen: nothing to send.
 */
export async function setTaskDone(taskId, done) {
  const task = taskById(taskId);
  if (task && Boolean(task.done) === done) return;
  const completed = { done, completed_at: done ? new Date().toISOString() : null };
  const result = task
    ? await optimistic(taskId, completed, (was) => API.updateTask(taskId, { done }, { was }))
    : await doneAway(taskId, completed);
  if (result?.deleted) {
    toast(t('app.task.completedRemoved', { title: result.title }));
    if (sameTask(state.detailTaskId, taskId)) openDetail(null);
  }
  // A repeating one made its next (server store.js): told with its date, and the view read
  // again so it shows where it belongs; ticked back, the one taken back goes from it too.
  if (result?.next) toast(t('views.repeat.next', { date: formatDue(result.next.due_date) }));
  if (result?.next || result?.taken_back) loadTasks({ silent: true }).catch(() => {});
  loadWorkspace().catch(() => {});
}

/** setTaskDone of a task no longer on screen: sent, and drawn in the copy, which the next view offline is built from. */
async function doneAway(taskId, completed) {
  const id = ownId(taskId);
  const kept = Object.values(readMirror()).flat().find((item) => sameTask(item.id, id)) || null;
  const backup = kept ? { ...kept } : null;
  if (kept) upsertMirrorTask({ ...kept, ...completed });
  changeStarts(id);
  try {
    const updated = await API.updateTask(taskId, { done: completed.done }, { was: { done: !completed.done } });
    if (updated?.deleted) {
      removeMirrorTask(id);
      return updated;
    }
    if (updated) upsertMirrorTask(updated);
    // The view opened meanwhile may have it, as it was before this went (queued: as it is now).
    const index = state.tasks.findIndex((item) => sameTask(item.id, id));
    if (index >= 0) {
      state.tasks[index] = { ...state.tasks[index], ...(updated || completed) };
      notify('main', 'detail');
    }
    return updated;
  } catch (err) {
    if (backup) upsertMirrorTask(backup);
    toast(err.message, { error: true });
    return null;
  } finally {
    changeEnds(id);
  }
}

/**
 * Whether a reminder's moment is still to come. Any instant after now is: at
 * 10:37:45, 10:38 is, though it comes in a quarter of a minute. The minute
 * already running is not (the iPhone's empty field shows it, see the detail).
 */
export const isForLater = (date, now = Date.now()) => date.getTime() > now;

export async function patchTask(taskId, patch, { redraw = true } = {}) {
  const task = taskById(taskId);
  const body = task ? forServer(task, patch) : patch;
  return optimistic(taskId, patch, async (was) => {
    const answer = await API.updateTask(taskId, body, { was });
    // Made by the server just now: the category takes its real id before the
    // task is drawn with it, and the list learns the rest of it.
    if (answer && body.item_category) {
      adoptCategory(answer, patch.item_category_id);
      loadWorkspace().catch(() => {});
    }
    return answer;
  }, { redraw });
}

/**
 * What a change says to the server. A category made on the spot has no
 * id of its own yet, so it goes by its name, for the server to make it. And
 * every other change of category says `item_category: null`: two changes to
 * one task waiting offline are joined, and the last one said has to win.
 */
function forServer(task, patch) {
  if (!('item_category_id' in patch)) return patch;
  const id = patch.item_category_id;
  const category = id != null && id < 0
    ? listById(patch.list_id ?? task.list_id)?.item_categories?.find((c) => c.id === id)
    : null;
  return category
    ? { ...patch, item_category_id: null, item_category: { name: category.name, color: category.color } }
    : { ...patch, item_category: null };
}

/** The provisional category `was` became the server's own, the one `task` now has. */
function adoptCategory(task, was) {
  const category = listById(task.list_id)?.item_categories?.find((c) => c.id === was);
  if (category && task.item_category_id) Object.assign(category, { id: task.item_category_id, unsynced: false });
}

/**
 * A category made on the spot for something just added, with or without
 * signal: the list's own if it already has one with that name, or a new one.
 * Until the server makes it —when a task is put in it, by its name (see
 * `forServer`)— it has a provisional id, negative like that of a task made
 * offline, and it goes in the copy of the workspace too, so that a reload
 * without signal still shows its section.
 */
export function provisionalCategory(listId, name) {
  const list = listById(listId);
  const clean = String(name || '').trim();
  if (!list || !clean) return null;
  const key = clean.toLocaleLowerCase();
  const categories = list.item_categories || [];
  const existing = categories.find((c) => c.name.trim().toLocaleLowerCase() === key);
  if (existing) return existing;
  const category = {
    id: -(Date.now() * 1000 + Math.floor(Math.random() * 1000)),
    list_id: list.id,
    name: clean,
    icon: '🏷️',
    // A free colour, as in the categories dialog: it is what makes the sections readable.
    color: suggestedColor(categories.map((c) => c.color)),
    sort_order: categories.reduce((max, c) => Math.max(max, c.sort_order ?? 0), -1) + 1,
    unsynced: true,
  };
  list.item_categories = [...categories, category];
  const copy = readCache('workspace');
  if (copy?.value) {
    for (const each of [...(copy.value.lists || []), ...(copy.value.shared_lists || [])]) {
      if (each.id === list.id && !(each.item_categories || []).some((c) => c.id === category.id)) {
        each.item_categories = [...(each.item_categories || []), category];
      }
    }
    saveCache('workspace', copy.value);
  }
  notify('main');
  return category;
}

/** Star: in the "Important" view, removing it takes the task off the list. */
export async function toggleImportant(taskId) {
  const task = taskById(taskId);
  if (!task) return;
  const important = !task.important;
  await optimistic(taskId, { important }, (was) => API.updateTask(taskId, { important }, { was }));
  if (!important && state.view.type === 'smart' && state.view.key === 'important') {
    dropFromView(taskId);
  }
}

/** Is the "Tomorrow" view open? There, each task's sun speaks of tomorrow. */
export const inTomorrowView = () => state.view.type === 'smart' && state.view.key === 'tomorrow';

/** Whether this task's sun is lit in the current view. */
export const sunIsOn = (task) => (inTomorrowView() ? task.my_day_tomorrow : task.my_day);

/**
 * "My Day": notes the task for today (`'today'`), for tomorrow (`'tomorrow'`)
 * or removes it (`null`). Today's mark expires by itself when the day changes;
 * tomorrow's is the same one with another date, so that day it shows up in My
 * Day on its own.
 */
export async function setMyDay(taskId, day) {
  if (!taskById(taskId)) return;
  const my_day = day === 'tomorrow' ? 'tomorrow' : day === 'today';
  const marks = {
    my_day: day === 'today',
    my_day_tomorrow: day === 'tomorrow',
    my_day_date: day === 'today' ? today() : (day === 'tomorrow' ? addDays(1) : null),
  };
  await optimistic(taskId, marks, () => API.updateTask(taskId, { my_day }));
  if (state.view.type !== 'smart') return;
  // What is no longer drawn in the open view leaves it; what is due that day
  // stays, only in another group. The task is looked at and not the response:
  // without a network there is no response, and if the server refused it has
  // already been restored.
  const updated = taskById(taskId);
  if (!updated) return;
  if (state.view.key === 'today' && !updated.my_day
    && (!updated.due_date || updated.due_date > today())) dropFromView(taskId);
  if (state.view.key === 'tomorrow' && !updated.my_day_tomorrow
    && updated.due_date !== addDays(1)) dropFromView(taskId);
}

/** Each row's sun: in the "Tomorrow" view it notes for tomorrow; in the others, for today. */
export function toggleMyDay(taskId) {
  const task = taskById(taskId);
  if (!task) return undefined;
  if (sunIsOn(task)) return setMyDay(taskId, null);
  return setMyDay(taskId, inTomorrowView() ? 'tomorrow' : 'today');
}

function dropFromView(taskId) {
  state.tasks = state.tasks.filter((task) => task.id !== Number(taskId));
  if (state.detailTaskId === Number(taskId)) state.detailTaskId = null;
  notify('main', 'detail');
}

export async function addTask(listId, data) {
  const created = await API.createTask(listId, data);
  upsertMirrorTask(created);
  // Without a network there is no server to recalculate "My Day" or
  // "Important", so the view is rebuilt here. Otherwise a task added from My
  // Day showed up nowhere until the signal was back.
  if (state.offline && state.view.type !== 'list') {
    state.tasks = fromLocalCopy(state.view);
    notify('main');
    loadWorkspace().catch(() => {});
    return created;
  }
  if (state.view.type === 'list' && state.view.id === Number(listId)) {
    const settings = viewSettings();
    if (settings.completed_position === 'inline' || settings.default_sort !== 'manual') {
      await loadTasks({ silent: true });
    } else if (settings.new_task_position === 'top') {
      state.tasks.unshift(created);
      notify('main');
    } else {
      const firstDone = state.tasks.findIndex((task) => task.done);
      if (firstDone === -1) state.tasks.push(created);
      else state.tasks.splice(firstDone, 0, created);
      notify('main');
    }
  }
  loadWorkspace().catch(() => {});
  return created;
}

export async function removeTask(taskId) {
  const task = taskById(taskId);
  if (!task) return;
  const index = state.tasks.findIndex((item) => item.id === Number(taskId));
  state.tasks.splice(index, 1);
  if (state.detailTaskId === Number(taskId)) state.detailTaskId = null;
  removeMirrorTask(taskId);
  notify('main', 'detail');
  try {
    await API.deleteTask(taskId);
    loadWorkspace().catch(() => {});
    // To the trash without a question, back with the kit's Undo. Really restored, not remade:
    // a new task with the same text lost its identifier, its date, who put it there, and the
    // subtasks all came back unticked.
    undoToast(t('app.task.trashed', { title: task.title }), async () => {
      try {
        // Deleted without a signal and not sent yet: the deletion leaves the queue. Sent, or the
        // task made offline and not up yet: brought back behind it in the queue (api.js). Here now.
        if (await API.unqueueDelete(taskId) || await API.restoreTask(taskId) == null) {
          upsertMirrorTask(task);
          if (!taskById(task.id)) state.tasks.splice(Math.min(index, state.tasks.length), 0, task);
          notify('main', 'sidebar');
          return;
        }
        await refreshAll({ silent: false });
      } catch (err) {
        toast(err.message, { error: true });
      }
    });
  } catch (err) {
    state.tasks.splice(index, 0, task);
    toast(err.message, { error: true });
    notify('main');
  }
}

/**
 * "Only this one" deleted, of a task that repeats: its date is skipped and it moves on to its
 * next one (server store.js repeatDay), with its steps pending; with no date left it goes to the
 * trash. Needs the server: without signal it says so, and nothing changes.
 */
export async function skipRepeatDay(taskId) {
  const task = taskById(taskId);
  if (!task) return;
  try {
    const answer = await API.repeatDay(task.id, { day: task.due_date, action: 'skip' });
    const index = state.tasks.findIndex((item) => sameTask(item.id, task.id));
    if (answer?.task) {
      if (index >= 0) state.tasks[index] = answer.task;
      upsertMirrorTask(answer.task);
      toast(t('views.repeat.skipped', { date: formatDue(answer.task.due_date) }));
    } else {
      if (index >= 0) state.tasks.splice(index, 1);
      removeMirrorTask(task.id);
      if (sameTask(state.detailTaskId, task.id)) state.detailTaskId = null;
      toast(t('app.task.trashed', { title: task.title }));
    }
    notify('main', 'detail', 'sidebar');
    loadTasks({ silent: true }).catch(() => {});
  } catch (err) {
    toast(err.message, { error: true });
  }
}

export async function reorderTasks(listId, orderedIds) {
  placeInOrder(orderedIds);
  await sendOrder(listId, orderedIds);
}

/** An order drawn here at once, before any answer, and kept in the copy. */
function placeInOrder(orderedIds) {
  const order = new Map(orderedIds.map((id, i) => [Number(id), i]));
  state.tasks.forEach((task) => {
    if (!order.has(task.id)) return;
    task.sort_order = order.get(task.id);
    upsertMirrorTask(task);
  });
  state.tasks.sort((a, b) => Number(a.done) - Number(b.done) || a.sort_order - b.sort_order);
  notify('main');
}

/**
 * The order to the server. Without a signal it stays as drawn, here and in the copy, and waits in
 * the queue (api.js isTaskOrder, the last one of each list) to go up with the signal: saying it
 * failed and drawing the server's again lost the one chosen.
 */
async function sendOrder(listId, orderedIds) {
  try {
    await API.reorderTasks(listId, orderedIds);
  } catch (err) {
    if (err instanceof NoConnectionError) return;
    toast(err.message, { error: true });
    loadTasks({ silent: true });
  }
}

/**
 * The order of a section once `movedId` is dropped in front of (`before`) or
 * behind (`after`) `targetId`, or null when that leaves it where it already
 * is: the kit's (drag.js), the same in every module's sidebar and lists.
 */
export { orderAfterDrop } from '../suite/drag.js';

/**
 * Into another product category of its list, dragged onto a
 * section, and in `order` if it was dropped between two of its tasks.
 * Its number #n stays: it is still in the same list. The notice undoes it.
 */
export async function moveTaskToCategory(taskId, categoryId, { order = null, undo = true } = {}) {
  const task = taskById(taskId);
  if (!task) return;
  const from = task.item_category_id ?? null;
  const category = listById(task.list_id)?.item_categories?.find((c) => c.id === categoryId);
  // Its new section and its place in it drawn together, before any answer: first the section with
  // its old place, then a jump to where it was dropped once the server had answered, was how it went.
  const moving = patchTask(taskId, { item_category_id: categoryId });
  if (order) placeInOrder(order);
  await moving;
  // Refused (already said, and undone on screen): no notice of a move that didn't happen.
  if (taskById(taskId)?.item_category_id !== categoryId) {
    if (order) loadTasks({ silent: true });
    return;
  }
  if (order) {
    // The server's answer drew it with its old place: the place it was dropped in, again, and then sent.
    placeInOrder(order);
    await sendOrder(task.list_id, order);
  }
  const back = undo && from !== categoryId
    ? { action: { label: t('kit.undo'), onClick: () => moveTaskToCategory(taskId, from, { undo: false }) } }
    : {};
  toast(t('app.task.movedToCategory', {
    name: category ? `${category.icon} ${category.name}` : t('views.category.none'),
  }), back);
}

/**
 * To another list, chosen in the detail or dropped on the sidebar; the notice
 * undoes it. A task of one's own going into someone else's list becomes theirs:
 * asked first. Someone else's task going out of their lists is refused, with a
 * copy offered instead (the kit's moving()); the original then stays.
 *
 * Without a signal the move waits in the queue, which answers nothing (api.js
 * queued): it is drawn here at once, on screen and in the copy, and said as
 * with one, not taken for a "no" to the copy, which left the task where it was
 * with no word. A "no" (to the copy, or to giving
 * it away) leaves it where it is, the detail's list picker too.
 * → whether it moved (or was copied).
 */
export async function moveTaskToList(taskId, listId, { undo = true } = {}) {
  const task = taskById(taskId);
  const from = task?.list_id;
  // To the list it is already in: nothing moves (the server keeps its #N too).
  if (task && Number(listId) === Number(from)) return false;
  const list = listById(listId);
  const fromList = listById(from);
  // Given away, it isn't one's own to bring back: no undo then.
  const gives = fromList?.permission === 'owner' && Boolean(list?.owner) && list.owner_id !== state.user?.id;
  // Said no to: the picker that asked shows the list it is still in.
  const stays = () => { notify('detail'); return false; };
  try {
    if (gives && !(await confirmGive({ owner: list.owner.display_name || list.owner.username, thing: task?.title || '' }))) return stays();
    let copied = false;
    let queued = false;
    // The copy offered goes without its photos and files, which stay the original's (the server's
    // copyTask): the question says so when it has any.
    const answer = await moving(async (extra) => {
      copied = Boolean(extra.copy);
      const sent = await API.updateTask(taskId, { list_id: Number(listId), ...extra });
      // Nothing answered is the queue keeping it for the signal (api.js), never a "no".
      if (sent == null) queued = true;
      return sent ?? { queued: true };
    }, { files: !task?.files?.length });
    if (!answer) return stays();
    const where = list?.name || t('app.task.anotherList');
    if (copied) {
      toast(t('app.task.copied', { list: where }));
      if (!queued) await refreshAll({ silent: false });
      return true;
    }
    const back = undo && !gives && from && from !== Number(listId)
      ? { action: { label: t('kit.undo'), onClick: () => moveTaskToList(taskId, from, { undo: false }) } }
      : {};
    toast(t('app.task.moved', { list: where }), back);
    if (queued) movedHere(taskId, list);
    else await refreshAll({ silent: false });
    return true;
  } catch (err) {
    toast(err.message, { error: true });
    return stays();
  }
}

/**
 * A move waiting in the queue, drawn: the task out of the list it left, or with its new list in a
 * view of every list, and in the copy under its new list, where a start without signal reads it.
 * Its section, as the server will: the new list's of the same name, or none.
 */
function movedHere(taskId, list) {
  const task = taskById(taskId) || Object.values(readMirror()).flat().find((item) => sameTask(item.id, taskId));
  if (!task || !list) return;
  const name = listById(task.list_id)?.item_categories?.find((c) => c.id === task.item_category_id)?.name;
  const section = name ? list.item_categories?.find((c) => c.name === name)?.id ?? null : null;
  const { list: _shown, ...kept } = task;
  const moved = { ...kept, list_id: list.id, item_category_id: section };
  upsertMirrorTask(moved);
  const index = state.tasks.findIndex((item) => sameTask(item.id, task.id));
  if (index >= 0) {
    if (state.view.type === 'list' && state.view.id !== list.id) {
      state.tasks.splice(index, 1);
      if (sameTask(state.detailTaskId, task.id)) state.detailTaskId = null;
    } else {
      state.tasks[index] = {
        ...moved,
        ...(task.list ? { list: { id: list.id, name: list.name, color: list.color, icon: list.icon, is_shared_with_me: list.owner_id !== state.user?.id } } : {}),
      };
    }
  }
  notify('sidebar', 'main', 'detail');
}

/* -------------------------------- subtasks -------------------------------- */

/**
 * Adds a step and returns the one that has just been created.
 *
 * It does not redraw the detail panel, on purpose: rebuilding it makes the
 * field where one was typing disappear, and on the iPhone that closes the
 * keyboard for good —giving the focus back afterwards no longer counts as a
 * gesture by the person—. The caller adds the row by hand and carries on typing.
 */
export async function addSubtask(taskId, title) {
  const before = new Set((taskById(taskId)?.subtasks || []).map((s) => s.id));
  const updated = await API.addSubtask(taskId, title);
  // Its task made offline and not up yet: the step waits behind it in the queue (api.js).
  if (updated == null) return provisionalStep(taskId, title);
  replaceTask(updated, { redrawDetail: false });
  // The new one is no longer the last of the list: done steps go behind it. It
  // is recognised as the one that was not there before.
  return updated?.subtasks?.find((s) => !before.has(s.id)) || null;
}

/**
 * A step added to a task made offline that hasn't gone up, drawn while it waits behind it: with a
 * provisional id, negative like its task's, and nothing else done to it until the server gives it
 * its own (views.js draws it still), which the refresh after the queue goes up brings.
 */
function provisionalStep(taskId, title) {
  const task = taskById(taskId);
  if (!task) return null;
  const subs = task.subtasks || [];
  const step = {
    id: -(Date.now() * 1000 + Math.floor(Math.random() * 1000)),
    task_id: task.id,
    title,
    done: false,
    sort_order: subs.reduce((top, s) => Math.max(top, s.sort_order ?? 0), -1) + 1,
    unsynced: true,
  };
  task.subtasks = sortSteps([...subs, step]);
  task.subtask_count = task.subtasks.length;
  upsertMirrorTask(task);
  notify('main');
  return step;
}

/** Done steps last. The same as on the server, so that ticking one moves it at
 *  that very moment and does not jump when the response arrives. */
const sortSteps = (subs) => [...subs].sort((a, b) => Number(a.done) - Number(b.done)
  || (a.sort_order ?? 0) - (b.sort_order ?? 0)
  || a.id - b.id);

/** A step as the copy here has it now: the task may have been replaced while waiting. */
const stepOf = (taskId, subtaskId) => taskById(taskId)?.subtasks?.find((s) => s.id === Number(subtaskId)) || null;

function markStep(taskId, subtaskId, done) {
  const task = taskById(taskId);
  const sub = stepOf(taskId, subtaskId);
  if (!sub) return;
  sub.done = done;
  task.subtasks = sortSteps(task.subtasks);
  task.subtask_done = task.subtasks.filter((s) => s.done).length;
  upsertMirrorTask(task);              // offline, the copy is what is seen after a restart
  notify('detail');
}

/*
 * Ticking or renaming a step without signal goes through the offline queue,
 * like a task (api.js); adding or deleting one needs a network. A change that
 * isn't saved —refused by the server, or one that can't be queued— goes back
 * to how it was and says why: it used to stay ticked, or renamed, with
 * nothing saved behind it, and came back as it was on the next refresh.
 */
export async function toggleSubtask(subtaskId, done, taskId) {
  markStep(taskId, subtaskId, done);
  try {
    replaceTask(await API.updateSubtask(subtaskId, { done }, { was: { done: !done } }));
  } catch (err) {
    if (stepOf(taskId, subtaskId)?.done === done) markStep(taskId, subtaskId, !done);
    toast(err.message, { error: true });
  }
}
/** @throws what the server or the network said; the step keeps its old title. */
export async function renameSubtask(subtaskId, title, taskId) {
  const clean = String(title || '').trim();
  if (!clean) return;
  const sub = stepOf(taskId, subtaskId);
  const before = sub?.title;
  if (sub) { sub.title = clean; upsertMirrorTask(taskById(taskId)); notify('detail'); }
  try {
    replaceTask(await API.updateSubtask(subtaskId, { title: clean }, { was: before != null ? { title: before } : null }));
  } catch (err) {
    const now = stepOf(taskId, subtaskId);
    if (now && before != null && now.title === clean) { now.title = before; upsertMirrorTask(taskById(taskId)); notify('detail'); }
    throw err;
  }
}
/**
 * A step goes for good (the server keeps no trash for steps), and still without a question: it is
 * one tap, and its Undo makes it again.
 */
export async function removeSubtask(subtaskId, taskId) {
  const sub = stepOf(taskId, subtaskId);
  try {
    replaceTask(await API.deleteSubtask(subtaskId));
  } catch (err) {
    toast(err.message, { error: true });
    return;
  }
  if (sub) undoToast(t('views.subtask.removed', { title: sub.title }), () => remakeSubtask(taskId, sub));
}

/**
 * The step just deleted, made again: its title, then whether it was done and its place (a new
 * step is born open and last). Its number is a new one: the task counts on, it never reuses one.
 * The new step is the one with the highest id: the server answers right after making it, and the
 * copy here may no longer hold the task (another view opened meanwhile).
 */
async function remakeSubtask(taskId, sub) {
  try {
    let updated = await API.addSubtask(taskId, sub.title);
    const made = (updated?.subtasks || []).reduce((top, s) => (!top || s.id > top.id ? s : top), null);
    if (made && (sub.done || made.sort_order !== sub.sort_order)) {
      updated = await API.updateSubtask(made.id, { done: sub.done, sort_order: sub.sort_order });
    }
    replaceTask(updated);
  } catch (err) {
    toast(err.message, { error: true });
  }
}

/* ------------------------------- attachments ------------------------------ */

/**
 * One photo or PDF to a task, already made smaller by the kit (files.js attachments, which sends
 * them one after another, says where it is and counts what went): the task as the server has it
 * now. Without signal it says that photos need it. @throws what went wrong, in words.
 */
export async function uploadTaskFile(taskId, blob, name) {
  try {
    return await uploadFile(taskId, blob, name);
  } catch (err) {
    if (err instanceof NoConnectionError) throw new Error(t('offline.photosNeedNetwork'));
    throw err;
  }
}

/** A file's largest size on this account's plan, read when files go up (the kit's maxBytes). */
export async function fileLimit() {
  await loadAuthConfig();
  return uploadLimit(state.authConfig);
}

/** The tasks the uploads answered with, drawn once after the last: the last one has every file. */
export function filesUploaded(tasks) {
  const last = (tasks || []).filter((task) => task?.id).at(-1);
  if (last) replaceTask(last);
}

/**
 * A file to the trash (the server keeps it there), without a question, like a task: the kit says so
 * and offers Undo (files.js), which comes back through restoreFile. @throws what the server said.
 */
export async function removeFile(fileId) {
  replaceTask(await API.deleteFile(fileId));
}

/** A file back from the trash, for the kit's Undo. */
export async function restoreFile(fileId) {
  await API.restoreFile(fileId);
  await refreshAll({ silent: false });
}

function replaceTask(updated, { redrawDetail = true } = {}) {
  if (!updated?.id) return;
  const index = state.tasks.findIndex((task) => task.id === updated.id);
  if (index >= 0) state.tasks[index] = { ...state.tasks[index], ...updated };
  upsertMirrorTask(updated);
  if (redrawDetail) notify('main', 'detail');
  else notify('main');
}
