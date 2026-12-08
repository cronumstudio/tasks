/**
 * Lighter reads: the workspace's lists read in a
 * batch tell what one by one told; the counters alone are the workspace's; a list read for the
 * device's copy brings only the completed ones the copy keeps; and the reminders, the groups and
 * the notice switches go through an index.
 * Against a temporary database of this process, deleted at the end.
 *
 *   npm test (node --test test/light-reads.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-light-reads-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false', PLANS: 'cronum-work',
});

const { suite } = await import('../server/platform.js');
const { get, run, all } = suite.database;
const store = await import('../server/store.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const person = (name, prefs = null) => {
  const user = suite.accounts.create({ username: name, password: `${name}-secret-1`, email: `${name}@example.com`, displayName: name });
  if (prefs) run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify(prefs), user.id);
  return get('SELECT * FROM users WHERE id = ?', user.id);
};
const ana = person('ana', { lang: 'es' });
const bea = person('bea');
const cai = person('cai');

const newList = (user, name, settings = {}) => Number(run(
  'INSERT INTO lists (owner_id, name, sort_order, settings) VALUES (?, ?, 0, ?)', user.id, name, JSON.stringify(settings),
).lastInsertRowid);
const share = (listId, user, accepted = 1, permission = 'edit') => run(
  'INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, ?, ?)', listId, user.id, permission, accepted,
);
const task = (listId, user, { done = false, completedAt = null, deleted = false } = {}) => Number(run(
  `INSERT INTO tasks_tasks (list_id, title, done, completed_at, created_by, list_number, deleted_at)
   VALUES (?, 'x', ?, ?, ?, 1, ?)`, listId, done ? 1 : 0, completedAt, user.id, deleted ? '2026-01-01 00:00:00' : null,
).lastInsertRowid);
const daysAgo = (n) => new Date(Date.now() - n * 86400e3).toISOString();

// Ana's lists: one shared with Bea (accepted) and offered to Cai (not yet) and to an address,
// one with sections sorted by name, one empty; Bea's shared with Ana; Cai's inviting Ana.
const home = newList(ana, 'Casa');
share(home, bea);
share(home, cai, 0, 'view');
// Made by Ana, who sees its address whole (store.js addressOffersOf).
run("INSERT INTO tasks_address_offers (list_id, email, permission, created_at, invited_by) VALUES (?, 'nadie@example.com', 'edit', ?, ?)", home, daysAgo(1), ana.id);
const shop = newList(ana, 'Compra', { item_category_sort: 'alpha' });
for (const [name, sort] of [['Panadería', 0], ['Frutería', 1], ['Limpieza', 2]]) {
  run('INSERT INTO item_categories (list_id, name, sort_order) VALUES (?, ?, ?)', shop, name, sort);
}
const empty = newList(ana, 'Vacía');
const theirs = newList(bea, 'De Bea');
share(theirs, ana, 1, 'view');
const invite = newList(cai, 'Invitación');
share(invite, ana, 0);
for (const listId of [home, shop, theirs]) {
  task(listId, ana);
  task(listId, ana, { done: true, completedAt: daysAgo(3) });
  task(listId, ana, { deleted: true });
}

test('the workspace\'s lists, read together, are what each one read alone tells', () => {
  for (const user of [ana, bea, cai]) {
    const workspace = store.getWorkspace(user.id);
    const one = (l) => store.serializeList(get('SELECT * FROM lists WHERE id = ?', l.id), user.id);
    // listItemCategories() is what one list alone read for its sections.
    const alone = (l) => ({ ...one(l), item_categories: store.listItemCategories(l.id) });
    assert.deepEqual(workspace.lists, workspace.lists.map(alone), `${user.username}'s own`);
    assert.deepEqual(workspace.shared_lists, workspace.shared_lists.map(alone), `${user.username}'s shared`);
  }
  const mine = store.getWorkspace(ana.id);
  assert.deepEqual(mine.lists.map((l) => l.id).filter((id) => [home, shop, empty].includes(id)), [home, shop, empty]);
  assert.deepEqual(mine.lists.find((l) => l.id === shop).item_categories.map((c) => c.name), ['Frutería', 'Limpieza', 'Panadería']);
  assert.deepEqual(mine.lists.find((l) => l.id === home).shares.map((s) => s.display_name), ['bea', 'cai', 'nadie@example.com']);
  assert.equal(mine.pending_shares[0].owner.username, 'cai');
  assert.deepEqual(store.serializeLists([], ana.id), []);
});

test('the sidebar\'s counters alone are the workspace\'s, and the summary is as it was', () => {
  const { lists, shared_lists: shared } = store.getWorkspace(ana.id);
  const told = (rows) => rows.map(({ id, pending_count: p, total_count: n }) => [id, p, n]).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(told(store.listCounts(ana.id)), told([...lists, ...shared]));
  assert.deepEqual(told(store.listCounts(ana.id)).find(([id]) => id === empty), [empty, 0, 0]);
  const summary = store.getSummary(ana.id);
  const ours = [home, shop, empty, theirs];
  assert.deepEqual(summary.lists.filter((l) => ours.includes(l.id)).map((l) => [l.id, l.pending, l.shared_with_me]),
    [[home, 1, false], [shop, 1, false], [empty, 0, false], [theirs, 1, true]]);
  // In the workspace's order: its own lists, then those shared with it.
  assert.deepEqual(summary.lists.map((l) => l.id), [...lists, ...shared].map((l) => l.id));
  assert.equal(summary.total_pending, summary.lists.reduce((n, l) => n + l.pending, 0));
});

test('read for the device\'s copy, a list brings only the completed ones it keeps', () => {
  const list = newList(ana, 'Historia');
  const pending = task(list, ana);
  const recent = task(list, ana, { done: true, completedAt: daysAgo(5) });
  const old = task(list, ana, { done: true, completedAt: daysAgo(45) });
  const undated = task(list, ana, { done: true });
  const ids = (tasks) => tasks.map((t) => t.id).sort((a, b) => a - b);
  const whole = store.getListTasks(list, ana.id, { applyHidden: false });
  assert.deepEqual(ids(whole), [pending, recent, old, undated].sort((a, b) => a - b));
  const kept = store.getListTasks(list, ana.id, { applyHidden: false, doneDays: 31 });
  // The same tasks in the same order, but the one done before the copy's days.
  assert.deepEqual(kept, whole.filter((t) => t.id !== old));
  assert.deepEqual(ids(store.getListTasks(list, ana.id, { includeDone: false, doneDays: 31 })), [pending]);
});

test('the reminders still to send, each person\'s groups and notice switches go through an index', () => {
  const plan = (sql, ...params) => all(`EXPLAIN QUERY PLAN ${sql}`, ...params).map((r) => r.detail).join(' / ');
  const sweep = plan(`SELECT t.id FROM tasks_tasks t JOIN lists l ON l.id = t.list_id
     WHERE t.remind_at IS NOT NULL AND t.reminded_at IS NULL AND t.remind_at <= ?
       AND t.deleted_at IS NULL AND t.done = 0`, new Date().toISOString());
  assert.match(sweep, /USING INDEX idx_tasks_tasks_reminders_live/, sweep);
  assert.ok(!get("SELECT 1 FROM sqlite_master WHERE name = 'idx_tasks_reminders_due'"), 'the old reminders index is gone');
  const groups = plan('SELECT * FROM list_groups WHERE user_id = ? AND deleted_at IS NULL ORDER BY sort_order, id', ana.id);
  assert.match(groups, /USING INDEX idx_tasks_list_groups_user/, groups);
  const notices = plan('SELECT list_id, enabled FROM list_notifications WHERE user_id = ?', ana.id);
  assert.match(notices, /USING INDEX idx_tasks_list_notifications_user/, notices);
  const counts = plan(`SELECT list_id, COUNT(*), SUM(done) FROM tasks_tasks WHERE list_id IN (SELECT value FROM json_each(?))
    AND deleted_at IS NULL GROUP BY list_id`, JSON.stringify([home, shop]));
  assert.match(counts, /USING COVERING INDEX idx_tasks_tasks_live_counts/, counts);
});
