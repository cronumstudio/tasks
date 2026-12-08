/**
 * What Tasks' data is, for copies of an account or of the whole install
 * (suite/portability.js): Settings → "Download my data" / "Import data", the
 * admin's copy of everything at /admin, and `node scripts/data.js`.
 *
 * The tables go in the order their rows are created on import; each reference
 * says which table (or account) it points at, and the suite translates them
 * all to the new ids. What people see —the numbers of tasks and steps (nº),
 * dates, order, the trash, the history of suggestions— is plain data, copied
 * as it is: a list keeps its numbers wherever it goes.
 *
 * A person's copy takes their lists with everything in them, whoever added it;
 * what is shared with other people stays (their lists shared with you, your
 * shares), and is counted. The whole install's copy keeps the shares, since
 * both people come along.
 */
import {
  get, run, IN_IDS, idList, normalizeSettings, normalizeUserPrefs, prefsForStorage, MAX_UNIT_LENGTH,
} from './db.js';
import { badRequest } from './suite/http.js';
import { MAX_PER_TASK } from './attachments.js';
import { parseTemplateCategories } from './templates.js';
import { handOverSharedLists, passingOn, TASKS_PREFS } from './store.js';
import { ownLists } from './plans.js';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Tasks' preferences hold ids of lists and groups: the default list, and where
 * each list shared with the person sits in their sidebar. Those are
 * translated to the new ones; what points at lists that didn't come (someone
 * else's in a person's copy, a list deleted long ago) is dropped, and what the
 * account already had here stays. The rest of Tasks' keys travel as they were,
 * except the units new lists start with, which are kept only when the person
 * chose their own (prefsForStorage): the app reads preferences through
 * normalizeUserPrefs, a copy doesn't rewrite them. Of what this gives, the suite
 * keeps Tasks' keys alone (TASKS_PREFS): the language, the zone and the other
 * modules' keys of the row stay as the account has them.
 */
function remapPrefs(prefs, { ids, current }) {
  const copy = isObject(prefs) ? prefs : {};
  // Only entries the app itself would accept, before translating them.
  const clean = normalizeUserPrefs(copy);
  const known = normalizeUserPrefs(isObject(current) ? current : {});
  const group = {};
  for (const [list, groupId] of Object.entries(clean.shared_lists_group)) {
    const to = ids('lists', list);
    // null keeps it in "Shared with me", as it means there.
    if (to != null) group[to] = groupId === null ? null : ids('list_groups', groupId);
  }
  const order = {};
  for (const [list, index] of Object.entries(clean.shared_lists_order)) {
    const to = ids('lists', list);
    if (to != null) order[to] = index;
  }
  const defaultList = clean.default_list_id != null ? ids('lists', clean.default_list_id) : null;
  return prefsForStorage({
    ...copy,
    default_list_id: defaultList ?? known.default_list_id,
    shared_lists_group: { ...known.shared_lists_group, ...group },
    shared_lists_order: { ...known.shared_lists_order, ...order },
  });
}

/**
 * A list's settings as the app keeps them: read through normalizeSettings, as every screen reads
 * them, and stored so. A copy is a file anyone can write: a unit of megabytes,
 * or keys the app never made, reached everyone the list was shared with. The defaults when they
 * can't be read.
 */
function keepSettings(text) {
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return JSON.stringify(normalizeSettings(isObject(parsed) ? parsed : {}));
}

/**
 * What the app's screens accept (api.js, store.js), so a copy can't bring
 * more: a copy is a file anyone can write, and a list's name reaches everyone
 * it is shared with. Longer text is cut; a colour without its shape is left
 * out, and the column's default takes its place.
 */
const COLOR = /^#[0-9a-fA-F]{6}$/;
const NAMED = { name: 80, icon: 8, color: COLOR };
/** A day as the app stores one (http-utils.js dateOrNull). */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** An instant: ISO, as the app stores one (instantOrNull), or the SQLite stamp older rows have (zoned-time.js storedInstant). */
const INSTANT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
/**
 * A task's columns the app only ever writes in these shapes (api.js, store.js createTask): a
 * `due_date: "0"` counted as overdue for ever, in the summary and the agenda.
 * The unit is cut as normalizeQuantity cuts it; a device's name for a task has its own shape.
 */
const TASK_LIMITS = {
  title: 500, notes: 10000, created_via: 40, updated_via: 40, repeat_rule: 200,
  priority: /^(?:none|low|medium|high)$/, due_date: DAY, my_day_date: DAY, remind_at: INSTANT,
  unit: MAX_UNIT_LENGTH, client_ref: /^[\w-]{8,64}$/, owner_since: INSTANT,
};

export const TASKS_DATA = {
  tables: {
    list_groups: { refs: { user_id: 'users' }, limits: NAMED },
    // Settings are JSON the app reads through normalizeSettings: kept as it leaves them (keepSettings).
    lists: {
      refs: { owner_id: 'users', group_id: 'list_groups', deleted_by: 'users' },
      clean: (row) => ({ ...row, settings: keepSettings(row.settings) }),
      // Since when it is its owner's (store.js sweep): an instant; a far date would hold it for ever.
      // Its public page's link never travels (the suite leaves it out of every copy): imported, a
      // list is not public until its owner turns it on there.
      limits: { ...NAMED, owner_since: INSTANT },
    },
    list_shares: { refs: { list_id: 'lists', user_id: 'users' } },
    // A list offered by email, waiting under the address it went to (1.124.3, list-sharing.js).
    // Who made it (migration 19): whoever else has the list sees its address masked (store.js).
    tasks_address_offers: {
      refs: { list_id: 'lists', invited_by: 'users' },
      limits: { email: 200, permission: /^(?:view|edit)$/ },
    },
    list_notifications: { refs: { list_id: 'lists', user_id: 'users' } },
    item_categories: { refs: { list_id: 'lists' }, limits: { ...NAMED, name: 60 } },
    // Called tasks and task_files until 1.53.0: copies made before keep coming in.
    tasks_tasks: {
      was: ['tasks'],
      refs: {
        list_id: 'lists', item_category_id: 'item_categories', created_by: 'users', updated_by: 'users', deleted_by: 'users',
        assigned_to: 'users', completed_by: 'users',
      },
      limits: TASK_LIMITS,
      // How it repeats travels (JSON, read through readRepeat, which drops what it doesn't
      // understand); the next one a completion made doesn't: it is only for taking that one back
      // on the device where it was ticked, and an id into the copy would point anywhere.
      omit: ['repeated_as'],
    },
    subtasks: { refs: { task_id: 'tasks_tasks' }, limits: { title: 300 } },
    // The remembered keys travel as stored. A copy made before the key rules changed carries
    // keys the app no longer computes for a few titles (ligatures, a leading amount): that only
    // costs the ranking of those suggestions. Re-keying here would reject the whole import when
    // two rows of a list collapse into the same key, and `clean` cannot merge them.
    item_history: { refs: { list_id: 'lists', item_category_id: 'item_categories' }, limits: { title: 500, item_key: 500 } },
    tasks_task_files: {
      was: ['task_files'],
      refs: { task_id: 'tasks_tasks', user_id: 'users', deleted_by: 'users' },
      file: { path: 'path', folder: 'user_id', feature: 'attachments' },
    },
    // A person's own category templates (1.62.0): their categories are JSON the app reads
    // through parseTemplateCategories, stored again the way it leaves them.
    tasks_category_templates: {
      refs: { user_id: 'users' },
      clean: (row) => ({ ...row, categories: JSON.stringify(parseTemplateCategories(row.categories)) }),
      limits: { name: 80 },
    },
    // What an import from another app brought in, by its id there (migration 21, import.js): it
    // travels, so the same import into the copy's account doesn't bring its tasks in twice. What
    // it points at and didn't come (a task moved into someone else's list) arrives empty, and the
    // import takes that row as never seen.
    tasks_import_refs: {
      refs: { user_id: 'users', group_id: 'list_groups', list_id: 'lists', task_id: 'tasks_tasks' },
      limits: { source: 32, ref: 64 },
    },
  },
  users: {
    columns: ['avatar_color'],
    limits: { avatar_color: COLOR },
    // Tasks' keys of the one users.prefs (store.js): a copy brings in only those, ids translated.
    prefs: TASKS_PREFS,
    remap: remapPrefs,
  },
  /**
   * Someone's own import can't take them past the lists their plan allows, nor past the storage
   * it allows with the copy's photos counted (the suite checks both, with the rows already in).
   */
  planLimit: { feature: 'lists.max', count: ownLists },
  /** Nor with more attachments on a task than one can upload to it. */
  check({ user }) {
    const crowded = get(`SELECT f.task_id FROM tasks_task_files f JOIN tasks_tasks t ON t.id = f.task_id
      JOIN lists l ON l.id = t.list_id WHERE l.owner_id = ? GROUP BY f.task_id HAVING COUNT(*) > ? LIMIT 1`,
    user.id, MAX_PER_TASK);
    if (crowded) throw badRequest('too_many_files', { max: MAX_PER_TASK });
  },
  /**
   * Every row in, before it is committed. Someone's own copy brings no offers by email: shares
   * don't travel in it, and a copy is a file anyone can write, so thousands of offers went
   * round the brake an invitation has (share-brake.js) to every account with those addresses.
   * Only the whole install's copy keeps them, as it keeps the shares.
   */
  after({ rows, mode }) {
    if (mode !== 'account') return;
    const offers = rows('tasks_address_offers');
    if (offers.length) run(`DELETE FROM tasks_address_offers WHERE id IN ${IN_IDS}`, idList(offers));
  },
  /** Before someone erases or replaces their data (Settings → Your data): their shared lists pass to the people using them. */
  handOver: handOverSharedLists,
  /** What that would pass on, by name, for the question before "replace". */
  shared: passingOn,
};
