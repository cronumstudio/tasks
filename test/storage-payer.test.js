/**
 * Whose storage a file takes up (attachments.js PAYER, the same rule as
 * Projects'): its uploader's while it is in use and they still have
 * its list; its list owner's once it is in the trash (on its own, with its task or with the whole
 * list) or its uploader no longer has the list (they left or were taken out, an invitation not
 * accepted yet doesn't count, their account went, the list passed to someone else). The owner is
 * who can empty that trash: someone used to keep paying for what they had thrown away in another
 * person's list, with no way to free it. Storage, usage's files and the /admin list of every account
 * (usageAll, storageAll) say the same.
 * Against a temporary database of this process, deleted at the end.
 *
 *   npm test (node --test test/storage-payer.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-payer-'));
Object.assign(process.env, { DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false' });

const { suite } = await import('../server/platform.js');
const { run, createUser } = await import('../server/db.js');
const { createModule } = await import('../server/module.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const { usage, storage, usageAll, storageAll } = createModule();

const [ana, bea, carl] = ['ana', 'bea', 'carl'].map((name) => createUser({ username: `payer-${name}`, display_name: name }));

const list = (owner) => Number(run('INSERT INTO lists (owner_id, name) VALUES (?, ?)', owner.id, `${owner.username}'s`).lastInsertRowid);
const task = (listId, by) => Number(run(
  "INSERT INTO tasks_tasks (list_id, title, created_by) VALUES (?, 'Item', ?)", listId, by.id,
).lastInsertRowid);
let made = 0;
const file = (taskId, who, size) => {
  made += 1;
  return Number(run(`INSERT INTO tasks_task_files (task_id, user_id, path, name, mime, size)
       VALUES (?, ?, ?, 'a.pdf', 'application/pdf', ?)`, taskId, who.id, `u/${made}.pdf`, size).lastInsertRowid);
};
const share = (listId, who, { permission = 'edit', accepted = 1 } = {}) => run(
  'INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, ?, ?)', listId, who.id, permission, accepted,
);
const unshare = (listId, who) => run('DELETE FROM list_shares WHERE list_id = ? AND user_id = ?', listId, who.id);
const files = (who) => usage(who.id).counts.find((c) => c.id === 'files').count;

// Ana's list, shared with Bea to edit and with Carl to see (he uploaded while he could edit); each
// uploads to a task of their own.
const shop = list(ana);
share(shop, bea);
share(shop, carl, { permission: 'view' });
const anaTask = task(shop, ana);
const beaTask = task(shop, bea);
const carlTask = task(shop, carl);
const anaFile = file(anaTask, ana, 1000);
const beaFile = file(beaTask, bea, 200);
file(carlTask, carl, 30);
// Bea's own list, with one file of hers.
file(task(list(bea), bea), bea, 4);

/** storage and the files of usage, of each one; and the /admin list of every account says the same. */
function room() {
  const people = [ana, bea, carl];
  const bytes = storageAll(people.map((who) => who.id));
  const counts = usageAll(people.map((who) => who.id));
  for (const who of people) {
    assert.equal(bytes.get(who.id), storage(who.id), `storageAll of ${who.username}`);
    assert.deepEqual(counts.get(who.id), usage(who.id), `usageAll of ${who.username}`);
  }
  return { ana: storage(ana.id), bea: storage(bea.id), carl: storage(carl.id), files: people.map(files) };
}
const AS_UPLOADED = { ana: 1000, bea: 204, carl: 30, files: [1, 2, 1] };

test('In use, a file is its uploader\'s, whoever owns the list and whether they edit it or only see it', () => {
  assert.deepEqual(room(), AS_UPLOADED);
});

test('Thrown away on its own, it is the list owner\'s, who can empty the trash; brought back, its uploader\'s again', () => {
  run("UPDATE tasks_task_files SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ?", bea.id, beaFile);
  assert.deepEqual(room(), { ana: 1200, bea: 4, carl: 30, files: [2, 1, 1] });
  run('UPDATE tasks_task_files SET deleted_at = NULL, deleted_by = NULL WHERE id = ?', beaFile);
  assert.deepEqual(room(), AS_UPLOADED);
});

test('Thrown away with its task, the same', () => {
  run("UPDATE tasks_tasks SET deleted_at = datetime('now') WHERE id = ?", carlTask);
  assert.deepEqual(room(), { ana: 1030, bea: 204, carl: 0, files: [2, 2, 0] });
  run('UPDATE tasks_tasks SET deleted_at = NULL WHERE id = ?', carlTask);
  assert.deepEqual(room(), AS_UPLOADED);
});

test('Its uploader out of the list, or only invited back: the owner\'s; back in it, theirs again', () => {
  unshare(shop, carl);
  assert.deepEqual(room(), { ana: 1030, bea: 204, carl: 0, files: [2, 2, 0] });
  // Invited again and not accepted yet: the list is as good as not theirs (auth.js listAccess).
  share(shop, carl, { accepted: 0 });
  assert.deepEqual(room(), { ana: 1030, bea: 204, carl: 0, files: [2, 2, 0] });
  run('UPDATE list_shares SET accepted = 1 WHERE list_id = ? AND user_id = ?', shop, carl.id);
  assert.deepEqual(room(), AS_UPLOADED);
});

test('The whole list in the trash (on its own or with its group): everything in it is the owner\'s', () => {
  run("UPDATE tasks_tasks SET deleted_at = '2026-11-20 10:00:00.000' WHERE list_id = ? AND deleted_at IS NULL", shop);
  run("UPDATE lists SET deleted_at = '2026-11-20 10:00:00.000' WHERE id = ?", shop);
  assert.deepEqual(room(), { ana: 1230, bea: 4, carl: 0, files: [3, 1, 0] });
  run("UPDATE tasks_tasks SET deleted_at = NULL WHERE list_id = ? AND deleted_at = '2026-11-20 10:00:00.000'", shop);
  run('UPDATE lists SET deleted_at = NULL WHERE id = ?', shop);
  assert.deepEqual(room(), AS_UPLOADED);
});

test('The owner\'s own file thrown away stays theirs', () => {
  run("UPDATE tasks_task_files SET deleted_at = datetime('now'), deleted_by = ? WHERE id = ?", ana.id, anaFile);
  assert.deepEqual(room(), AS_UPLOADED);
  run('UPDATE tasks_task_files SET deleted_at = NULL, deleted_by = NULL WHERE id = ?', anaFile);
});

test('Its uploader\'s account gone, or the list passed to someone else: the new owner\'s', () => {
  // An account that goes leaves its files in others' lists with nobody as uploader (ON DELETE SET NULL).
  run('UPDATE tasks_task_files SET user_id = NULL WHERE id = ?', beaFile);
  assert.deepEqual(room(), { ana: 1200, bea: 4, carl: 30, files: [2, 1, 1] });
  run('UPDATE tasks_task_files SET user_id = ? WHERE id = ?', bea.id, beaFile);
  // Handed over to Bea (store.js handOverSharedLists): it is hers, Ana keeps no share of it.
  run('UPDATE lists SET owner_id = ? WHERE id = ?', bea.id, shop);
  unshare(shop, bea);
  assert.deepEqual(room(), { ana: 0, bea: 1204, carl: 30, files: [0, 3, 1] });
});
