/**
 * Tasks' part of Cronum Work's sample data (suite-core sample-data.js): with one button in
 * Settings an account gets one example in every module, and with another it goes. There are two
 * to choose from (`example`): «Café Alba», someone opening a small café in about five weeks
 * (`cafe`), and «Ritmo», a small team shipping version 1.0 of a habit app in a month (`app`).
 * Here is what Tasks makes of each and how it takes it back. On its own, with no host, nothing
 * calls it.
 *
 * Both are told the same way (STORIES, one engine below): a group of their own with one list,
 * whose eight tasks show what a task can carry —a reminder, a star, My Day, notes, steps, a
 * priority, a day gone by, a repeat and one already done—, and the same home part (HOME): two
 * chores in the starter list of chores, one that repeats and one for today, and six things to buy
 * in the starter shopping list, each in its section (db.js SEED). A starter list the account no
 * longer has is made for the example, in its Home group (or in one made for it too); so is one
 * the account shares with someone, whose people would find the example in their own lists and
 * hear of it.
 *
 * Everything comes from Tasks' own paths (store.js createTask), so it is what the web would have
 * made, with its numbers, its live events and its rules. Two things are put back by hand: what
 * creating writes to a list's history (the suggestions of what was added before), so the example
 * leaves none there, and a starter list's switch the example had to turn on (My Day, dates), which
 * removing turns off again while nothing left in the list goes by it.
 *
 * Removing takes all of the example away, for good and not to the trash (Settings warns before):
 * every task it made, changed or not and wherever it is now, with the next ones its repeats made on
 * being completed (`repeated_as`), their steps and files; and its list and group with everything
 * in them, also what the person added or moved there, as the module's own deletion of a list
 * does: whoever it was shared with loses it and is told. Out of them, nothing else: the starter
 * lists keep the person's own tasks, and a list shared with the person that they filed in the
 * example's group is only taken out of it (it isn't theirs to delete).
 *
 * Synchronous, both, in the host's transaction and in the person's zone (suite-core
 * sample-data.js), so `today` and the zone are theirs. Every text comes from the catalogs, in the
 * language asked for: `sample.<example>.*` and `sample.home.*`, and `seed.*` for a starter list made
 * again.
 */
import {
  all, get, run, normalizeSettings, normalizeUserPrefs, prefsToStore, defaultUnits, seedShopping, SHOPPING_SETTINGS,
} from './db.js';
import { LANGUAGES, translator } from './i18n.js';
import { createTask, trashLists, purgeList } from './store.js';
import { deleteAttachmentsOf } from './attachments.js';
import { matchCategories } from './catalog.js';
import { itemKey, norm } from './text-utils.js';
import { publish } from './events.js';
import { suite } from './platform.js';
import { addDays, currentZone } from './suite/time.js';
import { zonedToInstant } from './zoned-time.js';
import { firstOnOrAfter } from '../public/js/repeat.js';
import { KIT_COLORS } from './suite/web/palette.js';

/* -------------------------------- the stories ------------------------------- */

const kitColor = (name) => KIT_COLORS.find((c) => c.name === name).hex;
const weekly = (day) => ({ every: 'week', interval: 1, days: [day], from: 'due' });

/**
 * Each example's group and list, as they look, and the list's tasks in their order, texts under
 * `sample.<example>.task.`. `due` is days from today; `remind` the hour of today's reminder, in the
 * person's zone; `steps` its steps, the first `stepsDone` ticked; `done` how many days ago it was
 * completed, mid-morning; `repeat` a rule whose first day is the first one from tomorrow on.
 * `anchor` names it for the other modules' things of the same part of the story (links.js).
 */
const STORIES = {
  cafe: {
    color: kitColor('brown'), groupIcon: '☕', listIcon: '☕',
    tasks: [
      { title: 'electrician', notes: 'electricianNotes', due: 0, remind: [10, 0], important: true, myDay: true, anchor: 'electricity' },
      { title: 'insurance', due: -1, priority: 'high' },
      { title: 'buns', notes: 'bunsNotes', myDay: true },
      { title: 'tasting', notes: 'tastingNotes', due: 2, anchor: 'coffee' },
      { title: 'cups', due: 4, steps: ['cupsStep1', 'cupsStep2', 'cupsStep3'], stepsDone: 1 },
      { title: 'sign', due: 6, anchor: 'sign' },
      { title: 'countdown', repeat: weekly(1), anchor: 'social' },
      { title: 'machine', done: 1 },
    ],
  },
  app: {
    color: kitColor('steel'), groupIcon: '📱', listIcon: '🚀',
    tasks: [
      { title: 'review', notes: 'reviewNotes', due: 0, remind: [10, 0], important: true, myDay: true, anchor: 'login' },
      { title: 'certificate', due: -1, priority: 'high' },
      { title: 'releaseNotes', notes: 'releaseNotesNotes', myDay: true, anchor: 'release-notes' },
      { title: 'betaCall', notes: 'betaCallNotes', due: 2, anchor: 'beta' },
      { title: 'screenshots', due: 4, steps: ['screenshotsStep1', 'screenshotsStep2', 'screenshotsStep3'], stepsDone: 1, anchor: 'store' },
      { title: 'submit', due: 6 },
      { title: 'bugs', repeat: weekly(1) },
      { title: 'scope', done: 1 },
    ],
  },
};

/**
 * The home part, the same in both: what the starter chores get (texts `sample.home.`), one every
 * Sunday and one for today; and what the starter shopping list gets (`sample.home.item.`), with an
 * amount (in the list's first unit when none is named) and the catalog's section it belongs in
 * (catalog.js ids), found among the list's own sections.
 */
const HOME = {
  chores: [
    { title: 'plants', repeat: weekly(7) },
    { title: 'laundry', myDay: true },
  ],
  shopping: [
    { title: 'oatMilk', quantity: 2, section: 'dairy' },
    { title: 'coffeeBeans', quantity: 1, unit: 'kg', section: 'breakfast' },
    { title: 'bananas', quantity: 6, section: 'produce' },
    { title: 'bread', section: 'bakery' },
    { title: 'eggs', quantity: 12, section: 'dairy' },
    { title: 'cinnamon', section: 'seasonings' },
  ],
};

/** How the starter ones look (db.js SEED), for one made again because the account's is gone. */
const STARTER = {
  home: { name: 'seed.groups.home', color: '#4f5bd5', icon: '🏠' },
  shopping: { name: 'seed.lists.shopping', color: '#3aab5c', icon: '🛒' },
  chores: { name: 'seed.lists.chores', color: '#4f5bd5', icon: '🧹' },
};

/**
 * The switches a starter list may have off that its tasks of the example need, and what in that
 * list goes by each: while something left there does, removing leaves the switch on.
 */
const NEEDED = {
  in_my_day: 'SELECT 1 AS x FROM tasks_tasks WHERE list_id = ? AND deleted_at IS NULL AND my_day_date IS NOT NULL LIMIT 1',
  show_due_dates: `SELECT 1 AS x FROM tasks_tasks WHERE list_id = ? AND deleted_at IS NULL
    AND (due_date IS NOT NULL OR repeat_rule IS NOT NULL) LIMIT 1`,
};

/* ------------------------------- the account ------------------------------- */

/** What something of the starter set is called in every language: an account keeps its first one's. */
const namesOf = (key) => new Set(LANGUAGES.map((lang) => norm(translator(lang)(key))));

/**
 * One of the account's starter lists: theirs, not in the trash, called as the starter one is in any
 * language (or, for the shopping, set up as one: by sections, with amounts, with sections), the
 * oldest first. Not one shared with anyone, even only offered: the example would be in their lists.
 */
function starterList(userId, which) {
  const names = namesOf(STARTER[which].name);
  const lists = all(`SELECT * FROM lists l WHERE l.owner_id = ? AND l.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM list_shares s WHERE s.list_id = l.id) ORDER BY l.id`, userId);
  const named = lists.find((list) => names.has(norm(list.name)));
  if (named || which !== 'shopping') return named || null;
  return lists.find((list) => {
    const settings = normalizeSettings(list.settings);
    return settings.group_by_item_category && settings.show_quantities
      && get('SELECT 1 AS x FROM item_categories WHERE list_id = ? LIMIT 1', list.id);
  }) || null;
}

/** The account's Home group, found as its starter lists are. */
function homeGroup(userId) {
  const names = namesOf(STARTER.home.name);
  return all('SELECT * FROM list_groups WHERE user_id = ? AND deleted_at IS NULL ORDER BY id', userId)
    .find((group) => names.has(norm(group.name))) || null;
}

/* -------------------------------- making it -------------------------------- */

/** A group at the end of the person's, as the web's "New group" makes one. → its id. */
function newGroup(userId, { name, color, icon }) {
  const sortOrder = Number(get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM list_groups WHERE user_id = ?', userId).n);
  const id = Number(run('INSERT INTO list_groups (user_id, name, color, icon, sort_order) VALUES (?, ?, ?, ?, ?)',
    userId, name, color, icon, sortOrder).lastInsertRowid);
  publish({ type: 'group', userIds: [userId], by: userId });
  return id;
}

/**
 * A list at the end of the person's, in a group. Without the plan's count of lists (requireListRoom):
 * the example fits every account, Free included, as an account's first lists do (db.js). → its id.
 */
function newList(userId, { groupId, name, color, icon, settings }) {
  const sortOrder = Number(get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM lists WHERE owner_id = ?', userId).n);
  const id = Number(run('INSERT INTO lists (group_id, owner_id, name, color, icon, sort_order, settings) VALUES (?, ?, ?, ?, ?, ?, ?)',
    groupId, userId, name, color, icon, sortOrder, JSON.stringify(settings)).lastInsertRowid);
  publish({ type: 'list', userIds: [userId], by: userId });
  return id;
}

/**
 * The example's list's settings: the person's own for a new list (as the web makes one), with
 * everything its tasks carry switched on, and as a list of tasks, not of the shopping.
 */
function storySettings(userId, locale) {
  const defaults = normalizeUserPrefs(get('SELECT prefs FROM users WHERE id = ?', userId)?.prefs, locale).list_defaults;
  return normalizeSettings({
    ...defaults,
    show_notes: true,
    show_due_dates: true,
    show_reminders: true,
    show_priority: true,
    show_subtasks: true,
    in_important: true,
    in_my_day: true,
    group_by_item_category: false,
    show_quantities: false,
    assign_tasks: false,
  });
}

/** A list's settings as stored, read: what a switch is written over, the rest left as it is. */
function storedSettings(list) {
  try { return JSON.parse(list.settings || '{}') || {}; } catch { return {}; }
}

/**
 * Turns on a starter list's switches its tasks of the example need, only those, written over what
 * the list has: → one item per switch turned on, for removing to turn it off again.
 */
function allowIn(list, keys, userId) {
  const off = keys.filter((key) => !normalizeSettings(list.settings)[key]);
  if (!off.length) return [];
  const stored = storedSettings(list);
  for (const key of off) stored[key] = true;
  run('UPDATE lists SET settings = ? WHERE id = ?', JSON.stringify(stored), list.id);
  publish({ type: 'list', listId: list.id, by: userId });
  return off.map((key) => ({ type: 'setting', id: `${list.id}-${key}` }));
}

/**
 * `create()` without what it writes to the list's history: the row of that title as it was before,
 * or none. The example's titles would come back as suggestions in the person's lists for good.
 */
function withoutHistory(listId, title, create) {
  const key = itemKey(title);
  const before = get('SELECT * FROM item_history WHERE list_id = ? AND item_key = ?', listId, key);
  const made = create();
  if (before) {
    run(`UPDATE item_history SET title = ?, item_category_id = ?, uses = ?, last_used = ?, quantity = ?, unit = ?
         WHERE id = ?`, before.title, before.item_category_id, before.uses, before.last_used, before.quantity, before.unit, before.id);
  } else {
    run('DELETE FROM item_history WHERE list_id = ? AND item_key = ?', listId, key);
  }
  return made;
}

/** An SQLite datetime('now') of an instant: how created_at and updated_at are written. */
const sqliteTime = (date) => date.toISOString().replace('T', ' ').slice(0, 19);

/** A wall-clock time of a day in the person's zone, as an instant. */
const at = (day, [hour, minute]) => {
  const [y, m, d] = day.split('-').map(Number);
  return zonedToInstant(y, m, d, hour, minute, currentZone());
};

/**
 * One task of the example, made by createTask in `listId`, `t` giving its texts from under `keys`
 * (`sample.cafe.task.`, `sample.home.item.`…). → its id.
 */
function addTask(listId, userId, spec, { t, keys, today, sortOrder = null, section = null }) {
  const title = t(`${keys}${spec.title}`);
  const data = { title };
  if (spec.notes) data.notes = t(`${keys}${spec.notes}`);
  if (spec.due != null) data.due_date = addDays(today, spec.due);
  if (spec.repeat) {
    data.repeat = spec.repeat;
    data.due_date = firstOnOrAfter(spec.repeat, addDays(today, 1));
  }
  // At that hour of today even when it has gone by: the task shows it, as one already sent (below).
  const remindAt = spec.remind ? at(today, spec.remind) : null;
  if (remindAt) data.remind_at = remindAt.toISOString();
  if (spec.priority) data.priority = spec.priority;
  if (spec.important) data.important = true;
  if (spec.myDay) data.my_day = true;
  if (spec.steps) data.subtasks = spec.steps.map((step) => t(`${keys}${step}`));
  if (spec.quantity != null) data.quantity = spec.quantity;
  if (spec.unit) data.unit = spec.unit;
  if (section != null) data.item_category_id = section;
  if (sortOrder != null) data.sort_order = sortOrder;
  const id = withoutHistory(listId, title, () => createTask(listId, userId, data).id);

  if (spec.stepsDone) {
    run('UPDATE subtasks SET done = 1 WHERE task_id = ? AND sort_order < ?', id, spec.stepsDone);
  }
  // A reminder whose time has gone is marked as sent: the sweep would push it at once (reminders.js).
  if (remindAt && remindAt.getTime() <= Date.now()) {
    run('UPDATE tasks_tasks SET reminded_at = ? WHERE id = ?', new Date().toISOString(), id);
  }
  // Completed some days ago, mid-morning, by the person; and made before that.
  if (spec.done) {
    const completed = at(addDays(today, -spec.done), [10, 30]);
    const made = new Date(completed.getTime() - 2 * 86400e3);
    run(`UPDATE tasks_tasks SET done = 1, completed_at = ?, completed_by = ?, created_at = ?, updated_at = ?
         WHERE id = ?`, completed.toISOString(), userId, sqliteTime(made), sqliteTime(completed), id);
  }
  return id;
}

/**
 * The section of the list a thing to buy goes in, as the app places it: the one its title had last
 * time (the history: a catalog product has the catalog's), else the list's own for that section of
 * the catalog (matchCategories), else none, as anything new.
 */
function sectionFor(listId, title, sectionId, locale) {
  const remembered = get(`SELECT h.item_category_id AS id FROM item_history h JOIN item_categories c ON c.id = h.item_category_id
    WHERE h.list_id = ? AND h.item_key = ?`, listId, itemKey(title));
  if (remembered) return remembered.id;
  const sections = all('SELECT id, name FROM item_categories WHERE list_id = ? ORDER BY sort_order, id', listId);
  for (const [entry, section] of matchCategories(sections, locale)) {
    if (entry.id === sectionId) return section.id;
  }
  return null;
}

const item = (type, id) => ({ type, id: String(id) });

/**
 * Makes the example `example` (STORIES) for `userId`, in `locale`, its days around `today`.
 * → { items: [{ type, id }], anchors: { name: { type, id } } }
 */
function seed({ userId, locale, today, example }) {
  const story = Object.hasOwn(STORIES, example) ? STORIES[example] : null;
  if (!story) throw new Error(`unknown example: ${example}`);
  const t = translator(locale);
  const items = [];
  const anchors = {};

  // The example's group and its one list.
  const groupId = newGroup(userId, { name: t(`sample.${example}.group`), color: story.color, icon: story.groupIcon });
  items.push(item('group', groupId));
  const listId = newList(userId, {
    groupId, name: t(`sample.${example}.list`), color: story.color, icon: story.listIcon, settings: storySettings(userId, locale),
  });
  items.push(item('list', listId));
  story.tasks.forEach((spec, i) => {
    const id = addTask(listId, userId, spec, { t, keys: `sample.${example}.task.`, today, sortOrder: i });
    items.push(item('task', id));
    if (spec.anchor) anchors[spec.anchor] = item('task', id);
  });

  // A starter list that isn't there any more is made again, in the Home group: the account's, or
  // one made for the example the first time one is needed.
  let home = null;
  const homeId = () => {
    if (home) return home;
    const found = homeGroup(userId);
    if (found) {
      home = found.id;
    } else {
      home = newGroup(userId, { name: t(STARTER.home.name), color: STARTER.home.color, icon: STARTER.home.icon });
      items.push(item('group', home));
    }
    return home;
  };
  const starter = (which, settings) => {
    const found = starterList(userId, which);
    if (found) return found;
    const id = newList(userId, {
      groupId: homeId(), name: t(STARTER[which].name), color: STARTER[which].color, icon: STARTER[which].icon,
      settings: normalizeSettings({ ...settings, units: defaultUnits(locale) }),
    });
    // Set up as the starter one is: the supermarket's sections and products (db.js seedShopping).
    if (which === 'shopping') seedShopping(id, locale);
    items.push(item('list', id));
    return get('SELECT * FROM lists WHERE id = ?', id);
  };

  const chores = starter('chores', {});
  items.push(...allowIn(chores, ['in_my_day', 'show_due_dates'], userId));
  for (const spec of HOME.chores) items.push(item('task', addTask(chores.id, userId, spec, { t, keys: 'sample.home.', today })));

  const shopping = starter('shopping', SHOPPING_SETTINGS);
  for (const spec of HOME.shopping) {
    const section = sectionFor(shopping.id, t(`sample.home.item.${spec.title}`), spec.section, locale);
    items.push(item('task', addTask(shopping.id, userId, spec, { t, keys: 'sample.home.item.', today, section })));
  }
  return { items, anchors };
}

/* ------------------------------- taking it away ----------------------------- */

/**
 * Destroys some tasks for good, as the trash's purge does (store.js purgeTask), wherever they are:
 * their files from the disk first (the rows go by cascade, steps too), their links told, and each
 * list once. A task done whose next one goes no longer points at it.
 */
function purgeTasks(ids, userId) {
  if (!ids.length) return;
  const lists = new Set(ids.map((id) => get('SELECT list_id FROM tasks_tasks WHERE id = ?', id)?.list_id).filter(Boolean));
  deleteAttachmentsOf(ids);
  for (const id of ids) {
    run('DELETE FROM tasks_tasks WHERE id = ?', id);
    run('UPDATE tasks_tasks SET repeated_as = NULL WHERE repeated_as = ?', id);
  }
  for (const listId of lists) publish({ type: 'task', listId, by: userId });
  for (const id of ids) suite.links?.changed('task', id);
}

/**
 * Takes away all that the seed made (`items`) and all that is in its list and group now.
 * → { removed: [{ type, id }] }: every one of them, also those already gone.
 */
function remove({ userId, items }) {
  const idsOf = (type) => items.filter((entry) => entry.type === type).map((entry) => Number(entry.id));

  // Its tasks wherever they are now, changed or not, each with the next ones its completions made.
  // Only the person's: the example makes every task as theirs, and its repeats keep who made it.
  const doomed = new Set();
  for (const id of idsOf('task')) {
    for (let next = id; next != null && !doomed.has(next);) {
      const task = get('SELECT id, repeated_as FROM tasks_tasks WHERE id = ? AND created_by = ?', next, userId);
      if (!task) break;
      doomed.add(task.id);
      next = task.repeated_as;
    }
  }
  purgeTasks([...doomed], userId);

  // The starter lists' switches it turned on, off again while nothing left there goes by them.
  for (const { id } of items.filter((entry) => entry.type === 'setting')) {
    const [listId, key] = [Number(id.split('-')[0]), id.slice(id.indexOf('-') + 1)];
    const list = get('SELECT * FROM lists WHERE id = ? AND owner_id = ?', listId, userId);
    if (!list || !NEEDED[key] || !normalizeSettings(list.settings)[key] || get(NEEDED[key], list.id)) continue;
    const stored = storedSettings(list);
    stored[key] = false;
    run('UPDATE lists SET settings = ? WHERE id = ?', JSON.stringify(stored), list.id);
    publish({ type: 'list', listId: list.id, by: userId });
  }

  // Its lists, and every list of the person's in its groups, with all in them, as their owner
  // deletes one: to the trash, telling whoever had it, and out of it (store.js). A list of someone
  // else's in one of its groups, or one shared with the person that they filed there, only leaves it.
  const groups = all(`SELECT id FROM list_groups WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`,
    userId, JSON.stringify(idsOf('group'))).map((g) => g.id);
  const inGroups = all(`SELECT id, owner_id FROM lists WHERE group_id IN (SELECT value FROM json_each(?))`, JSON.stringify(groups));
  const ungrouped = inGroups.filter((list) => list.owner_id !== userId).map((list) => list.id);
  for (const id of ungrouped) run('UPDATE lists SET group_id = NULL WHERE id = ?', id);
  const lists = all(`SELECT id, deleted_at FROM lists WHERE owner_id = ? AND id IN (SELECT value FROM json_each(?))`, userId,
    JSON.stringify([...new Set([...idsOf('list'), ...inGroups.filter((list) => list.owner_id === userId).map((list) => list.id)])]));
  const live = lists.filter((list) => !list.deleted_at).map((list) => list.id);
  if (live.length) trashLists(live, userId);
  for (const list of lists) purgeList(list.id, userId);
  if (ungrouped.length) publish({ type: 'list', userIds: [userId], by: userId });

  const user = get('SELECT prefs FROM users WHERE id = ?', userId);
  const prefs = normalizeUserPrefs(user?.prefs);
  const filed = Object.entries(prefs.shared_lists_group).filter(([, group]) => groups.includes(group));
  if (filed.length) {
    for (const [listId] of filed) delete prefs.shared_lists_group[listId];
    run('UPDATE users SET prefs = ? WHERE id = ?', prefsToStore(user.prefs, prefs), userId);
  }

  // Its groups, empty now.
  for (const id of groups) run('DELETE FROM list_groups WHERE id = ?', id);
  if (groups.length) publish({ type: 'group', userIds: [userId], by: userId });

  return { removed: items.map((entry) => item(entry.type, entry.id)) };
}

/** What module.js hands a host as `sampleData`. */
export const sampleData = { seed, remove };
