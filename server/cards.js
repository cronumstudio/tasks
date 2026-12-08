/**
 * What Tasks shows of its things to the other modules of Cronum Work (suite-core
 * links.js): a task or a list as a card, found, created and completed by Tasks'
 * own rules, with the permissions of whoever asks. A link keeps the task's id,
 * never its number in the list, which changes when it moves.
 *
 * On its own Tasks has no links and none of this is called.
 */
import {
  get, all, normalizeSettings, IN_IDS, idList, inBatches,
} from './db.js';
import { listAccess, visibleListIds, canEditList } from './auth.js';
import { createTask, updateTask } from './store.js';
import { notFound } from './http-utils.js';
import { likeOf } from './suite/links.js';
import { listMembers } from './events.js';

const SEARCH_LIMIT = 20;

/** Who sees a list: its owner and whoever accepted it shared (events.js). */
const audienceOf = listMembers;

/** Whether someone may see a list; `null` (the host itself, keeping a title) may. */
function sees(user, listId) {
  if (!user) return true;
  try {
    listAccess(listId, user.id);
    return true;
  } catch {
    return false;
  }
}

/** The cards of some task rows, their lists read once for all of them. */
function taskCards(rows) {
  const lists = new Map(inBatches(rows.map((row) => row.list_id), (ids) => all(
    `SELECT id, name, settings FROM lists WHERE id IN ${IN_IDS}`, ids,
  )).map((list) => [list.id, list]));
  return rows.map((row) => {
    const list = lists.get(row.list_id);
    // The number people quote ("#7"), where the list shows it.
    const number = list && normalizeSettings(list.settings).number_tasks && row.list_number ? ` · #${row.list_number}` : '';
    return {
      id: row.id,
      title: row.title,
      state: row.done ? 'done' : 'open',
      ...(row.due_date ? { due: row.due_date } : {}),
      where: list ? `${list.name}${number}` : '',
      url: `?list=${row.list_id}&task=${row.id}`,
    };
  });
}

/**
 * The rows of `table` with these ids, read in batches of 500: `rowOf(id)`
 * finds one by the id as it was asked, read as a number the way read() does.
 * Ids that are no number are simply not found.
 */
function rowsById(table, ids) {
  const wanted = ids.map(String);
  const rows = new Map(inBatches(wanted.map(Number), (batch) => all(
    `SELECT * FROM ${table} WHERE id IN ${IN_IDS}`, batch,
  )).map((row) => [row.id, row]));
  return { wanted, rows: [...rows.values()], rowOf: (id) => rows.get(Number(id)) };
}

/** Of these lists, the ones someone sees (null, the host itself keeping titles, sees them all). */
function seenLists(user, listIds) {
  if (!user) return null;
  if (!listIds.length) return new Set();
  const visible = new Set(visibleListIds(user.id));
  return new Set(listIds.filter((id) => visible.has(id)));
}

const listCard = (row) => ({ id: row.id, title: row.name, state: 'open', url: `?list=${row.id}` });

export const cards = {
  task: {
    read(user, id) {
      const row = get('SELECT * FROM tasks_tasks WHERE id = ?', Number(id));
      // In the trash it is gone for the links too; restored, it comes back.
      if (!row || row.deleted_at) return 'gone';
      return sees(user, row.list_id) ? taskCards([row])[0] : null;
    },
    /**
     * read() for many ids at once (suite-core links.js): id → card, 'gone' or
     * null, each as read() would say, in a fixed number of statements (three
     * per 500 ids at most) instead of three or four per id.
     */
    readMany(user, ids) {
      const { wanted, rows, rowOf } = rowsById('tasks_tasks', ids);
      const live = rows.filter((row) => !row.deleted_at);
      const seen = seenLists(user, live.map((row) => row.list_id));
      const shown = live.filter((row) => !seen || seen.has(row.list_id));
      const cardOf = new Map(taskCards(shown).map((card, at) => [shown[at].id, card]));
      return new Map(wanted.map((id) => {
        const row = rowOf(id);
        if (!row || row.deleted_at) return [id, 'gone'];
        return [id, cardOf.get(row.id) ?? null];
      }));
    },
    search(user, text) {
      const ids = visibleListIds(user.id);
      if (!ids.length) return [];
      const query = String(text || '').trim();
      const rows = query
        ? all(`SELECT * FROM tasks_tasks WHERE list_id IN ${IN_IDS} AND deleted_at IS NULL AND title LIKE ? ESCAPE '\\'
               ORDER BY done, id DESC LIMIT ?`, idList(ids), likeOf(query), SEARCH_LIMIT)
        // Nothing typed yet: the latest open ones.
        : all(`SELECT * FROM tasks_tasks WHERE list_id IN ${IN_IDS} AND deleted_at IS NULL AND done = 0
               ORDER BY id DESC LIMIT ?`, idList(ids), SEARCH_LIMIT);
      return taskCards(rows);
    },
    /** "Add to Tasks": in the list chosen, or the person's default one; due when what it comes from is. */
    create(user, { title, place, from } = {}) {
      const listId = Number(place) || defaultListOf(user);
      const due = /^\d{4}-\d{2}-\d{2}/.test(String(from?.due || '')) ? String(from.due).slice(0, 10) : undefined;
      return createTask(listId, user.id, { title, ...(due ? { due_date: due } : {}) }, { via: user.via }).id;
    },
    /**
     * The lists someone can add to: the one new things go to first (what "Add to Tasks" proposes),
     * then theirs. In one statement, not two per list: the link dialog asks it as it opens.
     */
    places(user) {
      let first = null;
      try { first = defaultListOf(user); } catch { /* no list to propose */ }
      return all(
        `SELECT id, name, owner_id, sort_order FROM lists WHERE owner_id = ? AND deleted_at IS NULL
         UNION
         SELECT l.id, l.name, l.owner_id, l.sort_order FROM list_shares s JOIN lists l ON l.id = s.list_id
         WHERE s.user_id = ? AND s.accepted = 1 AND s.permission = 'edit' AND l.deleted_at IS NULL`,
        user.id, user.id,
      )
        .sort((a, b) => Number(b.id === first) - Number(a.id === first)
          || Number(b.owner_id === user.id) - Number(a.owner_id === user.id) || a.sort_order - b.sort_order || a.id - b.id)
        .map((l) => ({ id: l.id, name: l.name }));
    },
    /**
     * Ticked from its link ("Complete together"): only when that changes it, as Projects' cards do.
     * Completed again, the list's people heard it a second time and the task changed hands.
     */
    complete(user, id, done) {
      const row = get('SELECT done, deleted_at FROM tasks_tasks WHERE id = ?', Number(id));
      if (row && !row.deleted_at && Boolean(row.done) === Boolean(done)) return;
      updateTask(Number(id), user.id, { done: Boolean(done) }, { via: user.via });
    },
    /** Whether someone may change a task's links (suite-core links.js `editable`): they edit its list. */
    editable(user, id) {
      const row = get('SELECT list_id, deleted_at FROM tasks_tasks WHERE id = ?', Number(id));
      return Boolean(row && !row.deleted_at && canEditList(row.list_id, user.id));
    },
    audience(id) {
      const row = get('SELECT list_id FROM tasks_tasks WHERE id = ?', Number(id));
      return row ? audienceOf(row.list_id) : [];
    },
  },
  list: {
    read(user, id) {
      const row = get('SELECT * FROM lists WHERE id = ?', Number(id));
      // In the trash it is gone for the links too; restored, it comes back.
      if (!row || row.deleted_at) return 'gone';
      return sees(user, row.id) ? listCard(row) : null;
    },
    /** read() for many ids at once: id → card, 'gone' or null, in two statements per 500 ids. */
    readMany(user, ids) {
      const { wanted, rows, rowOf } = rowsById('lists', ids);
      const seen = seenLists(user, rows.map((row) => row.id));
      return new Map(wanted.map((id) => {
        const row = rowOf(id);
        if (!row || row.deleted_at) return [id, 'gone'];
        return [id, !seen || seen.has(row.id) ? listCard(row) : null];
      }));
    },
    search(user, text) {
      const ids = visibleListIds(user.id);
      if (!ids.length) return [];
      return all(`SELECT * FROM lists WHERE id IN ${IN_IDS} AND name LIKE ? ESCAPE '\\' ORDER BY sort_order, id LIMIT ?`,
        idList(ids), likeOf(String(text || '').trim()), SEARCH_LIMIT).map(listCard);
    },
    editable: (user, id) => canEditList(Number(id), user.id),
    audience: (id) => audienceOf(Number(id)),
  },
};

/** The list new things go to: the one chosen in Settings if it is still theirs, or their first. */
function defaultListOf(user) {
  let chosen = null;
  try { chosen = Number(JSON.parse(get('SELECT prefs FROM users WHERE id = ?', user.id)?.prefs || '{}').default_list_id); } catch { /* no prefs */ }
  if (chosen && get('SELECT 1 FROM lists WHERE id = ? AND owner_id = ? AND deleted_at IS NULL', chosen, user.id)) return chosen;
  const first = get('SELECT id FROM lists WHERE owner_id = ? AND deleted_at IS NULL ORDER BY sort_order, id LIMIT 1', user.id);
  if (first) return first.id;
  // Someone with no list of their own adds to one shared with them that they can edit.
  const shared = visibleListIds(user.id).find((id) => canEditList(id, user.id));
  if (shared) return shared;
  throw notFound('list_not_found');
}

