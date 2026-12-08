/**
 * The database: the suite's handle (suite/db.js) —WAL, foreign keys,
 * transactions that nest, and app_meta for the installation's own settings—
 * opened by platform.js with Tasks' migrations (migrations.js) and then the
 * suite's. What is Tasks' own stays here: the numbers of tasks and steps, list
 * settings, each person's preferences, item categories and the lists every new
 * account starts with.
 *
 * What becomes stored data when something is created (the first lists of an
 * account, a list's default item categories, its units) is written in the
 * language of whoever creates it (`lang`, English by default), from the
 * catalogs' `seed.*` texts. Reading what is already stored never depends on a
 * language: a list without a `units` setting keeps the units it always had.
 */
import { suite } from './platform.js';
import { LANGUAGES, savedLanguage, negotiateLanguage, translator, fromCatalog } from './i18n.js';
import { catalogFor, matchCategories, isSharedKey } from './catalog.js';
import { itemKey, norm } from './text-utils.js';
import { knownTimeZone } from './suite/time.js';
import { inBatches as inSuiteBatches, personId } from './suite/db.js';
import { currentRequest } from './suite/request-scope.js';

export const { database } = suite;
export const { all, get, run, tx } = database;

/**
 * Many ids as a single value of a statement: `WHERE list_id IN ${IN_IDS}`,
 * with `idList(ids)` as its parameter. SQLite takes at most 32,766 variables
 * in a statement, so a list written with one `?` per id breaks past that many,
 * and some of these lists are the whole install's (the trash's clean-up).
 * SQLite still goes through the index, one id at a time.
 */
export const IN_IDS = '(SELECT value FROM json_each(?))';
export const idList = (ids) => JSON.stringify([...new Set((ids || []).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))]);

/**
 * The rows `query(idList(batch))` gives for many ids, read in batches of up
 * to 500 (`WHERE x IN ${IN_IDS}` in each): a fixed number of statements
 * however many ids there are, where one per id made a view of 300 tasks cost
 * hundreds of them on the one process that serves everyone. The suite's
 * inBatches, each batch handed over as one parameter.
 */
export const inBatches = (ids, query) => inSuiteBatches(ids, (_, batch) => query(idList(batch)));

/**
 * Someone's id as these figures read it (the suite's): a whole number, or 0
 * —no account is 0— for anything else, so an id that is no number finds
 * nothing instead of making SQLite refuse the query.
 */
export { personId };

/**
 * A figure of each person's, written once for one and for many: the
 * aggregates `select` (with their aliases) over `from`, by the column `who`
 * that says whose a row is.
 *
 *   of(userId)       → the row, for one account's dialog at Cronum Work's /admin
 *   ofMany(userIds)  → Map personId → row, for the admin's list of every account:
 *                      one statement per 500 ids (GROUP BY who), and only the
 *                      people who have rows
 *
 * One text for both, so the list and the dialog can't count differently.
 */
export function perPerson({ select, from, who }) {
  const one = `SELECT ${select} FROM ${from} WHERE ${who} = ?`;
  const many = `SELECT ${who} AS who, ${select} FROM ${from} WHERE ${who} IN ${IN_IDS} GROUP BY ${who}`;
  return {
    of: (userId) => get(one, userId),
    ofMany: (userIds) => new Map(inBatches([...userIds].map(personId), (ids) => all(many, ids))
      .map(({ who: id, ...row }) => [Number(id), row])),
  };
}

/**
 * Numbers what already existed, in order of creation.
 *
 * Everything is numbered, whether or not the list has the numbers turned on:
 * the number belongs to the task, and the setting only says whether it shows.
 * If they were handed out when the switch is turned on, everything old would
 * be left without a number and the badge would come out empty on exactly the
 * tasks that are talked about most.
 */
function numberExistingTasks() {
  // Only what was actually numbered counts: an empty list also has
  // next_task_number = 1, and the notice came out on every start.
  let numbered = 0;
  const unnumberedLists = all('SELECT id FROM lists WHERE next_task_number = 1');
  for (const list of unnumberedLists) {
    const tasks = all('SELECT id FROM tasks_tasks WHERE list_id = ? AND list_number IS NULL ORDER BY id', list.id);
    if (!tasks.length) continue;
    numbered += tasks.length;
    tx(() => {
      tasks.forEach((t, i) => run('UPDATE tasks_tasks SET list_number = ? WHERE id = ?', i + 1, t.id));
      run('UPDATE lists SET next_task_number = ? WHERE id = ?', tasks.length + 1, list.id);
    });
  }
  const tasksWithSteps = all(
    'SELECT DISTINCT task_id FROM subtasks WHERE task_number IS NULL',
  );
  for (const { task_id: taskId } of tasksWithSteps) {
    const steps = all('SELECT id FROM subtasks WHERE task_id = ? ORDER BY id', taskId);
    numbered += steps.length;
    tx(() => {
      steps.forEach((s, i) => run('UPDATE subtasks SET task_number = ? WHERE id = ?', i + 1, s.id));
      run('UPDATE tasks_tasks SET next_subtask_number = ? WHERE id = ?', steps.length + 1, taskId);
    });
  }
  if (numbered) {
    console.log('[db] migration: numbered the tasks and steps that already existed');
  }
}
numberExistingTasks();

/**
 * Leaves each list's counter above the highest number it already has.
 *
 * A counter below what has been handed out is a time bomb: it goes unnoticed
 * until, dozens of tasks later, a number comes out that was already given. It
 * happens if some task arrived carrying its number from another list, which is
 * what the code did before the move between lists was fixed.
 *
 * It is idempotent and cheap, so it runs at every start: there is no need to
 * know how it got crooked to put it straight.
 */
function alignNumberCounters() {
  const misaligned = all(
    `SELECT l.id, l.next_task_number AS counter, MAX(t.list_number) AS highest
     FROM lists l JOIN tasks_tasks t ON t.list_id = l.id
     WHERE t.list_number IS NOT NULL
     GROUP BY l.id
     HAVING l.next_task_number <= MAX(t.list_number)`,
  );
  for (const list of misaligned) {
    run('UPDATE lists SET next_task_number = ? WHERE id = ?', list.highest + 1, list.id);
    console.log(`[db] counter of list ${list.id}: ${list.counter} → ${list.highest + 1}`);
  }
  // The same inside each task, for the steps.
  const crookedTasks = all(
    `SELECT t.id, MAX(s.task_number) AS highest
     FROM tasks_tasks t JOIN subtasks s ON s.task_id = t.id
     WHERE s.task_number IS NOT NULL
     GROUP BY t.id
     HAVING t.next_subtask_number <= MAX(s.task_number)`,
  );
  for (const task of crookedTasks) {
    run('UPDATE tasks_tasks SET next_subtask_number = ? WHERE id = ?', task.highest + 1, task.id);
  }
}
alignNumberCounters();

/* ------------------------------ list settings ---------------------------- */

export const DEFAULT_SETTINGS = {
  show_due_dates: true,
  show_reminders: true,          // a task can remind at a time, with a push notice
  show_notes: true,
  show_subtasks: true,
  show_priority: true,
  completed_position: 'bottom', // bottom | hidden | inline
  default_sort: 'manual',       // manual | due_date | priority | alphabetical | created | created_asc | number
  new_task_position: 'bottom',  // where a new entry lands: bottom | top
  group_by_item_category: false, // group by product category
  ask_item_category: false,      // …and ask where what lands without one goes
  suggest_from_history: true,    // suggest what was added before
  // …only what matches what is being typed: tapping the empty field opens nothing
  suggest_only_typing: false,
  item_category_sort: 'manual',  // order of the sections: by hand | by name
  show_author: true,             // who added each thing, in shared lists
  assign_tasks: false,           // each task can be for someone who edits the list
  in_my_day: true,               // its tasks can go to My Day
  // …and what is left undone there moves on to tomorrow by itself, while its
  // owner carries My Day over (prefs.carry_over_my_day): off, this list doesn't.
  // A new name, so the old per-list switch (`carry_over_my_day`, off unless
  // chosen) is dropped on reading and every list follows the general one.
  carry_over: true,
  in_important: true,            // …and to Important
  show_quantities: false,        // quantity and unit on each entry
  allow_files: true,             // photos and PDFs can be attached to its tasks
  number_tasks: false,           // #nn badge on each task, so it can be quoted
  number_subtasks: false,        // …and on each step, with its own count
  // What a stored list WITHOUT a `units` setting has always had, so reading it
  // never changes meaning. New lists get the units of their language instead
  // (`defaultUnits`), written into their settings when they are created.
  units: ['ud', 'g', 'kg', 'ml', 'l', 'paq', 'lata', 'bote'],
};

/** How many different units a list admits and how long each one may be. */
export const MAX_UNITS = 24;
export const MAX_UNIT_LENGTH = 12;

/** Normalizes the list of units: no empty ones, no repeats, and capped. Without any, the legacy set. */
export function normalizeUnits(value) {
  if (!Array.isArray(value)) return [...DEFAULT_SETTINGS.units];
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    const unit = String(raw ?? '').trim().slice(0, MAX_UNIT_LENGTH);
    if (!unit || seen.has(unit.toLowerCase())) continue;
    seen.add(unit.toLowerCase());
    out.push(unit);
    if (out.length >= MAX_UNITS) break;
  }
  return out.length ? out : [...DEFAULT_SETTINGS.units];
}

/**
 * The units a new list starts with, in a language: unit, gram, kilogram,
 * millilitre, litre, pack, can, jar (the texts are `seed.units`, separated by
 * commas). English by default. Worked out once per language and again only
 * when a catalog file changes; each caller gets its own copy.
 */
export function defaultUnits(lang = 'en') {
  return [...fromCatalog('units', lang, (t) => {
    const text = t('seed.units');
    if (text === 'seed.units') return [...DEFAULT_SETTINGS.units];   // catalog without it
    return normalizeUnits(text.split(','));
  })];
}

const sameList = (a, b) => a.length === b.length && a.every((item, i) => item === b[i]);

/**
 * Whether these units are a proposal and not something a person chose: the set
 * of any language's defaults (`defaultUnits`) or the legacy one every list had
 * before there were languages. A person's own units are, by definition, any
 * other list. Compared as ordered lists, after the normalization they would
 * be stored with.
 */
function areProposedUnits(units) {
  const list = normalizeUnits(units);
  return sameList(list, DEFAULT_SETTINGS.units) || LANGUAGES.some((lang) => sameList(list, defaultUnits(lang)));
}

export const SETTING_ENUMS = {
  completed_position: ['bottom', 'hidden', 'inline'],
  default_sort: ['manual', 'due_date', 'priority', 'alphabetical', 'created', 'created_asc', 'number'],
  new_task_position: ['bottom', 'top'],
  item_category_sort: ['manual', 'alpha'],
};

/* ------------------------- preferences of each user ---------------------- */

/** What `prefs.lang` can be: the interface language, or 'auto' (follow the browser). */
export const USER_LANGUAGES = ['auto', ...LANGUAGES];

/** A time zone name the runtime knows ("Europe/Madrid"), in its canonical spelling, or null: suite-core time.js. */

export const DEFAULT_USER_PREFS = {
  // Interface language: 'auto' follows the browser; or en, es, fr, de.
  lang: 'auto',
  // The last language the browser resolved, reported by the web app: only for what runs without a browser (see userLanguage).
  lang_seen: null,
  // The browser's time zone ("Europe/Madrid"), reported by the web app the same way: a
  // reminder an assistant sets "for tomorrow at 9" is read in it (see reminders.js).
  tz: null,
  // List where the tasks created from a dynamic view (My Day, Important) go.
  // If it is null, the first list of their own is used.
  default_list_id: null,
  // Show the "Next 7 days" view in the sidebar.
  show_agenda_view: true,
  // Show the "Tomorrow" view, where the next day's My Day is prepared.
  show_tomorrow_view: true,
  // Leave out of the sidebar the smart views with nothing in them (the one in view stays).
  hide_empty_views: false,
  // What was planned for today in My Day and not done stays there tomorrow,
  // in the lists of one's own that don't switch it off (`carry_over`). On
  // unless turned off, so the accounts from before have it on too.
  carry_over_my_day: true,
  // The settings a new list is born with. It is a complete list-settings
  // object, the same one that can be touched later list by list. It lives in
  // the preferences of whoever creates and not in the list because it is a
  // habit of each person: someone who never uses dates wants them off from the
  // start, and repeating that in every new list is the work this saves.
  // Changing it touches no existing list.
  list_defaults: { ...DEFAULT_SETTINGS, units: [...DEFAULT_SETTINGS.units] },
  // Where each list that was shared with you goes: in which group of yours and
  // in which position within it. It goes here and not in the list because it
  // belongs to whoever looks, not to the list: its owner has it arranged their
  // own way and there is no reason to impose yours.
  shared_lists_group: {},
  shared_lists_order: {},
};

/**
 * @param raw   the stored preferences (JSON text or object)
 * @param lang  optional: when the person never chose units for new lists
 *              (`list_defaults` has no `units`, or has the defaults of some
 *              language, which is what an older save may have frozen there),
 *              the ones of this language are proposed instead of the legacy
 *              defaults. Without it, nothing changes: stored data reads exactly
 *              as it always did.
 */
export function normalizeUserPrefs(raw, lang = null) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { parsed = {}; }
  }
  if (!parsed || typeof parsed !== 'object') parsed = {};
  const placement = {};
  const rawPlacement = parsed.shared_lists_group;
  if (rawPlacement && typeof rawPlacement === 'object' && !Array.isArray(rawPlacement)) {
    for (const [list, group] of Object.entries(rawPlacement)) {
      if (!/^\d+$/.test(list)) continue;
      // null is a valid answer: it means "leave it in Shared with me".
      if (group === null) { placement[list] = null; continue; }
      if (Number.isInteger(group) && group > 0) placement[list] = group;
    }
  }
  const positions = {};
  const rawOrder = parsed.shared_lists_order;
  if (rawOrder && typeof rawOrder === 'object' && !Array.isArray(rawOrder)) {
    for (const [list, index] of Object.entries(rawOrder)) {
      if (!/^\d+$/.test(list)) continue;
      if (Number.isInteger(index) && index >= 0 && index < 500) positions[list] = index;
    }
  }
  // It goes through the same normalizer as a list's settings: it fills in what
  // is missing and throws away what it does not understand, so a half object
  // —or none— ends up being the factory values.
  const listDefaults = normalizeSettings(parsed.list_defaults);
  const storedUnits = parsed.list_defaults && typeof parsed.list_defaults === 'object' ? parsed.list_defaults.units : undefined;
  if (lang && !(Array.isArray(storedUnits) && !areProposedUnits(storedUnits))) {
    listDefaults.units = defaultUnits(lang);
  }
  return {
    lang: USER_LANGUAGES.includes(parsed.lang) ? parsed.lang : 'auto',
    lang_seen: LANGUAGES.includes(parsed.lang_seen) ? parsed.lang_seen : null,
    tz: knownTimeZone(parsed.tz),
    default_list_id: Number.isInteger(parsed.default_list_id) ? parsed.default_list_id : null,
    show_agenda_view: parsed.show_agenda_view !== false,
    show_tomorrow_view: parsed.show_tomorrow_view !== false,
    hide_empty_views: parsed.hide_empty_views === true,
    carry_over_my_day: parsed.carry_over_my_day !== false,
    list_defaults: listDefaults,
    shared_lists_group: placement,
    shared_lists_order: positions,
  };
}

/**
 * The preferences as they are written to `users.prefs`: the same ones, without
 * `list_defaults.units` when those are only a proposal (see `areProposedUnits`).
 * Units are stored only when the person chose their own, because a stored list
 * is read as a choice and never follows the language again: normalizing
 * preferences fills in the legacy units, and a screen that sends back the
 * settings it was shown (the proposal of its language) would freeze them.
 * Every writer of `users.prefs` goes through here. It does not change the
 * object it is given.
 */
export function prefsForStorage(prefs) {
  const out = { ...(prefs && typeof prefs === 'object' ? prefs : {}) };
  const defaults = out.list_defaults;
  if (defaults && typeof defaults === 'object' && !Array.isArray(defaults) && 'units' in defaults
    && (!Array.isArray(defaults.units) || areProposedUnits(defaults.units))) {
    const { units: _proposal, ...chosen } = defaults;
    out.list_defaults = chosen;
  }
  return out;
}

/**
 * The text `users.prefs` is saved as: what the row holds now, with Tasks' own
 * preferences on top, as prefsForStorage leaves them. In Cronum Work the row is
 * shared with the other modules (Projects, Next, Notes), each keeping its own
 * preferences in it, so the keys Tasks doesn't know are kept as they are instead
 * of being dropped. `prefs` is a whole set of Tasks' own (normalizeUserPrefs):
 * each of its keys replaces the stored one, so what prefsForStorage leaves out
 * of them stays out. What /api/me shows is still only Tasks' own.
 */
export function prefsToStore(stored, prefs) {
  let kept = stored;
  if (typeof stored === 'string') {
    try { kept = JSON.parse(stored); } catch { kept = {}; }
  }
  if (!kept || typeof kept !== 'object' || Array.isArray(kept)) kept = {};
  return JSON.stringify({ ...kept, ...prefsForStorage(prefs) });
}

/**
 * The supermarket's sections, the first ones a shopping list gets. What is
 * language-independent (icon, colour) is here; the name of each is
 * `seed.categories.<id>` in the catalogs, and what the names of the other
 * languages mean to the shopping catalog (catalog.js) is the same category, so
 * applying the catalog afterwards does not repeat any.
 */
const ITEM_CATEGORY_SEEDS = [
  { id: 'produce', name: 'seed.categories.produce', icon: '🍎', color: '#3aab5c' },
  { id: 'bakery', name: 'seed.categories.bakery', icon: '🥖', color: '#4f5bd5' },
  { id: 'butcher', name: 'seed.categories.butcher', icon: '🥩', color: '#c2407c' },
  { id: 'fish', name: 'seed.categories.fish', icon: '🐟', color: '#0f8bb2' },
  { id: 'dairy', name: 'seed.categories.dairy', icon: '🥛', color: '#2564cf' },
  { id: 'pantry', name: 'seed.categories.pantry', icon: '🥫', color: '#8a9a1f' },
  { id: 'frozen', name: 'seed.categories.frozen', icon: '🧊', color: '#0f8bb2' },
  { id: 'drinks', name: 'seed.categories.drinks', icon: '🥤', color: '#7b61c9' },
  { id: 'cleaning', name: 'seed.categories.cleaning', icon: '🧽', color: '#1b6b6b' },
  { id: 'hygiene', name: 'seed.categories.hygiene', icon: '🧼', color: '#c2407c' },
  { id: 'misc', name: 'seed.categories.misc', icon: '🛍️', color: '#5a6270' },
];

/**
 * The default item categories in a language: `{ id, name, icon, color }`.
 * Built once per language and again only when a catalog file changes; each
 * caller gets its own copy.
 */
export function defaultItemCategories(lang = 'en') {
  const categories = fromCatalog('categories', lang, (t) => ITEM_CATEGORY_SEEDS
    .map(({ id, name, icon, color }) => ({ id, name: t(name), icon, color })));
  return categories.map((category) => ({ ...category }));
}

/**
 * The sections a list set up for the shopping gets, in `lang` and in their
 * order: the supermarket's (above) and the catalog's that none of them stands
 * for, except the ones of a particular shop. The same `seedShopping` creates in
 * an empty list; the Supermarket template shows them before the list exists.
 */
export function shoppingSections(lang = 'en') {
  const basic = defaultItemCategories(lang).map((category, i) => ({ ...category, id: -1 - i }));
  const assigned = matchCategories(basic, lang);
  const extra = catalogFor(lang)
    .filter((entry) => !entry.onlyIfExists && !assigned.has(entry))
    .map(({ name, icon, color }) => ({ name, icon, color }));
  return [...basic.map(({ name, icon, color }) => ({ name, icon, color })), ...extra];
}

/**
 * Creates the default categories, in `lang`, in a list that has none. With
 * `keep` (normalized names, `norm`), only those: the ones taken off before
 * creating the list are not made.
 */
export function seedItemCategories(listId, lang = 'en', { keep = null } = {}) {
  const existing = get('SELECT COUNT(*) AS n FROM item_categories WHERE list_id = ?', listId).n;
  if (existing > 0) return 0;
  const categories = defaultItemCategories(lang).filter((cat) => !keep || keep.has(norm(cat.name)));
  categories.forEach((cat, i) => {
    run('INSERT INTO item_categories (list_id, name, color, icon, sort_order) VALUES (?, ?, ?, ?, ?)',
      listId, cat.name, cat.color, cat.icon, i);
  });
  return categories.length;
}

/**
 * Seeds the catalogue of usual supermarket products into a list's history,
 * in `lang` (the language of the request: category names and products are
 * written in it).
 *
 * The products come in with zero uses: that way what is really bought always
 * comes first, and each one can be forgotten like any other suggestion.
 *
 * The list's own categories are matched first (`matchCategories`: by exact
 * name and then by alias, in any language), so nothing is created twice; a
 * catalog section without an equivalent is added at the end, except the ones
 * of one particular shop (`onlyIfExists`), which are only filled.
 *
 * A catalog product is one thing in four languages (rows are [en, es, fr, de]),
 * so it is skipped when the history already stands for it, whatever the
 * language of this request: applying the catalog again after switching
 * language adds nothing. The history stands for a product when it has a row
 * (compared by `itemKey`) with
 *  - the product's name in the request language, whoever made the row; or
 *  - any of its four names, if the row has never been used: only the catalog
 *    makes those, so it is the catalog's own row from an earlier language; or
 *  - any of its other names, if no other product has that name too (see
 *    `isSharedKey`): the person typed "Apples" in a Spanish list, or a catalog
 *    row has been bought since and has uses now.
 * A name two products share ("Paprika": the bell pepper in German, the spice in
 * English) therefore counts only in the first two cases, so the person's own
 * "Paprika" is not taken for the other language's product.
 * A skipped product whose row (found in the first two ways) has no section yet
 * gets the catalog's one.
 *
 * With `keep` (normalized names), a section the list lacks is only created when
 * its name is there: a template's section taken off before creating the list
 * does not come back, and neither do its products.
 * Returns how many products came in.
 */
export function seedCatalog(listId, lang = 'en', { keep = null } = {}) {
  return tx(() => {
    const assigned = matchCategories(all('SELECT * FROM item_categories WHERE list_id = ?', listId), lang);
    // What the history knew before this call: products inserted below must not make
    // another product look known (a name can mean two things in two languages).
    const history = new Map(
      all('SELECT id, item_key, item_category_id, uses FROM item_history WHERE list_id = ?', listId)
        .map((row) => [row.item_key, row]),
    );

    let products = 0;
    let sort = Number(get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM item_categories WHERE list_id = ?', listId).n);
    for (const entry of catalogFor(lang)) {
      let target = assigned.get(entry);
      if (!target) {
        if (entry.onlyIfExists) continue;     // other people's sections are not invented
        if (keep && !keep.has(norm(entry.name))) continue;
        const { lastInsertRowid } = run(
          'INSERT INTO item_categories (list_id, name, color, icon, sort_order) VALUES (?, ?, ?, ?, ?)',
          listId, entry.name, entry.color, entry.icon, sort,
        );
        sort += 1;
        target = { id: lastInsertRowid };
      }
      entry.products.forEach((title, i) => {
        const key = itemKey(title);
        if (!key) return;
        const standing = [];
        for (const k of entry.productKeys[i]) {
          const row = history.get(k);
          if (!row) continue;
          const sure = k === key || row.uses === 0;
          if (sure || !isSharedKey(k)) standing.push({ row, sure });
        }
        if (standing.length) {
          for (const { row, sure } of standing) {
            if (!sure || row.item_category_id != null) continue;
            run('UPDATE item_history SET item_category_id = ? WHERE id = ?', target.id, row.id);
            row.item_category_id = target.id;
          }
          return;
        }
        // The column does not admit nulls, so "never used" is marked with an
        // impossible date: zero uses already sends it to the end of the order.
        products += run(
          `INSERT INTO item_history (list_id, item_key, title, item_category_id, uses, last_used)
           VALUES (?, ?, ?, ?, 0, '1970-01-01 00:00:00')
           ON CONFLICT (list_id, item_key) DO NOTHING`,
          listId, key, title, target.id,
        ).changes;
      });
    }
    return products;
  });
}

/** What a new list can be for (the web's dialog, `preset` in the API and the MCP). */
export const LIST_PRESETS = Object.freeze(['tasks', 'shopping']);

/**
 * What a list set up for the shopping starts with, the same whether it is the
 * one every new account gets, one started from the Supermarket template in the
 * web or created through the MCP (`preset: 'shopping'`): a tomato carries no date, no notes, no steps
 * and no priority, it is shown by sections and it keeps amounts. They are ordinary settings,
 * nothing is locked: there was a "simple" list type that forced them and
 * nobody could tell what it meant (gone in 1.14.0). The web's new-list
 * dialog shows the same values (SHOPPING_PRESET, modals.js).
 */
export const SHOPPING_SETTINGS = Object.freeze({
  completed_position: 'bottom',
  group_by_item_category: true,
  // "200 g ham" is read as an amount and a product, as the web promises.
  show_quantities: true,
  show_due_dates: false,
  show_notes: false,
  show_subtasks: false,
  show_priority: false,
});

/**
 * Sets a list up for the shopping, in `lang`: the supermarket's sections and
 * the catalog's everyday products in its suggestions, each in its section. The
 * catalog adds the sections it needs and the basic ones lack; the ones of a
 * particular shop (Pharmacy, Toys…) stay out. It is the only way the products
 * come in: a list that is not for the shopping never gets them.
 * Returns how many sections it has and how many products came in. `keep`, as
 * in seedItemCategories: only those sections, and only their products.
 */
export function seedShopping(listId, lang = 'en', { keep = null } = {}) {
  return tx(() => {
    seedItemCategories(listId, lang, { keep });
    const products = seedCatalog(listId, lang, { keep });
    const categories = get('SELECT COUNT(*) AS n FROM item_categories WHERE list_id = ?', listId).n;
    return { categories: Number(categories), products };
  });
}

/** Normalizes the settings JSON: fills in what is missing and discards what does not fit. */
export function normalizeSettings(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { parsed = {}; }
  }
  if (!parsed || typeof parsed !== 'object') parsed = {};
  const out = { ...DEFAULT_SETTINGS, units: [...DEFAULT_SETTINGS.units] };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (!(key in parsed)) continue;
    const value = parsed[key];
    if (key === 'units') out.units = normalizeUnits(value);
    else if (typeof DEFAULT_SETTINGS[key] === 'boolean') out[key] = Boolean(value);
    else if (SETTING_ENUMS[key]?.includes(value)) out[key] = value;
  }
  // My Day and Important used to be a single switch (`in_smart_views`, still in
  // lists saved back then). Whoever turned it off then wanted both off, so that
  // value rules as long as the new ones are not touched: otherwise turning
  // shopping off for their day would undo itself on update.
  if ('in_smart_views' in parsed) {
    if (!('in_my_day' in parsed)) out.in_my_day = Boolean(parsed.in_smart_views);
    if (!('in_important' in parsed)) out.in_important = Boolean(parsed.in_smart_views);
  }
  return out;
}

/* -------------------------------- seeding -------------------------------- */

// The names are keys of the catalogs (`seed.groups.*`, `seed.lists.*`).
const SEED = [
  {
    name: 'seed.groups.home', color: '#4f5bd5', icon: '🏠',
    lists: [
      {
        // Set up like any list started from the Supermarket template: its settings, its sections
        // and the everyday products in its suggestions (seedShopping).
        name: 'seed.lists.shopping', color: '#3aab5c', icon: '🛒', shopping: true,
        settings: SHOPPING_SETTINGS,
      },
      { name: 'seed.lists.chores', color: '#4f5bd5', icon: '🧹', settings: {} },
    ],
  },
  {
    name: 'seed.groups.work', color: '#2564cf', icon: '💼',
    lists: [
      { name: 'seed.lists.todo', color: '#2564cf', icon: '📋', settings: {} },
    ],
  },
];

/**
 * Creates example groups and lists for a newly created user, in `lang`
 * (English by default): their names, the sections and products of the
 * shopping list and the units of every list.
 */
export function seedUserContent(userId, lang = 'en') {
  const t = translator(lang);
  const units = defaultUnits(lang);
  SEED.forEach((group, gi) => {
    const { lastInsertRowid: groupId } = run(
      'INSERT INTO list_groups (user_id, name, color, icon, sort_order) VALUES (?, ?, ?, ?, ?)',
      userId, t(group.name), group.color, group.icon, gi,
    );
    group.lists.forEach((list, li) => {
      const { lastInsertRowid: listId } = run(
        'INSERT INTO lists (group_id, owner_id, name, color, icon, sort_order, settings) VALUES (?, ?, ?, ?, ?, ?, ?)',
        groupId, userId, t(list.name), list.color, list.icon, li,
        JSON.stringify(normalizeSettings({ ...list.settings, units })),
      );
      if (list.shopping) seedShopping(listId, lang);
    });
  });
}

/**
 * The language a new account starts in: the one saved in its preferences, else
 * the locale it was created with (the suite's `users.locale`), else the one of
 * the browser it is made from (the Accept-Language of the request that makes
 * it), else the installation's (English unless DEFAULT_LANGUAGE says otherwise).
 * A sign-up, the first sign-in through WorkOS and the suite's /admin say no
 * locale: without the browser's, everyone would start in the installation's.
 */
function accountLanguage(user) {
  return negotiateLanguage([
    savedLanguage(user),
    String(user?.locale ?? '').replace('_', '-'),
    currentRequest()?.req?.headers?.['accept-language'],
  ]);
}

// Every new account —the first administrator, one made in the admin panel,
// someone who signs in with WorkOS for the first time— starts with lists.
suite.accounts.whenCreated((user) => seedUserContent(user.id, accountLanguage(user)));

/**
 * A new account, through the suite's accounts (suite/accounts.js), which keep
 * their rules whoever calls: a valid username not taken, a password of the
 * suite's length. The avatar colour is Tasks' own.
 */
export function createUser({
  username, password = null, display_name: displayName, role = 'user', avatar_color: avatarColor = '#2564cf', email = null, locale = null,
}) {
  return tx(() => {
    const user = suite.accounts.create({ username, displayName: displayName || username, password, role, email, locale });
    run('UPDATE users SET avatar_color = ? WHERE id = ?', avatarColor, user.id);
    return get('SELECT * FROM users WHERE id = ?', user.id);
  });
}


