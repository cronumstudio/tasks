import {
  all, get, run, tx, normalizeSettings, normalizeUserPrefs,
  DEFAULT_SETTINGS, SETTING_ENUMS,
} from './db.js';
import { languageFor } from './i18n.js';
import {
  requireUser, listAccess, taskAccess, groupAccess,
} from './auth.js';
import {
  createRouter, sendJson, readJson, badRequest, notFound,
  str, oneOf, color, dateOrNull, instantOrNull, intOrNull,
} from './http-utils.js';
import {
  getWorkspace, getListTasks, doneCountOf, getAgenda, searchTasks, getImportant, getMyDay, getTomorrow, smartCounts, listCounts,
  createTask, createTasks, updateTask, deleteTask, reorderTasks, repeatDay,
  serializeList, serializeTask, selfUser,
  listItemCategories, createItemCategory, findItemCategory, suggestItems, forgetItem, applyOrder,
  setUpShopping, getTrash, restoreTask, purgeTask, emptyTrash, trashDaysOf, requireAssignments,
  trashLists, trashGroup, restoreList, restoreGroup, purgeList, purgeGroup, getTrashLists, getTrashGroups, addSubtask, updateSubtask, deleteSubtask,
  getTrashFiles, restoreFile, purgeFile, trashFile,
  trashAttachmentsOfList, liveAttachmentsOfList, dueCount, freeListColor, freeGroupColor,
} from './store.js';
import { attachToTask } from './attachments.js';
import { SHOPPING_SETTINGS, LIST_PRESETS } from './db.js';
import {
  templatesFor, requestedTemplate, templateLook, keptCategories, applyTemplate,
  saveOwnTemplate, updateOwnTemplate, deleteOwnTemplate,
} from './templates.js';
import { norm } from './text-utils.js';
import { publish } from './events.js';
import { setNotifications, notificationPrefs } from './notify.js';
import { shareRoutes } from './list-sharing.js';
import { publicRoutes } from './public-page.js';
import { importPageRoutes } from './import-page.js';
import { upcomingReminders, UPCOMING_DAYS } from './reminders.js';
import { suite } from './platform.js';
import { ownership } from './ownership.js';
import { requireListRoom } from './plans.js';
import { importTasks } from './import.js';

export const api = createRouter();

/* ---------------------------- push notifications --------------------------- */

/*
 * The device's side of notifications —the config to subscribe, registering and
 * forgetting a device, the list in Settings and a test notice— is the suite's
 * (suite/push.js, modules.push), with the same table and the same VAPID keys.
 * What each notice says and who gets it is notify.js'.
 */

/** A list's notices: a preference of each person, not of the list. */
api.post('/api/lists/:id/notifications', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  listAccess(id, user.id);           // having access is enough, even read-only
  const body = await readJson(ctx.req);
  setNotifications(id, user.id, body.enabled !== false);
  sendJson(ctx.res, 200, { list_id: id, enabled: body.enabled !== false });
});

/*
 * The live channel (GET /api/events) is the suite's: modules.live in
 * suite.config.js, and events.js publishes what changed.
 */

const idParam = (params, key = 'id') => {
  const n = Number(params[key]);
  if (!Number.isInteger(n) || n <= 0) throw badRequest('invalid_id');
  return n;
};

/** `my_day` admits `true`, `false` or `"tomorrow"`, to leave it planned for tomorrow. */
/**
 * What a person deletes from the web goes in the audit log, as what an assistant does
 * goes there as mcp.tool: who, when, which list or group, from where; never its name or its tasks.
 * Sharing, its permissions and the public page are the kit's (sharing.js, public-page.js).
 */
const recordDeletion = (ctx, user, action, targetType, targetId) => suite.audit?.record({
  action, actor: user, req: ctx.req, targetType, targetId, meta: { module: 'tasks' },
});

const myDayValue = (value) => (value === 'tomorrow' ? 'tomorrow' : !!value);

/* --------------------------------- auth ---------------------------------- */

/*
 * Signing in and out (/api/auth/config, login in one or two steps, logout),
 * a forgotten password, where someone is signed in, two-step verification and
 * the admin's routes are the suite's: createApp() in index.js registers them,
 * with selfUser for what the browser sees of an account. The errors of those
 * routes are codes (bad_credentials, too_many_attempts…); the browser reads
 * their sentence in the suite's catalog (/i18n/<lang>.json).
 */

/*
 * The account (GET and PATCH /api/me) is the suite's too: createModule() hands
 * it Tasks' preferences (TASKS_PREFS in store.js), with what is Tasks' own in
 * them —the settings lists are born with, the default list—, and selfUser for
 * what the browser sees. A password sent there is refused (use_me_password):
 * POST /api/me/password is the one way to change it.
 */

/* ------------------------------- MCP tokens ------------------------------- */

/*
 * The person's MCP tokens and connected apps are the suite's /api/me/tokens and /api/me/apps,
 * which Settings uses: a token made there is answered once (an Idempotency-Key repeated gets no
 * second copy in clear) and goes in the audit log (token.create, token.revoke).
 */

/* ------------------------------- workspace -------------------------------- */

api.get('/api/bootstrap', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, {
    user: selfUser(user, { req: ctx.req }),
    ...getWorkspace(user.id, languageFor(ctx.req, user)),
    smart_counts: smartCounts(user.id),
    push: { enabled: Boolean(suite.push), public_key: suite.push?.publicKey ?? null },
    notifications: notificationPrefs(user.id),
  });
});

/*
 * The sidebar's counters alone (each list's pending and total, and the smart views'): what a
 * notice of tasks changes in the workspace. The web asks this after one, not the whole bootstrap
 * (public/js/store.js loadCounts).
 */
api.get('/api/counts', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, { lists: listCounts(user.id), smart_counts: smartCounts(user.id) });
});

/* ------------------------------- list groups ------------------------------ */

api.get('/api/groups', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, all('SELECT * FROM list_groups WHERE user_id = ? AND deleted_at IS NULL ORDER BY sort_order, id', user.id));
});

api.post('/api/groups', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  const sortOrder = Number(get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM list_groups WHERE user_id = ?', user.id).n);
  const { lastInsertRowid } = run(
    'INSERT INTO list_groups (user_id, name, color, icon, sort_order) VALUES (?, ?, ?, ?, ?)',
    user.id,
    str(body.name, { field: 'name', max: 80, min: 1 }),
    body.color == null ? freeGroupColor(user.id) : color(body.color),
    str(body.icon, { field: 'icon', max: 8, allowNull: true }) || '📁',
    sortOrder,
  );
  publish({ type: 'group', userIds: [user.id], by: user.id });
  sendJson(ctx.res, 201, get('SELECT * FROM list_groups WHERE id = ?', lastInsertRowid));
});

api.patch('/api/groups/:id', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  groupAccess(id, user.id);
  const body = await readJson(ctx.req);
  const sets = [];
  const params = [];
  if (body.name != null) { sets.push('name = ?'); params.push(str(body.name, { field: 'name', max: 80, min: 1 })); }
  if (body.color != null) { sets.push('color = ?'); params.push(color(body.color)); }
  if (body.icon != null) { sets.push('icon = ?'); params.push(str(body.icon, { field: 'icon', max: 8 })); }
  if (body.sort_order != null) { sets.push('sort_order = ?'); params.push(Number(body.sort_order)); }
  if (body.sort_mode != null) {
    sets.push('sort_mode = ?');
    params.push(oneOf(body.sort_mode, ['manual', 'alpha'], 'sort_mode'));
  }
  if (sets.length) run(`UPDATE list_groups SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
  publish({ type: 'group', userIds: [user.id], by: user.id });
  sendJson(ctx.res, 200, get('SELECT * FROM list_groups WHERE id = ?', id));
});

api.delete('/api/groups/:id', (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const group = groupAccess(id, user.id);
  const lists = all('SELECT id FROM lists WHERE group_id = ? AND deleted_at IS NULL', id);
  if (lists.length && ctx.query.get('force') !== 'true') {
    throw badRequest('group_has_lists', { count: lists.length });
  }
  // To the trash, and its lists the way a list deleted on its own goes (store.js trashLists).
  trashGroup(group, user.id);
  recordDeletion(ctx, user, 'group.delete', 'group', id);
  sendJson(ctx.res, 200, { ok: true });
});

api.post('/api/groups/:id/restore', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, restoreGroup(idParam(ctx.params), user));
});

/**
 * The ids of a reordering that are someone's own, each once and in the order
 * given: a request with the same id a hundred thousand times writes it once.
 */
const ownIds = (ids, mine) => [...new Set(ids.map(Number))].filter((id) => mine.has(id));

api.post('/api/groups/reorder', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  if (!Array.isArray(body.ids)) throw badRequest('ids_expected');
  const mine = new Set(all('SELECT id FROM list_groups WHERE user_id = ?', user.id).map((g) => g.id));
  tx(() => ownIds(body.ids, mine).forEach((id, i) =>
    run('UPDATE list_groups SET sort_order = ? WHERE id = ? AND user_id = ?', i, id, user.id)));
  sendJson(ctx.res, 200, { ok: true });
});

/* ---------------------------------- lists --------------------------------- */

/** Which group a list wants to go in (`group_id`; null is none). */
const requestedGroup = (body) => body.group_id;

/**
 * The settings the request body asks for, on top of a base.
 *
 * The base is the factory defaults unless said otherwise; when creating a list
 * the user's are passed, so that a list created without detailing settings
 * —from another client, or from the MCP— is born as they want and not as it
 * comes from the factory.
 */
function parseSettings(body, base = DEFAULT_SETTINGS) {
  const raw = body.settings && typeof body.settings === 'object' ? body.settings : {};
  for (const [key, value] of Object.entries(raw)) {
    // A setting this server does not know is ignored, not rejected.
    //
    // The web updates by itself —it is mounted from the folder— but the server
    // needs a restart, so between the two there is a while in which the browser
    // sends settings that do not exist here yet. By rejecting them, that while
    // left the list editor completely useless: the error came up even if the new
    // setting had not been touched, because it travels with every save.
    // `normalizeSettings` keeps only what it understands, so discarding it
    // stores nothing odd.
    if (!(key in DEFAULT_SETTINGS)) continue;
    if (SETTING_ENUMS[key] && !SETTING_ENUMS[key].includes(value)) {
      throw badRequest('field_invalid', { field: key, options: SETTING_ENUMS[key] });
    }
  }
  return normalizeSettings({ ...base, ...raw });
}

api.get('/api/lists', (ctx) => {
  const user = requireUser(ctx);
  const { lists, shared_lists } = getWorkspace(user.id, languageFor(ctx.req, user));
  sendJson(ctx.res, 200, { lists, shared_lists });
});

api.post('/api/lists', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  // Counted after the body, with nothing awaited until the list is written:
  // checked before it, requests sent together all saw the same count and all
  // went in, past the plan's ceiling.
  requireListRoom(user);
  const lang = languageFor(ctx.req, user);
  const requested = requestedGroup(body);
  const groupId = requested != null ? Number(requested) : null;
  if (groupId) groupAccess(groupId, user.id);
  // What it starts from, chosen when it is created: a template (templates.js),
  // ready-made (`template`) or the person's own (`template_id`), with the
  // categories the dialog kept of it (`categories`). `preset: "shopping"` is
  // the Supermarket's, as it has always been. It is a starting point, not a
  // type: nothing is stored and everything can be changed afterwards. A
  // server that does not know the fields ignores them.
  const preset = oneOf(body.preset, LIST_PRESETS, 'preset', 'tasks');
  const chosen = requestedTemplate(user, body)
    || (preset === 'shopping' ? requestedTemplate(user, { template: 'supermarket' }) : null);
  const keep = chosen ? keptCategories(body.categories) : null;
  const look = chosen ? templateLook(chosen, lang) : null;
  // The person's own defaults; for the units, if they never chose their own,
  // those of their language. A shop's template puts the shopping's on top, any
  // other groups the list by its categories, and what the body brings (the
  // dialog's switches, touched or not) goes over everything.
  const defaults = normalizeUserPrefs(user.prefs, lang).list_defaults;
  const base = !chosen ? defaults
    : look.shop ? { ...defaults, ...SHOPPING_SETTINGS }
      : { ...defaults, group_by_item_category: true };
  const settings = parseSettings(body, base);
  // Assigning tasks is the owner's plan's: asked for, it needs it; only from one's defaults, it waits.
  if (settings.assign_tasks && !suite.entitlements.can(user, 'assign')) {
    if (body.settings?.assign_tasks === true) requireAssignments(user);
    settings.assign_tasks = false;
  }
  const sortOrder = Number(get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM lists WHERE owner_id = ?', user.id).n);
  const { lastInsertRowid } = run(
    `INSERT INTO lists (group_id, owner_id, name, color, icon, sort_order, settings)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    groupId, user.id,
    str(body.name, { field: 'name', max: 80, min: 1 }),
    body.color == null ? freeListColor(user.id) : color(body.color),
    // A template has no icon of its own; the Supermarket's list is still the shopping's 🛒.
    str(body.icon, { field: 'icon', max: 8, allowNull: true }) || (chosen?.preset?.id === 'supermarket' ? '🛒' : '📋'),
    sortOrder, JSON.stringify(settings),
  );
  // Only a list started from a template gets categories (in the language of
  // the request), and only one from a shop's gets products. Grouping by
  // category alone no longer brings them: a list for work grouped by sections
  // wants its own, not Bakery and Cleaning.
  if (chosen) applyTemplate(lastInsertRowid, chosen, { lang, keep });
  publish({ type: 'list', userIds: [user.id], by: user.id });
  sendJson(ctx.res, 201, serializeList(get('SELECT * FROM lists WHERE id = ?', lastInsertRowid), user.id, lang));
});

api.get('/api/lists/:id', (ctx) => {
  const user = requireUser(ctx);
  const { list } = listAccess(idParam(ctx.params), user.id);
  sendJson(ctx.res, 200, serializeList(list, user.id, languageFor(ctx.req, user)));
});

api.patch('/api/lists/:id', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const { list } = listAccess(id, user.id);
  // Only its owner, named: 403 not_yours, "Only its owner, Ana, can change the list" (errors.not_yours_edit).
  ownership.requireOwner(user.id, list.owner_id, { action: 'edit' });
  const body = await readJson(ctx.req);
  const sets = [];
  const params = [];
  if (body.name != null) { sets.push('name = ?'); params.push(str(body.name, { field: 'name', max: 80, min: 1 })); }
  if (body.color != null) { sets.push('color = ?'); params.push(color(body.color)); }
  if (body.icon != null) { sets.push('icon = ?'); params.push(str(body.icon, { field: 'icon', max: 8 })); }
  if (body.sort_order != null) { sets.push('sort_order = ?'); params.push(Number(body.sort_order)); }
  if (requestedGroup(body) !== undefined) {
    const requested = requestedGroup(body);
    const gid = requested == null ? null : Number(requested);
    if (gid != null) groupAccess(gid, user.id);
    sets.push('group_id = ?');
    params.push(gid);
  }
  if (body.settings != null) {
    const merged = { ...normalizeSettings(list.settings), ...body.settings };
    if (merged.assign_tasks && !normalizeSettings(list.settings).assign_tasks) requireAssignments(user);
    sets.push('settings = ?');
    params.push(JSON.stringify(parseSettings({ settings: merged })));
  }
  const allowedFilesBefore = normalizeSettings(list.settings).allow_files;
  if (sets.length) run(`UPDATE lists SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
  // When photos are switched off, whatever there was goes to the trash. It used
  // to stay hidden, and having files that cannot be seen is the best way to lose
  // them without noticing. This way there are thirty days to change one's mind.
  const allowsFilesNow = normalizeSettings(
    get('SELECT settings FROM lists WHERE id = ?', id).settings,
  ).allow_files;
  let setAside = 0;
  if (allowedFilesBefore && !allowsFilesNow) {
    setAside = trashAttachmentsOfList(id, user.id);
  }
  // On purpose NO categories are created when grouping is turned on: in a task
  // list ("Home Assistant", "3D printing") Fishmonger and company would show up
  // for no reason. The supermarket set is offered with a button in the manager,
  // and they can also be copied from another list.
  publish({ type: 'list', listId: id, by: user.id });
  sendJson(ctx.res, 200, {
    ...serializeList(get('SELECT * FROM lists WHERE id = ?', id), user.id, languageFor(ctx.req, user)),
    // How many were set aside is told so that it can be announced on screen.
    files_trashed: setAside,
  });
});

/** How many live files the list has: to warn before photos are switched off. */
api.get('/api/lists/:id/files/count', (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  listAccess(id, user.id);
  sendJson(ctx.res, 200, { count: liveAttachmentsOfList(id) });
});

api.delete('/api/lists/:id', (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const { list } = listAccess(id, user.id);
  ownership.requireOwner(user.id, list.owner_id);
  // To the trash, with its tasks and their files (store.js trashLists).
  trashLists([id], user.id);
  recordDeletion(ctx, user, 'list.delete', 'list', id);
  sendJson(ctx.res, 200, { ok: true });
});

api.post('/api/lists/:id/restore', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, restoreList(idParam(ctx.params), user));
});

api.post('/api/lists/reorder', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  if (!Array.isArray(body.ids)) throw badRequest('ids_expected');
  const mine = new Set(all('SELECT id FROM lists WHERE owner_id = ?', user.id).map((l) => l.id));
  tx(() => ownIds(body.ids, mine).forEach((id, i) =>
    run('UPDATE lists SET sort_order = ? WHERE id = ? AND owner_id = ?', i, id, user.id)));
  sendJson(ctx.res, 200, { ok: true });
});

/* --------------------------------- sharing -------------------------------- */

/*
 * Offering a list (`POST /api/lists/:id/share`), accepting it (`POST …/accept`)
 * and taking it back or leaving it (`DELETE …/share/:userId`), with the paths
 * and answers they always had, and the people one already shares with for the
 * share dialog's chips (`GET /api/sharing/people`): suite-core's sharing.js
 * with Tasks' rules (list-sharing.js).
 */
shareRoutes(api, { user: requireUser, id: (ctx, name) => idParam(ctx.params, name) });

// A list's public page: a link anyone may open, read only, and the code to embed it in a website
// (public-page.js). Only its owner turns it on or off.
publicRoutes(api, { id: (ctx) => idParam(ctx.params) });
// Bringing lists from Microsoft To Do: the page that does it, and whether this install can.
importPageRoutes(api);

/* ---------------------------------- trash --------------------------------- */

api.get('/api/trash', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, {
    tasks: getTrash(user.id),
    files: getTrashFiles(user.id),
    lists: getTrashLists(user.id),
    groups: getTrashGroups(user.id),
    // By the person's own plan; null: until the trash is emptied by hand.
    days: trashDaysOf(user),
  });
});

api.post('/api/tasks/:id/restore', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, restoreTask(idParam(ctx.params), user.id));
});

/** Final deletion of an entry of the trash. */
api.delete('/api/trash/:id', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, purgeTask(idParam(ctx.params), user.id));
});

api.delete('/api/trash', (ctx) => {
  const user = requireUser(ctx);
  const emptied = emptyTrash(user.id);
  recordDeletion(ctx, user, 'trash.empty', null, null);
  sendJson(ctx.res, 200, emptied);
});

api.delete('/api/trash/lists/:id', (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const purged = purgeList(id, user.id);
  recordDeletion(ctx, user, 'list.purge', 'list', id);
  sendJson(ctx.res, 200, purged);
});

api.delete('/api/trash/groups/:id', (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const purged = purgeGroup(id, user.id);
  recordDeletion(ctx, user, 'group.purge', 'group', id);
  sendJson(ctx.res, 200, purged);
});

/* ---------------------------------- tasks --------------------------------- */

api.get('/api/lists/:id/tasks', (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const includeDone = ctx.query.get('include_done') !== 'false';
  // `done_days`: of the completed ones, only those of the last that many days. The device's copy
  // asks so (public/js/store.js prefetchAll, fresh.js), as it keeps no more; left out (or not a
  // number of days), all of them.
  const asked = Math.floor(Number(ctx.query.get('done_days')));
  const days = ctx.query.has('done_days') && asked >= 1 && asked <= 36500 ? asked : null;
  // The web also receives the completed ones even if the list hides them: the
  // "show completed" filter is resolved in the client.
  const tasks = getListTasks(id, user.id, {
    includeDone, doneDays: days, applyHidden: false, lang: languageFor(ctx.req, user),
  });
  // `done_total=true`: with how many completed the list has in all, those left out by `done_days`
  // too → { tasks, done_total }. The list on screen asks so (public/js/store.js loadTasks): the
  // recent ones, «Completed (N)» counting them all, and «Show more» for the rest.
  // Without it, the tasks alone, as always.
  if (ctx.query.get('done_total') === 'true') {
    sendJson(ctx.res, 200, { tasks, done_total: doneCountOf(id) });
    return;
  }
  sendJson(ctx.res, 200, tasks);
});

api.post('/api/lists/:id/tasks', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const body = await readJson(ctx.req);
  if (Array.isArray(body.titles)) {
    const created = createTasks(id, user.id, body.titles
      .map((t) => String(t || '').trim())
      .filter(Boolean)
      .map((title) => ({ title })));
    sendJson(ctx.res, 201, created);
    return;
  }
  sendJson(ctx.res, 201, createTask(id, user.id, {
    title: body.title,
    notes: body.notes ?? null,
    due_date: dateOrNull(body.due_date),
    remind_at: instantOrNull(body.remind_at, 'remind_at'),
    assigned_to: intOrNull(body.assigned_to, 'assigned_to'),
    priority: oneOf(body.priority, ['none', 'low', 'medium', 'high'], 'priority', 'none'),
    important: !!body.important,
    my_day: myDayValue(body.my_day),
    quantity: body.quantity ?? null,
    unit: body.unit ?? null,
    item_category_id: body.item_category_id ?? null,
    item_category: body.item_category ?? null,
    subtasks: body.subtasks,
    repeat: body.repeat ?? null,
    client_ref: body.client_ref ?? null,
  }));
});

/**
 * One task, with what the person may do with it (`permission`: owner, edit or view, its list's):
 * Cronum Work's calendar card shows one of a list shared to look at without a box to tick or a
 * field to change.
 */
api.get('/api/tasks/:id', (ctx) => {
  const user = requireUser(ctx);
  const { task, permission } = taskAccess(idParam(ctx.params), user.id);
  sendJson(ctx.res, 200, { ...serializeTask(task), permission });
});

api.patch('/api/tasks/:id', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const body = await readJson(ctx.req);
  const patch = {};
  if ('title' in body) patch.title = body.title;
  if ('notes' in body) patch.notes = body.notes ?? null;
  if ('due_date' in body) patch.due_date = dateOrNull(body.due_date);
  if ('remind_at' in body) patch.remind_at = instantOrNull(body.remind_at, 'remind_at');
  // How it repeats (public/js/repeat.js): an object, a word ("weekly") or null to stop.
  if ('repeat' in body) patch.repeat = body.repeat ?? null;
  // A new date for this one only: the rule keeps its day (store.js updateTask).
  if (body.repeat_scope === 'this') patch.repeat_scope = 'this';
  if ('assigned_to' in body) patch.assigned_to = intOrNull(body.assigned_to, 'assigned_to');
  if ('priority' in body) patch.priority = oneOf(body.priority, ['none', 'low', 'medium', 'high'], 'priority', 'none');
  if ('done' in body) patch.done = !!body.done;
  if ('important' in body) patch.important = !!body.important;
  if ('my_day' in body) patch.my_day = myDayValue(body.my_day);
  if ('quantity' in body) patch.quantity = body.quantity;
  if ('unit' in body) patch.unit = body.unit;
  if ('item_category_id' in body) patch.item_category_id = body.item_category_id;
  // A category named and not pointed at: one made on the spot, maybe without
  // signal, whose id nobody knew yet. The server makes it (see updateTask).
  if (body.item_category != null) {
    patch.item_category = {
      name: str(body.item_category.name, { field: 'item_category', max: 60, min: 1 }),
      color: color(body.item_category.color, '#5a6270'),
    };
  }
  if ('sort_order' in body) patch.sort_order = Number(body.sort_order);
  if ('list_id' in body) patch.list_id = Number(body.list_id);
  // Moving someone else's task out of their list is refused with a copy offered (403 not_yours,
  // copy: true); the same request with `copy: true` makes that copy instead (store.js updateTask).
  if (body.copy === true) patch.copy = true;
  // The time the change was made. Only those that waited without coverage send
  // it: it serves to discard them if the task was touched in the meantime.
  if (body.client_ts != null) patch.client_ts = Number(body.client_ts);
  if (!patch.item_category) {
    sendJson(ctx.res, 200, updateTask(id, user.id, patch));
    return;
  }
  // The category and the change, all or nothing: one refused leaves no section behind.
  const updated = tx(() => updateTask(id, user.id, patch));
  publish({ type: 'list', listId: updated.list_id, by: user.id });
  sendJson(ctx.res, 200, updated);
});

// One day of a repeating task's series (store.js repeatDay): "only this one" or "this one and the
// following", to change it, leave it out or stop there. Its own day or one the calendar shows ahead.
api.post('/api/tasks/:id/repeat-day', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const body = await readJson(ctx.req);
  const day = dateOrNull(body.day, 'day');
  if (!day) throw badRequest('field_required', { field: 'day' });
  const given = body.changes && typeof body.changes === 'object' ? body.changes : {};
  const changes = {};
  if ('title' in given) changes.title = given.title;
  if ('notes' in given) changes.notes = given.notes ?? null;
  if ('due_date' in given) changes.due_date = dateOrNull(given.due_date);
  if ('repeat' in given) changes.repeat = given.repeat ?? null;
  sendJson(ctx.res, 200, repeatDay(id, user.id, { day, scope: body.scope, action: body.action, changes }));
});

api.get('/api/important', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, getImportant(user.id, { includeDone: ctx.query.get('include_done') === 'true' }));
});

api.get('/api/my-day', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, getMyDay(user.id));
});

api.get('/api/tomorrow', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, getTomorrow(user.id));
});

api.delete('/api/tasks/:id', (ctx) => {
  const user = requireUser(ctx);
  // A DELETE has no body, so the time of the change travels in the query.
  const clientTs = ctx.query.get('client_ts');
  sendJson(ctx.res, 200, deleteTask(idParam(ctx.params), user.id, {
    clientTs: clientTs == null ? null : Number(clientTs),
  }));
});

api.post('/api/lists/:id/tasks/reorder', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 200, reorderTasks(id, user.id, body.ids));
});

/* --------------- product categories and suggestions (per list) ------------ */

api.get('/api/lists/:id/item-categories', (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  listAccess(id, user.id);
  sendJson(ctx.res, 200, listItemCategories(id, languageFor(ctx.req, user)));
});

api.post('/api/lists/:id/item-categories', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  listAccess(id, user.id, { requireEdit: true });
  const body = await readJson(ctx.req);
  const lang = languageFor(ctx.req, user);
  // `preset: 'shopping'` sets a list without categories up for the shopping:
  // the supermarket's sections and the everyday products in its suggestions.
  if (body.preset === 'shopping') {
    const { products } = setUpShopping(id, user.id, lang);
    publish({ type: 'list', listId: id, by: user.id });
    sendJson(ctx.res, 201, { products, categories: listItemCategories(id, lang) });
    return;
  }
  // A template (`template` or `template_id`, as when creating a list) adds the
  // categories it has and the list lacks, and a shop's products.
  const chosen = requestedTemplate(user, body);
  if (chosen) {
    const result = applyTemplate(id, chosen, { lang, keep: keptCategories(body.categories) });
    publish({ type: 'list', listId: id, by: user.id });
    sendJson(ctx.res, 201, { ...result, categories: listItemCategories(id, lang) });
    return;
  }
  const category = createItemCategory(id, {
    name: str(body.name, { field: 'name', max: 60, min: 1 }),
    color: color(body.color, '#5a6270'),
    icon: str(body.icon, { field: 'icon', max: 8, allowNull: true }) || '🏷️',
  });
  publish({ type: 'list', listId: id, by: user.id });
  sendJson(ctx.res, 201, category);
});

api.patch('/api/item-categories/:id', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const category = get('SELECT * FROM item_categories WHERE id = ?', id);
  if (!category) throw notFound('category_not_found');
  listAccess(category.list_id, user.id, { requireEdit: true });
  const body = await readJson(ctx.req);
  const sets = [];
  const params = [];
  if (body.name != null) { sets.push('name = ?'); params.push(str(body.name, { field: 'name', max: 60, min: 1 })); }
  if (body.color != null) { sets.push('color = ?'); params.push(color(body.color, '#5a6270')); }
  if (body.icon != null) { sets.push('icon = ?'); params.push(str(body.icon, { field: 'icon', max: 8 })); }
  if (body.sort_order != null) { sets.push('sort_order = ?'); params.push(Number(body.sort_order)); }
  if (sets.length) run(`UPDATE item_categories SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
  publish({ type: 'list', listId: category.list_id, by: user.id });
  sendJson(ctx.res, 200, get('SELECT * FROM item_categories WHERE id = ?', id));
});

api.delete('/api/item-categories/:id', (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const category = get('SELECT * FROM item_categories WHERE id = ?', id);
  if (!category) throw notFound('category_not_found');
  // A category keeps no author: only the list's owner deletes it (ownership.js).
  ownership.requireOwner(user.id, listAccess(category.list_id, user.id, { requireEdit: true }).list.owner_id);
  // Tasks and the history are left without a category (ON DELETE SET NULL).
  run('DELETE FROM item_categories WHERE id = ?', id);
  publish({ type: 'list', listId: category.list_id, by: user.id });
  sendJson(ctx.res, 200, { ok: true });
});

api.post('/api/lists/:id/item-categories/reorder', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  listAccess(id, user.id, { requireEdit: true });
  const body = await readJson(ctx.req);
  applyOrder('item_categories', 'list_id', id, body.ids);
  publish({ type: 'list', listId: id, by: user.id });
  sendJson(ctx.res, 200, listItemCategories(id, languageFor(ctx.req, user)));
});

/** Brings the categories of another list into this one, without duplicating those that already exist. */
api.post('/api/lists/:id/item-categories/copy', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  listAccess(id, user.id, { requireEdit: true });
  const body = await readJson(ctx.req);
  const fromId = Number(body.from_list_id);
  if (!Number.isInteger(fromId) || fromId === id) throw badRequest('source_list_required');
  listAccess(fromId, user.id);   // being able to see it is enough

  const source = listItemCategories(fromId);
  if (!source.length) throw badRequest('source_list_empty');
  // `names`: only those, the ones the new-list dialog kept.
  const keep = keptCategories(body.names);

  let copied = 0;
  let skipped = 0;
  tx(() => {
    for (const category of source) {
      if (keep && !keep.has(norm(category.name))) continue;
      if (findItemCategory(id, category.name)) { skipped++; continue; }
      createItemCategory(id, { name: category.name, color: category.color, icon: category.icon });
      copied++;
    }
  });
  publish({ type: 'list', listId: id, by: user.id });
  sendJson(ctx.res, 200, { copied, skipped, categories: listItemCategories(id, languageFor(ctx.req, user)) });
});

/* ---------------------------- category templates --------------------------- */

/**
 * The templates a list can start from (templates.js): the ready-made ones the
 * plan offers, in the language of the request, and the person's own.
 */
api.get('/api/category-templates', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, templatesFor(user, languageFor(ctx.req, user)));
});

/**
 * Saves a list's categories as one of the person's templates. A name they
 * already have answers 409 (`template_exists`) unless `replace: true`: the web
 * asks before overwriting it.
 */
api.post('/api/category-templates', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  const { template, replaced } = saveOwnTemplate(user, { name: body.name, listId: body.list_id, replace: body.replace === true });
  sendJson(ctx.res, replaced ? 200 : 201, { ...template, replaced });
});

api.patch('/api/category-templates/:id', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 200, updateOwnTemplate(user, idParam(ctx.params), body));
});

api.delete('/api/category-templates/:id', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, deleteOwnTemplate(user, idParam(ctx.params)));
});

api.get('/api/lists/:id/suggestions', (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  sendJson(ctx.res, 200, suggestItems(id, user.id, {
    query: ctx.query.get('q') || '',
    limit: Math.min(20, Math.max(1, Number(ctx.query.get('limit') || 8))),
  }));
});

api.delete('/api/lists/:id/suggestions', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const title = ctx.query.get('title');
  if (!title) throw badRequest('field_required', { field: 'title' });
  sendJson(ctx.res, 200, forgetItem(id, user.id, title));
});

/* -------------------------------- subtasks -------------------------------- */

api.post('/api/tasks/:id/subtasks', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const body = await readJson(ctx.req);
  // It is delegated to the store instead of inserting here. There were two
  // places creating steps —this route and the MCP— and when the number was added
  // only one found out: the steps created from the web were born without a
  // number. One path, one place to remember things.
  addSubtask(id, user.id, str(body.title, { field: 'title', max: 300, min: 1 }));
  sendJson(ctx.res, 201, serializeTask(get('SELECT * FROM tasks_tasks WHERE id = ?', id)));
});

api.patch('/api/subtasks/:id', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const body = await readJson(ctx.req);
  // The store's, as the MCP's complete_subtask: the checks and the notice in one place.
  const sub = updateSubtask(id, user.id, {
    ...(body.title != null ? { title: str(body.title, { field: 'title', max: 300, min: 1 }) } : {}),
    ...('done' in body ? { done: body.done } : {}),
    ...(body.sort_order != null ? { sort_order: body.sort_order } : {}),
  });
  sendJson(ctx.res, 200, serializeTask(get('SELECT * FROM tasks_tasks WHERE id = ?', sub.task_id)));
});

api.delete('/api/subtasks/:id', (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const sub = get('SELECT * FROM subtasks WHERE id = ?', id);
  if (!sub) throw notFound('subtask_not_found');
  // The store's, as the MCP's delete_subtask: who may delete it is said in one place.
  deleteSubtask(id, user.id);
  sendJson(ctx.res, 200, serializeTask(get('SELECT * FROM tasks_tasks WHERE id = ?', sub.task_id)));
});

/* ------------------------------- attachments ------------------------------ */

/**
 * Uploads an attachment. The file goes as the raw body and the name in the query:
 *
 *   POST /api/tasks/12/files?name=fridge.jpg
 *
 * Without `multipart/form-data` on purpose; the reason is in suite/uploads.js.
 */
api.post('/api/tasks/:id/files', async (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  // Who may, whether the list takes files and the plan, as for the assistant's
  // attach_to_task: one function, so the two can't drift apart (attachments.js).
  await attachToTask(ctx.req, { taskId: id, user, name: ctx.query.get('name') });
  sendJson(ctx.res, 201, serializeTask(get('SELECT * FROM tasks_tasks WHERE id = ?', id)));
});

/**
 * Returns the file.
 *
 * Who can see it is decided by the list of its task, not by the folder it is
 * in. And it is served even if its task is in the trash: the photos have to be
 * viewable before deciding whether to destroy them.
 */
api.get('/api/files/:id', (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const file = get('SELECT * FROM tasks_task_files WHERE id = ?', id);
  if (!file) throw notFound('file_not_found');
  const task = get('SELECT * FROM tasks_tasks WHERE id = ?', file.task_id);
  if (!task) throw notFound('file_not_found');
  listAccess(task.list_id, user.id);

  // Served by the suite (suite/uploads.js): the type we say, nosniff, always
  // revalidated, and a read that fails cuts the download, never the process.
  suite.uploads.serve(ctx.req, ctx.res, file, { download: ctx.query.get('download') === '1' });
});

/** Removing a file sets it aside in the trash; it does not destroy it. */
api.delete('/api/files/:id', (ctx) => {
  const user = requireUser(ctx);
  const id = idParam(ctx.params);
  const file = get('SELECT * FROM tasks_task_files WHERE id = ?', id);
  if (!file) throw notFound('file_not_found');
  trashFile(id, user.id);
  sendJson(ctx.res, 200, serializeTask(get('SELECT * FROM tasks_tasks WHERE id = ?', file.task_id)));
});

/* --- the trash of files --- */

api.post('/api/files/:id/restore', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, restoreFile(idParam(ctx.params), user.id));
});

/** Final deletion of a file of the trash. */
api.delete('/api/trash/files/:id', (ctx) => {
  const user = requireUser(ctx);
  sendJson(ctx.res, 200, purgeFile(idParam(ctx.params), user.id));
});

/* --------------------------- import from another app ----------------------- */

/**
 * Lists and tasks brought in from another app (import.js), Microsoft To Do first: the bundle the
 * browser made of them, first with `dry_run: true` to say what would happen, then for real. The
 * body is any write's (1 MB at most, 413 `body_too_large`), so the browser sends a big account a
 * list at a time, and a big list in parts with the same list `ref`; at most 20 lists and 2000
 * tasks a request. Their attachments come after, through POST /api/tasks/:id/files.
 */
api.post('/api/import', async (ctx) => {
  const user = requireUser(ctx);
  const body = await readJson(ctx.req);
  sendJson(ctx.res, 200, importTasks(user, body, { lang: languageFor(ctx.req, user), req: ctx.req }));
});

/* ---------------------------- agenda and search --------------------------- */

api.get('/api/agenda', (ctx) => {
  const user = requireUser(ctx);
  const days = Math.min(365, Math.max(0, Number(ctx.query.get('days') || 7)));
  sendJson(ctx.res, 200, getAgenda(user.id, days, { includeDone: ctx.query.get('include_done') === 'true' }));
});

api.get('/api/search', (ctx) => {
  const user = requireUser(ctx);
  const q = (ctx.query.get('q') || '').trim();
  // From the first letter, as the search of every module (the kit's).
  sendJson(ctx.res, 200, q ? searchTasks(user.id, q) : []);
});

/*
 * What Cronum Work's app on a phone keeps of Tasks (public/js/phone.js, only
 * inside the app): the person's reminders of the next days, which the phone
 * schedules itself so they ring without a network, and the number on the
 * app's icon (what is overdue or due today, in their today).
 */
api.get('/api/reminders', (ctx) => {
  const user = requireUser(ctx);
  const days = Math.min(14, Math.max(1, Math.floor(Number(ctx.query.get('days'))) || UPCOMING_DAYS));
  sendJson(ctx.res, 200, { reminders: upcomingReminders(user.id, { days }), due_count: dueCount(user.id) });
});
