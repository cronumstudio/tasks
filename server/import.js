/**
 * Lists and tasks brought in from another app (POST /api/import, api.js): Microsoft To Do first,
 * which Microsoft retires on 30 June 2027. The browser reads the other app with the person's own
 * sign-in there, turns what it read into a bundle and sends it here, first to see what would
 * happen (`dry_run: true`) and then for real; a big account a list or so per request, all with
 * the same `import_id`.
 *
 *   {
 *     source: 'microsoft-todo', import_id: 'b1f…', dry_run: false,
 *     group: { name: 'Microsoft To Do' },          // where the new lists go
 *     lists: [{ ref, name, icon, tasks: [{
 *       ref, title, notes, done, completed_at, created_at, due_date, remind_at,
 *       important, priority, repeat, steps: [{ title, done }],
 *     }] }],
 *   }
 *
 * → { dry_run, group, lists: [{ ref, id, created }], tasks: [{ ref, id }], skipped, counts, limits }:
 * the tasks made now with their ids, for the browser to upload their attachments through the
 * task's own route; what was left as it was; what was (or would be) made; and, in a dry run, what
 * the plan doesn't allow.
 *
 * The bundle's shape is checked strictly: a key it doesn't have, or a value of the wrong type,
 * is a mistake of the browser's, and a mistake that goes through quietly loses someone's data
 * (a `due` for `due_date` would leave every date behind). Long texts are cut, not refused: the
 * person can't shorten them in the other app any more. A repeat rule not understood is left out
 * of its task and counted, never the whole import refused for it.
 *
 * What came in is kept by its id at the source (`ref`, tasks_import_refs): a list seen again
 * takes the new tasks into the one it made, while it is its owner's and out of the trash; a task
 * seen again is left as it is here, even in the trash (restoring it is how it comes back), and the
 * answer counts those in the trash (`skipped.trashed`) so the page can say where they are. A list
 * whose one is in the trash is made again only for tasks new at the source: with none, it stays
 * there too, rather than coming back empty. A task done in the other app without the moment it was
 * is done as of the import. Each request is one transaction, with one live notice and one line in
 * the audit log.
 */
import {
  get, all, run, tx, normalizeSettings, normalizeUserPrefs, IN_IDS,
} from './db.js';
import { HttpError, badRequest, dateOrNull, instantOrNull } from './http-utils.js';
import { normalizeRepeat } from '../public/js/repeat.js';
import {
  freeListColor, freeGroupColor, nextSort, nextListNumber, nextSubtaskNumber,
  TITLE_MAX, NOTES_MAX, SUBTASK_TITLE_MAX, MAX_SUBTASKS,
} from './store.js';
import { ownLists } from './plans.js';
import { publish, listMembers } from './events.js';
import { suite } from './platform.js';

/** Which app a bundle comes from (`microsoft-todo`). */
const SOURCE = /^[a-z][a-z0-9-]{1,31}$/;
/** An id the browser made: the run's, or a list's or a task's at the source (a hash of a long one). */
const REF = /^[\w-]{8,64}$/;
/** The row that says which group a source's lists go in: no ref a source has can be this (REF). */
const GROUP_REF = ':group';
/** The most one request brings. The browser sends a list at a time: these are far above that. */
const MAX_LISTS = 20;
const MAX_TASKS = 2000;
/** A list's or a group's name, and its icon, as the app's screens take them (api.js). */
const NAME_MAX = 80;
const ICON_MAX = 8;
const PRIORITIES = ['none', 'low', 'medium', 'high'];

const BUNDLE_KEYS = ['source', 'import_id', 'dry_run', 'group', 'lists'];
const GROUP_KEYS = ['name'];
const LIST_KEYS = ['ref', 'name', 'icon', 'tasks'];
const TASK_KEYS = [
  'ref', 'title', 'notes', 'done', 'completed_at', 'created_at', 'due_date', 'remind_at',
  'important', 'priority', 'repeat', 'steps',
];
const STEP_KEYS = ['title', 'done'];

/* ------------------------------ the bundle -------------------------------- */

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const at = (path, key) => (path ? `${path}.${key}` : key);

/**
 * 400 `field_invalid` at a place in the bundle (`path`: `lists[0].tasks[3].due_date`), and why:
 * `unknown` (a key the bundle doesn't have), `type`, `format` or `duplicate` (a ref said twice).
 */
const invalid = (field, path, reason) => badRequest('field_invalid', { field, path, reason });
const missing = (field, path) => badRequest('field_required', { field, path });
/** An array longer than one request takes: 400 `field_too_long`, with the most. */
const tooLong = (field, path, max) => badRequest('field_too_long', { field, path, max });

function onlyKeys(value, known, path) {
  for (const key of Object.keys(value)) if (!known.includes(key)) throw invalid(key, at(path, key), 'unknown');
}

function object(value, field, path, keys) {
  if (value == null) throw missing(field, path);
  if (!isObject(value)) throw invalid(field, path, 'type');
  onlyKeys(value, keys, path);
  return value;
}

function array(value, field, path) {
  if (value == null) throw missing(field, path);
  if (!Array.isArray(value)) throw invalid(field, path, 'type');
  return value;
}

/** true, false, or false when left out. */
function flag(value, field, path) {
  if (value == null) return false;
  if (typeof value !== 'boolean') throw invalid(field, path, 'type');
  return value;
}

/** A text that may be left out: null for none or an empty one. */
function optionalText(value, field, path) {
  if (value == null) return null;
  if (typeof value !== 'string') throw invalid(field, path, 'type');
  return value || null;
}

/** A text that has to be there, trimmed and cut to `max`. */
function requiredText(value, field, path, max) {
  const text = optionalText(value, field, path)?.trim();
  if (!text) throw missing(field, path);
  return cut(text, max);
}

function ref(value, field, path) {
  if (value == null) throw missing(field, path);
  if (typeof value !== 'string') throw invalid(field, path, 'type');
  if (!REF.test(value)) throw invalid(field, path, 'format');
  return value;
}

/**
 * A day or an instant, through the checks the app's own routes use (http-utils.js: a real day,
 * an instant with its zone, in the years the app takes), their refusal saying where it was.
 */
function when(read, value, field, path) {
  if (optionalText(value, field, path) == null) return null;
  try {
    return read(value, field);
  } catch (err) {
    if (err instanceof HttpError) throw new HttpError(err.status, err.code, { ...err.extra, path });
    throw err;
  }
}

/**
 * `text` in at most `max` characters, the last an ellipsis when it had more: an import cuts what
 * the app's screens would refuse, as the other app can't be asked to shorten it any more. Never
 * in the middle of a character written in two (an emoji).
 */
function cut(text, max) {
  if (text.length <= max) return text;
  let end = max - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

/** An instant as SQLite's datetime('now') writes created_at, so the imported sort among the rest. */
const sqliteTime = (iso) => iso.replace('T', ' ').slice(0, 19);

/**
 * A task's rule (public/js/repeat.js), or null. One that isn't understood, or without the due
 * date it goes by, is left out (`dropped`): the browser only sends rules it made, so it is the
 * browser's mistake, and the task is still worth having. normalizeRepeat throws more than
 * RepeatError on odd input, so whatever it throws drops the rule alone.
 */
function readRule(value, due) {
  if (value == null) return { rule: null, dropped: false };
  if (!isObject(value) || !due) return { rule: null, dropped: true };
  try {
    return { rule: normalizeRepeat(value, due), dropped: false };
  } catch {
    return { rule: null, dropped: true };
  }
}

function readStep(raw, path) {
  const step = object(raw, 'steps', path, STEP_KEYS);
  // An empty one is left out, as the store leaves it out of a new task's (cleanSubtasks).
  const title = optionalText(step.title, 'title', at(path, 'title'))?.trim();
  return title ? { title: cut(title, SUBTASK_TITLE_MAX), done: flag(step.done, 'done', at(path, 'done')) } : null;
}

function readTask(raw, path, unique) {
  const task = object(raw, 'tasks', path, TASK_KEYS);
  const done = flag(task.done, 'done', at(path, 'done'));
  const dueDate = when(dateOrNull, task.due_date, 'due_date', at(path, 'due_date'));
  const completedAt = when(instantOrNull, task.completed_at, 'completed_at', at(path, 'completed_at'));
  const createdAt = when(instantOrNull, task.created_at, 'created_at', at(path, 'created_at'));
  const notes = optionalText(task.notes, 'notes', at(path, 'notes'));
  const priority = task.priority ?? 'none';
  if (typeof priority !== 'string') throw invalid('priority', at(path, 'priority'), 'type');
  if (!PRIORITIES.includes(priority)) throw invalid('priority', at(path, 'priority'), 'format');
  const steps = task.steps == null ? [] : array(task.steps, 'steps', at(path, 'steps'));
  if (steps.length > MAX_SUBTASKS) throw badRequest('too_many_subtasks', { max: MAX_SUBTASKS, path: at(path, 'steps') });
  const { rule, dropped } = readRule(task.repeat, dueDate);
  return {
    ref: unique(ref(task.ref, 'ref', at(path, 'ref')), at(path, 'ref')),
    title: requiredText(task.title, 'title', at(path, 'title'), TITLE_MAX),
    notes: notes == null ? null : cut(notes, NOTES_MAX),
    done,
    // When it was completed means something only for one that is.
    completedAt: done ? completedAt : null,
    createdAt: createdAt ? sqliteTime(createdAt) : null,
    dueDate,
    remindAt: when(instantOrNull, task.remind_at, 'remind_at', at(path, 'remind_at')),
    important: flag(task.important, 'important', at(path, 'important')),
    priority,
    repeat: rule,
    repeatDropped: dropped,
    steps: steps.map((step, i) => readStep(step, `${at(path, 'steps')}[${i}]`)).filter(Boolean),
  };
}

function readList(raw, path, unique) {
  const list = object(raw, 'lists', path, LIST_KEYS);
  // One emoji, or the default list icon; one that is no icon is the default too.
  const icon = optionalText(list.icon, 'icon', at(path, 'icon'))?.trim();
  return {
    ref: unique(ref(list.ref, 'ref', at(path, 'ref')), at(path, 'ref')),
    name: requiredText(list.name, 'name', at(path, 'name'), NAME_MAX),
    icon: icon && icon.length <= ICON_MAX ? icon : null,
    tasks: array(list.tasks, 'tasks', at(path, 'tasks')).map((task, i) => readTask(task, `${at(path, 'tasks')}[${i}]`, unique)),
  };
}

/** The bundle a request carries, checked and as the import uses it, or a 400 that says where it is wrong. */
function readBundle(body) {
  if (!isObject(body)) throw badRequest('invalid_json');
  onlyKeys(body, BUNDLE_KEYS, '');
  if (body.source == null) throw missing('source', 'source');
  if (typeof body.source !== 'string') throw invalid('source', 'source', 'type');
  if (!SOURCE.test(body.source)) throw invalid('source', 'source', 'format');
  const importId = ref(body.import_id, 'import_id', 'import_id');
  const dryRun = flag(body.dry_run, 'dry_run', 'dry_run');
  const group = object(body.group, 'group', 'group', GROUP_KEYS);
  const groupName = requiredText(group.name, 'name', 'group.name', NAME_MAX);
  const lists = array(body.lists, 'lists', 'lists');
  if (lists.length > MAX_LISTS) throw tooLong('lists', 'lists', MAX_LISTS);
  // Counted before anything is read of them.
  const total = lists.reduce((n, list) => n + (Array.isArray(list?.tasks) ? list.tasks.length : 0), 0);
  if (total > MAX_TASKS) throw badRequest('too_many_tasks', { max: MAX_TASKS });
  // One request names each list and task once: two with the same ref are one, and which of them is meant can't be known.
  const seen = new Set();
  const unique = (value, path) => {
    if (seen.has(value)) throw invalid('ref', path, 'duplicate');
    seen.add(value);
    return value;
  };
  return {
    source: body.source, importId, dryRun, groupName,
    lists: lists.map((list, i) => readList(list, `lists[${i}]`, unique)),
  };
}

/* ------------------------------ what it does ------------------------------ */

/** The rows of the refs a bundle names that came in before: Map ref → row. */
function storedRefs(userId, bundle) {
  const refs = bundle.lists.flatMap((list) => [list.ref, ...list.tasks.map((task) => task.ref)]);
  if (!refs.length) return new Map();
  return new Map(all(
    'SELECT * FROM tasks_import_refs WHERE user_id = ? AND source = ? AND ref IN (SELECT value FROM json_each(?))',
    userId, bundle.source, JSON.stringify(refs),
  ).map((row) => [row.ref, row]));
}

/** Of the tasks an earlier import made (their ids), the ones in the trash now. */
function inTrash(ids) {
  if (!ids.length) return new Set();
  return new Set(all(`SELECT id FROM tasks_tasks WHERE id IN ${IN_IDS} AND deleted_at IS NOT NULL`, JSON.stringify(ids))
    .map((row) => row.id));
}

/** The group an earlier import of this source made, while it is the person's and out of the trash. */
function importGroup(userId, source) {
  return get(`SELECT g.id, g.name FROM tasks_import_refs r JOIN list_groups g ON g.id = r.group_id
    WHERE r.user_id = ? AND r.source = ? AND r.ref = ? AND g.user_id = ? AND g.deleted_at IS NULL`,
  userId, source, GROUP_REF, userId) ?? null;
}

/**
 * What the plan's ceiling of lists (`lists.max`) says to `adding` more, counted as requireListRoom
 * counts (plans.js: the person's own lists, out of the trash): null when they fit; else what the
 * dry run answers, and what the refusal says.
 */
function listRoom(user, adding) {
  if (!adding) return null;
  const limit = suite.entitlements.limit(user, 'lists.max');
  if (limit == null) return null;
  const current = ownLists(user.id);
  return current + adding > limit ? { feature: 'lists.max', limit, current, needed: adding } : null;
}

/**
 * The plan's room for lists as it is, whatever a bundle adds: `limit` null when there is no
 * ceiling. A dry run says it always, so the page that sends a big account a list at a time can add
 * them all up and say before the first one whether they fit (each request alone only knows its own).
 */
function roomOf(user) {
  const limit = suite.entitlements.limit(user, 'lists.max');
  return { feature: 'lists.max', limit: limit ?? null, current: ownLists(user.id) };
}

/**
 * What a bundle would do for `user`, writing nothing: per list, the one it already made (`existing`)
 * and the tasks still to make; what is left as it was (and of it, what is in the trash); the counts;
 * and the plan's say.
 */
function planOf(user, bundle) {
  const refs = storedRefs(user.id, bundle);
  // A ref the other kind of thing took before (a list's for a task) can't be both.
  const kindOf = (row) => (row?.task_id != null ? 'task' : row?.list_id != null ? 'list' : null);
  const trashed = inTrash([...refs.values()].filter((row) => kindOf(row) === 'task').map((row) => row.task_id));
  let skipped = 0;
  let skippedInTrash = 0;
  const lists = bundle.lists.map((list, i) => {
    const row = refs.get(list.ref);
    if (kindOf(row) === 'task') throw invalid('ref', `lists[${i}].ref`, 'duplicate');
    const existing = kindOf(row) === 'list'
      ? get('SELECT id FROM lists WHERE id = ? AND owner_id = ? AND deleted_at IS NULL', row.list_id, user.id) ?? null
      : null;
    const tasks = list.tasks.filter((task, j) => {
      const stored = refs.get(task.ref);
      const kind = kindOf(stored);
      if (kind === 'list') throw invalid('ref', `lists[${i}].tasks[${j}].ref`, 'duplicate');
      if (kind === 'task') {
        skipped += 1;
        if (trashed.has(stored.task_id)) skippedInTrash += 1;
      }
      return kind !== 'task';
    });
    // The one an earlier import made is in the trash (or no longer the person's): made again only
    // for what is new at the source, never empty.
    const left = kindOf(row) === 'list' && !existing && !tasks.length;
    return { ...list, existing, tasks, left };
  }).filter((list) => !list.left);
  const tasks = lists.flatMap((list) => list.tasks);
  const adding = lists.filter((list) => !list.existing).length;
  return {
    lists,
    group: importGroup(user.id, bundle.source),
    adding,
    counts: {
      lists: adding,
      tasks: tasks.length,
      steps: tasks.reduce((n, task) => n + task.steps.length, 0),
      done: tasks.filter((task) => task.done).length,
    },
    skipped: { tasks: skipped, trashed: skippedInTrash, repeat: tasks.filter((task) => task.repeatDropped).length },
    limits: listRoom(user, adding),
  };
}

/** Notes a ref as brought in, pointing at what it made (one of `group`, `list`, `task`). */
function remember(userId, source, refValue, { group = null, list = null, task = null }) {
  run(`INSERT INTO tasks_import_refs (user_id, source, ref, group_id, list_id, task_id) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, source, ref) DO UPDATE SET
      group_id = excluded.group_id, list_id = excluded.list_id, task_id = excluded.task_id, created_at = excluded.created_at`,
  userId, source, refValue, group, list, task);
}

/**
 * A new list's settings: the person's own for a new list (Settings › Lists, with their
 * language's units), with everything an imported task can carry switched on, and files for the
 * attachments the browser uploads next. createTask leaves out what a list doesn't show; an
 * import must keep it, and show it. Assigning, as for any new list, only with a plan that assigns.
 */
function importSettings(user, lang, { priority }) {
  const defaults = normalizeUserPrefs(user.prefs, lang).list_defaults;
  const settings = normalizeSettings({
    ...defaults,
    show_due_dates: true,
    show_reminders: true,
    show_notes: true,
    show_subtasks: true,
    in_important: true,
    in_my_day: true,
    allow_files: true,
    ...(priority ? { show_priority: true } : {}),
  });
  if (settings.assign_tasks && !suite.entitlements.can(user, 'assign')) settings.assign_tasks = false;
  return settings;
}

/** A group at the end of the person's, as the web's "New group" makes one. */
function makeGroup(userId, name) {
  const sortOrder = Number(get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM list_groups WHERE user_id = ?', userId).n);
  const id = Number(run('INSERT INTO list_groups (user_id, name, color, icon, sort_order) VALUES (?, ?, ?, ?, ?)',
    userId, name, freeGroupColor(userId), '📁', sortOrder).lastInsertRowid);
  return { id, name };
}

/** A list of the person's in `groupId`, at the end of their order, as POST /api/lists makes one. */
function makeList(userId, groupId, { name, icon }, settings) {
  const sortOrder = Number(get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM lists WHERE owner_id = ?', userId).n);
  return Number(run(
    'INSERT INTO lists (group_id, owner_id, name, color, icon, sort_order, settings) VALUES (?, ?, ?, ?, ?, ?, ?)',
    groupId, userId, name, freeListColor(userId), icon || '📋', sortOrder, JSON.stringify(settings),
  ).lastInsertRowid);
}

/**
 * One task as it was in the other app, written straight in: done with when, steps with theirs.
 * Not through createTask or updateTask, which drop what a list doesn't show, tell the list's
 * people, remember shopping, and on completing a repeating task make its next one: To Do already
 * made it, and it comes in the bundle. Its numbers are handed out as for any task.
 *
 * A reminder whose time has gone rang in the other app: it is marked as sent, or the sweep
 * (reminders.js) would push every one at once. One done there without the moment it was (a
 * spreadsheet's ticked row) is done as of now: without a moment it would stay among the recently
 * done for good, and no plan's days for done tasks would ever count for it. And it is the
 * person's since now (owner_since): a plan that keeps completed tasks for some days
 * (retention.days, store.js sweep) counts them from the import, so years of done tasks don't go
 * with the next sweep.
 */
function writeTask(listId, userId, task, { sortOrder, now }) {
  const reminded = task.remindAt && Date.parse(task.remindAt) <= Date.parse(now) ? now : null;
  const id = Number(run(
    `INSERT INTO tasks_tasks (list_id, title, notes, done, completed_at, completed_by, due_date, remind_at, reminded_at,
       priority, important, sort_order, list_number, repeat_rule, created_by, created_via, owner_since, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, COALESCE(?, datetime('now')))`,
    listId, task.title, task.notes, task.done ? 1 : 0, task.done ? task.completedAt ?? now : null, task.done ? userId : null,
    task.dueDate, task.remindAt, reminded, task.priority, task.important ? 1 : 0, sortOrder, nextListNumber(listId),
    task.repeat ? JSON.stringify(task.repeat) : null, userId, now, task.createdAt,
  ).lastInsertRowid);
  task.steps.forEach((step, i) => run(
    'INSERT INTO subtasks (task_id, title, done, sort_order, task_number) VALUES (?, ?, ?, ?, ?)',
    id, step.title, step.done ? 1 : 0, i, nextSubtaskNumber(id),
  ));
  return id;
}

/** Everything `plan` says, in the transaction the caller holds. → what was made. */
function write(user, bundle, plan, lang) {
  let { group } = plan;
  let groupCreated = false;
  if (plan.adding && !group) {
    group = makeGroup(user.id, bundle.groupName);
    groupCreated = true;
    remember(user.id, bundle.source, GROUP_REF, { group: group.id });
  }
  const now = new Date().toISOString();
  const lists = [];
  const tasks = [];
  for (const list of plan.lists) {
    let listId = list.existing?.id;
    if (!listId) {
      const settings = importSettings(user, lang, { priority: list.tasks.some((task) => task.priority !== 'none') });
      listId = makeList(user.id, group.id, list, settings);
      remember(user.id, bundle.source, list.ref, { list: listId });
    }
    lists.push({ ref: list.ref, id: listId, created: !list.existing });
    // Below what the list has, in the order the other app had them.
    let sortOrder = nextSort('tasks_tasks', 'list_id', listId);
    for (const task of list.tasks) {
      const id = writeTask(listId, user.id, task, { sortOrder: sortOrder++, now });
      remember(user.id, bundle.source, task.ref, { task: id });
      tasks.push({ ref: task.ref, id });
    }
  }
  return { group, groupCreated, lists, tasks };
}

/**
 * The import of a request's bundle for `user`: a dry run answers what would happen and changes
 * nothing; a real one does it all or nothing, refused with the suite's 402 `plan_limit` when the
 * new lists don't fit in the plan. `lang` gives the units of a new list (the person's language).
 */
export function importTasks(user, body, { lang = 'en', req = null } = {}) {
  const bundle = readBundle(body);
  if (bundle.dryRun) {
    const plan = planOf(user, bundle);
    const group = plan.group ? { ...plan.group, created: false }
      : plan.adding ? { id: null, name: bundle.groupName, created: true } : null;
    return {
      dry_run: true,
      group,
      lists: plan.lists.map((list) => ({ ref: list.ref, id: list.existing?.id ?? null, created: !list.existing })),
      tasks: [],
      skipped: plan.skipped,
      counts: plan.counts,
      limits: plan.limits,
      room: roomOf(user),
    };
  }

  // Counted and written with nothing awaited in between: two requests can't both fit in the last list's room.
  const { plan, made } = tx(() => {
    const planned = planOf(user, bundle);
    if (planned.limits) {
      const { plan: entitled } = suite.entitlements.of(user);
      throw new HttpError(402, 'plan_limit', {
        feature: planned.limits.feature, limit: planned.limits.limit, current: planned.limits.current,
        needed: planned.limits.needed, plan: entitled.id, plan_name: entitled.name,
      });
    }
    return { plan: planned, made: write(user, bundle, planned, lang) };
  });

  // One notice for all of it, to the person and to whoever shares a list that got tasks; no
  // notice of each task, no mail, no assignment.
  if (made.tasks.length || plan.adding || made.groupCreated) {
    const audience = new Set([user.id]);
    for (const list of plan.lists) {
      if (list.existing && list.tasks.length) for (const id of listMembers(list.existing.id)) audience.add(id);
    }
    publish({ type: 'list', userIds: [...audience], by: user.id });
  }
  // As a copy's import goes in the audit log: who, from where and how much; never a title.
  suite.audit?.record({
    action: 'tasks.import', actor: user, req,
    meta: {
      module: 'tasks', source: bundle.source, import_id: bundle.importId, ...plan.counts,
      skipped: plan.skipped.tasks, repeat_dropped: plan.skipped.repeat, group_created: made.groupCreated,
    },
  });
  return {
    dry_run: false,
    group: made.group ? { id: made.group.id, name: made.group.name, created: made.groupCreated } : null,
    lists: made.lists,
    tasks: made.tasks,
    skipped: plan.skipped,
    counts: plan.counts,
    limits: null,
  };
}
