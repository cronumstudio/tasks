/**
 * A list's public page: a link its owner turns on, which shows the list to whoever opens it,
 * without an account and read only (public/shared.html). It shows what the list is for someone
 * looking from outside: its name and look, whose it is, what is still to do in the list's own
 * order (in its sections, when it is grouped), with each task's steps, its date and its star as
 * the list shows them, and the last tasks done, with how many there are.
 *
 * What it never shows: a task's notes, its photos and files, its reminders, My Day, whom a task is
 * for or who added or changed it, anyone of the list but the name its owner shows, nor any other
 * list or group of theirs. The link is a long random token (the page's only key): turned off, it
 * stops working at once; turned on again, it is a new one, so whoever had the old link no longer
 * sees it. Only the list's owner turns it on, never the people it is shared with.
 *
 * Publishing is the common feature `publish`, which every plan of Cronum Work has (Free too), asked
 * again each time the page is served; an owner whose account is switched off shows nothing either.
 * Embedding it in another site (`shared.html?p=…&embed=1` in an iframe, which any site may frame:
 * module.js `embeds`) is `embed`, Pro's: the page asks with `embed=1` whenever it is in a frame,
 * and for an owner whose plan doesn't embed the server says no (403 `embed_not_allowed`), so
 * framing the plain link doesn't do it either. Embedded, it carries no mark.
 *
 *   GET    /api/lists/:id/public    read it, never turning it on   → { url, since, embed } (url null when off)
 *   POST   /api/lists/:id/public    turn it on (or read it, if on) → { url, since, embed }
 *   DELETE /api/lists/:id/public    turn it off                    → { ok: true }
 *   GET    /api/public/:token[?embed=1] the page's data, for anyone → { list, sections, tasks, done }
 */
import { get, all, run, normalizeSettings, IN_IDS, inBatches } from './db.js';
import { forbidden } from './http-utils.js';
import { listAccess, requireUser } from './auth.js';
import { publicUrl, sortTasks, listItemCategories } from './store.js';
import { savedLanguage } from './i18n.js';
import { publish } from './events.js';
import { suite } from './platform.js';
import { createPublicPage } from './suite/public-page.js';

/** How many of its open tasks the page brings: a long list shows its first ones, and says how many more. */
export const PUBLIC_TASKS = 500;
/** How many of the tasks done it brings, the latest first: the rest are only counted. */
export const PUBLIC_DONE = 20;

/**
 * The mechanics, the suite's (public-page.js): the token, on and off, the plan's `publish` asked
 * again when it is served, an owner switched off, `embed`, the owner's name. Everyone in the list
 * hears it turned on or off (its link shows in the list's head).
 */
export const page = createPublicPage({
  // Turning it on and off goes in /admin › Activity; read when written. Older kits ignore it.
  audit: { record: (entry) => suite.audit?.record(entry) },
  kind: 'list',
  module: 'tasks',
  db: { get, run },
  entitlements: suite.entitlements,
  table: 'lists',
  // Called later, never while store.js (which imports this file for hand-overs) is loading.
  publicUrl: (token) => publicUrl(token),
  // In the trash nobody reaches it; restored, the same link works again.
  find: (token) => get('SELECT * FROM lists WHERE public_token = ? AND deleted_at IS NULL', token),
  changed: (list, userId) => publish({ type: 'list', listId: list.id, by: userId }),
});

/** The list, if `userId` is its owner: whoever it is shared with sees it, but may not publish it. */
function ownList(userId, listId) {
  const { list, permission } = listAccess(listId, userId);
  if (permission !== 'owner') throw forbidden('list_owner_only_public');
  return list;
}

/** Turns the page on, for its owner; on already, the same link. And whether their plan embeds it in other sites. */
export const openPublic = (userId, listId) => page.open(userId, ownList(userId, listId));

/**
 * How the page is, for its owner, without changing it: the dialog reads it so, since a POST would
 * turn on again a page switched off from another device while this one hadn't heard yet.
 */
export const readPublic = (userId, listId) => page.read(userId, ownList(userId, listId));

/** Turns it off: the link stops working. */
export function closePublic(userId, listId) {
  page.close(userId, ownList(userId, listId));
}

/**
 * What the page shows of the list whose token this is; 404 for one nobody has (or turned off).
 * `embed: true` is the page in another site's frame, which only an owner with `embed` gets.
 */
export const publicView = (token, { embed = false } = {}) => viewOf(page.serve(token, { embed }));

/** What the page shows of a list the suite found showable (page.serve). */
function viewOf({ row: list, owner, name }) {
  const settings = normalizeSettings(list.settings);
  const lang = savedLanguage(owner) ?? undefined;

  // What is still to do, in the order the list has (its sort, by its owner's language when by name).
  const open = sortTasks(all(
    'SELECT * FROM tasks_tasks WHERE list_id = ? AND deleted_at IS NULL AND done = 0', list.id,
  ), settings, { lang });
  const shown = open.slice(0, PUBLIC_TASKS);
  // Its sections, when the list is grouped by them, in the order the list gives them; only the
  // ones with something to do in them.
  const sections = settings.group_by_item_category
    ? listItemCategories(list.id, lang).filter((c) => shown.some((task) => task.item_category_id === c.id))
    : [];
  const inSection = new Set(sections.map((c) => c.id));
  // Each task's steps, done last, as the list shows them (store.js serializeTasks): all at once.
  const steps = new Map();
  if (settings.show_subtasks && shown.length) {
    for (const step of inBatches(shown.map((task) => task.id), (batch) => all(
      `SELECT task_id, title, done FROM subtasks WHERE task_id IN ${IN_IDS} ORDER BY done, sort_order, id`, batch,
    ))) {
      if (!steps.has(step.task_id)) steps.set(step.task_id, []);
      steps.get(step.task_id).push({ title: step.title, done: Boolean(step.done) });
    }
  }

  // What was done, the latest first, unless the list keeps it out of sight.
  const showsDone = settings.completed_position !== 'hidden';
  const done = showsDone ? all(
    `SELECT title, completed_at FROM tasks_tasks WHERE list_id = ? AND deleted_at IS NULL AND done = 1
     ORDER BY completed_at DESC, id DESC LIMIT ?`, list.id, PUBLIC_DONE,
  ) : [];
  const doneCount = showsDone
    ? Number(get('SELECT COUNT(*) AS n FROM tasks_tasks WHERE list_id = ? AND deleted_at IS NULL AND done = 1', list.id).n)
    : 0;

  return {
    list: {
      name: list.name, icon: list.icon ?? null, color: list.color ?? null,
      // The name its owner shows, or none: never their username, the start of their email.
      owner: name,
      open_count: open.length, done_count: doneCount,
    },
    sections: sections.map((c) => ({ id: c.id, name: c.name, icon: c.icon ?? null, color: c.color ?? null })),
    // A task as the list shows it: its title, its star, and its date, amount and steps where the
    // list shows those. Never its notes, files, reminders, My Day, nor whom it is for or by.
    tasks: shown.map((task) => ({
      title: task.title,
      important: Boolean(task.important),
      due_date: settings.show_due_dates ? task.due_date || null : null,
      quantity: settings.show_quantities && task.quantity != null ? Number(task.quantity) : null,
      unit: settings.show_quantities ? task.unit || null : null,
      section: inSection.has(task.item_category_id) ? task.item_category_id : null,
      subtasks: steps.get(task.id) ?? [],
    })),
    done: done.map((task) => ({ title: task.title, completed_at: task.completed_at || null })),
  };
}

export function publicRoutes(api, { id }) {
  page.routes(api, {
    path: '/api/lists/:id/public',
    user: requireUser,
    id,
    own: (userId, listId) => ownList(userId, listId),
    view: viewOf,
  });
}
