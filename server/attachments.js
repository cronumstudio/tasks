/**
 * Photos and documents attached to a task.
 *
 * Storing, serving, deleting from disk and sweeping what belongs to nobody is
 * the suite's job (suite/uploads.js, modules.uploads): the file travels as the
 * raw body of the request, its type is decided by its first bytes (images and
 * PDF, never SVG), it is never served as a static file and the sweep has its
 * brake. The files stay where they were: DATA_DIR/uploads/<user>/…
 *
 * What is Tasks' own is here: the record of each attachment in `task_files`,
 * the cap per task and the trash. Who may see an attachment is decided by the
 * list of its task (api.js), not by the folder it is in; who may attach one,
 * by `checkAttach` below, for the web and the assistant alike; whose storage
 * it takes up, by PAYER: its uploader's while it is in use and they still have
 * its list, its list owner's otherwise (in the trash, which only the owner can
 * empty, or left behind by whoever no longer has the list).
 */
import {
  all, get, run, IN_IDS, idList, inBatches, normalizeSettings, personId,
} from './db.js';
import { badRequest } from './http-utils.js';
import { taskAccess } from './auth.js';
import { publish } from './events.js';
import { suite } from './platform.js';

const { uploads } = suite;

/** How many fit in a task. It is not a technical restriction: twenty photos in
 *  one task are usually an accident, not an intention. */
export const MAX_PER_TASK = 10;

/**
 * Whose storage a file takes up, in SQL over FILES (the same rule as Projects'):
 * whoever uploaded it while it is in use and they still have its
 * list —they own it, or accepted it shared, to edit or to see—; once it is in the trash —thrown
 * away on its own, with its task, or with its whole list or group— or its uploader no longer has
 * the list (they left it, were taken out of it, their account went, or the list passed to someone
 * else), its list owner's, who is the only one who can empty that trash (store.js purgeFile,
 * purgeTask, purgeList, emptyTrash). Before, someone who threw away what they had uploaded to
 * another person's list went on paying for it in every module, with no way to free it, and so did
 * whoever left a list with their files in it.
 */
const PAYER = `CASE WHEN f.deleted_at IS NULL AND t.deleted_at IS NULL AND l.deleted_at IS NULL
    AND (f.user_id = l.owner_id
      OR EXISTS (SELECT 1 FROM list_shares s WHERE s.list_id = l.id AND s.user_id = f.user_id AND s.accepted = 1))
  THEN f.user_id ELSE l.owner_id END`;
/** Each file with its task and its list, which PAYER reads. */
const FILES = 'tasks_task_files f JOIN tasks_tasks t ON t.id = f.task_id JOIN lists l ON l.id = t.list_id';

/**
 * The files that may take up the room of whoever `who` names (`= :me`, or `IN` some ids): those
 * they uploaded and those in their own lists, the only two people PAYER gives. Both are asked of
 * the files' own columns, so each goes by its index (user_id, task_id): asked of the list's owner,
 * across the join, it would read every file of the installation on every upload.
 */
const MAY_PAY = (who) => `(f.user_id ${who} OR f.task_id IN
  (SELECT mt.id FROM lists ml JOIN tasks_tasks mt ON mt.list_id = ml.id WHERE ml.owner_id ${who}))`;
/** Many people's ids as one value, `:ids` (idList's JSON), as db.js IN_IDS takes them. */
const THEM = '(SELECT value FROM json_each(:ids))';

/**
 * What people keep in attachments: the bytes (`bytes`) and how many files those are (`files`)
 * whose room is theirs (PAYER), in their own lists and in anyone's. One text for one and for many,
 * as db.js perPerson writes the other figures, so an account's dialog and the list of every account
 * can't count differently. Not perPerson itself: its `WHERE who = ?`, over a payer worked out
 * instead of a column, would read every file there is (MAY_PAY).
 */
const KEPT = `COALESCE(SUM(f.size), 0) AS bytes, COUNT(*) AS files FROM ${FILES}`;
const KEPT_ONE = `SELECT ${KEPT} WHERE ${MAY_PAY('= :me')} AND ${PAYER} = :me`;
const KEPT_MANY = `SELECT ${PAYER} AS payer, ${KEPT}
  WHERE ${MAY_PAY(`IN ${THEM}`)} AND ${PAYER} IN ${THEM} GROUP BY payer`;

/** KEPT of one person: { bytes, files }. An id that is no number finds nothing (personId). */
const keptOf = (userId) => get(KEPT_ONE, { me: personId(userId) });

/** KEPT of many at once: Map personId → { bytes, files }, whoever keeps nothing left out. One statement per 500. */
const keptOfMany = (userIds) => new Map(inBatches([...userIds].map(personId), (ids) => all(KEPT_MANY, { ids }))
  .map(({ payer, ...row }) => [Number(payer), row]));

/** What a person keeps in attachments, in bytes: the files whose room is theirs (PAYER). */
export const storageOf = (userId) => Number(keptOf(userId).bytes);

/**
 * storageOf() of many at once (createModule().storageAll), for the admin's list of every account
 * at Cronum Work: Map with each id as given → bytes, 0 for whoever keeps nothing or is unknown.
 */
export function storageAll(userIds) {
  const kept = keptOfMany(userIds);
  return new Map([...userIds].map((id) => [id, Number(kept.get(personId(id))?.bytes ?? 0)]));
}

/** How many files those bytes are: the same rows, for the admin's Usage beside storage.mb. */
export const filesOf = (userId) => Number(keptOf(userId).files);

/** filesOf() of many at once: Map personId → count, 0 left out. */
export const filesOfMany = (userIds) => new Map([...keptOfMany(userIds)].map(([id, row]) => [id, Number(row.files)]));

// The storage a plan allows (storage.mb) is checked by the suite (suite.storage, suite-core
// storage.js) against these files on its own —the command line's imports too— and against every
// module's in Cronum Work.
suite.countStorage(storageOf);

/** What a task holds against MAX_PER_TASK: its trash too, until that is emptied. */
export const attachmentCount = (taskId) =>
  Number(get('SELECT COUNT(*) AS n FROM tasks_task_files WHERE task_id = ?', taskId).n);

/**
 * Whether `user` may attach a file to a task now: they edit its list, the
 * list takes files and their plan includes them. → { task, list }; otherwise
 * the refusal, as a code. Nothing is read or stored.
 *
 * Every way a file reaches a task asks here, so that none is a way round the
 * others' rules: the web's upload, and an assistant's (the MCP), which asks
 * when it is called and again when the file arrives, minutes later through an
 * upload link, by when the list may have been unshared or its files switched
 * off.
 */
export function checkAttach(taskId, user) {
  const { task, list } = taskAccess(taskId, user.id, { requireEdit: true });
  // The brake goes here and not only on the screen: otherwise any other client
  // —or Claude— could keep leaving files in a list that has them switched off,
  // and they would appear as soon as it was switched on again.
  if (!normalizeSettings(list.settings).allow_files) throw badRequest('list_no_files');
  suite.entitlements.require(user, 'attachments');
  return { task, list };
}

/**
 * A file attached to a task: `checkAttach`, then `saveAttachment`, then the
 * live notice to whoever has the list. `stream` is the request's body, or the
 * file an assistant sent (suite/mcp-files.js). → { file, task, list }
 */
export async function attachToTask(stream, { taskId, user, name }) {
  let access;
  try {
    access = checkAttach(taskId, user);
  } catch (err) {
    stream.resume();                // swallow the body so the answer can be sent
    throw err;
  }
  const file = await saveAttachment(stream, { taskId, userId: user.id, name });
  publish({ type: 'task', listId: access.task.list_id, by: user.id });
  return { file, ...access };
}

/**
 * Stores a stream (the body of the request, or the file an assistant sent)
 * as an attachment of a task and records it. What the suite refuses arrives
 * as a code (file_type, file_too_large…). Who may is not asked here: callers
 * go through `attachToTask`, which asks `checkAttach` first.
 */
export async function saveAttachment(req, { taskId, userId, name }) {
  const user = suite.accounts.byId(userId);
  // The suite counts, checks, stores and counts again (uploads.storeChecked): the cap per task, and
  // storage.mb against whoever uploads, whose room the file takes while it is in use (PAYER;
  // suite-core's docs/architecture.md). A refused file never stays on disk.
  const stored = await uploads.storeChecked(req, {
    folder: String(userId), name, user, payer: user, count: () => attachmentCount(taskId), max: MAX_PER_TASK,
  });
  const { lastInsertRowid } = run(
    'INSERT INTO tasks_task_files (task_id, user_id, path, name, mime, size) VALUES (?, ?, ?, ?, ?, ?)',
    taskId, userId, stored.path, stored.name, stored.mime, stored.size,
  );
  return get('SELECT * FROM tasks_task_files WHERE id = ?', lastInsertRowid);
}

/** The live attachments of a task, the newest last. */
export const attachmentsOf = (taskId) => all(
  `SELECT id, name, mime, size, user_id, created_at FROM tasks_task_files
   WHERE task_id = ? AND deleted_at IS NULL ORDER BY id`,
  taskId,
);

/** attachmentsOf() for many tasks in one go: task id → its live attachments, the same rows in the same order. */
export function attachmentsOfTasks(taskIds) {
  const byTask = new Map(taskIds.map((id) => [id, []]));
  const rows = inBatches(taskIds, (ids) => all(
    `SELECT task_id, id, name, mime, size, user_id, created_at FROM tasks_task_files
     WHERE task_id IN ${IN_IDS} AND deleted_at IS NULL ORDER BY id`,
    ids,
  ));
  for (const { task_id: taskId, ...file } of rows) byTask.get(taskId)?.push(file);
  return byTask;
}

/**
 * Sets an attachment aside without destroying it: it goes to the trash.
 *
 * Deleting a photo is irreversible and removing it is one tap, so it goes
 * through the same sieve as tasks — thirty days of margin and a list where to
 * see it. The file stays on disk, in its list owner's storage (PAYER), until
 * it is purged for real.
 */
export function trashAttachment(fileId, userId) {
  run("UPDATE tasks_task_files SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ?", userId, fileId);
}

/** Everything alive in some tasks, set aside at once. */
export function trashAttachmentsOf(taskIds, userId) {
  const ids = idList(taskIds);
  if (ids === '[]') return 0;
  const { changes } = run(
    `UPDATE tasks_task_files SET deleted_at = datetime('now'), deleted_by = ?
     WHERE task_id IN ${IN_IDS} AND deleted_at IS NULL`,
    userId, ids,
  );
  return changes;
}

/** How many live attachments a list has, to be able to warn before setting them aside. */
export const countLiveAttachments = (listId) => get(
  `SELECT COUNT(*) AS n FROM tasks_task_files f JOIN tasks_tasks t ON t.id = f.task_id
   WHERE t.list_id = ? AND f.deleted_at IS NULL`,
  listId,
).n;

/** Returns an attachment from the trash to its task. */
export function restoreAttachment(fileId) {
  run('UPDATE tasks_task_files SET deleted_at = NULL, deleted_by = NULL WHERE id = ?', fileId);
}

/**
 * Deletes from disk the files of these tasks and returns how many went.
 *
 * It must be called BEFORE deleting the tasks: the records go with them on
 * their own (ON DELETE CASCADE) and afterwards there would be no way to know
 * what to delete.
 */
export function deleteAttachmentsOf(taskIds) {
  const ids = idList(taskIds);
  if (ids === '[]') return 0;
  const rows = all(`SELECT * FROM tasks_task_files WHERE task_id IN ${IN_IDS}`, ids);
  return rows.filter((row) => uploads.remove(row.path)).length;
}

/** Destroys an attachment for real: the disk first, then the record. */
export function deleteAttachment(file) {
  uploads.remove(file.path);
  run('DELETE FROM tasks_task_files WHERE id = ?', file.id);
}

/** The attachments in the trash of some lists, with the task they came from. */
export const trashedAttachments = (listIds) => {
  const ids = idList(listIds);
  if (ids === '[]') return [];
  return all(
    `SELECT f.id, f.name, f.mime, f.size, f.deleted_at, f.deleted_by,
            f.task_id, t.title AS task_title, t.list_id
     FROM tasks_task_files f JOIN tasks_tasks t ON t.id = f.task_id
     WHERE t.list_id IN ${IN_IDS} AND f.deleted_at IS NOT NULL
     ORDER BY f.deleted_at DESC, f.id DESC`,
    ids,
  );
};


/**
 * Sweeps the files that belong to nobody any more: a net, not the mechanism
 * (every deletion takes its files with it, but five different paths destroy
 * tasks). The suite does it, with its brake: if the database knows no file at
 * all, or more than half of the folder would be left over, it deletes nothing
 * and says so.
 */
export const sweepOrphanAttachments = () => uploads.sweep(all('SELECT path FROM tasks_task_files').map((f) => f.path));
