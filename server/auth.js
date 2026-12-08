/**
 * Who is signed in is the suite's (sessions, accounts and MCP tokens, set up by
 * platform.js from suite.config.js). What is Tasks' own is here: who may see
 * and change each list, and the checks api.js makes of who is signed in.
 */
import { all, get, IN_IDS, idList, normalizeSettings } from './db.js';
import { forbidden, notFound } from './http-utils.js';

/* ------------------------------ access control ---------------------------- */

/**
 * The list `listId` if the user can see it, with their permission on it. In the
 * trash a list does not exist for anyone but the trash itself (store.js).
 * @returns {{list: object, permission: 'owner'|'edit'|'view'}}
 */
export function listAccess(listId, userId, { requireEdit = false } = {}) {
  const list = get('SELECT * FROM lists WHERE id = ? AND deleted_at IS NULL', listId);
  if (!list) throw notFound('list_not_found');
  let permission = null;
  if (list.owner_id === userId) permission = 'owner';
  else {
    // Only an accepted invitation counts: while it is pending, the list is as
    // good as non-existent for whoever received it.
    const share = get('SELECT permission FROM list_shares WHERE list_id = ? AND user_id = ? AND accepted = 1',
      listId, userId);
    if (share) permission = share.permission;
  }
  if (!permission) throw notFound('list_not_found');
  if (requireEdit && permission === 'view') {
    throw forbidden('list_read_only');
  }
  return { list, permission };
}

/** Whether someone can edit a list: its owner, or whoever accepted it shared with "edit". */
export function canEditList(listId, userId) {
  if (listId == null || userId == null) return false;
  return Boolean(get(
    `SELECT 1 FROM lists WHERE id = ? AND owner_id = ? AND deleted_at IS NULL
     UNION ALL
     SELECT 1 FROM list_shares s JOIN lists l ON l.id = s.list_id
     WHERE s.list_id = ? AND s.user_id = ? AND s.accepted = 1 AND s.permission = 'edit' AND l.deleted_at IS NULL`,
    listId, userId, listId, userId,
  ));
}

export function taskAccess(taskId, userId, { requireEdit = false } = {}) {
  // In the trash a task does not exist for anyone but the trash itself.
  const task = get('SELECT * FROM tasks_tasks WHERE id = ? AND deleted_at IS NULL', taskId);
  if (!task) throw notFound('task_not_found');
  const { list, permission } = listAccess(task.list_id, userId, { requireEdit });
  return { task, list, permission };
}

export function groupAccess(groupId, userId) {
  const group = get('SELECT * FROM list_groups WHERE id = ? AND user_id = ? AND deleted_at IS NULL', groupId, userId);
  if (!group) throw notFound('group_not_found');
  return group;
}

/** The person asking, for a route only someone signed in may use: the suite's guard (401 `unauthorized`). */
export { requireUser } from './suite/http.js';

/** An invitation not answered yet, if there is one. */
export const pendingShare = (listId, userId) => get(
  `SELECT s.* FROM list_shares s JOIN lists l ON l.id = s.list_id
   WHERE s.list_id = ? AND s.user_id = ? AND s.accepted = 0 AND l.deleted_at IS NULL`,
  listId, userId,
);

/** The ids of every list a user can see (their own plus the ones shared with them), the trash left out. */
export function visibleListIds(userId) {
  return all(
    `SELECT id FROM lists WHERE owner_id = ? AND deleted_at IS NULL
     UNION
     SELECT s.list_id AS id FROM list_shares s JOIN lists l ON l.id = s.list_id
     WHERE s.user_id = ? AND s.accepted = 1 AND l.deleted_at IS NULL`,
    userId, userId,
  ).map((r) => r.id);
}

/**
 * Whose a task is, one rule for the calendar's "Only mine" and the daily summary's "what you have
 * to do today": assigned to the person, or to nobody in a list they may
 * edit. Where a list doesn't assign tasks, an old assignment it keeps is nobody's. Someone who only
 * sees a list isn't given its unassigned tasks to do, which they couldn't tick.
 *
 * For the person's lists `ids` (the ones they see) → `mine(row)`, for a row with `list_id` and
 * `assigned_to`, and the same as `sql`, a condition on `tasks_tasks t` with its `params`.
 */
export function whoseTasks(userId, ids) {
  const rows = ids.length ? all(
    `SELECT l.id, l.settings, l.owner_id = ? AS owns, s.permission
     FROM lists l LEFT JOIN list_shares s ON s.list_id = l.id AND s.user_id = ? AND s.accepted = 1
     WHERE l.id IN ${IN_IDS}`,
    userId, userId, idList(ids),
  ) : [];
  const editable = new Set(rows.filter((l) => l.owns || l.permission === 'edit').map((l) => l.id));
  const assigning = new Set(rows.filter((l) => normalizeSettings(l.settings).assign_tasks).map((l) => l.id));
  return {
    mine(row) {
      const assignee = assigning.has(row.list_id) ? row.assigned_to : null;
      return assignee == null ? editable.has(row.list_id) : Number(assignee) === Number(userId);
    },
    sql: `((t.list_id IN ${IN_IDS} AND t.assigned_to = ?)
      OR ((t.assigned_to IS NULL OR t.list_id NOT IN ${IN_IDS}) AND t.list_id IN ${IN_IDS}))`,
    params: [idList([...assigning]), userId, idList([...assigning]), idList([...editable])],
  };
}
