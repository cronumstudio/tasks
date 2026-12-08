/**
 * Application start-up: language, session, global events, gestures and refresh.
 *
 * The frame, sign-in, Settings, the live channel and the new-version notice
 * are the suite's web kit (/suite/); what is Tasks' own is drawn inside it:
 * the views and the lists in the sidebar, the open list, the task open from it.
 *
 * Importing this module does nothing: `mount(root, ctx)` draws Tasks in `root`
 * and starts it, and answers how to put it away. On its own page boot.js mounts
 * it in the page's body; Cronum Work's one-document shell mounts it in a window,
 * with a `ctx` that gives the window's route, focus, theme and language
 * (place.js). Everything it listens to on the page goes with unmount().
 */
import { API, ApiError, changedHereWithin } from './api.js';
import {
  state, subscribe, notify, loadWorkspace, loadCounts, loadTasks, refreshAll,
  openSmart, openSearch, openDetail, openList, listById, addTask, reorderTasks,
  uploadPending, prefetchAll, rememberedView, unsyncedChanges, showKeptWorkspace,
  taskById, addTarget, parseQuantity, pinnedCategoryOf,
  moveTaskToList, moveTaskToCategory, orderAfterDrop, settleBeforeLeaving, askWorkspace, loadAuthConfig,
} from './store.js';
import { $, toast, drawChanges, today } from './util.js';
import {
  render, keepInSight, refreshLinks, wireViews, flushDateFields, settleNow, stopOfflineBanner, viewTitle,
} from './views.js';
import { openListEditor, openGroupEditor, openTrash, confirmDialog } from './modals.js';
import {
  APP, buildFrame, dropFrame, frame, closeSidebar, showBanner, drawIcons,
} from './frame.js';
import { initSidebarDrag } from './sidebar-drag.js';
import { offerNotifications } from './push-prompt.js';
import { forgetDevice } from './push.js';
import { schedulePhoneSync } from './phone.js';
import {
  startOffline, onQueueChange, NoConnectionError, readCache, clearOfflineData, onSignal, checkSignal,
  rememberUser, rememberLanguage, rememberedUser, forgetUser, forgetCopy, stopAsking, signalLost,
} from './offline.js';
import { loadLanguage, savedLanguage, currentLanguage, translateDom, t, reportLanguage } from '../suite/i18n.js';
import * as suggestions from './suggestions.js';
import * as askCategory from './ask-category.js';
import { signIn, signOut, confirmEmailFromLink } from '../suite/signin.js';
import { connectLive } from '../suite/live.js';
import { applyUpdate, tidyAddress } from '../suite/update.js';
import { applyAppTheme, followSystemTheme, savedTheme, watchAppVersion, askedSettings } from '../suite/app-start.js';
import { makeDraggable } from '../suite/drag.js';
import { closeMenu } from '../suite/ui.js';
import { focusOnTap } from '../suite/keyboard.js';
import { reportTimeZone } from '../suite/time-zone.js';
import { drawableFor } from '../suite/local.js';
import { place, placeIn, leavePlace, paramsOf } from './place.js';
import { buildParts } from './parts.js';

// What Cronum Work's shell calls while Tasks is not on screen, mounted or not: the device's copy kept
// up to date (fresh.js). Nothing of the page is started for it.
export { refreshDevice } from './fresh.js';

// In Cronum Work, another module's Settings may send the person here, to one of Tasks' sections
// (`?settings=`): read off the address at the start (mount), opened once the first view is drawn and
// the server has said who is signed in (`sessionKnown`); Settings then ask what the installation is
// (loadAuthConfig: whether it is Cronum Work), as they do whenever they open.
// Settings (theirs and the kit's, ~140 KB) load only when they open: the kit's settingsAsked only with a `?settings=`.
let firstViewDrawn = false;
let sessionKnown = false;
const asked = askedSettings({ ready: () => firstViewDrawn && sessionKnown, open: (start) => settings(start) });

/* --------------------------------- theme --------------------------------- */

/**
 * The theme chosen (this browser's, by default), the kit's way (app-start.js): `data-theme`
 * resolved to "light" or "dark", never "system", and the choice kept as `tasks.theme`, which
 * theme.js reads before the first paint. Settings → Language and theme saves it in the account too.
 *
 * In a window of Cronum Work the theme is the whole page's: the one chosen in
 * Tasks' Settings goes to the shell, which paints it on every window.
 */
const applyTheme = (theme = savedTheme('tasks')) => applyAppTheme('tasks', theme, place);

/* -------------------------------- language -------------------------------- */

/**
 * The browser's time zone, told to the server like the language (the kit's
 * reportTimeZone, once per change): a reminder an assistant sets "for tomorrow
 * at 9" is read in it.
 */
const reportZone = (user) => reportTimeZone(user, { send: (body) => API.updateMe(body) });

/**
 * Applies the language the person chose in their settings ('auto' follows the
 * browser). The sign-in screen has already used the one saved in this browser;
 * this one comes from the account, before anything of the app is drawn.
 */
async function applyUserLanguage(user) {
  if (!user) return;
  const language = await loadLanguage(user.prefs?.lang ?? 'auto').catch(() => null);
  // With the browser's language in charge ('auto'), the server is told which one it
  // resolved: it is what it writes a list an assistant creates for them in, since no
  // browser takes part there. Once per change, and never if they chose a language.
  reportLanguage(user, language, { send: (body) => API.updateMe(body) });
}

/**
 * A language chosen in Settings (the kit has already saved it in the account):
 * the catalogs are loaded, the frame is built again so its own labels follow,
 * and everything Tasks draws is written again —the static texts of parts.js
 * through data-i18n; the sidebar, the open view and the detail by drawing
 * them again—.
 */
async function setLanguage(lang) {
  await loadLanguage(lang);
  showFrame();
  relabel();
  // The next start drawn from the copy speaks it from its first paint.
  // Only the language: changing it says nothing of who the server says is signed in.
  if (state.user) rememberLanguage(lang);
}

/**
 * Everything Tasks wrote, in the language now loaded: its static texts, the open
 * suggestions and what is drawn. Only Tasks' own, inside what it is drawn in:
 * other modules of Cronum Work may share the page.
 */
function relabel() {
  translateDom(place.root);
  suggestions.close();
  notify();
}

/* ---------------------------------- frame --------------------------------- */

let live = null;
let updates = null;
let taskDrag = null;
let sidebarDrag = null;

/** The kit's frame, with Tasks' parts in it; built again when the language changes. */
function showFrame() {
  buildFrame({
    onSettings: (start) => settings(start),
    onBack: () => openDetail(null),
    search: { label: t('sidebar.search'), onSearch: searchFor },
    // «n», the kit's in every module: a new task, in the add bar of the list in sight.
    onNew: () => { if (addTarget()) $('#add-task-input').focus(); },
    // The sidebar's foot, the kit's: its + makes a list or a group (a menu, asked for as it opens,
    // so it speaks the language of the moment), the trash beside it. Each choice closes the drawer.
    foot: {
      create: {
        items: () => [
          { label: t('sidebar.newList'), iconName: 'list', onClick: () => openListEditor() },
          { label: t('kit.group.new'), iconName: 'folder', onClick: () => openGroupEditor() },
        ],
      },
      trash: { onClick: () => openTrash() },
    },
    root: place.root,
  });
  frame().setLive(live?.state || 'closed');
  taskDrag?.destroy();
  taskDrag = dragTasks();
}

/**
 * One drag for a task, by the whole row (held with a finger, at once with a
 * mouse): in order within its section, where a gap opens; shown by
 * categories, into another one, among its rows or on its heading; and
 * onto a list of the sidebar, to move it there. On a phone, when it may stay in
 * the list, the list stays and a tab at the edge opens the drawer of lists when
 * held (the kit's drag.js and frame); otherwise the drawer opens at once.
 */
function dragTasks() {
  const taskOf = (node) => taskById(node.dataset.taskId);
  const rowsOf = (section) => [...section.children].map((node) => Number(node.dataset.taskId)).filter(Boolean);

  /** Onto a list of the sidebar. */
  function toList(task, place) {
    const list = listById(place.dataset.listId);
    if (!list) return null;
    if (list.id === task.list_id) return { verdict: { ok: false, text: t('app.task.dropHere', { list: list.name }) } };
    if (!list.can_edit) return { verdict: { ok: false, text: t('app.task.dropReadOnly', { list: list.name }) } };
    return { verdict: { ok: true, text: t('app.task.dropTo', { list: list.name }) }, list: list.id };
  }

  /** Where dropping `row` on `place` puts it, and what the card says about it. */
  function plan(row, place, zone) {
    const task = taskOf(row);
    if (!task) return null;
    if (place.dataset.listId && place.dataset.drop !== undefined) return toList(task, place);
    const onHead = place.dataset.categoryDrop !== undefined;
    const section = onHead ? null : place.parentElement;
    const shown = onHead ? place.dataset.categoryDrop : section?.dataset.category;
    const categories = listById(task.list_id)?.item_categories || [];
    const nameOf = (id) => {
      const category = categories.find((c) => c.id === id);
      return category ? `${category.icon} ${category.name}` : t('views.category.none');
    };
    // A category no longer in the list is drawn with those without one.
    const now = categories.some((c) => c.id === task.item_category_id) ? task.item_category_id : null;
    const into = shown === undefined ? undefined : (shown === 'none' ? null : Number(shown));
    const changes = into !== undefined && into !== now;

    if (zone === 'whole') {
      if (into === undefined) return null;
      return changes
        ? { verdict: { ok: true, text: t('app.task.toCategory', { name: nameOf(into) }) }, into, order: null }
        : { verdict: { ok: false, text: t('app.task.categoryHere', { name: nameOf(into) }) } };
    }
    const target = taskOf(place);
    if (!target || target.done !== task.done) return null;
    const order = orderAfterDrop(rowsOf(section), task.id, target.id, zone);
    const where = t(zone === 'before' ? 'app.task.dropBefore' : 'app.task.dropAfter', { title: target.title });
    if (changes) {
      return { verdict: { ok: true, text: t('app.task.toCategory', { name: nameOf(into) }), detail: where }, into, order };
    }
    if (!order) return { verdict: { ok: false, text: t('app.task.dropUnchanged') } };
    return { verdict: { ok: true, text: where }, order };
  }

  // In a list that can be put in order, or shown by categories, there is somewhere to go
  // without leaving it: the drawer waits behind its tab. Elsewhere only the lists are left.
  const staysInList = (row) => {
    const section = row.parentElement;
    return Boolean(section?.dataset.sortable || section?.dataset.category !== undefined);
  };

  return makeDraggable($('#task-area'), {
    items: '.task-row[data-task-id]',
    targets: '.task-row[data-task-id], [data-category-drop], [data-drop][data-list-id]',
    zones: (place) => (place.matches('.task-row') && place.parentElement?.dataset.sortable ? 'between' : 'whole'),
    drawer: (row) => (staysInList(row) ? 'tabs' : 'open'),
    canDrag: (row) => row.dataset.editable === 'true',
    label: (row) => taskOf(row)?.title || '',
    check: (row, place, { zone }) => plan(row, place, zone)?.verdict || null,
    onDrop: (row, place, { zone, y, top }) => {
      const move = plan(row, place, zone);
      if (!move?.verdict.ok) return;
      const id = Number(row.dataset.taskId);
      if (move.list) { moveTaskToList(id, move.list); return; }
      // The list is drawn again and what is above may grow or shrink (a section emptied):
      // the task stays where it was let go, not somewhere the eye has to look for it.
      keepInSight(id, top ?? y - row.offsetHeight / 2);
      if (move.into !== undefined) moveTaskToCategory(id, move.into, { order: move.order });
      else reorderTasks(Number(row.dataset.listId), move.order);
    },
  });
}

async function settings(start = null) {
  // Its code comes when first opened: with newer code at the helm (Work's shell says so, and shows
  // its notice of the new version) it would come from the new copy and not open.
  // The notice's reload opens it with the new code.
  if (place.lateCode()) return;
  // What the installation is (the shortest password, two steps, Cronum Work or not): asked when
  // Settings first open, beside their code, not on every start.
  const [{ openTasksSettings }] = await Promise.all([import('./settings.js'), loadAuthConfig()]);
  openTasksSettings({
    start, live, updates, applyUpdate, applyTheme, setLanguage,
    onSignOut: () => leave(),
  });
}

/**
 * Signing out. What has not been uploaded yet is said first: signing out with
 * the shopping half done and no signal would lose all of it with no remedy.
 * In Cronum Work the kit asks, counting every module's changes, not only
 * Tasks'. This device stops getting the notices while the session still
 * counts, and on a shared phone one person's lists need not stay readable for
 * whoever comes in next. Without a signal nothing goes: the session still
 * counts at the server, and so do the copy and the queue (the kit says so).
 */
async function leave() {
  const pending = place.embedded ? 0 : unsyncedChanges();
  if (pending) {
    // Red: what wasn't uploaded is lost with the device's copy.
    const ok = await confirmDialog(t('settings.session.unsentDetail'), {
      title: t('settings.session.unsent', { n: pending }),
      confirm: t('settings.session.logoutAnyway'),
    });
    if (!ok) return;
  }
  // With WorkOS the session over there is closed too (the kit goes to its address). The kit tells
  // the server where this device's notices come to; once it has heard, Tasks on its own lets go of
  // the subscription too (in Cronum Work the shell does): a "no", or no signal, leaves them as they were.
  await signOut({
    ask: place.embedded,
    before: async () => {
      if (!place.embedded) await forgetDevice().catch(() => {});
      live?.stop();
      await clearOfflineData();
    },
  });
}

/* -------------------------------- session --------------------------------- */

/**
 * The account as it is now, after it changed elsewhere (the live channel's
 * `account`: an email confirmed in another tab, a new password): Settings
 * repaints itself on `tasks:user`. Signed out everywhere, the 401 reloads.
 */
async function refreshUser() {
  try {
    const { user } = await API.me();
    state.user = user;
    applyAccountTheme();   // chosen on another device
    rememberUser(user);
    notify('sidebar');
    window.dispatchEvent(new CustomEvent('tasks:user'));
  } catch { /* offline: next time */ }
}

/**
 * The session ended while the app was open (it expired, or signed out
 * everywhere): it starts again, which asks to sign in. Nothing waiting to be
 * uploaded is lost: the queue keeps it for after. Who was signed in is
 * forgotten first, so that the start waits for the server and does not draw
 * their lists again from the copy (startFromCopy).
 */
function watchSession(signal) {
  window.addEventListener('app:unauthorized', () => {
    forgetUser();
    if (!frame()) return;
    live?.stop();
    place.reload();
  }, { signal });
  // Started without a signal from the copy of whoever was here last, and someone else is signed in
  // now (store.js uploadPending asked): their copy and the changes of the one before go, and the app
  // starts again for them.
  window.addEventListener('tasks:someone-else', async ({ detail }) => {
    live?.stop();
    await forgetCopy(detail.user.id);
    rememberUser(detail.user);
    place.reload();
  }, { signal });
}

/** The live channel: what changes elsewhere shows up here without reloading. */
function refreshFor(events) {
  // A link of a task changed (Cronum Work): only the detail's Linked row reads again.
  const linkChanges = events.filter((e) => e.event === 'links');
  if (linkChanges.length) refreshLinks(linkChanges);
  events = events.filter((e) => e.event !== 'links');
  if (!events.length) return;
  // Put away (another window in front in Cronum Work), the shell's refreshDevice keeps the copy
  // up to date, and resume() reads everything again: both read the same at once.
  if (paused) return;
  // The notices of what this tab has just done: it drew it, and read the workspace again with
  // the change, so the notice the server sends to everyone who has the list, its author too, was
  // a second bootstrap and the list again a moment later. The polling and another
  // change catch up whatever else came with them.
  if (events.every((e) => Number(e.data?.by) === Number(state.user?.id)) && changedHereWithin(3000)) return;
  let workspace = false;
  let counters = false;
  let tasks = false;
  const view = state.view;
  for (const { data } of events) {
    if (['list', 'share', 'group'].includes(data?.type)) {
      workspace = true;
      tasks = true;
      continue;
    }
    // Changes in tasks: the sidebar's counters always (they alone, not the whole workspace);
    // the tasks if they affect what is in view.
    counters = true;
    if (view.type !== 'list' || Number(view.id) === Number(data?.list_id)) tasks = true;
  }
  // Not over what is being typed in the detail: the polling catches up after, at its next round
  // once the field is left (backgroundRefresh waits for the same), not at the safety net's.
  const active = document.activeElement;
  if (active && ['INPUT', 'TEXTAREA'].includes(active.tagName) && active.closest('[data-part="detail"]')) {
    lastRefresh = 0;
    return;
  }
  (async () => {
    if (workspace) await loadWorkspace();
    else if (counters) await loadCounts();
    if (tasks) await loadTasks({ silent: true });
  })().catch(() => { /* the fallback polling will try again */ });
}

/** It only counts as connected if the channel is really open. */
const isConnected = () => live?.state === 'open';

/**
 * An installed app has no reload button, so without a notice an old version
 * of the code could be in use for days without anyone knowing. The banner
 * stays until it is acted on or closed, and comes back on the next round.
 */
function watchVersion() {
  updates = watchAppVersion({ app: APP, show: showBanner });
}

async function startApp(user) {
  await applyUserLanguage(user);
  reportZone(user);
  state.user = user;
  // A copy kept here for someone else (their session ended, then another person signed
  // in) is not this person's to see, not even for the moment the server takes.
  const kept = readCache('workspace')?.value?.user;
  if (kept && kept.id !== user.id) await forgetCopy(user.id);
  // What Settings needs to know about this installation they ask when they open (loadAuthConfig).
  sessionKnown = true;
  asked.open();
  showFrame();
  await loadWorkspace();
  applyAccountTheme();
  openFirstView();
  goLive();
}

/**
 * The theme saved in the account: Settings saves it there, so it is the person's on every
 * device. This device's copy only paints the first moment (suite/theme.js); it was written as
 * "system" before anyone signed in, and kept a new device off the account's choice.
 * In a window of Cronum Work the shell paints the page's, the same for every module.
 */
function applyAccountTheme() {
  if (state.user.theme && !place.embedded) applyTheme(state.user.theme);
}

/**
 * Drawn at once from what this device keeps, when it keeps it for the person
 * signed in last (`rememberedUser`, offline.js): the frame, the sidebar and the
 * open view, its task too, before any answer of the server —coming from another
 * module of Cronum Work, the first thing seen is the whole page, not a frame
 * whose lists and tasks come in a moment later—. Then the server is asked who is
 * signed in, and its lists and tasks are drawn over the copy in place.
 *
 * The session gone (a 401): `app:unauthorized` forgets who it was and reloads,
 * and the start waits for the server, as before: the sign-in screen. Someone
 * else signed in: the copy goes and the page starts again for them. No signal,
 * or the server stumbling: the copy stays, as when starting offline.
 * → false when there is nothing to draw it from, and nothing was done.
 */
async function startFromCopy() {
  const kept = rememberedUser();
  const copy = readCache('workspace')?.value;
  if (!kept || copy?.user?.id !== kept.id) return false;
  // In Cronum Work the shell already knows who is signed in: someone else (the session of whoever
  // was here last ended while Tasks wasn't open, then another person signed in), and the copy is
  // not drawn for them, not even for the moment the server takes.
  const host = place.services?.user?.();
  if (!drawableFor(kept.id, host?.id)) {
    forgetUser();
    return false;
  }
  // Asked now, before drawing: in a host its answer is already on its way with the page.
  const session = API.me().then((answer) => ({ user: answer.user }), (error) => ({ error }));
  // And the lists with it, not after it: drawn only once the server has said who it is (and dropped
  // with the page if it is nobody, or someone else). With changes left here without signal they
  // are asked once those have gone up, as before.
  const early = unsyncedChanges() ? null : askWorkspace();

  // In the person's language, before anything is written: the sign-in screen's was the one
  // saved in this browser, which their account's usually is.
  const lang = kept.lang ?? copy.user.prefs?.lang ?? 'auto';
  if (lang !== savedLanguage()) await loadLanguage(lang).catch(() => {});
  // From here to the open view nothing waits: it is all drawn before the next paint.
  state.user = copy.user;
  showFrame();
  showKeptWorkspace(copy);
  openFirstView({ fromCopy: true });

  const { user, error } = await session;
  if (error) {
    // Towards the sign-in screen: `app:unauthorized` has forgotten who it was, and reloads
    // too unless its answer came before the frame was there.
    if (error instanceof ApiError && error.status === 401) {
      place.reload();
      return true;
    }
    // No signal, or a 5xx: the copy stays, as when starting offline, and the polling or the
    // signal's return brings the rest (a session found gone then still asks to sign in).
    goLive();
    return true;
  }
  if (user.id !== kept.id) {
    await forgetCopy(user.id);
    rememberUser(user);
    place.reload();
    return true;
  }
  rememberUser(user);
  const before = currentLanguage();
  await applyUserLanguage(user);
  reportZone(user);
  state.user = user;
  // The server's, not the copy's: it may have changed on another device since (suite/theme.js painted
  // this device's until now).
  applyAccountTheme();
  // Their language changed on another device: the frame follows, as when chosen in Settings.
  if (currentLanguage() !== before) {
    showFrame();
    relabel();
  }
  sessionKnown = true;
  asked.open();
  // Changes left here without signal go up before the server's state is drawn over the copy,
  // which has them: drawn without them first, they would flicker undone and done again.
  if (unsyncedChanges()) await uploadPending().catch(() => {});
  const silent = !state.loading;
  try {
    await loadWorkspace(early);
    await loadTasks({ silent });
  } catch { /* the polling tries again */ }
  goLive();
  return true;
}

/**
 * The view the app opens on: what the address asks for (a notice tapped, an
 * icon's shortcut; in Cronum Work, the window's route), else where it was left
 * last time.
 */
function openFirstView({ fromCopy = false } = {}) {
  const params = place.params;
  // On tapping a notification with the app closed, the system opens it at
  // /?list=… : it has to be taken to that list and not to the usual view.
  const listId = Number(params.get('list'));
  const requested = params.get('view');       // icon shortcuts: /?view=today
  const adding = params.has('add');           // …and with the caret in the add bar: /?view=today&add=1
  // Order of preference: what the address asks for beats what was remembered.
  // If you come from tapping a notification, you want that list, not where you were.
  const remembered = rememberedView();
  if (listId && listById(listId)) {
    openList(listId, { fromCopy });
    // A reminder's notice also says which task: it opens with the list.
    const taskId = Number(params.get('task'));
    if (taskId) openDetail(taskId);
  } else if (['today', 'tomorrow', 'important', 'agenda'].includes(requested)) openSmart(requested, { fromCopy });
  else if (remembered?.type === 'list') openList(remembered.id, { fromCopy });
  else openSmart(remembered?.key || 'today', { fromCopy });
  if (adding) focusAddBar();
  // Drawn from the copy, the address waits for the server: if it asks to sign in
  // (the page reloads), the notice's list still opens after. A window of Cronum
  // Work says at once what it shows.
  if (!fromCopy || place.embedded) tidyAppAddress();
  firstViewDrawn = true;
  asked.open();
}

/**
 * The caret in the add bar, once the view is drawn: Cronum Work's "New task"
 * shortcut (/tasks/?view=today&add=1), which adds to the default list, in My
 * Day. Nothing when the view has no bar.
 */
function focusAddBar() {
  requestAnimationFrame(() => { if (addTarget()) $('#add-task-input').focus(); });
}

/**
 * Leaves the address clean: neither the icon's shortcut nor the parameter the
 * update uses to skip the cache should stay in view. The page's own path stays:
 * its last segment, or `./` at a folder (the app's base).
 *
 * In a window of Cronum Work the route says instead what is open, written over
 * the one it was opened with (followView keeps it so afterwards).
 */
function tidyAppAddress() {
  if (place.embedded) {
    const route = routeNow();
    if (route && route !== place.route) place.replace(route);
    return;
  }
  if (place.search) place.replace(place.route.split(/[?#]/)[0].split('/').pop() || './');
}

/**
 * What is open, as a route (`?list=12&task=389`, `?view=today`), the same an
 * address asks for: null for a search, which no address opens.
 */
function routeNow() {
  const { view, detailTaskId } = state;
  if (view.type === 'list') return `?list=${view.id}${detailTaskId > 0 ? `&task=${detailTaskId}` : ''}`;
  if (view.type === 'smart') return `?view=${view.key}`;
  return null;
}

/**
 * In a window of Cronum Work, another list or task opened is a new route of the
 * window: the shell keeps it in its address and its Back comes back to it
 * (openRoute). On its own page the address stays as it was opened, as always.
 */
function followView() {
  if (!place.embedded || !firstViewDrawn || routing) return;
  const route = routeNow();
  if (route && route !== place.route) place.navigate(route);
}

/*
 * While a route the shell gave is being opened (openRoute), the steps on the way
 * (the list, then its task) are not new routes of the window: pushed one by one,
 * a Back to `?list=12&task=389` would have left two new entries in the shell's
 * history, and Forward lost.
 */
let routing = false;

/**
 * What a route asks for, opened with the app already running: a notice tapped
 * or the app launched again from an icon (boot.js), or in Cronum Work the
 * window's route changed by the shell (Back, a link to Tasks). On its own page
 * the list is read again, as it always was; in Work what is open already stays.
 * → false while there is nothing to open it in yet (not mounted, or no lists).
 */
export function openRoute(route) {
  if (!state.ready || !place.mounted) return false;
  const params = paramsOf(route);
  const listId = Number(params.get('list'));
  const view = params.get('view');
  const again = !place.embedded;
  routing = true;
  try {
    if (listId && listById(listId)) {
      if (again || state.view.type !== 'list' || state.view.id !== listId) openList(listId);
      // A reminder's notice also says which task: it opens with the list.
      const taskId = Number(params.get('task'));
      if (taskId) {
        if (state.detailTaskId !== taskId) openDetail(taskId);
      } else if (state.detailTaskId) openDetail(null);
    } else if (['today', 'tomorrow', 'important', 'agenda'].includes(view)) {
      if (again || state.view.type !== 'smart' || state.view.key !== view) openSmart(view);
      else if (state.detailTaskId) openDetail(null);
    }
  } finally {
    routing = false;
  }
  // In Cronum Work the window's route says what did open (a list gone, an `&add`), in its place.
  if (place.embedded) tidyAppAddress();
  if (params.has('add')) focusAddBar();
  return true;
}

/** The live channel, the notices' offer and what goes up or comes down in the background. */
function goLive() {
  tidyAppAddress();
  live = connectLive({
    onChange: refreshFor,
    onResync: () => {
      // Everything read again: the polling's safety net (and a new day) count from here, or a
      // window back after a long while put away read it all twice, once by this and once by the timer.
      lastRefresh = Date.now();
      refreshedDay = today();
      refreshAll({ silent: true }).catch(() => {});
    },
    onAccount: refreshUser,
    onState: (s) => frame()?.setLive(s),
  }, { events: ['links'] });
  offerNotifications();
  // What was left pending offline goes up first: fetched before it, the server's
  // state undid on screen (and in the copy) what had not been uploaded yet.
  // Then the tasks of every list, in the background, so that without signal it
  // does not depend on which ones were opened that day.
  uploadPending().catch(() => {}).finally(() => prefetchAll().catch(() => {}));
}

/**
 * What follows the store while Tasks is mounted (each subscription answers how
 * to stop it, which unmount() does).
 */
function followStore() {
  return [
    // The notice says how many changes are left to upload, so it has to be redrawn
    // when that count changes, not only when the tasks change.
    onQueueChange(() => notify('main')),
    // Inside Cronum Work's app on a phone, its reminders and the number on its icon follow the
    // tasks (phone.js); anywhere else this does nothing.
    subscribe(() => { if (state.user) schedulePhoneSync(); }),
    // Drawn once per turn, whatever was asked on the way, and kept while a finger is down or Work has it put away.
    (drawing = drawChanges(subscribe, render, { held: () => pointerDown || paused })).stop,
    subscribe(followView),
    // The question to the server (offline.js) found it again: the same as the browser's `online`.
    onSignal((online) => { if (online) back(); }),
  ];
}

/* -------------------------------- render ---------------------------------- */

/*
 * Redrawing while the finger is on the screen destroys the element being
 * touched and the browser swallows that click (you had to tap twice). While a
 * pointer is pressed we keep what is pending and draw it on release. The same
 * while Cronum Work has Tasks' window put away (pause): drawn when it is back.
 */
let pointerDown = false;
let drawing = null;        // drawChanges (util.js): what is waiting to be drawn
let paused = false;

const flushDeferred = () => drawing?.flush();

function watchPointer(signal) {
  document.addEventListener('pointerdown', () => { pointerDown = true; }, { capture: true, signal });
  const releasePointer = () => {
    if (!pointerDown) return;
    pointerDown = false;
    // After the "click" that follows the pointerup, so as not to break it either.
    setTimeout(flushDeferred, 0);
  };
  document.addEventListener('pointerup', releasePointer, { capture: true, signal });
  document.addEventListener('pointercancel', releasePointer, { capture: true, signal });
}


/* ------------------------------- UI events -------------------------------- */

let lastView = { type: 'smart', key: 'today' };

/**
 * Tasks' own parts (parts.js), once drawn: theirs go with them, and what is on
 * the page (the document, the window) with `signal`.
 */
function wireInterface(signal) {
  watchPointer(signal);
  watchDetail(signal);
  wireAddBar();
  watchKeys(signal);
  watchRefresh(signal);
  watchSession(signal);
  suggestions.wire({ signal });
  askCategory.wire({ signal });
  wireViews({ signal });

  // A language changed by the kit (its changeLanguage says so with `app:language`).
  window.addEventListener('app:language', relabel, { signal });
  // In Cronum Work the language is the whole page's: the shell says when it changes.
  place.services?.language?.onChange?.((lang) => {
    if (lang && lang !== currentLanguage()) setLanguage(lang).catch(() => {});
  }, { signal });
  // On its own page the theme follows the system's while it is "system"; in Work the shell does.
  if (!place.embedded) followSystemTheme('tasks', { signal });
}

/**
 * The detail panel closes when tapping outside.
 *
 * It has no scrim like the side menu —on purpose: that way the list can still
 * be seen while a task is edited—, and without a scrim there was nothing to
 * catch the tap next to it. You had to look for the ✕, which is exactly what
 * nobody does.
 *
 * Tapping another task does not close: it lets that one open, which is what
 * was intended. Nor do the suite's own layers (its bar, menus, Settings,
 * dialogs and notices): they are over the task, not next to it. In Cronum Work,
 * nor does a tap in another window: it is not next to the task either.
 */
function watchDetail(signal) {
  document.addEventListener('pointerdown', (e) => {
    if (place.embedded && !place.root.contains(e.target)) return;
    if (!state.detailTaskId) return;
    if (e.target.closest('[data-part="detail"]')) return;  // inside the panel itself
    if (e.target.closest('#modal-root')) return;    // dialogs, menus and the quantity editor
    if (e.target.closest('.task-row')) return;      // switching task, not closing
    if (e.target.closest('.kit-bar, .kit-menu, .kit-settings-page, .kit-toasts, .kit-banners, dialog')) return;
    openDetail(null);
  }, { capture: true, signal });
}

/**
 * What the sidebar's search (the kit's, frame.js) looks for, told by the kit as every module's is
 * (`onSearch`: a moment after the last key, from the first letter, at once with Enter): something
 * opens its results, nothing goes back to the view the search left. The kit empties it with Escape
 * and, on a phone, closes the drawer on Enter so the results show.
 */
function searchFor(text) {
  const query = text.trim();
  if (query) {
    if (state.view.type !== 'search') lastView = state.view;
    openSearch(query);
  } else if (state.view.type === 'search') {
    settleBeforeLeaving();
    state.view = lastView;
    notify('sidebar', 'main');
    loadTasks();
  }
}

function wireAddBar() {
  // Explicit Enter: some mobile keyboards do not trigger the implicit submit.
  $('#add-task-input').addEventListener('keydown', (e) => {
    if (suggestions.handleKey(e)) return;
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      $('#add-task-form').requestSubmit();
    }
  });

  $('#add-task-input').addEventListener('input', (e) => suggestions.refresh(e.target.value.trim()));
  $('#add-task-input').addEventListener('focus', (e) => {
    if (!e.target.value.trim()) suggestions.refresh('');
  });
  $('#suggest-btn').addEventListener('click', () => {
    if (suggestions.isOpen()) suggestions.close();
    else { $('#add-task-input').focus(); suggestions.refresh($('#add-task-input').value.trim()); }
  });

  $('#add-task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#add-task-input');
    const title = input.value.trim();
    const target = addTarget();
    if (!title || !target) return;
    const { list, extra } = target;
    input.value = '';
    // The focus is taken back HERE, inside the tap that launched the submit, and
    // not at the end: on the iPhone, a `focus()` after waiting for the server no
    // longer counts as a gesture by the person and the keyboard does not come
    // back up. Tapping the "Add" button takes the focus off the field, so without
    // this you had to tap it again to type the next thing.
    input.focus();
    suggestions.close();
    try {
      // "3 aubergines" or "200g ham" are saved with their quantity.
      const parsed = parseQuantity(title, list.settings);
      // If a category is pinned with the button next to it, it is the one that
      // counts: it was chosen a moment ago and on purpose.
      const pinned = pinnedCategoryOf(list.id);
      const created = await addTask(list.id, {
        ...parsed,
        ...(pinned != null ? { item_category_id: pinned } : {}),
        ...extra,
      });
      // Landed without a category in a list that asks: where does it go?
      askCategory.ask(created);
      // From a dynamic view the task goes to another list: it is worth saying which.
      if (state.view.type !== 'list') {
        toast(t('app.addedTo', { list: `${list.icon || ''} ${list.name}`.trim() }));
        await loadTasks({ silent: true });
      } else {
        const area = $('#task-area');
        if (list.settings.completed_position !== 'inline' && !list.settings.group_by_item_category) {
          // It goes to where it has landed: the end, or the top if the list fills
          // from there. Always going down would leave what was just typed out of view.
          area.scrollTop = list.settings.new_task_position === 'top' ? 0 : area.scrollHeight;
        }
      }
    } catch (err) {
      toast(err.message, { error: true });
      input.value = title;
    }
    input.focus();
  });
}

/**
 * The keyboard's shortcuts: on its own page always, in Cronum Work while Tasks' window has the focus.
 * «/» to the search and «n» for a new task are the kit's frame's, the same in every module (suite-core 0.249.0, 0.285.0).
 */
function watchKeys(signal) {
  document.addEventListener('keydown', (e) => {
    if (!place.active) return;
    if (e.key === 'Escape') {
      // With a dialog in front, Escape is its own and nobody else's. It used to
      // close both things at once, and with the photo viewer it was very
      // noticeable: you closed the photo and found yourself looking at the list,
      // with the task closed along the way. The suite's Settings and dialogs too.
      if ($('#modal-root')?.children.length) return;
      if (document.querySelector('.kit-settings-page, dialog[open], .kit-menu')) return;
      // Then the question of where something goes, unless the suggestions (over
      // it) already took this Escape for themselves. Answered, the task open
      // stays: the kit's frame closes it with an Escape nobody answered, and it
      // listens after this (it is built after the mount wires this, shell.js).
      if (!e.defaultPrevented && askCategory.isOpen()) { e.preventDefault(); askCategory.close(); return; }
      closeSidebar();
      return;
    }
  }, { signal });
}


/* ------------------------- background refresh ----------------------------- */

// With the live channel open this is only a safety net; without it, it is the main route.
const REFRESH_MS = 15000;
// The safety net's gap with the channel open: what changes elsewhere comes by its notices, and a
// channel back after a gap resyncs by itself (onResync). Every minute it was a whole bootstrap and
// list read per open tab, for nothing.
const CONNECTED_REFRESH_MS = 10 * 60000;
let refreshing = false;
let lastRefresh = 0;
// The day of the last refresh: when it changes (midnight) the views that hang on it are read
// again at once, as the minute's polling did, without waiting for the safety net.
let refreshedDay = null;

async function backgroundRefresh() {
  if (refreshing || !state.ready) return;
  if (document.visibilityState !== 'visible') return;
  const minGap = isConnected() ? CONNECTED_REFRESH_MS : REFRESH_MS;
  const newDay = refreshedDay != null && refreshedDay !== today();
  if (!newDay && Date.now() - lastRefresh < minGap - 500) return;
  // Not under a finger: a row being swiped (the kit's swipe.js) or a task carried.
  const html = document.documentElement;
  if (html.hasAttribute('data-kit-swiping') || html.hasAttribute('data-kit-dragging')) return;
  // A dialog of Tasks' open (the kit's, in #modal-root): what it shows is not redrawn under it.
  if ($('#modal-root dialog[open]')) return;
  // Do not interrupt while typing in the detail panel.
  const active = document.activeElement;
  if (active && ['INPUT', 'TEXTAREA'].includes(active.tagName) && active.closest('[data-part="detail"]')) return;
  refreshing = true;
  lastRefresh = Date.now();
  refreshedDay = today();
  try {
    // Pending changes before the refresh, or it would draw them undone.
    await uploadPending().catch(() => {});
    await refreshAll({ silent: true });
  } catch { /* silent: the polling tries again */ }
  refreshing = false;
}

let refreshTimer = null;

function watchRefresh(signal) {
  refreshTimer = setInterval(backgroundRefresh, 5000);
  document.addEventListener('visibilitychange', () => {
    // Put away by Cronum Work's shell (pause): it is resume() that reads again, once, when the
    // window is shown; a page coming back to the foreground with another module on screen asked
    // Tasks' whole workspace and list for nothing.
    if (paused) return;
    if (document.visibilityState !== 'visible' || !state.ready) return;
    // Offline, the server is asked at once whether the signal is back.
    checkSignal();
    lastRefresh = 0;          // on coming back to the app, refresh now
    uploadPending().catch(() => {});
    backgroundRefresh();
    // The live channel drops when the phone sleeps.
    if (live && live.state === 'closed') live.reconnect();
  }, { signal });
  // The browser thinks the signal is back. Known to be gone, the server is asked
  // first, and back() follows if it answers.
  window.addEventListener('online', () => {
    // An invitation's buttons, greyed out without signal (views.js invitationCard), drawn again.
    notify('sidebar');
    if (state.offline) checkSignal();
    else back();
  }, { signal });
  // The browser knows the signal went: offline now, as if a request had found none (the banner
  // shows at once and nothing waits for the server), and asked again now and then until it answers.
  window.addEventListener('offline', () => signalLost(), { signal });
  // An invitation's buttons are greyed out (views.js invitationCard).
  window.addEventListener('offline', () => notify('sidebar'), { signal });
}

/**
 * The signal is back. What is pending goes before the refresh: otherwise the
 * server's state would be fetched and would trample on screen what has not
 * been uploaded yet.
 */
async function back() {
  if (!state.ready) return;
  lastRefresh = 0;
  await uploadPending().catch(() => {});
  backgroundRefresh();
  live?.reconnect();
}

/* --------------------------------- start ---------------------------------- */

const signInApp = () => ({ ...APP, tagline: t('app.tagline') });

/**
 * Tasks drawn into `root`: the whole page on its own (boot.js, `ctx` null), or a
 * window of Cronum Work's one-document shell, whose `ctx` gives the window's
 * route, focus, theme and language (place.js). Resolves once Tasks has started
 * (signed in first, when nobody is), with what the shell needs to put it away,
 * keep it still while hidden and take it to a route.
 */
export async function mount(root, ctx = null) {
  const signal = placeIn(root, ctx);
  buildParts(root);
  firstViewDrawn = false;
  pointerDown = false;
  drawing = null;
  paused = false;
  lastRefresh = 0;
  refreshedDay = null;
  if (place.params.has('settings')) asked.fromAddress();
  const following = followStore();
  sidebarDrag = initSidebarDrag();
  wireInterface(signal);
  // On the phone the keyboard covers the lower part of the screen (the kit fits the frame to
  // what it leaves, boot.js). The add bar is at the bottom of the screen, so a tap on it focuses
  // without the slide: then the frame only has to shrink, and the bar sits on the keyboard.
  focusOnTap($('#add-task-input'));
  place.watch((route) => openRoute(route), { signal });

  const mounted = {
    title: () => viewTitle(),
    open: (route) => openRoute(route),
    /**
     * Put away: hidden, or a column of the shell resized or a window moved (`{ resizing: true }`).
     * The second draws itself to the new width and asks nothing again: everything read again at
     * the end of every resize was two requests per gesture, with nothing changed.
     */
    pause: ({ resizing = false } = {}) => {
      if (resizing) return;
      paused = true;
      clearInterval(refreshTimer);
      refreshTimer = null;
      // What a date field of the open task shows is saved, as when the app goes to the background.
      flushDateFields('hidden');
    },
    /** Before signing out (the shell): what was ticked or typed a moment ago, saved, and the queue sent while there is a signal. */
    flush: async () => {
      settleNow();
      flushDateFields('hidden');
      await uploadPending().catch(() => {});
    },
    resume: ({ resizing = false } = {}) => {
      if (resizing && !paused) return;
      paused = false;
      if (!refreshTimer) refreshTimer = setInterval(backgroundRefresh, 5000);
      flushDeferred();
      // With the live channel open, what changed while it was put away came by it: a shell before
      // Work 0.109.0 gives a paused module its notices as they come (refreshFor read them), and
      // Work 0.109.0 holds them and sends one onResync right after this resume() if any came
      // (suite-core architecture.md §21.6). Reading everything here too read it twice on coming
      // back. The safety net and a new day the timer still reads,
      // within 5 s. Without the channel (offline, or still reconnecting) at once, as before.
      if (isConnected()) return;
      lastRefresh = 0;
      backgroundRefresh();
    },
    unmount: () => {
      // What was ticked or picked a moment ago is the person's: sent before Tasks goes.
      settleNow();
      flushDateFields('close');
      clearInterval(refreshTimer);
      refreshTimer = null;
      following.forEach((stop) => stop());
      // A repaint left waiting for a finger or for resume() has nothing to draw in any more (its stop()).
      drawing = null;
      pointerDown = false;
      live?.stop();
      live = null;
      stopOfflineBanner();
      taskDrag?.destroy();
      taskDrag = null;
      sidebarDrag?.destroy();
      sidebarDrag = null;
      // The kit's menus (the sidebar's +, a list's «…») hang from the page's body: one open goes too.
      closeMenu();
      dropFrame();
      stopAsking();
      leavePlace();
      asked.ask(null);
      firstViewDrawn = false;
      root.replaceChildren();
      root.classList.remove('detail-open');
    },
  };

  try {
    await start();
  } catch (err) {
    // A window that could not start leaves nothing behind in the page that keeps going (on its
    // own page the error is the page's, as it always was).
    if (place.embedded) mounted.unmount();
    throw err;
  }
  return mounted;
}

/** What starting Tasks always was: the language, the copy kept here, and who is signed in. */
async function start() {
  // `?fresh` is what an update leaves in the address to skip the cache: on its own page only.
  if (!place.embedded) tidyAddress();
  drawIcons(place.root);
  // The sign-in screen speaks the language saved in this browser (the browser's
  // own the first time); the account's own comes right after signing in.
  await loadLanguage(savedLanguage()).catch(() => {});
  // In Cronum Work the shell has painted the page's theme, and has the one notice of a new version.
  if (!place.embedded) {
    applyTheme();
    watchVersion();
  }
  // The link of a confirmation mail (/?verify=…): confirmed on opening the app.
  confirmEmailFromLink();
  // The copy and the queue kept on this device, before anything reads them.
  await startOffline().catch(() => {});

  // The person signed in last, drawn from the copy at once; otherwise the server first, as always.
  const drawnFromCopy = await startFromCopy().catch(() => false);

  if (!drawnFromCopy) {
    try {
      const { user } = await API.me();
      rememberUser(user);
      await startApp(user);
    } catch (err) {
      // Without signal, who was signed in last time and their lists, from the copy:
      // the sign-in screen made the offline copy unreachable just when it matters,
      // in a shop with no coverage. The session is checked again with the signal.
      // The same when the server stumbles (a 502 while it restarts): only a 401 means signing in.
      const passing = err instanceof NoConnectionError || (err instanceof ApiError && err.status >= 500);
      const copy = passing ? readCache('workspace')?.value : null;
      // In Cronum Work the shell knows who is signed in: someone else's copy isn't drawn for them,
      // not even until the signal is back; Tasks starts again when it is.
      const host = place.services?.user?.();
      const someoneElse = copy?.user && !drawableFor(copy.user.id, host?.id);
      if (someoneElse) {
        toast(err.message, { error: true });
        const stop = onSignal((back) => { if (back) { stop(); place.reload(); } });
      } else if (copy?.user) {
        await startApp(copy.user).catch((again) => toast(again.message, { error: true }));
      } else {
        if (!(err instanceof ApiError && err.status === 401)) toast(err.message, { error: true });
        // The suite's sign-in: the provider's page, or the form with its second step,
        // a forgotten password and the links of an invitation.
        const user = await signIn({ app: signInApp(), config: await API.authConfig().catch(() => null), root: place.root });
        rememberUser(user);
        await startApp(user);
      }
    }
  }
}
