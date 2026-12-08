/**
 * Push notices about activity in shared lists.
 *
 * The basic rule: only the **other** people with access to the list are told,
 * never whoever made the change, and only if they have notices turned on for
 * that list and some subscribed device.
 *
 * Changes are grouped for a few seconds before sending: if someone dictates
 * five things to the shopping list, one notice arrives ("added 5 items"), not
 * five.
 *
 * Each notice is written in its recipient's language: the one they saved in
 * their settings (`prefs.lang`) or, without it, the one of the device that is
 * subscribed (`push_subscriptions.lang`, from the browser; a phone's from the
 * app), or English. The devices of a notice are grouped by language and each
 * group gets its own delivery. The texts are the catalog's (`push.notice.*`), never pieces glued
 * in code, so each language orders its words as it should.
 */
import { all, get, run, normalizeSettings } from './db.js';
import { suite } from './platform.js';
import { listMembers } from './events.js';
import { savedLanguage, negotiateLanguage, translator } from './i18n.js';
import { sharePush } from './suite/share-mail.js';
import { createNoticeGroups } from './suite/notice-groups.js';

/** Whether notices can be sent: the suite's push (suite/push.js, modules.push). */
const pushEnabled = () => Boolean(suite.push);

const GROUP_MS = 25000;        // grouping window

/* --------------------------- preferences per list -------------------------- */

/** Does this person want notices from this list? Yes by default. */
export function wantsNotifications(listId, userId) {
  const row = get('SELECT enabled FROM list_notifications WHERE list_id = ? AND user_id = ?',
    listId, userId);
  return row ? !!row.enabled : true;
}

export function setNotifications(listId, userId, enabled) {
  run(
    `INSERT INTO list_notifications (list_id, user_id, enabled) VALUES (?, ?, ?)
     ON CONFLICT (list_id, user_id) DO UPDATE SET enabled = excluded.enabled`,
    listId, userId, enabled ? 1 : 0,
  );
  return enabled;
}

/** State of the notices of every visible list, to draw it in the interface. */
export function notificationPrefs(userId) {
  const rows = all('SELECT list_id, enabled FROM list_notifications WHERE user_id = ?', userId);
  const out = {};
  for (const row of rows) out[row.list_id] = !!row.enabled;
  return out;
}

/* ------------------------------- recipients ------------------------------- */

/**
 * Every device a person gets notices on, through the suite's
 * `push.subscriptionsOf()`: the browsers subscribed to Web Push and the phones
 * with Cronum Work's app (rows with `native: true`), so someone who only has
 * the app is reached too. Only asked with push on (`suite.push`).
 */
export function subscriptionsOf(userId) {
  return suite.push.subscriptionsOf([userId]);
}

/**
 * The devices of one person, grouped by the language their notice is written
 * in: the person's saved choice if they made one, else the language of the
 * device (it may be a region, "es-ES"), else English. → Map(lang → subscriptions)
 *
 * Someone with the app on a phone has all their devices in one language (their
 * choice, else the phone's): the suite adds a person's phones to every delivery
 * that carries one of their browsers, so devices split across two languages
 * would ring the phone twice.
 */
function addSubscriptionsByLanguage(userId, groups) {
  const user = get('SELECT prefs FROM users WHERE id = ?', userId);
  const chosen = savedLanguage(user);
  const devices = subscriptionsOf(userId);
  const phone = devices.find((device) => device.native);
  const theirs = phone ? negotiateLanguage([chosen, phone.lang]) : null;
  for (const subscription of devices) {
    const lang = theirs ?? negotiateLanguage([chosen, subscription.lang]);
    if (!groups.has(lang)) groups.set(lang, []);
    groups.get(lang).push(subscription);
  }
}

/**
 * The devices of these people, by language, leaving out whoever has the
 * notices of this list turned off. → Map(lang → subscriptions)
 */
export function devicesOf(userIds, listId) {
  const groups = new Map();
  for (const userId of userIds) {
    if (!wantsNotifications(listId, userId)) continue;
    addSubscriptionsByLanguage(userId, groups);
  }
  return groups;
}

/**
 * Whom a task is for: the person it is assigned to, while its list
 * assigns tasks; otherwise null. With the switch off the assignment is kept
 * but means nothing, so turning it back on brings it back as it was.
 */
export function assigneeOf(task) {
  if (!task?.assigned_to) return null;
  const list = get('SELECT settings FROM lists WHERE id = ?', task.list_id);
  return list && normalizeSettings(list.settings).assign_tasks ? task.assigned_to : null;
}

/** Subscriptions of the people who must get the notice of this list, by language. */
function recipients(listId, actorId) {
  return devicesOf(listMembers(listId).filter((id) => id !== actorId), listId);
}

/**
 * Sends to a list of subscriptions and cleans up the ones that are no longer
 * good: the suite does it (expired ones are deleted, and those that fail three
 * times in a row). `payload` may be a function of the subscription, for what
 * differs between people (a reminder's badge). `options` go to the suite's
 * deliver() as they are (a reminder's `{ reminder: { id, at } }`); a suite-core
 * that doesn't know one of them ignores it. → { sent, gone, failed }
 */
export const deliver = (subscriptions, payload, options) => suite.push.deliver(subscriptions, typeof payload === 'function'
  ? (subscription) => withUrl(payload(subscription))
  : withUrl(payload), options);

const withUrl = (payload) => ({ ...payload, url: noticeUrl(payload) });

/**
 * Where tapping a notice takes you with the app closed: its list, and its task
 * when it has one (the suite's service worker opens `url`); without a list, the
 * app's address.
 */
function noticeUrl({ list_id: listId = null, task_id: taskId = null }) {
  if (!listId) return '/';
  return `/?list=${listId}${taskId ? `&task=${taskId}` : ''}`;
}

/* -------------------------------- grouping -------------------------------- */

/**
 * Body of the notice from what piled up, without the name of who did it ("added
 * 2 items: bread, milk"). Exported so it can be tested. `accumulated` is
 * `{ added, completed, deleted, examples }`.
 */
export function noticeText(accumulated, lang = 'en') {
  const t = translator(lang);
  const { added = 0, completed = 0, deleted = 0, examples = [] } = accumulated;

  const kinds = [
    added && { n: added, withNames: 'push.notice.addedNames', count: 'push.notice.added' },
    completed && { n: completed, withNames: 'push.notice.checkedNames', count: 'push.notice.checked' },
    deleted && { n: deleted, withNames: 'push.notice.deletedNames', count: 'push.notice.deleted' },
  ].filter(Boolean);
  if (!kinds.length) return '';

  // With few things they are quoted by name, which is more useful than a
  // number. And if all of them are going to be named, the number is redundant:
  // "added 2 items: bread, milk" says the same twice and takes room, which in a
  // notification is scarce.
  const names = examples.join(', ');
  const nameable = examples.length > 0 && examples.length <= 3;
  if (kinds.length === 1 && nameable && examples.length === kinds[0].n) {
    return t('push.notice.sentence', { parts: t(kinds[0].withNames, { names }) });
  }

  // If they are not all named (many, or one without a title), the number does inform.
  const counts = kinds.map(({ n, count }) => t(count, { n }));
  let parts = counts[0];
  if (counts.length === 2) parts = t('push.notice.joinTwo', { a: counts[0], b: counts[1] });
  if (counts.length === 3) parts = t('push.notice.joinThree', { a: counts[0], b: counts[1], c: counts[2] });
  const summary = t('push.notice.sentence', { parts });
  return nameable ? t('push.notice.withNames', { summary, names }) : summary;
}

/** The notice of what piled up under a list and whoever made the changes, to the others. */
async function sendGrouped(accumulated) {
  const list = get('SELECT id, name, icon FROM lists WHERE id = ? AND deleted_at IS NULL', accumulated.listId);
  const actor = get('SELECT display_name FROM users WHERE id = ?', accumulated.actorId);
  if (!list || !actor) return;

  const groups = recipients(accumulated.listId, accumulated.actorId);
  if (!groups.size) return;

  await Promise.all([...groups].map(([lang, subscriptions]) => deliver(subscriptions, {
    title: `${list.icon || '📋'} ${list.name}`,
    body: translator(lang)('push.notice.body', { name: actor.display_name, text: noticeText(accumulated, lang) }),
    tag: `lista-${list.id}`,          // the notices of a list replace each other
    list_id: list.id,
  })));
}

/**
 * The changes waiting, by list and whoever made them (suite-core notice-groups.js). What fails on a
 * device the suite's deliver logs itself, so a group that fails to go is let go without a word.
 */
const grouped = createNoticeGroups({ send: sendGrouped, delayMs: GROUP_MS, failed: () => {} });

/**
 * Notes a change to notify. It does not send right away: it waits a few
 * seconds in case more come, and sends a single summarised notice.
 * @param {'add'|'done'|'delete'} kind
 */
export function noteChange({ listId, actorId, kind, title }) {
  if (!pushEnabled() || !listId || !actorId) return;
  // If nobody else can receive it, there is nothing to pile up.
  if (!recipients(listId, actorId).size) return;

  grouped.add(`${listId}:${actorId}`, (accumulated = { listId, actorId, added: 0, completed: 0, deleted: 0, examples: [] }) => {
    if (kind === 'add') accumulated.added++;
    else if (kind === 'done') accumulated.completed++;
    else if (kind === 'delete') accumulated.deleted++;
    if (title && accumulated.examples.length < 4) accumulated.examples.push(title);
    return accumulated;
  });
}

/**
 * Immediate notice that someone has shared a list with you, in the kit's words for the four modules
 * of Cronum Work (suite-core sharePush: "Shared with you", "Ana shared the list “Shopping” with you"): with the invitation to answer, since a list shared
 * is open only once accepted.
 * One tag per list (`share-tasks-<id>`), so a second invitation doesn't cover the first on the
 * device, nor one of another module's.
 */
export async function notifyShare(listId, targetUserId, actorId) {
  if (!pushEnabled()) return;
  if (!wantsNotifications(listId, targetUserId)) return;
  const list = get('SELECT name, icon FROM lists WHERE id = ?', listId);
  const actor = get('SELECT display_name FROM users WHERE id = ?', actorId);
  const groups = new Map();
  addSubscriptionsByLanguage(targetUserId, groups);
  if (!list || !actor || !groups.size) return;
  await Promise.all([...groups].map(([lang, subscriptions]) => {
    return deliver(subscriptions, {
      ...sharePush({ t: translator(lang), kind: 'list', actor: actor.display_name, name: list.name }),
      tag: `share-tasks-${listId}`,
      // No list to go to: it cannot be opened until accepted, so tapping the
      // notice takes you to the app, which is where the invitation is.
    });
  }));
}

/**
 * Immediate notice to whoever a task was just assigned to, unless they
 * assigned it to themselves. Tapping it opens the task, like a reminder's.
 */
export async function notifyAssignment(task, assigneeId, actorId) {
  if (!pushEnabled() || !assigneeId || assigneeId === actorId) return;
  const groups = devicesOf([assigneeId], task.list_id);
  const list = get('SELECT name, icon FROM lists WHERE id = ?', task.list_id);
  const actor = get('SELECT display_name FROM users WHERE id = ?', actorId);
  if (!list || !actor || !groups.size) return;
  const where = list.icon ? `${list.icon} ${list.name}` : list.name;
  await Promise.all([...groups].map(([lang, subscriptions]) => deliver(subscriptions, {
    title: `📌 ${task.title}`,
    body: translator(lang)('push.assigned.body', { name: actor.display_name, list: where }),
    tag: `assigned-${task.id}`,
    list_id: task.list_id,
    task_id: task.id,
  })));
}

/** Sends what is waiting now, without waiting for the grouping window: for the tests and for stopping. */
export const flushPending = () => grouped.flushAll();
