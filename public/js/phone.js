/**
 * Tasks inside Cronum Work's app on a phone: the app is a web view of the web,
 * and through the kit's bridge (suite-core web/native.js, 0.106.0) Tasks hands
 * it what only the phone can do well. The reminders of the next days, which the
 * phone schedules itself so they ring at their minute without a network, and
 * the number on the app's icon (what is overdue or due today). Both are sent
 * whole each time, on load and whenever the tasks change; the app replaces what
 * it had. With Tasks not on screen in Work (another module open, or none ever
 * opened Tasks), the shell's call to keep its copy up to date sends them too
 * (fresh.js): the app opens on whichever module, and before, the phone had
 * none until Tasks was opened.
 *
 * Outside the app nothing here runs: no request, no import, the page as always.
 * The bridge is imported only once the page looks like it is inside the app.
 */
import { api } from './api.js';
import { at } from '../suite/base.js';

/** How far ahead the app keeps the reminders (the server's UPCOMING_DAYS). */
export const REMINDER_DAYS = 7;
/** iOS keeps 64 local notifications per app: the soonest go, the rest in a later set. */
export const MAX_REMINDERS = 64;
const TITLE_MAX = 200;
const DAY_MS = 86400e3;

/**
 * Whether this page may be inside the app, told the way the kit's bridge tells
 * it (the user agent's `CronumWorkApp/…`, or `window.CronumNative` here or on
 * the top window of the same site), without loading anything.
 */
export function maybeInApp(win = globalThis.window) {
  try {
    if (!win) return false;
    if (/\bCronumWorkApp\//.test(String(win.navigator?.userAgent ?? ''))) return true;
    if (win.CronumNative) return true;
    return Boolean(win.top && win.top !== win && win.top.CronumNative);
  } catch {
    return false;   // a top window of another site: not the app's
  }
}

/**
 * The reminders the app is given, from the server's `{ id, list_id, title,
 * remind_at }`: those from `now` to `days` ahead, soonest first, at most
 * MAX_REMINDERS, each title on one line and trimmed, and where tapping one goes
 * (`link`: the kit's at() in the page, which puts it under the module's path in
 * Cronum Work). → [{ id, module, title, at, url }]
 */
export function reminderItems(reminders, { now = Date.now(), days = REMINDER_DAYS, link = (path) => path } = {}) {
  const from = now instanceof Date ? now.getTime() : Number(now);
  const until = from + days * DAY_MS;
  const items = [];
  for (const reminder of Array.isArray(reminders) ? reminders : []) {
    const when = Date.parse(reminder?.remind_at ?? '');
    const title = typeof reminder?.title === 'string' ? reminder.title.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX).trim() : '';
    if (reminder?.id == null || !title || !Number.isFinite(when) || when <= from || when > until) continue;
    items.push({
      id: reminder.id,
      module: 'tasks',
      title,
      at: new Date(when).toISOString(),
      url: link(`/?list=${reminder.list_id}&task=${reminder.id}`),
    });
  }
  items.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : Number(a.id) - Number(b.id)));
  return items.slice(0, MAX_REMINDERS);
}

let bridge = null;      // the kit's native.js once asked for
let sentBefore = '';    // what the app was last given in this page, so the same is not sent again
let timer = null;
let syncing = Promise.resolve();

const loadBridge = async () => {
  if (!bridge) bridge = await import('../suite/native.js');
  return bridge;
};

/**
 * Gives the app the reminders and the badge as they are now, when it can take
 * them. `get` asks the server: Tasks' client, or the kit's when Tasks is not on
 * screen (fresh.js, whose reason it is). One at a time, so an answer that comes
 * late never replaces a newer one.
 */
export function syncPhone({ get = (path) => api.get(path) } = {}) {
  const call = syncing.then(() => sync(get));
  syncing = call.catch(() => {});
  return call;
}

async function sync(get) {
  if (!maybeInApp()) return;
  const native = await loadBridge();
  if (!native.inApp()) return;
  const reminders = native.can('reminders');
  const badge = native.can('badge');
  if (!reminders && !badge) return;
  let data;
  try {
    data = await get(`/api/reminders?days=${REMINDER_DAYS}`);
  } catch {
    return;     // without a network the app keeps what it had; the next change tries again
  }
  const items = reminders ? reminderItems(data?.reminders, { link: at }) : null;
  const count = badge ? Math.max(0, Number(data?.due_count) || 0) : null;
  const now = JSON.stringify([items, count]);
  if (now === sentBefore) return;
  sentBefore = now;
  if (reminders) native.setReminders(items);
  if (badge) native.setBadge(count);
}

/** After a change: a moment's wait, so a burst of them makes one request. Nothing outside the app. */
export function schedulePhoneSync(delayMs = 1500) {
  if (!maybeInApp()) return;
  clearTimeout(timer);
  timer = setTimeout(() => { syncPhone().catch(() => {}); }, delayMs);
}
