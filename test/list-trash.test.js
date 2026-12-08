/**
 * Lists and groups in the trash (store.js, trash): deleting one sets it aside with what is in
 * it, all with one date; every read leaves it out; restoring it brings back exactly that, and
 * only its owner brings it back or destroys it. Against a temporary database of this process,
 * with the suite's plans (PLANS=cronum-work: Free keeps 90 days), deleted at the end.
 *
 *   npm test (node --test test/list-trash.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-list-trash-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false', PLANS: 'cronum-work',
});

const { suite } = await import('../server/platform.js');
const { get, run, all } = suite.database;
const store = await import('../server/store.js');
const { visibleListIds, listAccess, groupAccess, canEditList } = await import('../server/auth.js');
const { ownLists } = await import('../server/plans.js');
const { usageOf } = await import('../server/usage.js');
const { cards } = await import('../server/cards.js');
const { publicView } = await import('../server/public-page.js');
const { resolveList } = await import('../server/resolve.js');
const { TASKS_DATA } = await import('../server/portable.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const person = (name) => suite.accounts.create({
  username: name, password: `${name}-secret-1`, email: `${name}@example.com`, displayName: name,
});
const ana = person('ana');
const bea = person('bea');

const newGroup = (user, name) => get('SELECT * FROM list_groups WHERE id = ?', Number(run(
  'INSERT INTO list_groups (user_id, name, sort_order) VALUES (?, ?, 0)', user.id, name,
).lastInsertRowid));
const newList = (user, name, groupId = null) => Number(run(
  'INSERT INTO lists (owner_id, group_id, name, sort_order) VALUES (?, ?, ?, 0)', user.id, groupId, name,
).lastInsertRowid);
const newTask = (listId, user, title) => store.createTask(listId, user.id, { title }).id;
const shareWith = (listId, user, accepted = 1) => run(
  "INSERT INTO list_shares (list_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'edit', ?, datetime('now'))",
  listId, user.id, accepted,
);

/** A file of a task, on disk under DATA_DIR/uploads like the suite keeps them. → its row. */
function fileOn(taskId, user, name) {
  const rel = `${user.id}/${name}`;
  mkdirSync(path.join(DATA_DIR, 'uploads', String(user.id)), { recursive: true });
  writeFileSync(path.join(DATA_DIR, 'uploads', rel), 'x');
  run(`INSERT INTO tasks_task_files (task_id, user_id, path, name, mime, size)
       VALUES (?, ?, ?, ?, 'application/pdf', 1)`, taskId, user.id, rel, name);
  return get('SELECT * FROM tasks_task_files WHERE path = ?', rel);
}
const onDisk = (file) => existsSync(path.join(DATA_DIR, 'uploads', file.path));
const taskRow = (id) => get('SELECT * FROM tasks_tasks WHERE id = ?', id);
const listRow = (id) => get('SELECT * FROM lists WHERE id = ?', id);
const refused = (fn, status, code) => assert.throws(fn, (err) => err.status === status && err.code === code);
/** Back in time: `row` of `table` as if thrown away that long ago, what went with it too. */
function ageList(listId, days) {
  const at = get(`SELECT datetime('now', ?) AS at`, `-${days} days`).at;
  const list = listRow(listId);
  run('UPDATE tasks_tasks SET deleted_at = ? WHERE list_id = ? AND deleted_at = ?', at, listId, list.deleted_at);
  run('UPDATE lists SET deleted_at = ? WHERE id = ?', at, listId);
  return at;
}

test('a list goes to the trash with its tasks, one date for all, and nothing reaches it', () => {
  const list = newList(ana, 'Casa');
  const open = newTask(list, ana, 'Comprar');
  const before = newTask(list, ana, 'Tirada antes');
  store.deleteTask(before, ana.id);
  run("UPDATE tasks_tasks SET deleted_at = datetime('now', '-1 hour') WHERE id = ?", before);
  run("UPDATE lists SET public_token = 'a'||'bcdefghijklmnopqrstuvwxyz0123456789ABCDEF' WHERE id = ?", list);
  const token = listRow(list).public_token;
  publicView(token);
  store.trashLists([list], ana.id);

  const row = listRow(list);
  assert.ok(row.deleted_at, 'it stays, marked');
  assert.equal(row.deleted_by, ana.id);
  assert.equal(taskRow(open).deleted_at, row.deleted_at, 'its tasks, the same date');
  assert.notEqual(taskRow(before).deleted_at, row.deleted_at, 'what was thrown before keeps its own');

  assert.equal(visibleListIds(ana.id).includes(list), false);
  refused(() => listAccess(list, ana.id), 404, 'list_not_found');
  assert.equal(canEditList(list, ana.id), false);
  assert.equal(store.getWorkspace(ana.id).lists.some((l) => l.id === list), false);
  refused(() => publicView(token), 404, 'public_not_found');
  assert.throws(() => resolveList(ana.id, 'Casa'));
  assert.equal(cards.list.read(ana, list), 'gone');
  assert.equal(cards.task.read(ana, open), 'gone');
  assert.equal(store.getTrash(ana.id).some((t) => t.id === open), false, 'its tasks are not entries of their own');

  const entry = store.getTrashLists(ana.id).find((l) => l.id === list);
  assert.equal(entry.task_count, 2, 'all that destroying it takes: what was thrown before too');
  assert.equal(entry.name, 'Casa');
});

test('restoring brings back exactly what went with it, its group and its public page', () => {
  const group = newGroup(ana, 'Trabajo');
  const list = newList(ana, 'Informes', group.id);
  const task = newTask(list, ana, 'Enero');
  const apart = newTask(list, ana, 'Apartada');
  store.deleteTask(apart, ana.id);
  run("UPDATE tasks_tasks SET deleted_at = datetime('now', '-1 hour') WHERE id = ?", apart);
  const file = fileOn(task, ana, 'informe.pdf');
  run("UPDATE lists SET public_token = 'z'||'bcdefghijklmnopqrstuvwxyz0123456789ABCDEF' WHERE id = ?", list);
  const token = listRow(list).public_token;

  store.trashLists([list], ana.id);
  assert.equal(onDisk(file), true, 'its files stay on the disk');
  const back = store.restoreList(list, ana);
  assert.equal(back.id, list);
  assert.equal(back.group_id, group.id, 'in its group');
  assert.equal(taskRow(task).deleted_at, null);
  assert.equal(taskRow(task).deleted_by, null);
  assert.ok(taskRow(apart).deleted_at, 'what was thrown before stays in the trash');
  assert.equal(store.getTrash(ana.id).some((t) => t.id === apart), true);
  assert.equal(onDisk(file), true);
  publicView(token);
  refused(() => store.restoreList(list, ana), 404, 'not_in_trash');
});

test('what was thrown away on its own in that same second stays in the trash', () => {
  const list = newList(ana, 'Mismo segundo');
  const stays = newTask(list, ana, 'Sigue');
  const apart = newTask(list, ana, 'Tirada ese segundo');
  store.deleteTask(apart, ana.id);
  store.trashLists([list], ana.id);
  run('UPDATE tasks_tasks SET deleted_at = substr(?, 1, 19) WHERE id = ?', listRow(list).deleted_at, apart);
  store.restoreList(list, ana);
  assert.equal(taskRow(stays).deleted_at, null);
  assert.ok(taskRow(apart).deleted_at, 'only what went with the list comes back');
});

test('only its owner sees it in the trash or brings it back; whoever had it shared has it again', () => {
  const list = newList(ana, 'Compartida');
  newTask(list, ana, 'Una');
  shareWith(list, bea);
  store.trashLists([list], ana.id);

  assert.equal(visibleListIds(bea.id).includes(list), false);
  assert.equal(store.getWorkspace(bea.id).shared_lists.some((l) => l.id === list), false);
  assert.equal(store.getTrashLists(bea.id).length, 0);
  refused(() => store.restoreList(list, bea), 404, 'not_in_trash');
  refused(() => store.purgeList(list, bea.id), 404, 'not_in_trash');

  store.restoreList(list, ana);
  assert.equal(visibleListIds(bea.id).includes(list), true);
});

test('an invitation to a list in the trash is not offered, and comes back with it', () => {
  const list = newList(ana, 'Invitada');
  shareWith(list, bea, 0);
  store.trashLists([list], ana.id);
  assert.equal(store.getWorkspace(bea.id).pending_shares.some((l) => l.id === list), false);
  store.restoreList(list, ana);
  assert.equal(store.getWorkspace(bea.id).pending_shares.some((l) => l.id === list), true);
});

test('a group goes with its lists on one date, and comes back with exactly those', () => {
  const group = newGroup(ana, 'Viajes');
  const stays = newList(ana, 'Italia', group.id);
  const goes = newList(ana, 'Japón', group.id);
  const before = newList(ana, 'Marruecos', group.id);
  const task = newTask(goes, ana, 'Visado');
  const file = fileOn(task, ana, 'visado.pdf');
  store.trashLists([before], ana.id);
  run("UPDATE lists SET deleted_at = datetime('now', '-1 hour') WHERE id = ?", before);

  store.trashGroup(group, ana.id);
  const at = get('SELECT deleted_at FROM list_groups WHERE id = ?', group.id).deleted_at;
  assert.ok(at);
  assert.equal(listRow(stays).deleted_at, at);
  assert.equal(listRow(goes).deleted_at, at);
  assert.equal(taskRow(task).deleted_at, at);
  refused(() => groupAccess(group.id, ana.id), 404, 'group_not_found');
  assert.equal(store.getWorkspace(ana.id).groups.some((g) => g.id === group.id), false);

  const entry = store.getTrashGroups(ana.id).find((g) => g.id === group.id);
  assert.deepEqual([entry.list_count, entry.task_count, entry.file_count], [2, 1, 1]);
  const entries = store.getTrashLists(ana.id).map((l) => l.id);
  assert.equal(entries.includes(stays), false, 'its lists are in its row, not on their own');
  assert.equal(entries.includes(before), true, 'the one thrown before keeps its own row');

  store.restoreGroup(group.id, ana);
  assert.equal(store.getWorkspace(ana.id).groups.some((g) => g.id === group.id), true);
  assert.equal(listRow(stays).deleted_at, null);
  assert.equal(listRow(stays).group_id, group.id);
  assert.equal(taskRow(task).deleted_at, null);
  assert.equal(onDisk(file), true);
  assert.ok(listRow(before).deleted_at, 'not the one thrown before');
});

test('a list coming back after its group went stays in no group', () => {
  const group = newGroup(ana, 'Ido');
  const list = newList(ana, 'Suelta', group.id);
  store.trashLists([list], ana.id);
  run("UPDATE lists SET deleted_at = datetime('now', '-1 hour') WHERE id = ?", list);
  store.trashGroup(group, ana.id);
  const back = store.restoreList(list, ana);
  assert.equal(back.group_id, null);
});

test('coming back needs a place in the plan, and in the trash a list leaves its own', () => {
  const eva = person('eva');
  const limit = suite.entitlements.limit(eva, 'lists.max');
  assert.ok(limit > 1, 'Free has a cap on lists');
  const ids = Array.from({ length: limit - ownLists(eva.id) }, (_, at) => newList(eva, `L${at}`));
  assert.equal(ownLists(eva.id), limit);
  store.trashLists([ids[0]], eva.id);
  assert.equal(ownLists(eva.id), limit - 1, 'the trash does not count');
  assert.equal(usageOf(eva.id).counts.find((c) => c.id === 'lists').count, limit - 1);

  newList(eva, 'Otra');
  refused(() => store.restoreList(ids[0], eva), 402, 'plan_limit');
  assert.ok(listRow(ids[0]).deleted_at, 'and stays in the trash');

  const group = newGroup(eva, 'G');
  run('UPDATE lists SET group_id = ? WHERE id IN (?, ?)', group.id, ids[1], ids[2]);
  store.trashGroup(group, eva.id);
  newList(eva, 'Una más');
  refused(() => store.restoreGroup(group.id, eva), 402, 'plan_limit');
  assert.ok(get('SELECT deleted_at FROM list_groups WHERE id = ?', group.id).deleted_at, 'all of it or nothing');
  assert.ok(listRow(ids[1]).deleted_at);
});

test('purging takes it for good with its files, and emptying takes what is in the trash', () => {
  const list = newList(ana, 'Fuera');
  const task = newTask(list, ana, 'Adiós');
  const file = fileOn(task, ana, 'adios.pdf');
  refused(() => store.purgeList(list, ana.id), 404, 'not_in_trash');
  store.trashLists([list], ana.id);
  const answer = store.purgeList(list, ana.id);
  assert.equal(answer.files, 1);
  assert.equal(listRow(list), undefined);
  assert.equal(taskRow(task), undefined);
  assert.equal(onDisk(file), false);

  const group = newGroup(ana, 'A vaciar');
  const inGroup = newList(ana, 'Dentro', group.id);
  const inner = newTask(inGroup, ana, 'Dentro');
  const innerFile = fileOn(inner, ana, 'dentro.pdf');
  const alone = newList(ana, 'Sola');
  const live = newList(ana, 'Viva');
  const liveTask = newTask(live, ana, 'Sigue');
  store.trashGroup(group, ana.id);
  store.trashLists([alone], ana.id);
  store.emptyTrash(ana.id);
  assert.equal(get('SELECT 1 AS x FROM list_groups WHERE id = ?', group.id), undefined);
  assert.equal(listRow(inGroup), undefined);
  assert.equal(listRow(alone), undefined);
  assert.equal(onDisk(innerFile), false);
  assert.equal(taskRow(liveTask).deleted_at, null, 'what is alive stays');
  assert.deepEqual([store.getTrashLists(ana.id).length, store.getTrashGroups(ana.id).length], [0, 0]);
});

test('on Free they go by themselves after 90 days, with their files; before, nothing goes', () => {
  const vera = person('vera');
  const old = newList(vera, 'Vieja');
  const oldTask = newTask(old, vera, 'Vieja');
  const oldFile = fileOn(oldTask, vera, 'vieja.pdf');
  const recent = newList(vera, 'Reciente');
  const recentTask = newTask(recent, vera, 'Reciente');
  store.trashLists([old], vera.id);
  store.trashLists([recent], vera.id);
  ageList(old, 91);
  ageList(recent, 80);
  const group = newGroup(vera, 'Viejo');
  store.trashGroup(group, vera.id);
  run("UPDATE list_groups SET deleted_at = datetime('now', '-91 days') WHERE id = ?", group.id);

  const removed = store.sweep();
  assert.ok(removed.lists >= 1);
  assert.ok(removed.groups >= 1);
  assert.equal(listRow(old), undefined);
  assert.equal(taskRow(oldTask), undefined);
  assert.equal(onDisk(oldFile), false);
  assert.equal(get('SELECT 1 AS x FROM list_groups WHERE id = ?', group.id), undefined);
  assert.ok(listRow(recent).deleted_at);
  assert.ok(taskRow(recentTask).deleted_at);
});

test('whoever leaves does not pass on what they had thrown away', () => {
  const zoe = person('zoe');
  const kept = newList(zoe, 'Viva');
  const thrown = newList(zoe, 'Tirada');
  shareWith(kept, bea);
  shareWith(thrown, bea);
  store.trashLists([thrown], zoe.id);
  assert.deepEqual(store.passingOn(zoe.id), ['Viva']);
  assert.deepEqual(store.handOverSharedLists(zoe.id), [kept]);
  assert.equal(listRow(thrown).owner_id, zoe.id);
});

test('a copy carries who threw a list away, as it does for a task', () => {
  assert.equal(TASKS_DATA.tables.lists.refs.deleted_by, 'users');
  const columns = all('PRAGMA table_info(list_groups)').map((c) => c.name);
  assert.ok(columns.includes('deleted_at'));
});

test('a task or a list shared to view gives no say over its links; to edit, it does', () => {
  const list = newList(ana, 'Links');
  const task = newTask(list, ana, 'Linked');
  run("INSERT INTO list_shares (list_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'view', 1, datetime('now'))", list, bea.id);
  assert.equal(cards.task.editable(bea, task), false);
  assert.equal(cards.list.editable(bea, list), false);
  run("UPDATE list_shares SET permission = 'edit' WHERE list_id = ? AND user_id = ?", list, bea.id);
  assert.equal(cards.task.editable(bea, task), true);
  assert.equal(cards.list.editable(bea, list), true);
  assert.equal(cards.task.editable(ana, task), true, 'the owner always');
});

test('a list in the trash counts what was in its own trash before: destroying it takes that too', () => {
  const ivo = person('ivo');
  const list = newList(ivo, 'Con restos');
  const kept = newTask(list, ivo, 'Sigue');
  const earlier = newTask(list, ivo, 'Tirada antes');
  const live = fileOn(kept, ivo, 'sigue.pdf');
  const aside = fileOn(kept, ivo, 'aparte.pdf');
  store.trashFile(aside.id, ivo.id);
  store.deleteTask(earlier, ivo.id);
  run("UPDATE tasks_tasks SET deleted_at = datetime('now', '-1 hour') WHERE id = ?", earlier);
  store.trashLists([list], ivo.id);

  // Neither the task thrown before nor the file set aside before shows on its own while the list is away…
  assert.equal(store.getTrash(ivo.id).some((t) => t.id === earlier), false);
  assert.equal(store.getTrashFiles(ivo.id).some((f) => f.id === aside.id), false);
  // …so the list's row says them: its question names what goes.
  const row = store.getTrashLists(ivo.id).find((l) => l.id === list);
  assert.deepEqual([row.task_count, row.file_count], [2, 2]);
  const answer = store.purgeList(list, ivo.id);
  assert.equal(answer.files, row.file_count, 'as many files go as it said');
  assert.deepEqual([onDisk(live), onDisk(aside), taskRow(earlier)], [false, false, undefined]);
});

test('emptying counts each entry its trash showed, a file set aside by itself too', () => {
  const uma = person('uma');
  const list = newList(uma, 'Viva');
  const stays = newTask(list, uma, 'Con foto');
  const photo = fileOn(stays, uma, 'foto.pdf');
  store.trashFile(photo.id, uma.id);
  const goes = newTask(list, uma, 'A la papelera');
  store.deleteTask(goes, uma.id);
  const trash = { tasks: store.getTrash(uma.id).length, files: store.getTrashFiles(uma.id).length };
  assert.deepEqual(trash, { tasks: 1, files: 1 });
  const res = store.emptyTrash(uma.id);
  assert.deepEqual(res, { purged: trash.tasks + trash.files, files: 1 }, 'the toast says 2, as the trash showed 2');
  assert.equal(taskRow(stays).deleted_at, null, 'its task stays');
});
