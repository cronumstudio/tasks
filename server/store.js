import {
  all, get, run, tx, normalizeSettings, normalizeUserPrefs, IN_IDS, idList, inBatches, seedShopping,
  DEFAULT_USER_PREFS, prefsForStorage,
} from './db.js';
import { todayFor, currentZone, todayIn, zoneOf } from './suite/time.js';
import { shiftDays } from './zoned-time.js';
import {
  normalizeRepeat, readRepeat, reanchor, firstOnOrAfter, nextDue, dayShift, RepeatError, isComingDay, dayBefore,
} from '../public/js/repeat.js';
import { LANGUAGES, savedLanguage, languageFor } from './i18n.js';
import { listAccess, visibleListIds, canEditList } from './auth.js';
import { badRequest, notFound, stale } from './http-utils.js';
import { publish } from './events.js';
import { WORKOS } from './accounts.js';
import { planToShow, requireListRoom } from './plans.js';
import { suite } from './platform.js';
import { userSerializer } from './suite/prefs.js';
import { publicPageUrl } from './suite/public-page.js';
import { noteChange, notifyAssignment } from './notify.js';
import { itemKey, norm } from './text-utils.js';
import { ownership } from './ownership.js';
import { addressFor, createAddressOffers, directoryClosed } from './suite/sharing.js';
import { suggestedColor } from './suite/web/palette.js';
import {
  attachmentsOfTasks, deleteAttachmentsOf, trashedAttachments, attachmentCount,
  trashAttachment, trashAttachmentsOf, restoreAttachment, countLiveAttachments, deleteAttachment,
} from './attachments.js';

/* -------------------------------- dates ---------------------------------- */

/**
 * Today's date as YYYY-MM-DD, in the zone of whoever the request is for (suite-core
 * time.js: the suite runs each request and tool there), or the server's when it runs on its own.
 */
export const todayStr = (offsetDays = 0) => todayFor(null, offsetDays);

/**
 * The day noted in "My Day": `true` is today, `'tomorrow'` is tomorrow and
 * anything else clears it. Tomorrow is the same mark with another date, so
 * when the day changes the task shows up in My Day by itself, without anyone
 * moving it.
 */
const myDayDate = (value) => {
  if (value === 'tomorrow') return todayStr(1);
  return value ? todayStr() : null;
};

/* -------------------------------- colours -------------------------------- */

/**
 * The colour of a list or a group that arrives without one, as an assistant's
 * do through MCP: the first of the palette the person's own do not have yet,
 * what the web proposes (the kit's palette, suite/web/palette.js). They all came out blue.
 */
export const freeListColor = (userId) => suggestedColor(all('SELECT color FROM lists WHERE owner_id = ? AND deleted_at IS NULL', userId).map((r) => r.color));
export const freeGroupColor = (userId) => suggestedColor(all('SELECT color FROM list_groups WHERE user_id = ? AND deleted_at IS NULL', userId).map((r) => r.color));

/** Where a list's public page is (public-page.js): Tasks' address, which in a host is already its mount (…/tasks). */
export const publicUrl = (token) => publicPageUrl(suite.config.install.baseUrl, token);

/* ------------------------------ language order ---------------------------- */

const collators = new Map();

/**
 * How names are compared in a language: the way that language sorts them
 * (Spanish puts ñ after n…). Without a known language (the MCP, a script) the
 * server's default collation is used.
 */
function compareNames(lang) {
  const key = LANGUAGES.includes(lang) ? lang : '';
  if (!collators.has(key)) collators.set(key, new Intl.Collator(key || undefined, { sensitivity: 'base' }));
  return collators.get(key).compare;
}

/** The language a user saved in their settings, or null. */
const languageOfUser = (userId) => savedLanguage(get('SELECT prefs FROM users WHERE id = ?', userId));

/* ------------------------------- serializers ------------------------------ */

/** Someone else as the workspace tells them: their username only where everyone sees it (handleOf). */
export const publicUser = (u) => u && ({
  id: u.id,
  username: handleOf(u.username),
  display_name: u.display_name,
  avatar_color: u.avatar_color,
  role: u.role,
});

/**
 * Tasks' preferences in the one `users.prefs` (suite-core prefs.js): the suite
 * serves GET and PATCH /api/me with them, keeps the shared keys (lang,
 * lang_seen, tz) and leaves the other modules' keys of the row as they are.
 */
export const TASKS_PREFS = {
  defaults: DEFAULT_USER_PREFS,
  normalize: (raw) => normalizeUserPrefs(raw),
  merge(current, patch, { user }) {
    const merged = { ...current, ...patch };
    // The settings lists are born with are patched key by key: the tab sends only
    // the switch that was just touched, and normalizing a half object would send
    // everything else back to the factory values.
    if (patch.list_defaults && typeof patch.list_defaults === 'object') {
      const changes = { ...patch.list_defaults };
      // The units: a list is the person's own set; null puts them back on the
      // proposal of their language (nothing stored); anything else is ignored.
      const unsetUnits = changes.units === null;
      if ('units' in changes && !Array.isArray(changes.units)) delete changes.units;
      merged.list_defaults = { ...current.list_defaults, ...changes };
      if (unsetUnits) delete merged.list_defaults.units;
    }
    // The default list is only looked at when this patch brings one: a stored one
    // is left as it is, even if the person cannot write to that list right now (a
    // share downgraded or not yet accepted may well come back), because the readers
    // already fall back to their first list when it is not a usable one.
    if ('default_list_id' in patch && patch.default_list_id != null) {
      // What the person picks has to be a list they can write to.
      listAccess(Number(patch.default_list_id), user.id, { requireEdit: true });
      merged.default_list_id = Number(patch.default_list_id);
    }
    return merged;
  },
  // What the browser sees: the units proposed in the request's language, the default list resolved.
  view: (_prefs, { user, req }) => resolvePrefs(user, req ? languageFor(req, user) : undefined),
  // Units are stored only when the person chose their own (prefsForStorage).
  store: prefsForStorage,
};

/**
 * The account as its owner sees it: the suite's (`publicUser` with
 * `has_password`, `auth_provider`, `prefs`) and Tasks' own. With the request
 * (`{ req }`), the units new lists start with are proposed in its language;
 * without it, in the language the person saved, if any.
 */
const ownAccount = userSerializer(suite, {
  prefs: TASKS_PREFS,
  fields: (u) => ({
    avatar_color: u.avatar_color,
    plan: planToShow(u),
  }),
});
export const selfUser = (u, options) => ownAccount(u, options);

/**
 * Closed directory: in a host (Cronum Work), with an identity provider or with
 * sign-up open to others, whoever has an account is a stranger to most of the
 * rest. Each person sees only the people they share a list with —in either
 * direction— and to invite someone new their email has to be known.
 *
 * With local accounts the administrator makes, it is one household: everybody
 * knows each other and the full list is what makes choosing whom to share with
 * easy. The rule is the suite's (sharing.js directoryClosed), as in Projects;
 * the bootstrap says it (`directory`), and the share dialog goes by it.
 */
export const DIRECTORY_CLOSED = directoryClosed(suite);

/**
 * Someone's username as others are shown it: with WorkOS nobody's, they know each other by name;
 * with local accounts, theirs, as everyone picks people by it.
 */
const handleOf = (username) => (WORKOS ? null : username ?? null);

export function visibleUsers(userId) {
  if (!DIRECTORY_CLOSED) return all('SELECT * FROM users ORDER BY display_name');
  return all(
    `SELECT * FROM users WHERE id = :me
       OR id IN (SELECT s.user_id FROM list_shares s JOIN lists l ON l.id = s.list_id WHERE l.owner_id = :me AND s.accepted = 1)
       OR id IN (SELECT l.owner_id FROM lists l JOIN list_shares s ON s.list_id = l.id WHERE s.user_id = :me)
       OR id IN (SELECT other.user_id FROM list_shares mine JOIN list_shares other ON other.list_id = mine.list_id
                 WHERE mine.user_id = :me AND mine.accepted = 1 AND other.accepted = 1)
     ORDER BY display_name`,
    { me: userId },
  );
}

/** The user's preferences, with the default list already resolved. */
function resolvePrefs(user, lang) {
  const prefs = normalizeUserPrefs(user.prefs, lang ?? savedLanguage(user));
  const owned = get(
    'SELECT id FROM lists WHERE id = ? AND owner_id = ? AND deleted_at IS NULL',
    prefs.default_list_id, user.id,
  );
  if (!owned) {
    // If no list is chosen (or it no longer exists), the first one of their own.
    const first = get('SELECT id FROM lists WHERE owner_id = ? AND deleted_at IS NULL ORDER BY sort_order, id LIMIT 1', user.id);
    prefs.default_list_id = first?.id ?? null;
  }
  return prefs;
}

/**
 * The offers of lists by email still waiting (tasks_address_offers): suite-core's offers by
 * address (sharing.js createAddressOffers), which the sharing engine keeps (list-sharing.js). Whoever
 * signs up with an address later, once it is confirmed, finds the invitation (list_shares, not
 * accepted) the first time they ask for their workspace or take one up: of a list out of the trash,
 * never their own. list_shares keeps no invited_by and dates itself (its column's default).
 */
export const LIST_OFFERS = createAddressOffers({
  db: { get, all, run }, table: 'tasks_address_offers',
  kinds: { list: { key: 'list_id', shares: 'list_shares', things: 'lists', where: 't.deleted_at IS NULL', copy: [] } },
});

/**
 * The offers of a list by email still waiting, as its owner sees them: the address and the
 * permission, the same whether an account has that address or not. Their `user_id` is the offer's,
 * negative (no account's id: that would tell there is one), and it is what taking one back names
 * (DELETE …/share/-<id>).
 *
 * The address is whole to whoever typed it (`invited_by`) and masked to anyone else, such as
 * whoever inherited the list (`m•••@example.com`; suite-core sharing.js addressFor): the offer still waits, the address stays the typist's. `viewerId`: who is shown.
 */
export const addressOffersOf = (listId, viewerId) => LIST_OFFERS.list('list', listId).map((offer) => addressOffer(offer, viewerId));
function addressOffer(offer, viewerId) {
  const email = addressFor(viewerId, offer.email, offer.invited_by);
  return {
    user_id: -offer.id, permission: offer.permission, accepted: 0,
    display_name: email, username: null, avatar_color: null, email,
  };
}

/**
 * The offers by email someone's address is waiting for become their invitations (LIST_OFFERS):
 * asked on every bootstrap, it reads first and writes only when something waits.
 */
export const claimAddressOffers = (userId) => LIST_OFFERS.claim(userId);

export function serializeList(row, userId, lang) {
  return serializeLists([row], userId, lang)[0];
}

/** Rows grouped by one of their columns: Map(value → rows), in the rows' order. */
function groupedBy(rows, column) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row[column])) groups.set(row[column], []);
    groups.get(row[column]).push(row);
  }
  return groups;
}

/**
 * serializeList() for many rows, in the same order: their offers, shares, owners, counts and
 * sections read for all of them at once (a fixed number of statements per 500 lists), not
 * six per list. The workspace (getWorkspace), which the summary, list_lists and every
 * bootstrap ask for, cost some 200 statements for 30 lists.
 */
export function serializeLists(rows, userId, lang) {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const own = rows.filter((row) => row.owner_id === userId).map((row) => row.id);
  // An offer by email shows by its address until it is accepted (addressOffersOf), for an
  // address with an account as for one without: the name, username or colour of an account
  // would tell there is one, which the answer of inviting an email doesn't tell either.
  const offersOf = groupedBy(own.length ? inBatches(own, (batch) => all(
    `SELECT id, list_id, email, permission, invited_by FROM tasks_address_offers WHERE list_id IN ${IN_IDS} ORDER BY created_at, id`, batch,
  )) : [], 'list_id');
  const sharesOf = groupedBy(inBatches(ids, (batch) => all(
    `SELECT s.list_id, s.user_id, s.permission, s.accepted, s.by_id, u.display_name, u.username, u.avatar_color, u.email
     FROM list_shares s JOIN users u ON u.id = s.user_id WHERE s.list_id IN ${IN_IDS} ORDER BY s.list_id, s.user_id`, batch,
  )), 'list_id');
  const owners = new Map(inBatches(rows.map((row) => row.owner_id), (batch) => all(
    `SELECT id, username, display_name, avatar_color, prefs FROM users WHERE id IN ${IN_IDS}`, batch,
  )).map((user) => [user.id, user]));
  const counts = taskCountsOf(ids);
  const sectionsOf = groupedBy(inBatches(ids, (batch) => all(
    `SELECT id, list_id, name, color, icon, sort_order FROM item_categories WHERE list_id IN ${IN_IDS} ORDER BY sort_order, id`, batch,
  )), 'list_id');

  return rows.map((row) => {
    const settings = normalizeSettings(row.settings);
    const isOwner = row.owner_id === userId;
    const typed = isOwner ? (offersOf.get(row.id) ?? []) : [];
    const offers = typed.map((offer) => addressOffer(offer, userId));
    // The addresses themselves, masked or not, to know which invitations wait behind one.
    const waiting = new Set(typed.map((o) => o.email.toLowerCase()));
    const shares = (sharesOf.get(row.id) ?? [])
      // Waiting behind an offer by address, it is that offer's row; unless the owner also picked
      // them by id (`by_id`): then both show, as they would for an address that isn't theirs, and
      // picking a chip after typing an address no longer tells whether it is theirs.
      .filter((s) => s.accepted || s.by_id || !s.email || !waiting.has(s.email.toLowerCase()))
      // Offered by id (a chip): someone one already knows by name, shown by it, as once accepted.
      // Shown by their address, the owner learnt an email they never typed: by id
      // one names only whoever one shares a list with (suite-core sharing.js), so the name is no news.
      .map(({ email, list_id: _list, by_id: _picked, username, ...share }) => ({ ...share, username: handleOf(username) }));
    const ownerRow = owners.get(row.owner_id);
    const owner = ownerRow ? {
      id: ownerRow.id, username: handleOf(ownerRow.username), display_name: ownerRow.display_name, avatar_color: ownerRow.avatar_color,
    } : null;
    const myShare = shares.find((s) => s.user_id === userId && s.accepted);
    const count = counts.get(row.id);
    return {
      id: row.id,
      group_id: row.group_id,
      owner_id: row.owner_id,
      owner,
      item_categories: sortedSections(sectionsOf.get(row.id) ?? [], settings, lang ?? savedLanguage(ownerRow)),
      name: row.name,
      color: row.color,
      icon: row.icon,
      sort_order: row.sort_order,
      settings,
      shared: shares.length + offers.length > 0,
      // The owner is also told who has not accepted yet.
      shares: isOwner ? [...shares, ...offers].map((x) => ({ ...x, accepted: !!x.accepted })) : [],
      // Who has it, told to everyone who has it: a task can be assigned to the
      // ones among them who can edit it.
      members: [
        owner && { ...owner, can_edit: true },
        ...shares.filter((x) => x.accepted).map((x) => ({
          id: x.user_id,
          username: x.username,
          display_name: x.display_name,
          avatar_color: x.avatar_color,
          can_edit: x.permission === 'edit',
        })),
      ].filter(Boolean),
      permission: isOwner ? 'owner' : (myShare?.permission || 'view'),
      can_edit: isOwner || myShare?.permission === 'edit',
      // Its public page's link while it is on (public-page.js): told to its owner only.
      ...(isOwner ? { public_url: publicUrl(row.public_token) } : {}),
      pending_count: Number(count?.total || 0) - Number(count?.done || 0),
      total_count: Number(count?.total || 0),
    };
  });
}

/** How many tasks out of the trash each list has, and how many done: Map listId → { total, done } (lists with none left out). */
const taskCountsOf = (ids) => new Map(inBatches(ids, (batch) => all(
  `SELECT list_id, COUNT(*) AS total, SUM(done) AS done FROM tasks_tasks
   WHERE list_id IN ${IN_IDS} AND deleted_at IS NULL GROUP BY list_id`,
  batch,
)).map((c) => [c.list_id, c]));

/**
 * The counters of the sidebar alone: each list's pending_count and total_count as the workspace
 * tells them (serializeLists), for every list someone sees. After a notice of tasks this is all
 * the sidebar needs, instead of the whole bootstrap (GET /api/counts).
 */
export function listCounts(userId) {
  const ids = visibleListIds(userId);
  const counts = taskCountsOf(ids);
  return ids.map((id) => {
    const total = Number(counts.get(id)?.total || 0);
    return { id, pending_count: total - Number(counts.get(id)?.done || 0), total_count: total };
  });
}

export function serializeTask(row) {
  return serializeTasks([row])[0];
}

/**
 * serializeTask() for many rows, in the same order: their steps and their
 * attachments are read for all of them at once (two statements per 500
 * tasks), not two per task.
 */
export function serializeTasks(rows) {
  const ids = rows.map((row) => row.id);
  // Done steps go last. A crossed-out step is no longer work, and leaving it in
  // the middle splits what is left to do in two: what is above, a strike, and
  // what is below. It is sorted here and not in the client so that the web and
  // Claude see the same. `sort_order` is untouched: unticking a step puts it
  // back in its place.
  const steps = new Map(ids.map((id) => [id, []]));
  const stepRows = ids.length ? inBatches(ids, (batch) => all(
    `SELECT task_id, id, title, done, sort_order, task_number FROM subtasks
     WHERE task_id IN ${IN_IDS} ORDER BY done, sort_order, id`,
    batch,
  )) : [];
  for (const { task_id: taskId, ...step } of stepRows) steps.get(taskId)?.push({ ...step, done: !!step.done });
  // Attachments travel with the task, not in a separate request: the thumbnail
  // is needed when drawing the row, and one call per task would be worse.
  const filesOf = ids.length ? attachmentsOfTasks(ids) : new Map();
  const today = todayStr();
  const tomorrow = todayStr(1);
  return rows.map((row) => {
    const subtasks = steps.get(row.id) ?? [];
    const files = filesOf.get(row.id) ?? [];
    return {
      id: row.id,
      // The number shown in the application. It is not the id: it counts within
      // its list and starts at 1, so that one can say "the #7" and be understood.
      list_number: row.list_number ?? null,
      list_id: row.list_id,
      title: row.title,
      done: !!row.done,
      important: !!row.important,
      quantity: row.quantity == null ? null : Number(row.quantity),
      unit: row.unit || null,
      my_day: row.my_day_date === today,
      my_day_tomorrow: row.my_day_date === tomorrow,
      my_day_date: row.my_day_date || null,
      item_category_id: row.item_category_id ?? null,
      notes: row.notes || null,
      due_date: row.due_date || null,
      // When to remind of it (an instant, ISO in UTC) and when the notice went out.
      remind_at: row.remind_at || null,
      reminded_at: row.reminded_at || null,
      // How it repeats (public/js/repeat.js), or null; on a completed one, the task its
      // completion made.
      repeat: readRepeat(row.repeat_rule),
      repeated_as: row.repeated_as ?? null,
      priority: row.priority,
      sort_order: row.sort_order,
      created_by: row.created_by,
      updated_by: row.updated_by ?? null,
      // The assistant each was done through, if any («Claude Code»).
      created_via: row.created_via ?? null,
      updated_via: row.updated_via ?? null,
      // Whom it is for. It only counts while the list assigns tasks.
      assigned_to: row.assigned_to ?? null,
      completed_at: row.completed_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
      subtasks,
      subtask_count: subtasks.length,
      subtask_done: subtasks.filter((s) => s.done).length,
      files,
      file_count: files.length,
    };
  });
}

/* ------------------------------- quantities ------------------------------- */

/**
 * Normalises the quantity and the unit of an entry.
 * The unit is stored as text: if tomorrow you remove it from the list's
 * settings, the entries that already used it stay readable.
 */
export function normalizeQuantity(quantity, unit, settings) {
  if (!settings.show_quantities) return { quantity: null, unit: null };

  let amount = null;
  if (quantity != null && quantity !== '') {
    amount = Number(String(quantity).replace(',', '.'));
    if (!Number.isFinite(amount) || amount < 0) throw badRequest('quantity_invalid');
    if (amount > 1e6) throw badRequest('quantity_too_large');
    amount = Math.round(amount * 1000) / 1000;
  }

  let label = unit == null ? null : String(unit).trim().slice(0, 12);
  if (label) {
    // If it matches one of the list's units, it is used exactly as configured
    // (so "GR" or "grams" end up as "g" if that is how you have it).
    const known = settings.units.find((u) => u.toLowerCase() === label.toLowerCase())
      || settings.units.find((u) => label.toLowerCase().startsWith(u.toLowerCase()));
    if (known) label = known;
  }
  if (amount != null && !label) label = settings.units[0] || null;
  if (amount == null) label = null;
  return { quantity: amount, unit: label };
}

/* ---------------------- product categories (per list) --------------------- */

/**
 * The sections of a list, in the order they are meant to be seen.
 *
 * It is sorted here and not in every place that draws them so that the web,
 * the MCP and the API tell the same. By default the hand-set order rules
 * —which in shopping is the route through the supermarket, and that is not
 * alphabetical—, but it can be asked by name from the list's settings, in the
 * order of `lang` (when the caller does not know it, the list owner's saved
 * language, else the server's default collation).
 */
export const listItemCategories = (listId, lang) => {
  const rows = all(
    'SELECT id, list_id, name, color, icon, sort_order FROM item_categories WHERE list_id = ? ORDER BY sort_order, id',
    listId,
  );
  const list = get('SELECT l.settings, u.prefs FROM lists l LEFT JOIN users u ON u.id = l.owner_id WHERE l.id = ?', listId);
  if (!list) return rows;
  return sortedSections(rows, normalizeSettings(list.settings), lang ?? savedLanguage(list));
};

/** A list's sections (in their hand-set order) as its settings show them: by name in `lang` when it says so. */
function sortedSections(rows, settings, lang) {
  if (settings.item_category_sort !== 'alpha') return rows;
  const compare = compareNames(lang);
  return [...rows].sort((a, b) => compare(a.name, b.name));
}

/** Finds a product category by approximate name within a list. */
export function findItemCategory(listId, name, { exact = false } = {}) {
  if (!name) return null;
  const needle = norm(name);
  if (!needle) return null;
  const categories = listItemCategories(listId);
  const same = categories.find((c) => norm(c.name) === needle);
  // Deleting or renaming takes the name itself: "Pan" is not "Panadería".
  if (exact) return same || null;
  // Inside another name only from three letters: "té" was inside "Frutería" and "Lácteos".
  return same
    || categories.find((c) => norm(c.name).startsWith(needle) || needle.startsWith(norm(c.name)))
    || (needle.length >= 3 ? categories.find((c) => norm(c.name).includes(needle) || needle.includes(norm(c.name))) : null)
    || null;
}

/** Creates a product category at the end of the list. */
export function createItemCategory(listId, { name, color = '#5a6270', icon = '🏷️' }) {
  const clean = String(name || '').trim();
  if (!clean) throw badRequest('field_required', { field: 'name' });
  // The same 60 as the route that creates one: a task or an assistant naming a
  // section on the way (item_category, update_task) must not make longer ones.
  if (clean.length > 60) throw badRequest('field_too_long', { field: 'name', max: 60 });
  const existing = findItemCategory(listId, clean);
  if (existing && norm(existing.name) === norm(clean)) return existing;
  const sort = Number(get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM item_categories WHERE list_id = ?', listId).n);
  const { lastInsertRowid } = run(
    'INSERT INTO item_categories (list_id, name, color, icon, sort_order) VALUES (?, ?, ?, ?, ?)',
    listId, clean, color, icon, sort,
  );
  return get('SELECT * FROM item_categories WHERE id = ?', lastInsertRowid);
}

/* -------------------------- product history ------------------------------- */

/** Remembers a product added to a list, to suggest it later. */
function rememberItem(listId, title, itemCategoryId = null, quantity = null, unit = null) {
  const key = itemKey(title);
  if (!key) return;
  run(
    // The quantity is overwritten with the latest: what is worth remembering is
    // how much of this is bought now, not the first time it was noted. And only
    // if one comes, so that adding it without a quantity does not erase the one
    // that was there.
    `INSERT INTO item_history (list_id, item_key, title, item_category_id, uses, last_used, quantity, unit)
     VALUES (?, ?, ?, ?, 1, datetime('now'), ?, ?)
     ON CONFLICT (list_id, item_key) DO UPDATE SET
       title = excluded.title,
       uses = item_history.uses + 1,
       last_used = datetime('now'),
       item_category_id = COALESCE(excluded.item_category_id, item_history.item_category_id),
       quantity = COALESCE(excluded.quantity, item_history.quantity),
       unit = COALESCE(excluded.unit, item_history.unit)`,
    listId, key, String(title).trim(), itemCategoryId, quantity, unit,
  );
}

/** Updates the remembered category of a product (when it is reclassified by hand). */
function rememberItemCategory(listId, title, itemCategoryId) {
  const key = itemKey(title);
  if (!key) return;
  run('UPDATE item_history SET item_category_id = ? WHERE list_id = ? AND item_key = ?',
    itemCategoryId, listId, key);
}

/** The category this product was saved with last time. */
export function rememberedCategory(listId, title) {
  const row = get('SELECT item_category_id FROM item_history WHERE list_id = ? AND item_key = ?',
    listId, itemKey(title));
  return row?.item_category_id ?? null;
}

/**
 * Suggestions for the add field: the ones that fit `query` and are not already
 * pending in the list, best first: the whole key, then its start, then
 * anywhere in it; and within each, the most used, then the most recent.
 *
 * The ranking and the cut are both made by the query, in that order, so a long
 * history (a person's own plus the catalog) never loses its tail: the rows
 * that do not fit `query` are left out, not the ones that rank last. The ones
 * already pending are dropped afterwards, which is why `pending.size` more
 * rows are asked for than `limit`.
 *
 * `limit` is a whole number from 1 to 50 whatever the caller sends (an MCP
 * client can send anything); 8 when it is not a number.
 */
export function suggestItems(listId, userId, { query = '', limit = 8 } = {}) {
  // The history is everything ever written in the list, deleted tasks included:
  // it is for whoever adds to it, and only when the list keeps it, as the web
  // already assumed. Whoever only looks at a shared list doesn't read it.
  const { list } = listAccess(listId, userId, { requireEdit: true });
  const settings = normalizeSettings(list.settings);
  if (!settings.suggest_from_history) return [];
  const needle = norm(query);
  // «Only while typing»: the usual ones are not offered unasked, only what matches the letters
  // typed. The same for the web and the MCP, so an assistant does not list them either.
  if (settings.suggest_only_typing && !needle) return [];
  const wanted = Number(limit);
  const max = Number.isNaN(wanted) ? 8 : Math.min(50, Math.max(1, Math.floor(wanted)));
  const pending = new Set(
    all('SELECT title FROM tasks_tasks WHERE list_id = ? AND done = 0 AND deleted_at IS NULL', listId).map((t) => itemKey(t.title)),
  );
  // `needle` is letters, digits, emoji and spaces (see norm), and instr() is exact: no LIKE wildcards to escape.
  const rows = all(
    `SELECT h.*, c.name AS category_name, c.icon AS category_icon, c.color AS category_color
     FROM item_history h
     LEFT JOIN item_categories c ON c.id = h.item_category_id
     WHERE h.list_id = ?${needle ? ' AND instr(h.item_key, ?) > 0' : ''}
     ORDER BY${needle ? ' CASE WHEN h.item_key = ? THEN 3 WHEN instr(h.item_key, ?) = 1 THEN 2 ELSE 1 END DESC,' : ''}
       h.uses DESC, h.last_used DESC, h.id
     LIMIT ?`,
    listId, ...(needle ? [needle, needle, needle] : []), max + pending.size,
  );
  return rows.filter((row) => !pending.has(row.item_key)).slice(0, max).map((row) => ({
    title: row.title,
    uses: row.uses,
    last_used: row.last_used,
    item_category_id: row.item_category_id,
    quantity: row.quantity == null ? null : Number(row.quantity),
    unit: row.unit || null,
    category: row.item_category_id
      ? { id: row.item_category_id, name: row.category_name, icon: row.category_icon, color: row.category_color }
      : null,
  }));
}

/**
 * Sets an existing list up for the shopping: the supermarket's sections and
 * the everyday products in its suggestions (seedShopping, db.js). Only in a
 * list without categories, which is where the web offers the Supermarket template: in one that has
 * its own, the sections would mix with somebody else's way of shopping.
 */
export function setUpShopping(listId, userId, lang = 'en') {
  listAccess(listId, userId, { requireEdit: true });
  const existing = get('SELECT COUNT(*) AS n FROM item_categories WHERE list_id = ?', listId).n;
  if (existing > 0) throw badRequest('list_has_categories');
  return seedShopping(listId, lang);
}

export function forgetItem(listId, userId, title) {
  listAccess(listId, userId, { requireEdit: true });
  run('DELETE FROM item_history WHERE list_id = ? AND item_key = ?', listId, itemKey(title));
  return { ok: true };
}

/* --------------------------------- trash ---------------------------------- */

/**
 * Days something lasts in the trash, and a completed task, before it goes by
 * itself: the plan's retention.days, by the list owner's plan (sweep). Null,
 * as without PLANS or on Pro: until the trash is emptied by hand.
 */
export const trashDaysOf = (user) => suite.entitlements.limit(user, 'retention.days');

/**
 * A list or a group goes to the trash as a notebook does in Notes, with what is in
 * it and with one date for all of it: its `deleted_at` is its tasks', so restoring it
 * brings back exactly those, not the ones thrown away before. Their photos stay on
 * the disk until it goes for good, as those of a task thrown away do. Only its owner
 * sees it there; whoever had it shared has it again when it comes back.
 */

/**
 * The date of what goes to the trash together: SQLite's datetime('now') with its milliseconds,
 * which a task or a list thrown away on its own in that very second, in whole seconds or at
 * another millisecond, doesn't share. It compares and reads as the other.
 */
const trashStamp = () => get("SELECT strftime('%Y-%m-%d %H:%M:%f', 'now') AS at").at;

/**
 * What a list in the trash holds, for the row `l`: all that destroying it takes (destroyLists).
 * Its tasks, also those thrown away before it, which its trash kept and nobody sees while it is
 * there; and all their files, also those set aside before, which Files no longer lists. Restoring it
 * loses none of them either: what was in its trash goes back to its trash (restoreLists).
 */
const TRASHED_TASKS = 'tasks_tasks t WHERE t.list_id = l.id';
const TRASHED_FILES = `tasks_task_files f JOIN tasks_tasks t ON t.id = f.task_id
  WHERE t.list_id = l.id`;

/**
 * The person's own lists in the trash, newest first, with how much each took. Those that
 * went with their group aren't entries of their own: the group's row is what brings them back.
 */
export function getTrashLists(userId) {
  return all(
    `SELECT l.id, l.name, l.icon, l.color, l.deleted_at, l.deleted_by,
            (SELECT COUNT(*) FROM ${TRASHED_TASKS}) AS task_count,
            (SELECT COUNT(*) FROM ${TRASHED_FILES}) AS file_count
     FROM lists l
     WHERE l.owner_id = ? AND l.deleted_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM list_groups g WHERE g.id = l.group_id AND g.deleted_at = l.deleted_at)
     ORDER BY l.deleted_at DESC, l.id DESC`,
    userId,
  );
}

/** The person's groups in the trash, newest first, with how much went with each. */
export function getTrashGroups(userId) {
  const lists = 'lists l WHERE l.group_id = g.id AND l.deleted_at = g.deleted_at';
  return all(
    `SELECT g.id, g.name, g.icon, g.color, g.deleted_at,
            (SELECT COUNT(*) FROM ${lists}) AS list_count,
            (SELECT COALESCE(SUM((SELECT COUNT(*) FROM ${TRASHED_TASKS})), 0) FROM ${lists}) AS task_count,
            (SELECT COALESCE(SUM((SELECT COUNT(*) FROM ${TRASHED_FILES})), 0) FROM ${lists}) AS file_count
     FROM list_groups g
     WHERE g.user_id = ? AND g.deleted_at IS NOT NULL
     ORDER BY g.deleted_at DESC, g.id DESC`,
    userId,
  );
}

/** A list of the person's own in the trash, or a 404: for anyone else it isn't there. */
function trashedList(listId, userId) {
  const list = get('SELECT * FROM lists WHERE id = ? AND owner_id = ? AND deleted_at IS NOT NULL', listId, userId);
  if (!list) throw notFound('not_in_trash');
  return list;
}

/** A group of the person's own in the trash, or a 404. */
function trashedGroup(groupId, userId) {
  const group = get('SELECT * FROM list_groups WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL', groupId, userId);
  if (!group) throw notFound('not_in_trash');
  return group;
}

/**
 * Whoever hears a change of these lists live: owners and whoever accepted them. An invitation
 * not answered yet is not told (events.js listMembers): to the trash and back, again and
 * again, rang them as often as anyone liked. They hear only that their invitations changed
 * (tellInvited, below), once each way.
 */
const audienceOfLists = (ids) => all(`SELECT owner_id AS user_id FROM lists WHERE id IN ${IN_IDS}
  UNION SELECT user_id FROM list_shares WHERE list_id IN ${IN_IDS} AND accepted = 1`, ids, ids).map((r) => r.user_id);

/**
 * Whoever was only invited to these lists (`accepted = 0`): not in that audience, so they are told
 * apart, as a share taken back tells them (list-sharing.js removed), with no list named, only that
 * their invitations changed. A list to the trash takes its invitation with it (bootstrap's
 * pending_shares, auth.js pendingShare), and back from it, brings it back: without this, its card
 * stayed in their sidebar until the polling's safety net, 10 minutes with the live channel open,
 * and pressed said the invitation was gone and stayed there.
 */
const invitedTo = (ids) => all(`SELECT DISTINCT user_id FROM list_shares WHERE list_id IN ${IN_IDS} AND accepted = 0`, ids)
  .map((r) => r.user_id);
const tellInvited = (ids, by) => {
  const invited = invitedTo(ids).filter((id) => id !== by);
  if (invited.length) publish({ type: 'share', userIds: invited, by });
};

/**
 * Brings these lists of the person's back, each with the tasks thrown with it. Each asks for
 * its place in the plan again. Its group is the same if that is still there, none if not.
 */
function restoreLists(lists, user) {
  if (!lists.length) return;
  requireListRoom(user, { adding: lists.length });
  const ids = idList(lists.map((l) => l.id));
  tx(() => {
    for (const list of lists) {
      const inGroup = list.group_id != null
        && get('SELECT 1 AS x FROM list_groups WHERE id = ? AND deleted_at IS NULL', list.group_id);
      const back = suite.links
        ? all('SELECT id FROM tasks_tasks WHERE list_id = ? AND deleted_at = ?', list.id, list.deleted_at) : [];
      run('UPDATE tasks_tasks SET deleted_at = NULL, deleted_by = NULL WHERE list_id = ? AND deleted_at = ?', list.id, list.deleted_at);
      run('UPDATE lists SET deleted_at = NULL, deleted_by = NULL, group_id = ? WHERE id = ?', inGroup ? list.group_id : null, list.id);
      // In Cronum Work, what they are linked with shows them back (suite-core links.js).
      if (suite.links) {
        for (const { id } of back) suite.links.changed('task', id);
        suite.links.changed('list', list.id);
      }
    }
  });
  publish({ type: 'list', userIds: [...new Set([user.id, ...audienceOfLists(ids)])], by: user.id });
  tellInvited(ids, user.id);
}

/** Brings a list back from the trash, with its tasks and their files. → the list. */
export function restoreList(listId, user) {
  restoreLists([trashedList(listId, user.id)], user);
  return serializeList(get('SELECT * FROM lists WHERE id = ?', listId), user.id);
}

/** Brings a group back from the trash, with the lists that went with it. → the group. */
export function restoreGroup(groupId, user) {
  const group = trashedGroup(groupId, user.id);
  const lists = all('SELECT * FROM lists WHERE group_id = ? AND deleted_at = ?', group.id, group.deleted_at);
  tx(() => {
    run('UPDATE list_groups SET deleted_at = NULL WHERE id = ?', group.id);
    restoreLists(lists, user);
  });
  publish({ type: 'group', userIds: [user.id], by: user.id });
  return get('SELECT * FROM list_groups WHERE id = ?', group.id);
}

/** Destroys a list of the trash for good, with its tasks and their files: its owner only. */
export function purgeList(listId, userId) {
  const list = trashedList(listId, userId);
  const files = destroyLists([list.id], userId);
  return { purged: true, id: list.id, name: list.name, files };
}

/** Destroys a group of the trash for good, with the lists that went with it: its owner only. */
export function purgeGroup(groupId, userId) {
  const group = trashedGroup(groupId, userId);
  const lists = all('SELECT id FROM lists WHERE group_id = ? AND deleted_at = ?', group.id, group.deleted_at).map((l) => l.id);
  const files = tx(() => {
    const removed = destroyLists(lists, userId);
    run('DELETE FROM list_groups WHERE id = ?', group.id);
    return removed;
  });
  publish({ type: 'group', userIds: [userId], by: userId });
  return { purged: true, id: group.id, name: group.name, lists: lists.length, files };
}

/**
 * What has been deleted from the lists that can be seen, with who threw it
 * away and when.
 *
 * It belongs to the list, not to whoever deleted: in a shared one, if someone
 * throws something away by mistake either of the two can recover it. Tying it
 * to whoever deleted it would leave the other watching it get lost.
 */
export function getTrash(userId) {
  const ids = visibleListIds(userId);
  if (!ids.length) return [];
  const rows = all(
    `SELECT * FROM tasks_tasks
     WHERE list_id IN ${IN_IDS} AND deleted_at IS NOT NULL
     ORDER BY deleted_at DESC, id DESC`,
    idList(ids),
  );
  return withListsInfo(serializeTasks(rows), userId)
    .map((task, at) => ({ ...task, deleted_at: rows[at].deleted_at, deleted_by: rows[at].deleted_by }));
}

/** The files set aside, which go apart: they are not tasks and are not restored the same way. */
export function getTrashFiles(userId) {
  const ids = visibleListIds(userId);
  if (!ids.length) return [];
  const files = trashedAttachments(ids);
  // Their lists read once for all of them, not once per file.
  const lists = new Map(inBatches(files.map((f) => f.list_id), (batch) => all(
    `SELECT id, name, icon, owner_id FROM lists WHERE id IN ${IN_IDS}`, batch,
  )).map((list) => [list.id, list]));
  return files.map((f) => ({ ...f, list: lists.get(f.list_id) || null }));
}

/** Returns a file to its task. */
export function restoreFile(fileId, userId) {
  const file = get('SELECT * FROM tasks_task_files WHERE id = ? AND deleted_at IS NOT NULL', fileId);
  if (!file) throw notFound('file_not_in_trash');
  const task = get('SELECT * FROM tasks_tasks WHERE id = ?', file.task_id);
  if (!task) throw notFound('file_task_missing');
  listAccess(task.list_id, userId, { requireEdit: true });
  restoreAttachment(fileId);
  publish({ type: 'task', listId: task.list_id, by: userId });
  return { restored: true, id: fileId, name: file.name };
}

/**
 * Sets aside all the files of a list. It is called when its photos switch is
 * turned off: keeping hidden files is a way of losing them without noticing,
 * so they go to the trash and from there fall by themselves when the plan says (sweep).
 */
export function trashAttachmentsOfList(listId, userId) {
  const taskIds = all('SELECT id FROM tasks_tasks WHERE list_id = ?', listId).map((t) => t.id);
  return trashAttachmentsOf(taskIds, userId);
}

/** How many live files a list has, to be able to warn before setting them aside. */
export const liveAttachmentsOfList = (listId) => countLiveAttachments(listId);

/**
 * Sets a single file aside (the ✕ of its thumbnail): its list's owner, or
 * whoever uploaded it (ownership.js).
 */
export function trashFile(fileId, userId) {
  const file = get('SELECT * FROM tasks_task_files WHERE id = ? AND deleted_at IS NULL', fileId);
  if (!file) throw notFound('file_not_found');
  const task = get('SELECT * FROM tasks_tasks WHERE id = ?', file.task_id);
  const { list } = listAccess(task.list_id, userId, { requireEdit: true });
  ownership.requireOwnerOrAuthor(userId, { ownerId: list.owner_id, authorId: file.user_id });
  trashAttachment(fileId, userId);
  publish({ type: 'task', listId: task.list_id, by: userId });
  return { trashed: true, id: fileId, name: file.name };
}

/** Destroys a file of the trash for good: only its list's owner (ownership.js). */
export function purgeFile(fileId, userId) {
  const file = get('SELECT * FROM tasks_task_files WHERE id = ? AND deleted_at IS NOT NULL', fileId);
  if (!file) throw notFound('file_not_in_trash');
  const task = get('SELECT * FROM tasks_tasks WHERE id = ?', file.task_id);
  if (task) ownership.requireOwner(userId, listAccess(task.list_id, userId, { requireEdit: true }).list.owner_id);
  deleteAttachment(file);
  return { purged: true, id: fileId, name: file.name };
}

/** Returns a task to its list. */
export function restoreTask(taskId, userId) {
  const task = get('SELECT * FROM tasks_tasks WHERE id = ? AND deleted_at IS NOT NULL', taskId);
  if (!task) throw notFound('not_in_trash');
  listAccess(task.list_id, userId, { requireEdit: true });
  run('UPDATE tasks_tasks SET deleted_at = NULL, deleted_by = NULL WHERE id = ?', taskId);
  publish({ type: 'task', listId: task.list_id, by: userId });
  // In Cronum Work, what it is linked with shows it back (suite-core links.js).
  suite.links?.changed('task', taskId);
  return withListInfo(serializeTask(get('SELECT * FROM tasks_tasks WHERE id = ?', taskId)), userId);
}

/**
 * Deletes a task of the trash for good. This one is final.
 *
 * And it is here, not when it is thrown into the trash, that its photos go.
 * As long as something can be restored it has to come back whole: a recovered
 * task pointing at photos that no longer exist would turn the trash into a
 * half promise.
 */
export function purgeTask(taskId, userId) {
  const task = get('SELECT * FROM tasks_tasks WHERE id = ? AND deleted_at IS NOT NULL', taskId);
  if (!task) throw notFound('not_in_trash');
  // Only the list's owner: whoever edits it restores what was thrown away, never destroys it (ownership.js).
  ownership.requireOwner(userId, listAccess(task.list_id, userId, { requireEdit: true }).list.owner_id);
  // The disk first: the records go with the task on their own (ON DELETE
  // CASCADE) and afterwards there would be no way to know which files were its.
  const files = deleteAttachmentsOf([taskId]);
  run('DELETE FROM tasks_tasks WHERE id = ?', taskId);
  publish({ type: 'task', listId: task.list_id, by: userId });
  suite.links?.changed('task', taskId);
  return { purged: true, id: taskId, title: task.title, files };
}

/**
 * Empties the trash of the person's own lists, and their lists and groups in it.
 * Lists shared with them keep theirs: that is their owner's to empty
 * (ownership.js), and an editor's "empty" simply doesn't reach it. `purged`
 * counts the entries the trash showed: a list that went with its group is the group's, and a file
 * set aside by itself is one, under Files (getTrashFiles), whether its task is alive or not.
 */
export function emptyTrash(userId) {
  const trashedLists = all('SELECT id FROM lists WHERE owner_id = ? AND deleted_at IS NOT NULL', userId).map((l) => l.id);
  const entries = getTrashLists(userId).length;
  let files = destroyLists(trashedLists, userId);
  const { changes: groups } = run('DELETE FROM list_groups WHERE user_id = ? AND deleted_at IS NOT NULL', userId);
  if (groups) publish({ type: 'group', userIds: [userId], by: userId });
  const ids = all('SELECT id FROM lists WHERE owner_id = ? ORDER BY id', userId).map((l) => l.id);
  if (!ids.length) return { purged: entries + groups, files };
  const lists = idList(ids);
  const shownFiles = trashedAttachments(ids).length;
  const doomed = all(
    `SELECT id FROM tasks_tasks WHERE list_id IN ${IN_IDS} AND deleted_at IS NOT NULL`, lists,
  ).map((t) => t.id);
  files += deleteAttachmentsOf(doomed);
  const { changes } = run(
    `DELETE FROM tasks_tasks WHERE list_id IN ${IN_IDS} AND deleted_at IS NOT NULL`, lists,
  );
  // Emptying the trash also empties the files inside it, even if their task is
  // still alive: otherwise they would stay there forever with no way to see them.
  // Read here with their place on the disk, which trashedAttachments leaves out (it is what
  // GET /api/trash answers): without it the rows went and the files stayed.
  for (const file of all(`SELECT f.id, f.path FROM tasks_task_files f JOIN tasks_tasks t ON t.id = f.task_id
    WHERE t.list_id IN ${IN_IDS} AND f.deleted_at IS NOT NULL`, lists)) {
    deleteAttachment(file);
    files += 1;
  }
  for (const id of ids) publish({ type: 'task', listId: id, by: userId });
  return { purged: changes + entries + groups + shownFiles, files };
}

/** What the sweep may take of a task `t` in a list `l`: theirs for longer than the plan keeps it (sweep). */
const HELD = '(l.owner_since IS NULL OR l.owner_since < ?) AND (t.owner_since IS NULL OR t.owner_since < ?)';

/**
 * What a plan keeps for a while only (retention.days), by the plan of the list's owner and counting from when their Pro
 * ended (the suite's cutoff): what is in the trash (lists and groups too),
 * completed tasks with their subtasks, and the files set aside, all with their
 * files. What is pending never goes, and there is no notice. Without PLANS, or
 * on Pro, nothing goes. Run by the suite every six hours (createApp sweep).
 *
 * A list that became its owner's later (inherited: handOverSharedLists), or a task that did
 * (given into their list: updateTask), counts those days from then, as Notes' notebooks do
 * (owner_since, HELD): whoever inherits on a smaller plan has its days to keep what they want,
 * nothing goes at once.
 */
export function sweep() {
  const removed = { lists: 0, groups: 0, trash: 0, done: 0, files: 0 };
  const owners = all(`SELECT * FROM users WHERE id IN (SELECT owner_id FROM lists
    UNION SELECT user_id FROM list_groups WHERE deleted_at IS NOT NULL)`);
  for (const owner of owners) {
    const before = suite.entitlements.cutoff(owner, 'retention.days');
    if (!before) continue;
    // Lists first: the tasks that went with one have its date, and go with it.
    const expired = all('SELECT id FROM lists WHERE owner_id = ? AND deleted_at IS NOT NULL AND deleted_at < datetime(?)', owner.id, before);
    removed.files += destroyLists(expired.map((l) => l.id), null);
    removed.lists += expired.length;
    const { changes: groups } = run('DELETE FROM list_groups WHERE user_id = ? AND deleted_at IS NOT NULL AND deleted_at < datetime(?)', owner.id, before);
    if (groups) publish({ type: 'group', userIds: [owner.id], by: null });
    removed.groups += groups;
    // deleted_at is SQLite's datetime('now'); completed_at and owner_since, ISO.
    const trashed = all(`SELECT t.id, t.list_id FROM tasks_tasks t JOIN lists l ON l.id = t.list_id WHERE l.owner_id = ?
      AND t.deleted_at IS NOT NULL AND t.deleted_at < datetime(?) AND ${HELD}`, owner.id, before, before, before);
    const completed = all(`SELECT t.id, t.list_id FROM tasks_tasks t JOIN lists l ON l.id = t.list_id WHERE l.owner_id = ?
      AND t.deleted_at IS NULL AND t.done = 1 AND t.completed_at IS NOT NULL AND t.completed_at < ? AND ${HELD}`,
    owner.id, before, before, before);
    const gone = [...trashed, ...completed];
    if (gone.length) {
      deleteAttachmentsOf(gone.map((t) => t.id));
      tx(() => { for (const task of gone) run('DELETE FROM tasks_tasks WHERE id = ?', task.id); });
    }
    const files = all(`SELECT f.*, t.list_id FROM tasks_task_files f JOIN tasks_tasks t ON t.id = f.task_id
      JOIN lists l ON l.id = t.list_id WHERE l.owner_id = ? AND f.deleted_at IS NOT NULL AND f.deleted_at < datetime(?)
      AND ${HELD}`, owner.id, before, before, before);
    for (const file of files) deleteAttachment(file);
    removed.trash += trashed.length;
    removed.done += completed.length;
    removed.files += files.length;
    for (const listId of new Set([...gone, ...files].map((r) => r.list_id))) publish({ type: 'task', listId, by: null });
  }
  return removed;
}

/**
 * The files of all the tasks of some lists, before destroying them.
 * Deleting a list takes its tasks with it by cascade, and with them the
 * records of their attachments; the files on disk have to be removed by hand
 * and beforehand.
 */
export function deleteAttachmentsOfLists(listIds) {
  const ids = idList(listIds);
  if (ids === '[]') return 0;
  const taskIds = all(`SELECT id FROM tasks_tasks WHERE list_id IN ${IN_IDS}`, ids).map((t) => t.id);
  return deleteAttachmentsOf(taskIds);
}

/**
 * Destroys some lists for good: from the trash, by hand or when its days pass.
 * One way for all, so that none forgets a step: the files on disk first, while it
 * is still known which ones they were (the rows go by cascade); in Cronum Work,
 * the links to the lists and their tasks hear it while it can still be said who
 * sees them (suite-core links.js); and everyone who had them is told live. Whoever
 * used them heard it when they went to the trash. In the caller's transaction, or
 * one of its own. → how many files left the disk.
 */
function destroyLists(listIds, actorId) {
  const ids = idList(listIds);
  if (ids === '[]') return 0;
  const audience = audienceOfLists(ids);
  const files = tx(() => {
    const removed = deleteAttachmentsOfLists(JSON.parse(ids));
    if (suite.links) {
      for (const { id } of all(`SELECT id FROM tasks_tasks WHERE list_id IN ${IN_IDS}`, ids)) suite.links.changed('task', id);
      for (const id of JSON.parse(ids)) suite.links.changed('list', id);
    }
    run(`DELETE FROM lists WHERE id IN ${IN_IDS}`, ids);
    return removed;
  });
  publish({ type: 'list', userIds: [...new Set([actorId, ...audience].filter(Boolean))], by: actorId });
  return files;
}

/**
 * To the trash: one list (DELETE /api/lists/:id) or all those of a group that goes with
 * them (trashGroup), with the live tasks they have and a date for all of it, `at`. In
 * Cronum Work, the links to them show them as gone (suite-core links.js); everyone who
 * had them is told live, and whoever used them also by push and email, with nothing to
 * answer and no copy offered (ownership.js tellGone), which never fails the deletion.
 * In the caller's transaction, or one of its own.
 */
export function trashLists(listIds, actorId, at = trashStamp()) {
  const ids = idList(listIds);
  if (ids === '[]') return;
  const audience = audienceOfLists(ids);
  // Who used each one (accepted shares, never its owner).
  const gone = all(`SELECT id, name, icon, owner_id FROM lists WHERE id IN ${IN_IDS}`, ids).map((list) => ({
    list,
    users: all('SELECT user_id FROM list_shares WHERE list_id = ? AND accepted = 1 AND user_id <> ?', list.id, list.owner_id)
      .map((r) => r.user_id),
  })).filter((entry) => entry.users.length);
  tx(() => {
    const taken = suite.links ? all(`SELECT id FROM tasks_tasks WHERE list_id IN ${IN_IDS} AND deleted_at IS NULL`, ids) : [];
    run(`UPDATE tasks_tasks SET deleted_at = ?, deleted_by = ? WHERE list_id IN ${IN_IDS} AND deleted_at IS NULL`, at, actorId, ids);
    run(`UPDATE lists SET deleted_at = ?, deleted_by = ? WHERE id IN ${IN_IDS}`, at, actorId, ids);
    if (suite.links) {
      for (const { id } of taken) suite.links.changed('task', id);
      for (const id of JSON.parse(ids)) suite.links.changed('list', id);
    }
  });
  publish({ type: 'list', userIds: [...new Set([actorId, ...audience])], by: actorId });
  tellInvited(ids, actorId);
  for (const { list, users } of gone) {
    ownership.tellGone({ kind: 'list', name: list.name, icon: list.icon || null, actorId, audience: users }).catch(() => {});
  }
}

/** To the trash: a group of the person's, and its lists with it, all on the same date. */
export function trashGroup(group, actorId) {
  const at = trashStamp();
  const lists = all('SELECT id FROM lists WHERE group_id = ? AND deleted_at IS NULL', group.id).map((l) => l.id);
  tx(() => {
    trashLists(lists, actorId, at);
    run('UPDATE list_groups SET deleted_at = ? WHERE id = ?', at, group.id);
  });
  publish({ type: 'group', userIds: [actorId], by: actorId });
}

/**
 * Someone leaves: they erase their data, or their account is deleted (suite-core
 * portability.erase and accounts.remove). Each list of theirs that someone
 * accepted passes, with everything in it, to whoever has been in it longest,
 * an editor before a viewer: the people using it keep it. It arrives among the
 * heir's own lists, at the end and out of any group (groups are each person's);
 * the heir's share goes, the others' stay. A list nobody accepted goes with its
 * owner, and so does one in the trash. Its public page goes off: the heir never
 * published it, and their name would be on it (as in Notes and Next).
 *
 * The suite's one hand-over (ownership.handOver, the same in every module): an account in use before a disabled one, and the list dated as the
 * heir's from now (owner_since), so the sweep counts their plan's days from then (sweep). The
 * offers by address it still has keep waiting, with who made them: the heir sees them masked
 * (serializeLists). → the ids of the lists handed over.
 */
export function handOverSharedLists(userId) {
  return ownership.handOver(userId, {
    table: 'lists',
    where: 'deleted_at IS NULL',
    candidates: (list) => all(
      `SELECT user_id AS userId, permission, created_at AS since FROM list_shares
       WHERE list_id = ? AND accepted = 1`, list.id,
    ),
    // At the end of the heir's own lists, out of any group (groups are each person's).
    set: (list, heir) => ({
      group_id: null,
      sort_order: get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM lists WHERE owner_id = ?', heir.userId).n,
    }),
    // Theirs now, it isn't shared with them any more.
    moved: (list, heir) => run('DELETE FROM list_shares WHERE list_id = ? AND user_id = ?', list.id, heir.userId),
  }).map((handed) => handed.id);
}

/** The names of what handOverSharedLists would pass on: the plan of a "replace" says it first. */
export function passingOn(userId) {
  return all(`SELECT l.name FROM lists l WHERE l.owner_id = ? AND l.deleted_at IS NULL
    AND EXISTS (SELECT 1 FROM list_shares s WHERE s.list_id = l.id AND s.accepted = 1 AND s.user_id <> ?) ORDER BY l.id`, userId, userId).map((l) => l.name);
}

/* --------------------------------- reading -------------------------------- */

const PRIORITY_RANK = { high: 0, medium: 1, low: 2, none: 3 };
/** The same rank in SQL: by name, «low» came before «medium». */
const PRIORITY_ORDER = "CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END";

/**
 * Sorts the tasks according to the list's settings.
 * `applyHidden` decides whether the completed ones are dropped when the list
 * hides them; the web interface asks for no, to be able to show them with its
 * own filter. `lang` is the language the alphabetical order follows.
 */
export function sortTasks(tasks, settings, { applyHidden = true, lang } = {}) {
  const by = settings.default_sort;
  const compare = compareNames(lang);
  const cmp = {
    manual: (a, b) => a.sort_order - b.sort_order || a.id - b.id,
    due_date: (a, b) => {
      if (!a.due_date && !b.due_date) return a.sort_order - b.sort_order;
      if (!a.due_date) return 1;
      if (!b.due_date) return -1;
      return a.due_date.localeCompare(b.due_date) || a.sort_order - b.sort_order;
    },
    priority: (a, b) => Number(b.important) - Number(a.important)
      || (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3) || a.sort_order - b.sort_order,
    alphabetical: (a, b) => compare(a.title, b.title),
    // "created" goes from the newest to the oldest; its opposite, the other way round.
    created: (a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id,
    created_asc: (a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id - b.id,
    // By its number, #1 first. It resembles the order of creation, but it is
    // more reliable: `created_at` goes to the second, so two things added one
    // after the other tie and the id breaks it. The number strictly grows.
    // Without a number they go last, which should not happen —they are handed
    // out to all— but a task just created without coverage lives a while without it.
    number: (a, b) => {
      if (a.list_number == null && b.list_number == null) return a.id - b.id;
      if (a.list_number == null) return 1;
      if (b.list_number == null) return -1;
      return a.list_number - b.list_number;
    },
  }[by] || ((a, b) => a.sort_order - b.sort_order);

  const sorted = [...tasks].sort(cmp);
  if (settings.completed_position === 'inline') return sorted;
  const pending = sorted.filter((t) => !t.done);
  const done = sorted.filter((t) => t.done)
    .sort((a, b) => String(b.completed_at || '').localeCompare(String(a.completed_at || '')));
  return applyHidden && settings.completed_position === 'hidden' ? pending : [...pending, ...done];
}

export function getListTasks(listId, userId, { includeDone = true, doneDays = null, applyHidden = true, lang } = {}) {
  const { list } = listAccess(listId, userId);
  const settings = normalizeSettings(list.settings);
  // Without the completed ones they are left out here, not after reading and
  // serializing a shopping list's whole history only to drop it. With `doneDays`, only
  // those completed in the last that many days (or with no date of completion), as the
  // device's copy keeps them (public/js/offline.js keptOf): what it would drop doesn't travel.
  const since = includeDone && doneDays != null ? new Date(Date.now() - doneDays * 86400e3).toISOString() : null;
  const rows = serializeTasks(all(
    `SELECT * FROM tasks_tasks WHERE list_id = ? AND deleted_at IS NULL${includeDone ? '' : ' AND done = 0'}${
      since ? ' AND (done = 0 OR completed_at IS NULL OR completed_at >= ?)' : ''}`,
    listId, ...(since ? [since] : []),
  ));
  const order = lang ?? (settings.default_sort === 'alphabetical' ? languageOfUser(userId) : undefined);
  return sortTasks(rows, settings, { applyHidden, lang: order });
}

/**
 * How many completed tasks out of the trash a list has, whatever their date: what «Completed (N)»
 * counts when the list on screen brings only the recent ones (GET /api/lists/:id/tasks?done_total).
 * Its access is the caller's to check (getListTasks, just before).
 */
export const doneCountOf = (listId) => Number(get(
  'SELECT COUNT(*) AS n FROM tasks_tasks WHERE list_id = ? AND deleted_at IS NULL AND done = 1', listId,
)?.n || 0);

/** Everything the frontend needs to draw the application. */
export function getWorkspace(userId, lang) {
  claimAddressOffers(userId);
  const groups = all(
    'SELECT * FROM list_groups WHERE user_id = ? AND deleted_at IS NULL ORDER BY sort_order, id', userId,
  );
  const own = ownListRows(userId);
  const shared = sharedListRows(userId);
  const serialized = serializeLists([...own, ...shared], userId, lang);
  const ownLists = serialized.slice(0, own.length);
  const sharedLists = serialized.slice(own.length);
  // Invitations not answered yet: they are offered apart, and of the list only
  // what is needed to decide is told —name, icon and who it comes from. Its
  // content is not shown until accepted.
  const pendingShares = all(
    `SELECT l.id, l.name, l.icon, l.color, l.owner_id, s.permission, s.created_at
     FROM lists l JOIN list_shares s ON s.list_id = l.id
     WHERE s.user_id = ? AND s.accepted = 0 AND l.deleted_at IS NULL ORDER BY s.created_at DESC`, userId,
  );
  const inviters = new Map(inBatches(pendingShares.map((l) => l.owner_id), (batch) => all(
    `SELECT * FROM users WHERE id IN ${IN_IDS}`, batch,
  )).map((u) => [u.id, u]));
  for (const share of pendingShares) share.owner = publicUser(inviters.get(share.owner_id));
  const users = visibleUsers(userId).map(publicUser);
  return {
    groups, lists: ownLists, shared_lists: sharedLists, pending_shares: pendingShares, users,
    // Whether `users` is everyone (a household picks people by username) or one's own people.
    directory: DIRECTORY_CLOSED ? 'closed' : 'open',
  };
}

/** Someone's own lists out of the trash, and those shared with them and accepted, in the workspace's order. */
const ownListRows = (userId) => all(
  'SELECT * FROM lists WHERE owner_id = ? AND deleted_at IS NULL ORDER BY sort_order, id', userId,
);
const sharedListRows = (userId) => all(
  `SELECT l.* FROM lists l JOIN list_shares s ON s.list_id = l.id
   WHERE s.user_id = ? AND s.accepted = 1 AND l.deleted_at IS NULL ORDER BY l.sort_order, l.id`, userId,
);

/** Tasks due soon (or overdue), from all the visible lists. */
export function getAgenda(userId, days = 7, { includeDone = false, limit = null } = {}) {
  const ids = visibleListIds(userId);
  if (!ids.length) return viewSections({ overdue: [], today: [], upcoming: [] }, userId, limit);
  const until = todayStr(Math.max(0, days));
  const today = todayStr();
  const rows = all(
    `SELECT * FROM tasks_tasks
     WHERE list_id IN ${IN_IDS} AND deleted_at IS NULL
       AND due_date IS NOT NULL AND due_date <= ?
       ${includeDone ? '' : 'AND done = 0'}
     ORDER BY due_date, ${PRIORITY_ORDER}, id`,
    idList(ids), until,
  );
  return viewSections({
    overdue: rows.filter((r) => r.due_date < today),
    today: rows.filter((r) => r.due_date === today),
    upcoming: rows.filter((r) => r.due_date > today),
  }, userId, limit);
}

function withListInfo(task, userId) {
  return withListsInfo([task], userId)[0];
}

/** Each task with its list (name, color, icon, whose): one statement for all of them. */
function withListsInfo(tasks, userId) {
  const lists = new Map(inBatches(tasks.map((t) => t.list_id), (ids) => all(
    `SELECT id, name, color, icon, owner_id FROM lists WHERE id IN ${IN_IDS}`, ids,
  )).map((list) => [list.id, list]));
  return tasks.map((task) => {
    const list = lists.get(task.list_id);
    return { ...task, list: { ...list, is_shared_with_me: list.owner_id !== userId } };
  });
}

/**
 * The rows of a smart view, by section (`{ overdue: rows, today: rows… }`),
 * as the view returns them: serialized and with their list, in a fixed number
 * of statements however many tasks there are.
 *
 * `limit` is for the assistant, whose answer is text someone reads: only the
 * first `limit` tasks are kept, section after section, and `more` says how
 * many were left out. Without it (the web) everything comes, as always.
 */
function viewSections(sections, userId, limit = null) {
  const names = Object.keys(sections);
  let room = limit ?? Infinity;
  let more = 0;
  const kept = names.map((name) => {
    const rows = sections[name].slice(0, Math.max(0, room));
    room -= rows.length;
    more += sections[name].length - rows.length;
    return rows;
  });
  const tasks = withListsInfo(serializeTasks(kept.flat()), userId);
  const out = {};
  let at = 0;
  names.forEach((name, n) => {
    out[name] = tasks.slice(at, at + kept[n].length);
    at += kept[n].length;
  });
  if (limit != null) out.more = more;
  return out;
}

/**
 * Visible lists that take part in a smart view. Each one is decided
 * separately: shopping may make sense in Important —"don't forget the
 * present"— and none in My Day, where it would only be in the way.
 */
export function smartViewListIds(userId, setting = 'in_my_day') {
  const ids = visibleListIds(userId);
  const taking = new Set(inBatches(ids, (batch) => all(`SELECT id, settings FROM lists WHERE id IN ${IN_IDS}`, batch))
    .filter((list) => normalizeSettings(list.settings)[setting])
    .map((list) => list.id));
  return ids.filter((id) => taking.has(id));
}

/** Pending tasks of the lists that take part in My Day, with one more condition: the rows as they are. */
function myDayRows(userId, condition, ...params) {
  const ids = smartViewListIds(userId, 'in_my_day');
  if (!ids.length) return [];
  return all(
    `SELECT * FROM tasks_tasks
     WHERE list_id IN ${IN_IDS} AND deleted_at IS NULL AND done = 0
       AND (${condition})
     ORDER BY due_date IS NULL, due_date, ${PRIORITY_ORDER}, id`,
    idList(ids), ...params,
  );
}

/**
 * "My Day": what you have marked for today, plus what is due today or overdue.
 * The mark carries the date: what is left undone moves on to the next day where
 * the list carries it over (the default), and goes where it doesn't.
 */
export function getMyDay(userId, { limit = null } = {}) {
  // Before looking, the broom goes over it. The background clock does it every
  // hour, and that is enough to clean up; not to carry over, which has to be
  // done when the app is opened at seven in the morning and not an hour later.
  // Only this person's lists: the whole install's, read and parsed on every
  // look, cost everyone more the more accounts there were.
  const today = todayStr();
  const lists = all(`${CARRY_SOURCE} WHERE l.id IN ${IN_IDS}`, idList(visibleListIds(userId)));
  // A list whose owner's day hasn't turned yet keeps its marks of their today, which may be
  // this person's yesterday: in one that carries over they count as today's here too, as the
  // sidebar counts them (smartCounts), and in one that doesn't they are no longer this day's.
  const carrying = new Set(carryingLists(lists));
  carryOver(lists, carrying);
  const rows = myDayRows(userId,
    'my_day_date <= ? OR (due_date IS NOT NULL AND due_date <= ?)', today, today);
  const mine = (r) => r.my_day_date === today || (r.my_day_date != null && r.my_day_date < today && carrying.has(r.list_id));
  const out = viewSections({
    my_day: rows.filter(mine),
    overdue: rows.filter((r) => !mine(r) && r.due_date && r.due_date < today),
    today: rows.filter((r) => !mine(r) && r.due_date === today),
  }, userId, limit);
  out.my_day = out.my_day.map((task) => ({ ...task, my_day: true }));
  return out;
}

/**
 * "Tomorrow": what has been left planned for tomorrow's My Day, and what is
 * due tomorrow, which will be there too. It serves to prepare the next day by
 * seeing at a glance what already waits. What is overdue is not repeated: if
 * it is still not done, tomorrow it will show up by itself.
 */
export function getTomorrow(userId, { limit = null } = {}) {
  const tomorrow = todayStr(1);
  const rows = myDayRows(userId, 'my_day_date = ? OR due_date = ?', tomorrow, tomorrow);
  const planned = (r) => r.my_day_date === tomorrow;
  return viewSections({
    planned: rows.filter(planned),
    due: rows.filter((r) => !planned(r) && r.due_date === tomorrow),
  }, userId, limit);
}

/**
 * The "My Day" marks of earlier days.
 *
 * By default they move forward to today ("carry over"): what you set out to do
 * yesterday and did not do stays in front instead of vanishing without a trace.
 * Whoever wants the view empty every morning, to decide again what to do today,
 * turns that off in their settings (prefs.carry_over_my_day) or in one list
 * (`carry_over`), and there the old marks are deleted. It is the owner's
 * setting that counts: the mark is the task's, the same for everyone who has
 * the list, so it can't move for one of them and be cleared for another. What
 * is already done is never carried over, and neither is what is in the trash.
 *
 * First what carries over is moved forward and then what is left with an old
 * date is cleaned, so it is enough not to touch something for it to be deleted
 * as always.
 */
export function purgeStaleMyDay() {
  // On its own the clock has nobody's today: it only clears what is old for
  // everyone (before the server's yesterday: nobody is a whole day behind), and
  // never what a list carries over, which waits for its owner to open My Day
  // and moves to *their* today then (getMyDay).
  return run(
    `UPDATE tasks_tasks SET my_day_date = NULL WHERE my_day_date IS NOT NULL AND my_day_date < ?
       AND NOT (done = 0 AND deleted_at IS NULL AND list_id IN ${IN_IDS})`,
    todayStr(-1), idList(carryingLists(all(CARRY_SOURCE))),
  ).changes;
}

/** The lists with what carrying over depends on: their settings and their owner's preferences. */
const CARRY_SOURCE = 'SELECT l.id, l.settings, u.prefs FROM lists l LEFT JOIN users u ON u.id = l.owner_id';

/**
 * Of `lists` (from CARRY_SOURCE), the ids of those that carry My Day over: in
 * My Day, not switched off, and with an owner who carries over. Each owner's
 * preferences are read once, however many lists they have.
 */
function carryingLists(lists) {
  const owners = new Map();
  const ownerCarries = (prefs) => {
    if (!owners.has(prefs)) owners.set(prefs, normalizeUserPrefs(prefs).carry_over_my_day);
    return owners.get(prefs);
  };
  return lists
    .filter((l) => {
      const settings = normalizeSettings(l.settings);
      return settings.in_my_day && settings.carry_over && ownerCarries(l.prefs);
    })
    .map((l) => l.id);
}

/** Of these lists (ids), the ones that carry My Day over, without moving anything: the daily summary's (day.js). */
export const carryingListIds = (ids) => (ids.length
  ? carryingLists(inBatches(ids, (batch) => all(`${CARRY_SOURCE} WHERE l.id IN ${IN_IDS}`, batch)))
  : []);

/**
 * The My Day marks of earlier days, in `lists` (from CARRY_SOURCE): moved forward to today in
 * those that carry them over, cleared in the rest, and what is left with an old date (done, in
 * the trash) cleared too. "Today" and "earlier" are each list's owner's: the mark is the task's,
 * the same for everyone who has the list, and whoever opens My Day a day ahead of the owner
 * (another zone) moved it to their own tomorrow, or cleared it while it was still the owner's today.
 */
function carryOver(lists, carrying = new Set(carryingLists(lists))) {
  const byDay = new Map();
  // Each owner's today once, however many lists they have: a zone is read from their
  // preferences and a day worked out for it, which over thousands of lists is what it costs.
  const days = new Map();
  for (const list of lists) {
    if (!days.has(list.prefs)) days.set(list.prefs, todayIn(zoneOf({ prefs: list.prefs })));
    const day = days.get(list.prefs);
    if (!byDay.has(day)) byDay.set(day, { carry: [], all: [] });
    byDay.get(day).all.push(list.id);
    if (carrying.has(list.id)) byDay.get(day).carry.push(list.id);
  }
  let moved = 0;
  for (const [day, ids] of byDay) {
    if (ids.carry.length) {
      moved += run(
        `UPDATE tasks_tasks SET my_day_date = ?
         WHERE my_day_date IS NOT NULL AND my_day_date < ? AND done = 0 AND deleted_at IS NULL
           AND list_id IN ${IN_IDS}`,
        day, day, idList(ids.carry),
      ).changes;
    }
    run(`UPDATE tasks_tasks SET my_day_date = NULL WHERE my_day_date IS NOT NULL AND my_day_date < ? AND list_id IN ${IN_IDS}`,
      day, idList(ids.all));
  }
  return moved;
}

/** Dynamic list of tasks marked with a star, from all the visible lists. */
export const getImportant = (userId, { includeDone = false } = {}) => importantTasks(userId, { includeDone }).tasks;

/** getImportant() as `{ tasks }`; with `limit` (the assistant's), the first ones and how many `more` there are. */
export function importantTasks(userId, { includeDone = false, limit = null } = {}) {
  const ids = smartViewListIds(userId, 'in_important');
  if (!ids.length) return viewSections({ tasks: [] }, userId, limit);
  const rows = all(
    `SELECT * FROM tasks_tasks
     WHERE list_id IN ${IN_IDS} AND deleted_at IS NULL AND important = 1 ${includeDone ? '' : 'AND done = 0'}
     ORDER BY done, due_date IS NULL, due_date, ${PRIORITY_ORDER}, id DESC`,
    idList(ids),
  );
  return viewSections({ tasks: rows }, userId, limit);
}

/**
 * How many pending tasks each smart view would show, for the sidebar to leave
 * out the empty ones when the person asks for it (`hide_empty_views`). Only
 * counts: nothing is cleaned or carried over here (getMyDay does that when the
 * view is opened), so a mark of an earlier day counts where it would move
 * forward to today.
 */
export function smartCounts(userId) {
  const count = (ids, condition, ...params) => (ids.length
    ? Number(get(
      `SELECT COUNT(*) AS n FROM tasks_tasks
       WHERE list_id IN ${IN_IDS} AND deleted_at IS NULL AND done = 0 AND (${condition})`,
      idList(ids), ...params,
    ).n)
    : 0);
  const today = todayStr();
  const tomorrow = todayStr(1);
  const myDay = smartViewListIds(userId, 'in_my_day');
  const carrying = carryingLists(all(`${CARRY_SOURCE} WHERE l.id IN ${IN_IDS}`, idList(myDay)));
  return {
    today: count(myDay,
      `my_day_date = ? OR (due_date IS NOT NULL AND due_date <= ?)
       OR (my_day_date IS NOT NULL AND my_day_date < ? AND list_id IN ${IN_IDS})`,
      today, today, today, idList(carrying)),
    tomorrow: count(myDay, 'my_day_date = ? OR due_date = ?', tomorrow, tomorrow),
    important: count(smartViewListIds(userId, 'in_important'), 'important = 1'),
    agenda: count(visibleListIds(userId), 'due_date IS NOT NULL AND due_date <= ?', todayStr(7)),
  };
}

export const searchTasks = (userId, query) => searchPage(userId, query).tasks;

/**
 * searchTasks() as `{ tasks }`, plus with `count` how many `more` match than
 * the `limit` that came (one more statement, only when the limit is reached).
 */
export function searchPage(userId, query, { limit = 50, includeDone = true, count = false } = {}) {
  const ids = visibleListIds(userId);
  if (!ids.length || !query) return { tasks: [], ...(count ? { more: 0 } : {}) };
  const like = `%${query.replace(/[%_]/g, (m) => `\\${m}`)}%`;
  const where = `list_id IN ${IN_IDS} AND deleted_at IS NULL
       AND (title LIKE ? ESCAPE '\\' OR notes LIKE ? ESCAPE '\\')
       ${includeDone ? '' : 'AND done = 0'}`;
  const rows = all(
    `SELECT * FROM tasks_tasks
     WHERE ${where}
     ORDER BY done, due_date IS NULL, due_date, id DESC
     LIMIT ?`,
    idList(ids), like, like, limit,
  );
  const tasks = withListsInfo(serializeTasks(rows), userId);
  if (!count) return { tasks };
  const more = rows.length < limit ? 0
    : Number(get(`SELECT COUNT(*) AS n FROM tasks_tasks WHERE ${where}`, idList(ids), like, like).n) - rows.length;
  return { tasks, more };
}

export function getSummary(userId) {
  // The workspace's lists in its order, without building it (its shares, members, sections and
  // the people it names): only their name and icon are told. Its offers are still claimed, as
  // asking for the workspace did.
  claimAddressOffers(userId);
  const today = todayStr();
  const rows = [...ownListRows(userId), ...sharedListRows(userId)];
  const statsOf = new Map(inBatches(rows.map((l) => l.id), (batch) => all(
    `SELECT list_id,
       SUM(CASE WHEN done = 0 THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN done = 0 AND due_date IS NOT NULL AND due_date < ? THEN 1 ELSE 0 END) AS overdue,
       SUM(CASE WHEN done = 0 AND due_date = ? THEN 1 ELSE 0 END) AS due_today
     FROM tasks_tasks WHERE list_id IN ${IN_IDS} AND deleted_at IS NULL GROUP BY list_id`,
    today, today, batch,
  )).map((stats) => [stats.list_id, stats]));
  const lists = rows.map((l) => {
    const stats = statsOf.get(l.id) || {};
    return {
      id: l.id,
      name: l.name,
      icon: l.icon,
      shared_with_me: l.owner_id !== userId,
      pending: Number(stats.pending || 0),
      overdue: Number(stats.overdue || 0),
      due_today: Number(stats.due_today || 0),
    };
  });
  return {
    date: today,
    total_pending: lists.reduce((n, l) => n + l.pending, 0),
    total_overdue: lists.reduce((n, l) => n + l.overdue, 0),
    total_due_today: lists.reduce((n, l) => n + l.due_today, 0),
    lists,
  };
}

/**
 * How many pending tasks are overdue or due today in every list one has, in
 * the zone of whoever it is for: the summary's total_overdue + total_due_today
 * in one count, the number on the icon of Cronum Work's app (reminders.js).
 */
export function dueCount(userId) {
  const ids = visibleListIds(userId);
  if (!ids.length) return 0;
  return Number(get(
    `SELECT COUNT(*) AS n FROM tasks_tasks
     WHERE list_id IN ${IN_IDS} AND deleted_at IS NULL AND done = 0 AND due_date IS NOT NULL AND due_date <= ?`,
    idList(ids), todayStr(),
  ).n || 0);
}

/* --------------------------------- writing -------------------------------- */

/**
 * A task that is not in the trash.
 *
 * Being there it does not exist for anyone but the trash itself: it is not
 * edited, completed or given steps. "Not found" is answered and not "it is
 * deleted" because for whoever asks it is the same, and that way the client
 * does not have to learn a new case.
 */
function liveTask(taskId) {
  const task = get('SELECT * FROM tasks_tasks WHERE id = ? AND deleted_at IS NULL', taskId);
  if (!task) throw notFound('task_not_found');
  return task;
}

export const nextSort = (table, column, id) =>
  Number(get(`SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM ${table} WHERE ${column} = ?`, id).n);

/**
 * Hands out the next number and sets it aside so that it does not come out again.
 *
 * The stored counter is read and incremented, instead of computing a MAX: that
 * way deleting the last task does not return its number to the wheel. A number
 * that is recycled stops being useful for quoting, which is all it does here.
 */
export function nextListNumber(listId) {
  const row = get('SELECT next_task_number AS n FROM lists WHERE id = ?', listId);
  const number = Number(row?.n) || 1;
  run('UPDATE lists SET next_task_number = ? WHERE id = ?', number + 1, listId);
  return number;
}

/** The same, inside a task, for its steps. */
export function nextSubtaskNumber(taskId) {
  const row = get('SELECT next_subtask_number AS n FROM tasks_tasks WHERE id = ?', taskId);
  const number = Number(row?.n) || 1;
  run('UPDATE tasks_tasks SET next_subtask_number = ? WHERE id = ?', number + 1, taskId);
  return number;
}

/**
 * A place for a new task at the top of the list.
 *
 * It goes below the smallest instead of renumbering the others: that way
 * adding something costs one write and not as many as there are tasks.
 * Negative gaps bother nobody, because the order is only read by comparing.
 */
const firstSort = (listId) =>
  Number(get('SELECT COALESCE(MIN(sort_order), 0) - 1 AS n FROM tasks_tasks WHERE list_id = ? AND deleted_at IS NULL', listId).n);

/**
 * Whom a task of this list can be assigned to: someone who can edit the list
 * (its owner or whoever has it shared with "edit"), or nobody. Someone who can
 * only look could not even tick it off.
 */
function assignable(listId, userId) {
  if (userId == null || userId === '') return null;
  const id = Number(userId);
  if (!canEditList(listId, id)) throw badRequest('assignee_not_editor');
  return id;
}

/**
 * Giving a task to someone else is the list owner's plan's (assign). Taking it
 * oneself, or leaving it with whoever has it, is always possible: who was
 * assigned stays when the owner drops to a smaller plan.
 */
function checkAssign(listId, actorId, assigneeId, current = null) {
  if (assigneeId == null || assigneeId === actorId || assigneeId === current) return;
  suite.entitlements.require(get('SELECT u.* FROM users u JOIN lists l ON l.owner_id = u.id WHERE l.id = ?', listId), 'assign');
}

/** Turning on a list's assignments (assign_tasks) is for an owner whose plan assigns. */
export function requireAssignments(owner) {
  suite.entitlements.require(owner, 'assign');
}

/**
 * Someone who stops editing a list —it is no longer shared with them, or only
 * to look— stops having its tasks assigned.
 */
export function dropAssignments(listId, userId) {
  const { changes } = run('UPDATE tasks_tasks SET assigned_to = NULL WHERE list_id = ? AND assigned_to = ?', listId, userId);
  if (changes) publish({ type: 'task', listId, by: null });
}

/**
 * Ceilings on what one request can ask for. Everything here runs on one thread
 * for every account: a request with a quarter of a million titles kept the
 * server busy for minutes, for everyone. These are far above what a person
 * pastes or an assistant sends, and far below what hurts.
 */
export const MAX_BATCH = 200;          // tasks added at once ("titles", add_tasks)
export const MAX_SUBTASKS = 100;       // steps in a task: past that it is a list
export const SUBTASK_TITLE_MAX = 300;

/**
 * A task's notes: a few pages at most. Every list is read whole, notes and all,
 * on every load and into the offline copy of every device that has it, where a
 * few megabytes are shared with the changes waiting for a signal.
 */
export const NOTES_MAX = 10000;
function checkNotes(notes) {
  if (notes != null && String(notes).length > NOTES_MAX) throw badRequest('field_too_long', { field: 'notes', max: NOTES_MAX });
}

/**
 * A task's title, trimmed: required, and at most TITLE_MAX characters, made or edited, by the web,
 * the API or an assistant alike. It travels to every device's offline copy and in every push.
 */
export const TITLE_MAX = 500;
function checkTitle(value) {
  const title = String(value || '').trim();
  if (!title) throw badRequest('field_required', { field: 'title' });
  if (title.length > TITLE_MAX) throw badRequest('field_too_long', { field: 'title', max: TITLE_MAX });
  return title;
}

/** What a device names a task it creates (see createTask): a UUID, or something like it. */
const CLIENT_REF = /^[\w-]{8,64}$/;

/** The steps of a new task, checked as addSubtask checks one. */
function cleanSubtasks(subtasks) {
  const titles = subtasks
    .map((s) => (typeof s === 'string' ? s : s?.title))
    .map((t) => String(t || '').trim())
    .filter(Boolean);
  if (titles.length > MAX_SUBTASKS) throw badRequest('too_many_subtasks', { max: MAX_SUBTASKS });
  if (titles.some((t) => t.length > SUBTASK_TITLE_MAX)) throw badRequest('field_too_long', { field: 'title', max: SUBTASK_TITLE_MAX });
  return titles;
}

/**
 * Several tasks at once, in one transaction: one write to disk instead of one
 * per task, and all of them or none.
 */
export function createTasks(listId, userId, entries, options = {}) {
  if (entries.length > MAX_BATCH) throw badRequest('too_many_tasks', { max: MAX_BATCH });
  return tx(() => entries.map((entry) => createTask(listId, userId, entry, options)));
}

/**
 * `via`: the assistant someone did it through (suite-core's principal.via),
 * kept next to who did it. Never from what the request says: only the MCP's
 * own principal carries it.
 */
export function createTask(listId, userId, data = {}, { via = null } = {}) {
  const { list } = listAccess(listId, userId, { requireEdit: true });
  const settings = normalizeSettings(list.settings);
  const title = checkTitle(data.title);
  checkNotes(data.notes);
  const subtasks = settings.show_subtasks && Array.isArray(data.subtasks) ? cleanSubtasks(data.subtasks) : [];
  // The same creation arriving again (the device gave up waiting, or sent it
  // from its queue, and the first one had arrived) is the task it already made.
  const clientRef = CLIENT_REF.test(String(data.client_ref ?? '')) ? String(data.client_ref) : null;
  if (clientRef) {
    const same = get('SELECT * FROM tasks_tasks WHERE list_id = ? AND client_ref = ?', listId, clientRef);
    if (same) return serializeTask(same);
  }

  // Product category: the one given, the one used last time, or none.
  let itemCategoryId = null;
  if (data.item_category_id != null) {
    const category = get('SELECT id FROM item_categories WHERE id = ? AND list_id = ?',
      Number(data.item_category_id), listId);
    if (!category) throw badRequest('category_not_in_list');
    itemCategoryId = category.id;
  } else if (data.item_category) {
    itemCategoryId = findItemCategory(listId, data.item_category)?.id
      ?? createItemCategory(listId, { name: data.item_category }).id;
  } else {
    itemCategoryId = rememberedCategory(listId, title);
  }

  const { quantity, unit } = normalizeQuantity(data.quantity, data.unit, settings);
  const assignee = settings.assign_tasks ? assignable(listId, data.assigned_to) : null;
  checkAssign(listId, userId, assignee);
  // A repeat goes by a date: only in lists that show them, as the due date. One set without a
  // date gives the task its first day of the rule from today.
  let dueDate = settings.show_due_dates ? (data.due_date || null) : null;
  const repeat = settings.show_due_dates ? repeatRule(data.repeat, dueDate) : null;
  if (repeat && !dueDate) dueDate = firstOnOrAfter(repeat, todayStr());

  return tx(() => {
    const sortOrder = data.sort_order != null
      ? Number(data.sort_order)
      : (settings.new_task_position === 'top' ? firstSort(listId) : nextSort('tasks_tasks', 'list_id', listId));
    // The number is always handed out, even if the list does not show them: it
    // belongs to the task, and the setting only decides whether it is seen.
    const number = nextListNumber(listId);
    const { lastInsertRowid } = run(
      `INSERT INTO tasks_tasks (list_id, title, notes, due_date, remind_at, priority, sort_order, created_by, created_via, important, item_category_id, my_day_date, quantity, unit, list_number, assigned_to, client_ref, repeat_rule)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      listId, title,
      settings.show_notes ? (data.notes || null) : null,
      dueDate,
      settings.show_reminders ? (data.remind_at || null) : null,
      settings.show_priority ? (data.priority || 'none') : 'none',
      sortOrder, userId, via || null,
      data.important && settings.in_important ? 1 : 0,
      itemCategoryId,
      settings.in_my_day ? myDayDate(data.my_day) : null,
      quantity, unit, number, assignee, clientRef, repeat ? JSON.stringify(repeat) : null,
    );
    rememberItem(listId, title, itemCategoryId, quantity, unit);
    subtasks.forEach((t, i) => run(
      'INSERT INTO subtasks (task_id, title, sort_order, task_number) VALUES (?, ?, ?, ?)',
      lastInsertRowid, t, i, nextSubtaskNumber(lastInsertRowid),
    ));
    const created = serializeTask(get('SELECT * FROM tasks_tasks WHERE id = ?', lastInsertRowid));
    publish({ type: 'task', listId, by: userId });
    noteChange({ listId, actorId: userId, kind: 'add', title });
    notifyAssignment(created, assignee, userId).catch(() => {});
    return created;
  });
}

const TASK_FIELDS = ['title', 'notes', 'due_date', 'priority', 'sort_order', 'list_id', 'item_category_id'];

/* ------------------------------ repeating ------------------------------- */

/** A request's repeat as stored (public/js/repeat.js), or null; one not understood is a 400. */
function repeatRule(value, due) {
  try {
    return normalizeRepeat(value, due || todayStr());
  } catch (err) {
    if (err instanceof RepeatError) throw badRequest('repeat_invalid', { reason: err.message });
    throw err;
  }
}

/**
 * The next one of a repeating task just completed (`row`, as it is now): in the same list, with
 * its title, notes, priority, section, quantity, assignee, star (`important`, which completing
 * took away) and rule, its steps all pending, its due date the rule's next one and its reminder
 * moved by as many days, at the same hour. Not its files, its links or My Day: those were the
 * completed one's. Made by whoever made the first, so the same people may delete it. Its id, or
 * null when the rule has no day left (`until`): the series ended with this one.
 */
function makeNextRepeat(row, { important, via }) {
  const rule = readRepeat(row.repeat_rule);
  const due = nextDue(rule, row.due_date, todayStr());
  if (!due) return null;
  return copyOfRepeat(row, { due, rule, important, via });
}

/**
 * A task like `row` on `due` (its reminder moved by as many days, at the same hour), with `rule`
 * (null: one on its own), and `title` and `notes` when they change; its steps pending, or as they
 * are with `keepSteps`. In the same list, made by whoever made `row`. Its id.
 */
function copyOfRepeat(row, { due, rule, important = row.important, via = null, title = row.title, notes = row.notes, keepSteps = false }) {
  const shift = dayShift(row.due_date || todayStr(), due);
  const remindAt = row.remind_at ? shiftDays(row.remind_at, shift, currentZone()) : null;
  const { lastInsertRowid } = run(
    `INSERT INTO tasks_tasks (list_id, title, notes, due_date, remind_at, priority, sort_order, created_by, created_via,
       important, item_category_id, quantity, unit, list_number, assigned_to, repeat_rule)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.list_id, title, notes, due, remindAt, row.priority, row.sort_order, row.created_by, via || null,
    important ? 1 : 0, row.item_category_id, row.quantity, row.unit, nextListNumber(row.list_id), row.assigned_to,
    rule ? JSON.stringify(rule) : null,
  );
  listSubtasks(row.id).forEach((step, at) => run(
    'INSERT INTO subtasks (task_id, title, sort_order, task_number, done) VALUES (?, ?, ?, ?, ?)',
    lastInsertRowid, step.title, at, nextSubtaskNumber(lastInsertRowid), keepSteps && step.done ? 1 : 0,
  ));
  return Number(lastInsertRowid);
}

/**
 * A repeating task ticked as pending again, the next one its completion made: taken back while
 * nobody has touched it (a mistaken tick leaves no twin behind); once someone has, it stays and
 * goes on repeating, and this one stops, so there are never two of the same chain. True when
 * it was taken back.
 */
function takeBackRepeat(task) {
  const next = get('SELECT * FROM tasks_tasks WHERE id = ?', task.repeated_as);
  const untouched = next && !next.deleted_at && !next.done && next.updated_by == null
    && !get('SELECT 1 FROM subtasks WHERE task_id = ? AND done = 1', next.id)
    && !attachmentCount(next.id);
  if (untouched) {
    run('DELETE FROM tasks_tasks WHERE id = ?', next.id);
    suite.links?.changed('task', next.id);
  } else if (next) {
    run('UPDATE tasks_tasks SET repeat_rule = NULL WHERE id = ?', task.id);
  }
  run('UPDATE tasks_tasks SET repeated_as = NULL WHERE id = ?', task.id);
  return Boolean(untouched);
}

const REPEAT_SCOPES = ['this', 'following'];
const REPEAT_ACTIONS = ['change', 'skip', 'stop'];

/**
 * One day of a repeating task's series, as a phone's calendar asks it: "only this one" or "this
 * one and the following". `day` is the task's own due date or one of the days ahead the calendar
 * shows (calendar.js, isComingDay); `action`:
 *
 * - `skip`: that day goes. Its own day: the task moves on to its next one, as if done, its steps
 *   pending (no day left: it goes to the trash). A day ahead: the rule leaves it out (`skip`).
 * - `stop`: no more from that day on. Its own day: the task goes to the trash. A day ahead: the
 *   rule's last day is the one before (`until`).
 * - `change` with `changes` ({ title, notes, due_date, repeat }): with `scope: 'this'`, that day
 *   alone. Its own day moved, and nothing else changed, just moves (the rule keeps its day);
 *   otherwise that day is left out of the series and a task on its own is made with the changes,
 *   on its day or the new one. With `scope: 'following'`: its own day is the task, changed as
 *   any edit changes it (a new date moves the rule's day too); a day ahead splits the series:
 *   this one ends the day before, and a new task starts on that day (or the new one), with the
 *   changes and the rule (or `repeat`'s).
 *
 * → { task: the task as it is now (null when it went to the trash), created: the task made, if
 * any }. Counted from completion there are no days ahead: only its own day.
 */
export function repeatDay(taskId, userId, { day, scope = 'this', action = 'change', changes = {} } = {}, { via = null } = {}) {
  const task = liveTask(taskId);
  const { list } = listAccess(task.list_id, userId, { requireEdit: true });
  const rule = readRepeat(task.repeat_rule);
  if (!rule || task.done) throw badRequest('repeat_day_invalid');
  if (!REPEAT_SCOPES.includes(scope) || !REPEAT_ACTIONS.includes(action)) throw badRequest('repeat_day_invalid');
  const today = todayStr();
  const own = day === task.due_date;
  if (!own && !isComingDay(rule, task.due_date, today, day)) throw badRequest('repeat_day_invalid');
  const fields = {};
  if (changes.title != null) {
    fields.title = String(changes.title).trim();
    if (!fields.title) throw badRequest('field_required', { field: 'title' });
    if (fields.title.length > 500) throw badRequest('field_too_long', { field: 'title', max: 500 });
  }
  if ('notes' in changes) {
    checkNotes(changes.notes);
    fields.notes = changes.notes || null;
  }
  const moveTo = changes.due_date || null;
  if (moveTo && !/^\d{4}-\d{2}-\d{2}$/.test(moveTo)) throw badRequest('field_invalid', { field: 'due_date' });
  const saveRule = (next) => run('UPDATE tasks_tasks SET repeat_rule = ?, updated_at = datetime(\'now\'), updated_by = ?, updated_via = ? WHERE id = ?',
    next ? JSON.stringify(next) : null, userId, via || null, taskId);
  const done = (created = null) => {
    publish({ type: 'task', listId: list.id, by: userId });
    suite.links?.changed('task', taskId);
    const now = get('SELECT * FROM tasks_tasks WHERE id = ? AND deleted_at IS NULL', taskId);
    return {
      task: now ? serializeTask(now) : null,
      created: created ? serializeTask(get('SELECT * FROM tasks_tasks WHERE id = ?', created)) : null,
    };
  };
  const leaveOut = (d) => repeatRule({ ...rule, skip: [...(rule.skip || []), d] }, task.due_date);
  // Its own day gone: on to the next, as completing would, but nothing done.
  const moveOn = () => {
    const next = nextDue(rule, task.due_date, today);
    if (!next) return false;
    const remindAt = task.remind_at ? shiftDays(task.remind_at, dayShift(task.due_date, next), currentZone()) : null;
    run(`UPDATE tasks_tasks SET due_date = ?, remind_at = ?, reminded_at = NULL, updated_at = datetime('now'),
           updated_by = ?, updated_via = ? WHERE id = ?`, next, remindAt, userId, via || null, taskId);
    run('UPDATE subtasks SET done = 0 WHERE task_id = ?', taskId);
    return true;
  };

  if (action === 'skip' || action === 'stop') {
    if (own) {
      if (action === 'skip' && tx(moveOn)) return done();
      deleteTask(taskId, userId);
      return { task: null, created: null };
    }
    tx(() => saveRule(action === 'skip' ? leaveOut(day)
      : repeatRule({ ...rule, until: dayBefore(day) }, task.due_date)));
    return done();
  }

  if (scope === 'following') {
    if (own) {
      const patch = { ...fields };
      if (moveTo) patch.due_date = moveTo;
      if ('repeat' in changes) patch.repeat = changes.repeat;
      updateTask(taskId, userId, patch, { via });
      return done();
    }
    const start = moveTo || day;
    const ahead = (rule.skip || []).filter((d) => d >= day);
    const theirs = 'repeat' in changes
      ? repeatRule(changes.repeat, start)
      : repeatRule(reanchor({ ...rule, skip: ahead }, start, day), start);
    const created = tx(() => {
      saveRule(repeatRule({ ...rule, until: dayBefore(day) }, task.due_date));
      return copyOfRepeat(task, { due: start, rule: theirs, via, ...fields });
    });
    return done(created);
  }

  // Only this one.
  if (own && !Object.keys(fields).length) {
    if (moveTo) updateTask(taskId, userId, { due_date: moveTo, repeat_scope: 'this' }, { via });
    return done();
  }
  const created = tx(() => {
    const id = copyOfRepeat(task, { due: moveTo || day, rule: null, via, keepSteps: own, ...fields });
    if (own) {
      if (!moveOn()) saveRule(null);
    } else {
      saveRule(leaveOut(day));
    }
    return id;
  });
  return done(created);
}

/**
 * Does this change arrive late?
 *
 * Only the changes that waited in the pocket without coverage ask it: they
 * bring the time they were made, and if the task was touched afterwards, they
 * lose. It is the rule of "the newest wins", which without this would become
 * "whoever recovers the signal first wins".
 *
 * `updated_at` is written by SQLite in UTC and without the final Z, hence the addition.
 */
function arrivesLate(task, clientTs) {
  if (clientTs == null) return false;
  const madeAt = Number(clientTs);
  if (!Number.isFinite(madeAt)) return false;
  const touchedAt = Date.parse(`${String(task.updated_at).replace(' ', 'T')}Z`);
  return Number.isFinite(touchedAt) && touchedAt > madeAt;
}

/**
 * A copy of `task` in `target`, made by `userId` (updateTask's `copy`): its
 * title, notes, due date, priority, quantity, star and steps, done or not, as
 * the destination's settings take them; its section if the destination has one
 * of the same name. Not its files, its assignee, its reminder (which would ring
 * twice) or its links: those are the original's, which stays where it was. The
 * rest of `patch` then goes to the copy.
 */
function copyTask(task, target, userId, patch, { via = null } = {}) {
  const steps = listSubtasks(task.id);
  const category = task.item_category_id ? get('SELECT name FROM item_categories WHERE id = ?', task.item_category_id) : null;
  return tx(() => {
    const copy = createTask(target.id, userId, {
      title: task.title, notes: task.notes, due_date: task.due_date, priority: task.priority,
      important: Boolean(task.important) && !task.done, quantity: task.quantity, unit: task.unit,
      item_category_id: category ? findItemCategory(target.id, category.name)?.id ?? null : null,
      subtasks: steps.map((step) => step.title),
      // How it repeats, while it is still to do: a completed one already made its next.
      repeat: task.done ? null : readRepeat(task.repeat_rule),
    }, { via });
    const copied = listSubtasks(copy.id);
    steps.forEach((step, at) => {
      if (step.done && copied[at]) run('UPDATE subtasks SET done = 1 WHERE id = ?', copied[at].id);
    });
    if (task.done) run('UPDATE tasks_tasks SET done = 1, completed_at = ?, completed_by = ? WHERE id = ?', task.completed_at, task.completed_by ?? null, copy.id);
    // Done long ago and now someone else's: their plan's days count from today (sweep, HELD).
    if (target.owner_id !== get('SELECT owner_id FROM lists WHERE id = ?', task.list_id)?.owner_id) {
      run('UPDATE tasks_tasks SET owner_since = ? WHERE id = ?', new Date().toISOString(), copy.id);
    }
    const { list_id: _to, copy: _copy, client_ts: _ts, ...rest } = patch;
    if (Object.keys(rest).length) return updateTask(copy.id, userId, rest, { via });
    return serializeTask(get('SELECT * FROM tasks_tasks WHERE id = ?', copy.id));
  });
}

/**
 * Updates a task.
 *
 * Completing never deletes: crossing something out and losing it are different
 * things. The shopping list used to do it —ticking "milk" made the row vanish
 * from the database— and that left whoever shares the list not knowing what
 * had been bought and what had been removed. What is crossed out stays; for it
 * to disappear it has to be deleted on purpose.
 */
export function updateTask(taskId, userId, patch = {}, { via = null } = {}) {
  const task = liveTask(taskId);
  const { list } = listAccess(task.list_id, userId, { requireEdit: true });
  const settings = normalizeSettings(list.settings);
  // "Moved" to the list it is already in, it stays as it is: a new number and the end of the
  // list were what a move gives, and its #N is what people quote.
  if ('list_id' in patch && Number(patch.list_id) === task.list_id) {
    const { list_id: _same, ...rest } = patch;
    patch = rest;
  }

  // Moving it into a list that isn't its owner's takes it away from them: only
  // the owner may (and then gives it to the other list's owner). Anyone else
  // is refused with a copy offered (403 not_yours, copy: true), and with
  // `copy` gets one in that list, theirs, the original left as it was
  // (ownership.js). Between two lists of the same owner it is still a move.
  // And `copy` is a copy whoever asks: it was looked at only where the move was going to be
  // refused, so the owner asking for one moved the task, into someone else's list giving it away.
  if ('list_id' in patch && Number(patch.list_id) !== task.list_id) {
    const { list: target } = listAccess(Number(patch.list_id), userId, { requireEdit: true });
    if (patch.copy) return copyTask(task, target, userId, patch, { via });
    if (target.owner_id !== list.owner_id && userId !== list.owner_id) ownership.requireOwner(userId, list.owner_id, { copy: true });
  }

  if (arrivesLate(task, patch.client_ts)) {
    throw stale('stale_update', { title: task.title, task: withListInfo(serializeTask(task), userId) });
  }

  // A category given by its name: made on the spot in the app, maybe
  // without signal, so its id was not known. It is the list's one with that
  // exact name, or made now: made twice, it is still one. Only if the change
  // doesn't also point at one: changes queued offline are joined, and the last
  // one said is the one that counts (the app sends `item_category: null` with
  // every other change of category).
  if (patch.item_category && patch.item_category_id == null) {
    const categoryListId = 'list_id' in patch ? Number(patch.list_id) : task.list_id;
    patch = { ...patch, item_category_id: createItemCategory(categoryListId, patch.item_category).id };
  }

  const sets = [];
  const params = [];

  // How it repeats (public/js/repeat.js). It goes by the due date: only where the list it ends up
  // in shows them, and one set on a task without a date gives it the rule's first day from
  // today. A date moved by hand moves a monthly or yearly rule's day with it; a date taken
  // away stops it repeating. Taking one away is always allowed.
  const ruleListId = 'list_id' in patch ? Number(patch.list_id) : task.list_id;
  if ('repeat' in patch) {
    const target = ruleListId === list.id ? list : get('SELECT * FROM lists WHERE id = ?', ruleListId);
    const due = 'due_date' in patch ? patch.due_date : task.due_date;
    const rule = repeatRule(patch.repeat, due);
    if (rule && !normalizeSettings(target.settings).show_due_dates) {
      throw badRequest('list_no_due_dates', { name: target.name });
    }
    if (rule && !due) patch = { ...patch, due_date: firstOnOrAfter(rule, todayStr()) };
    sets.push('repeat_rule = ?');
    params.push(rule ? JSON.stringify(rule) : null);
  } else if ('due_date' in patch && task.repeat_rule && patch.due_date !== task.due_date
    && !(patch.repeat_scope === 'this' && patch.due_date)) {
    // Moved for this one only (`repeat_scope: 'this'`, the page's "Only this one"), the rule keeps
    // its day: the next one falls where it always did.
    const rule = patch.due_date ? reanchor(readRepeat(task.repeat_rule), patch.due_date, task.due_date) : null;
    sets.push('repeat_rule = ?');
    params.push(rule ? JSON.stringify(rule) : null);
  }
  for (const field of TASK_FIELDS) {
    if (!(field in patch)) continue;
    let value = patch[field];
    if (field === 'title') value = checkTitle(value);
    if (field === 'notes') checkNotes(value);
    if (field === 'list_id') {
      // Moving to another list: the destination list has to be editable too.
      listAccess(value, userId, { requireEdit: true });
      sets.push('sort_order = ?');
      params.push(nextSort('tasks_tasks', 'list_id', value));

      // The number belongs to the list, not to the task, so in the new one it
      // gets a new one. Keeping the old one would clash with the one another
      // task already had there —two "#7" in the same list— and the destination
      // counter would still not know that number is given, handing it out again.
      sets.push('list_number = ?');
      params.push(nextListNumber(value));

      // And its section, which belonged to the origin list. If the destination
      // has one with the same name it is used; if not, the task arrives without
      // a section. Without this it keeps pointing at a category of another
      // list, which is not seen anywhere but is there, crooked.
      if (!('item_category_id' in patch)) {
        const previousCategory = task.item_category_id
          ? get('SELECT name FROM item_categories WHERE id = ?', task.item_category_id)
          : null;
        const equivalent = previousCategory ? findItemCategory(value, previousCategory.name) : null;
        sets.push('item_category_id = ?');
        params.push(equivalent?.id ?? null);
      }

      // Into a list of someone else's it is theirs from now: their plan's days count from today
      // (sweep, HELD), so a task done long ago, given to a smaller plan, doesn't go at once.
      // Between one owner's lists nothing changes hands.
      if (get('SELECT owner_id FROM lists WHERE id = ?', value)?.owner_id !== list.owner_id) {
        sets.push('owner_since = ?');
        params.push(new Date().toISOString());
      }
    }
    if (field === 'item_category_id') {
      value = value == null || value === '' ? null : Number(value);
      // If the same call moves it to another list, the section has to belong to
      // the destination list: checking it against the origin would reject it.
      const categoryListId = 'list_id' in patch ? Number(patch.list_id) : task.list_id;
      if (value != null && !get('SELECT id FROM item_categories WHERE id = ? AND list_id = ?', value, categoryListId)) {
        throw badRequest('category_not_in_list');
      }
      // Next time this product is added it will go to the same category.
      rememberItemCategory(categoryListId, patch.title ?? task.title, value);
    }
    sets.push(`${field} = ?`);
    params.push(value === '' && field !== 'title' ? null : value);
  }

  if ('important' in patch) {
    if (patch.important && !settings.in_important) {
      throw badRequest('list_not_in_important', { name: list.name });
    }
    sets.push('important = ?');
    params.push(patch.important ? 1 : 0);
  }

  if ('quantity' in patch || 'unit' in patch) {
    const current = get('SELECT quantity, unit FROM tasks_tasks WHERE id = ?', taskId);
    const { quantity, unit } = normalizeQuantity(
      'quantity' in patch ? patch.quantity : current.quantity,
      'unit' in patch ? patch.unit : current.unit,
      settings,
    );
    sets.push('quantity = ?', 'unit = ?');
    params.push(quantity, unit);
  }

  // Whom it is for: only where the list it ends up in assigns tasks, and
  // only to someone who can edit that list. Moved to a list its assignee cannot
  // edit, it arrives unassigned.
  const targetListId = 'list_id' in patch ? Number(patch.list_id) : task.list_id;
  let newAssignee = null;
  if ('assigned_to' in patch) {
    const target = targetListId === list.id ? list : get('SELECT * FROM lists WHERE id = ?', targetListId);
    const wanted = patch.assigned_to == null || patch.assigned_to === '' ? null : patch.assigned_to;
    if (wanted != null && !normalizeSettings(target.settings).assign_tasks) {
      throw badRequest('list_no_assignments', { name: target.name });
    }
    const assignee = assignable(targetListId, wanted);
    checkAssign(targetListId, userId, assignee, targetListId === task.list_id ? task.assigned_to : null);
    sets.push('assigned_to = ?');
    params.push(assignee);
    if (assignee != null && assignee !== task.assigned_to) newAssignee = assignee;
  } else if ('list_id' in patch && task.assigned_to && !canEditList(targetListId, task.assigned_to)) {
    sets.push('assigned_to = ?');
    params.push(null);
  }

  // A reminder that changes is a new reminder: it has not gone out yet. Only
  // where the list it ends up in reminds; taking one away is always allowed.
  if ('remind_at' in patch) {
    const target = targetListId === list.id ? list : get('SELECT * FROM lists WHERE id = ?', targetListId);
    if (patch.remind_at && !normalizeSettings(target.settings).show_reminders) {
      throw badRequest('list_no_reminders', { name: target.name });
    }
    sets.push('remind_at = ?', 'reminded_at = ?');
    params.push(patch.remind_at || null, null);
  }

  if ('my_day' in patch) {
    if (patch.my_day && !settings.in_my_day) {
      throw badRequest('list_not_in_my_day', { name: list.name });
    }
    sets.push('my_day_date = ?');
    params.push(myDayDate(patch.my_day));
  }

  if ('done' in patch) {
    const done = patch.done ? 1 : 0;
    // Completing removes the star: "Important" only holds live things.
    if (done && !('important' in patch)) {
      sets.push('important = ?');
      params.push(0);
    }
    // Only when it becomes done: completed again (a link's "Complete together", a change sent
    // twice) the list's people heard it already.
    if (done && !task.done) noteChange({ listId: list.id, actorId: userId, kind: 'done', title: task.title });
    // When it became done, not when it was last said to be: completing again what is already
    // done (a change sent twice, a second device) keeps its time, or yesterday's would count as
    // done today in the daily summary (day.js) and climb the public page's list.
    // And who did it, kept apart from who touched it last: a note added afterwards is not completing it.
    sets.push('done = ?', 'completed_at = ?', 'completed_by = ?');
    params.push(done, done ? (task.done ? task.completed_at : new Date().toISOString()) : null,
      done ? (task.done ? task.completed_by ?? null : userId) : null);
  }

  // A repeating task completed makes its next one (once: completing it again makes no other),
  // and ticked as pending again takes that one back while untouched (makeNextRepeat, takeBackRepeat).
  let nextId = null;
  let takenBack = null;
  if (sets.length) {
    // A change by hand leaves no assistant: the last one to touch it is who counts.
    sets.push("updated_at = datetime('now')", 'updated_by = ?', 'updated_via = ?');
    params.push(userId, via || null);
    tx(() => {
      run(`UPDATE tasks_tasks SET ${sets.join(', ')} WHERE id = ?`, ...params, taskId);
      if ('done' in patch && patch.done && !task.done && task.repeated_as == null) {
        const row = get('SELECT * FROM tasks_tasks WHERE id = ?', taskId);
        if (readRepeat(row.repeat_rule)) {
          nextId = makeNextRepeat(row, { important: 'important' in patch ? patch.important : task.important, via });
          if (nextId) run('UPDATE tasks_tasks SET repeated_as = ? WHERE id = ?', nextId, taskId);
        }
      } else if ('done' in patch && !patch.done && task.done && task.repeated_as != null) {
        const id = task.repeated_as;
        if (takeBackRepeat(task)) takenBack = id;
      }
      // In Cronum Work (suite-core links.js): what it is linked with shows the change, and the
      // other side of a link "done together" is completed or reopened with it, in this transaction.
      if ('done' in patch) suite.links?.done('task', taskId, Boolean(patch.done), { user: suite.accounts.byId(userId) });
      else suite.links?.changed('task', taskId);
    });
    publish({ type: 'task', listId: list.id, by: userId });
    // If it was moved to another list, the destination list is told too.
    if ('list_id' in patch && Number(patch.list_id) !== list.id) {
      publish({ type: 'task', listId: Number(patch.list_id), by: userId });
    }
  }
  const updated = serializeTask(get('SELECT * FROM tasks_tasks WHERE id = ?', taskId));
  notifyAssignment(updated, newAssignee, userId).catch(() => {});
  // The page draws the next one at once, and takes away the one taken back, without asking again.
  if (nextId) updated.next = serializeTask(get('SELECT * FROM tasks_tasks WHERE id = ?', nextId));
  if (takenBack) updated.taken_back = takenBack;
  return updated;
}

/**
 * Throws a task into its list's trash. Its list's owner may, or whoever made
 * it (`created_by`): someone editing a list shared with them doesn't delete
 * what isn't theirs (ownership.js, 403 not_yours).
 */
export function deleteTask(taskId, userId, { clientTs = null } = {}) {
  const task = liveTask(taskId);
  const { list } = listAccess(task.list_id, userId, { requireEdit: true });
  ownership.requireOwnerOrAuthor(userId, { ownerId: list.owner_id, authorId: task.created_by });
  // A deletion that arrives late loses too. Applying it would sweep away what
  // someone else has just written, and that cannot be recovered; discarding it
  // only costs deleting again.
  if (arrivesLate(task, clientTs)) {
    throw stale('stale_delete', { title: task.title, task: withListInfo(serializeTask(task), userId) });
  }
  // It is not destroyed: it is set aside. It stays there, with who threw it
  // away and when, until the trash is emptied or its days pass.
  run("UPDATE tasks_tasks SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ?", userId, taskId);
  publish({ type: 'task', listId: task.list_id, by: userId });
  // In Cronum Work, what it is linked with shows it as gone (suite-core links.js).
  suite.links?.changed('task', taskId);
  noteChange({ listId: task.list_id, actorId: userId, kind: 'delete', title: task.title });
  return { deleted: true, id: taskId, title: task.title };
}

/**
 * Places `orderedIds` in the first positions and renumbers the rest behind,
 * keeping their relative order. That way a partial reordering (of a single
 * section of the list, for example) leaves no repeated positions.
 */
export function applyOrder(table, scopeColumn, scopeId, orderedIds) {
  if (!Array.isArray(orderedIds)) throw badRequest('ids_expected');
  const rows = all(`SELECT id, sort_order FROM ${table} WHERE ${scopeColumn} = ? ORDER BY sort_order, id`, scopeId);
  const valid = new Set(rows.map((r) => r.id));
  // Sets, not searches through arrays: a repeated or unknown id costs nothing,
  // however many the request brings.
  const wanted = [...new Set(orderedIds.map(Number))].filter((id) => valid.has(id));
  const placed = new Set(wanted);
  const order = [...wanted, ...rows.map((r) => r.id).filter((id) => !placed.has(id))];
  const current = new Map(rows.map((r) => [r.id, r.sort_order]));
  tx(() => {
    order.forEach((id, index) => {
      if (current.get(id) !== index) run(`UPDATE ${table} SET sort_order = ? WHERE id = ?`, index, id);
    });
  });
  return wanted.length;
}

/* -------------------------------- subtasks -------------------------------- */

/** Checks write access to the task that owns the subtask. */
function subtaskTask(taskId, userId) {
  const task = liveTask(taskId);
  listAccess(task.list_id, userId, { requireEdit: true });
  return task;
}

export function addSubtask(taskId, userId, title) {
  const task = subtaskTask(taskId, userId);
  const clean = String(title || '').trim();
  if (!clean) throw badRequest('field_required', { field: 'title' });
  if (clean.length > SUBTASK_TITLE_MAX) throw badRequest('field_too_long', { field: 'title', max: SUBTASK_TITLE_MAX });
  if (get('SELECT COUNT(*) AS n FROM subtasks WHERE task_id = ?', taskId).n >= MAX_SUBTASKS) {
    throw badRequest('too_many_subtasks', { max: MAX_SUBTASKS });
  }
  const sort = Number(get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM subtasks WHERE task_id = ?', taskId).n);
  const { lastInsertRowid } = run(
    'INSERT INTO subtasks (task_id, title, sort_order, task_number) VALUES (?, ?, ?, ?)',
    taskId, clean, sort, nextSubtaskNumber(taskId),
  );
  publish({ type: 'task', listId: task.list_id, by: userId });
  return get('SELECT * FROM subtasks WHERE id = ?', lastInsertRowid);
}

export function updateSubtask(subtaskId, userId, patch = {}) {
  const sub = get('SELECT * FROM subtasks WHERE id = ?', subtaskId);
  if (!sub) throw notFound('subtask_not_found');
  const task = subtaskTask(sub.task_id, userId);
  const sets = [];
  const params = [];
  if (patch.title != null) {
    const clean = String(patch.title).trim();
    if (!clean) throw badRequest('field_required', { field: 'title' });
    if (clean.length > SUBTASK_TITLE_MAX) throw badRequest('field_too_long', { field: 'title', max: SUBTASK_TITLE_MAX });
    sets.push('title = ?');
    params.push(clean);
  }
  if ('done' in patch) { sets.push('done = ?'); params.push(patch.done ? 1 : 0); }
  if (patch.sort_order != null) { sets.push('sort_order = ?'); params.push(Number(patch.sort_order)); }
  if (sets.length) run(`UPDATE subtasks SET ${sets.join(', ')} WHERE id = ?`, ...params, subtaskId);
  publish({ type: 'task', listId: task.list_id, by: userId });
  return get('SELECT * FROM subtasks WHERE id = ?', subtaskId);
}

/**
 * A step goes for good (there is no trash for steps): so only whoever may
 * delete its task, its list's owner or whoever made the task. Steps keep no
 * author of their own; they are part of their task (ownership.js).
 */
export function deleteSubtask(subtaskId, userId) {
  const sub = get('SELECT * FROM subtasks WHERE id = ?', subtaskId);
  if (!sub) throw notFound('subtask_not_found');
  const task = subtaskTask(sub.task_id, userId);
  const { owner_id: ownerId } = get('SELECT owner_id FROM lists WHERE id = ?', task.list_id);
  ownership.requireOwnerOrAuthor(userId, { ownerId, authorId: task.created_by });
  run('DELETE FROM subtasks WHERE id = ?', subtaskId);
  publish({ type: 'task', listId: task.list_id, by: userId });
  return { deleted: true, id: subtaskId, title: sub.title };
}

export const listSubtasks = (taskId) =>
  all('SELECT * FROM subtasks WHERE task_id = ? ORDER BY sort_order, id', taskId);

export function reorderTasks(listId, userId, orderedIds) {
  listAccess(listId, userId, { requireEdit: true });
  applyOrder('tasks_tasks', 'list_id', Number(listId), orderedIds);
  publish({ type: 'task', listId: Number(listId), by: userId });
  return { ok: true };
}
