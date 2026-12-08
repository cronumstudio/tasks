/**
 * Migrations over a database that already existed (from scripts/smoke-test.js).
 *
 * This is the only test that touches data that already existed: the migration renames a table
 * and a column of the real database, and if it were left half done the lists would no longer
 * know which group they are in. An old-shape database is built, the module is started against it
 * in another process, and what is left is looked at. No server: server/db.js alone.
 *
 *   node --test test/migrations.test.js
 */
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync as SQLite } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checks, ROOT } from './checks.js';

test('Migrations over a database that already existed', (t) => checks(t, async ({ check }) => {
  /**
   * Deletes a test directory without being able to bring the suite down.
   *
   * On Windows, right after closing a SQLite database the system takes a moment
   * to release the file and the deletion fails with EPERM. Retrying solves it;
   * and if it does not, it does not matter either —it is a temporary
   * directory— but a clean-up must not leave the tests that follow unrun.
   */
  const removeDir = (dir) => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
    } catch (err) {
      t.diagnostic(`could not delete ${dir}: ${err.code}`);
    }
  };
  const oldDir = mkdtempSync(path.join(os.tmpdir(), 'tasks-old-'));
  const oldPath = path.join(oldDir, 'tasks.db');
  try {
    const oldDb = new SQLite(oldPath);
    // The schema as it was, and without `sort_mode`: that also checks that the
    // column added later still reaches the renamed table.
    oldDb.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL, password_hash TEXT NOT NULL, mcp_token TEXT NOT NULL UNIQUE,
        plan TEXT, plan_expires_at TEXT);
      CREATE TABLE categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#2564cf',
        icon TEXT NOT NULL DEFAULT '📁', sort_order INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE lists (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#2564cf',
        icon TEXT NOT NULL DEFAULT '📋', sort_order INTEGER NOT NULL DEFAULT 0,
        type TEXT NOT NULL DEFAULT 'complex', settings TEXT NOT NULL DEFAULT '{}');
      CREATE INDEX idx_lists_category ON lists(category_id);
      -- With the plan the admin gave, under the free plan's old id ("gratis", "free" since 1.50.0).
      INSERT INTO users (id, username, display_name, password_hash, mcp_token, plan)
        VALUES (1, 'antiguo', 'Antiguo', 'x', 'y', 'gratis');
      INSERT INTO categories (id, user_id, name) VALUES (7, 1, 'Casa');
      INSERT INTO lists (id, category_id, owner_id, name) VALUES (3, 7, 1, 'Compra');
      -- A "simple" list with half-written settings: it is the dangerous case.
      -- Forcing the four fields happened on read, so if that is removed without
      -- writing it down, this list would wake up with notes and dates.
      INSERT INTO lists (id, category_id, owner_id, name, type, settings)
        VALUES (8, 7, 1, 'Súper', 'simple', '{"completed_position":"bottom"}');
      INSERT INTO lists (id, category_id, owner_id, name, type, settings)
        VALUES (9, 7, 1, 'Pendientes', 'complex', '{"show_notes":true}');
    `);
    oldDb.close();

    const boot = () => execFileSync(
      process.execPath,
      ['-e', 'import(process.env.MODULE)'],
      {
        env: {
          ...process.env,
          DATA_DIR: oldDir,
          DB_PATH: oldPath,
          MODULE: pathToFileURL(path.join(ROOT, 'server', 'db.js')).href,
        },
        stdio: 'pipe',
      },
    ).toString();

    const output = boot();
    check('The migration is announced at startup', /categories are groups now/.test(output), output.trim());

    const migrated = new SQLite(oldPath);
    const tables = migrated.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
    check('The table is now called list_groups', tables.includes('list_groups'));
    check('And the old one is gone', !tables.includes('categories'), tables.join(', '));

    const listCols = migrated.prepare('PRAGMA table_info(lists)').all().map((c) => c.name);
    check('The list column is group_id',
      listCols.includes('group_id') && !listCols.includes('category_id'), listCols.join(', '));

    // What really matters: that each list is still in its group.
    const kept = migrated.prepare(
      'SELECT g.name AS group_name FROM lists l JOIN list_groups g ON g.id = l.group_id WHERE l.id = 3',
    ).get();
    check('Lists stay in the group they were in', kept?.group_name === 'Casa',
      JSON.stringify(kept));
    check('The group keeps its id', migrated.prepare('SELECT id FROM list_groups').get()?.id === 7);

    const groupCols = migrated.prepare('PRAGMA table_info(list_groups)').all().map((c) => c.name);
    check('And it gets the columns added later', groupCols.includes('sort_mode'), groupCols.join(', '));

    const indexes = migrated.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((i) => i.name);
    check('The old index is dropped', !indexes.includes('idx_lists_category') && indexes.includes('idx_lists_group'),
      indexes.join(', '));

    /* The list type, in the same old database. What the column decided has to be
       written down before the column disappears. */
    check('The type column is gone', !listCols.includes('type'), listCols.join(', '));
    const settingsOf = (id) => JSON.parse(migrated.prepare('SELECT settings FROM lists WHERE id = ?').get(id).settings);
    const simpleList = settingsOf(8);
    check('What the type decided is written into the simple list',
      simpleList.show_due_dates === false && simpleList.show_notes === false
      && simpleList.show_subtasks === false && simpleList.show_priority === false,
      JSON.stringify(simpleList));
    check('And what it already had configured is not lost',
      simpleList.completed_position === 'bottom', JSON.stringify(simpleList.completed_position));
    const fullList = settingsOf(9);
    check('A full list stays as it was',
      fullList.show_notes === true && fullList.show_due_dates === undefined,
      JSON.stringify(fullList));

    // The plan in users.plan became a grant (migration 2), and "gratis" became "free" (migration 8).
    const grantPlans = migrated.prepare("SELECT plan FROM entitlement_grants WHERE subject_id = 1").all().map((g) => g.plan);
    const columnPlan = migrated.prepare('SELECT plan FROM users WHERE id = 1').get()?.plan;
    check('The old plan id "gratis" is "free" in the grants and the old column',
      grantPlans.join() === 'free' && columnPlan === 'free', JSON.stringify({ grantPlans, columnPlan }));
    check('And the start says so', /plan "gratis" is "free" now \(1 grants, 1 users\)/.test(output), output.trim());
    migrated.close();

    // Starting twice must not migrate anything again.
    const second = boot();
    check('Starting again does not migrate again', !/categories are groups now/.test(second), second.trim());
    // CHECK(i18n): the list-type migration logs nothing, so this guard (Spanish message in the original) cannot fail; kept as it was
    check('Nor does it touch the type again', !/list type/i.test(second), second.trim());
    check('Nor the plans', !/plan "gratis"/.test(second), second.trim());

    // A new database is born with the right name and without going through the migration.
    const cleanDir = mkdtempSync(path.join(os.tmpdir(), 'tasks-clean-'));
    try {
      const fromScratch = execFileSync(process.execPath, ['-e', 'import(process.env.MODULE)'], {
        env: {
          ...process.env,
          DATA_DIR: cleanDir,
          DB_PATH: path.join(cleanDir, 'tasks.db'),
          MODULE: pathToFileURL(path.join(ROOT, 'server', 'db.js')).href,
        },
        stdio: 'pipe',
      }).toString();
      check('A new database needs no migration', !/categories are groups now/.test(fromScratch), fromScratch.trim());
      const fresh = new SQLite(path.join(cleanDir, 'tasks.db'));
      check('And is born with list_groups',
        fresh.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='list_groups'").get() != null);
      // In Cronum Work every module shares one database, where Projects has tasks and task_files too.
      const freshTables = fresh.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
      const pointing = ['subtasks', 'tasks_task_files']
        .flatMap((t) => fresh.prepare(`PRAGMA foreign_key_list(${t})`).all().map((r) => r.table));
      check('Tasks and their files have tables of their own name, and steps and files point at them',
        freshTables.includes('tasks_tasks') && freshTables.includes('tasks_task_files')
        && !freshTables.includes('tasks') && !freshTables.includes('task_files')
        && pointing.includes('tasks_tasks') && !pointing.includes('tasks'), `${freshTables} | ${pointing}`);

      /* A counter below what has already been handed out is a delayed-action
         bomb: it goes unnoticed until, dozens of tasks later, a number comes out
         that was already given. It is the state the old code left behind when
         moving a task to another list, because the task took its number along.

         It is built by hand: importing `db.js` creates the schema but seeds
         nothing —that is `ensureAdminUser`'s job, which only the server calls—,
         so the list and the tasks are put in here. And the connection is closed
         before starting again: two at once on the same file leave Windows
         unable to delete the temporary directory afterwards. */
      const bootOn = (dir) => execFileSync(process.execPath, ['-e', 'import(process.env.MODULE)'], {
        env: {
          ...process.env,
          DATA_DIR: dir,
          DB_PATH: path.join(dir, 'tasks.db'),
          MODULE: pathToFileURL(path.join(ROOT, 'server', 'db.js')).href,
        },
        stdio: 'pipe',
      }).toString();

      fresh.exec(`
        INSERT INTO users (username, display_name, password_hash, mcp_token)
          VALUES ('torcido', 'Torcido', 'h', 't');
        INSERT INTO lists (id, owner_id, name, next_task_number) VALUES (5, 1, 'Torcida', 12);
        INSERT INTO tasks_tasks (list_id, title, list_number) VALUES (5, 'la de aquí', 11);
        INSERT INTO tasks_tasks (list_id, title, list_number) VALUES (5, 'la que llegó de otra lista', 54);
      `);
      fresh.close();

      const straightened = bootOn(cleanDir);
      const checked = new SQLite(path.join(cleanDir, 'tasks.db'));
      const counter = checked.prepare('SELECT next_task_number AS n FROM lists WHERE id = 5').get().n;
      checked.close();
      check('A counter below what was handed out is straightened at startup',
        counter === 55, `${counter} (expected 55)`);
      check('And the log says so', /counter of list/.test(straightened), straightened.trim().slice(0, 90));

      // Once straight, one more start does not touch it: it has to be idempotent.
      const again = bootOn(cleanDir);
      check('And once straight it is not touched again',
        !/counter of list/.test(again), again.trim().slice(0, 90));

      // An invitation by email still waiting when 1.124.3 arrives (migration 13) waits under its
      // address from then on, as every new one does; an accepted share stays as it was.
      const before = new SQLite(path.join(cleanDir, 'tasks.db'));
      before.exec(`
        INSERT INTO users (id, username, display_name, password_hash, mcp_token, email)
          VALUES (40, 'invitada', 'Invitada', 'h', 't40', 'Invitada@Example.com'), (41, 'dentro', 'Dentro', 'h', 't41', 'dentro@example.com');
        INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (5, 40, 'view', 0), (5, 41, 'edit', 1);
        DROP TABLE tasks_address_offers;
        DELETE FROM schema_migrations WHERE scope = 'app' AND version = 13;
      `);
      before.close();
      bootOn(cleanDir);
      const after = new SQLite(path.join(cleanDir, 'tasks.db'));
      const waiting = after.prepare('SELECT list_id, email, permission FROM tasks_address_offers').all();
      after.close();
      check('An invitation still waiting waits under its address after the update',
        JSON.stringify(waiting) === JSON.stringify([{ list_id: 5, email: 'invitada@example.com', permission: 'view' }]), JSON.stringify(waiting));
    } finally {
      removeDir(cleanDir);
    }
  } finally {
    removeDir(oldDir);
  }
}));

/*
 * Migration 20: the history keyed by the fold before nameKey. That fold kept a–z and 0–9 alone, so
 * "Leche 🥛" was "leche" and "Smørrebrød" "sm rrebr d"; the app keys them "leche 🥛" and "smørrebrød"
 * now, and a row keyed the old way is not found by its own title. A database of this release with
 * rows as the old code wrote them (and some typed since), its record of migration 20 taken out so
 * the next start applies it, as 12e does with 13.
 */
test('Migration 20 over a history keyed before nameKey', (t) => checks(t, async ({ check }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'tasks-rekey20-'));
  const dbPath = path.join(dir, 'tasks.db');
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 }));
  const boot = () => execFileSync(process.execPath, ['-e', 'import(process.env.MODULE)'], {
    env: { ...process.env, DATA_DIR: dir, DB_PATH: dbPath, MODULE: pathToFileURL(path.join(ROOT, 'server', 'db.js')).href },
    stdio: 'pipe',
  }).toString();
  const { itemKey } = await import(pathToFileURL(path.join(ROOT, 'server', 'text-utils.js')).href);
  const snapshot = () => {
    const db = new SQLite(dbPath, { readOnly: true });
    try {
      return db.prepare('SELECT * FROM item_history ORDER BY id').all().map((row) => ({ ...row }));
    } finally { db.close(); }
  };
  const forget20 = () => {
    const db = new SQLite(dbPath);
    db.prepare("DELETE FROM schema_migrations WHERE scope = 'app' AND version = 20").run();
    db.close();
  };

  boot();
  const db = new SQLite(dbPath);
  db.exec("INSERT INTO users (username, display_name, password_hash, mcp_token) VALUES ('rekey', 'Rekey', 'h', 't')");
  const owner = db.prepare("SELECT id FROM users WHERE username = 'rekey'").get().id;
  const makeList = (name) => Number(db.prepare('INSERT INTO lists (owner_id, name) VALUES (?, ?)').run(owner, name).lastInsertRowid);
  const listA = makeList('Compra');
  const listB = makeList('Otra');
  const dairy = Number(db.prepare('INSERT INTO item_categories (list_id, name) VALUES (?, ?)').run(listA, 'Lácteos').lastInsertRowid);
  const remember = db.prepare(`INSERT INTO item_history (list_id, item_key, title, item_category_id, uses, last_used, quantity, unit)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const add = (...values) => Number(remember.run(...values).lastInsertRowid);
  // Keyed by the fold before: what it did not know became spaces, or vanished.
  const milk = add(listA, 'leche', 'Leche 🥛', dairy, 6, '2026-10-01 10:00:00', 2, 'l');
  add(listA, 'sm rrebr d', 'Smørrebrød', null, 2, '2026-10-02 10:00:00', null, null);
  add(listA, 'docena de huevos', '½ docena de huevos', null, 3, '2026-10-03 10:00:00', null, null);
  add(listA, 'de eso', '1º de ESO', null, 1, '2026-10-04 10:00:00', null, null);
  add(listA, 'coca cola', 'Coca-Cola®', null, 4, '2026-10-05 10:00:00', null, null);
  add(listA, 'tofu', 'Tofu 豆腐', null, 1, '2026-10-06 10:00:00', null, null);
  add(listB, 'leche', 'Leche 🥛', null, 1, '2026-09-01 10:00:00', null, null);       // another list: moves, merges with nothing
  // The same product typed again since, under the key of today: the two become one.
  add(listA, 'leche 🥛', 'Leche 🥛', null, 1, '2026-11-15 10:00:00', null, null);
  // Rows the fold before already keyed as today's does: accents, ligatures, an amount, plain ASCII.
  const LEFT = [
    [listA, 'cafe molido', 'Café molido'], [listA, 'oeufs', 'Œufs'], [listA, 'sussigkeiten', 'Süßigkeiten'],
    [listA, 'patatas', '2 kg patatas'], [listA, 'pan de molde bimbo', 'Pan de molde (Bimbo)'], [listA, '7up', '7up'],
  ].map(([list, key, title]) => add(list, key, title, null, 1, '2026-10-10 10:00:00', null, null));
  // A key a copy brought, the same as the one a moving row would step aside under: it must not stop the start.
  const odd = add(listA, `~rekey~${milk}`, 'Odd', null, 1, '2026-10-11 10:00:00', null, null);
  db.close();
  const before = snapshot();
  forget20();

  const started = boot();
  const after = snapshot();
  const rowOf = (listId, key) => after.find((row) => row.list_id === listId && row.item_key === key);
  check('Starting the app applies migration 20 and says how many rows moved and merged',
    /migration app 20 \(rekey-history-any-alphabet\) applied/.test(started) && /7 remembered products re-keyed .*1 merged/.test(started), started.trim().slice(-300));
  check('Every row of a title that is not plain ASCII has the key the app computes now',
    ['smørrebrød', '½ docena de huevos', '1º de eso', 'coca cola®', 'tofu 豆腐'].every((key) => rowOf(listA, key)) && rowOf(listB, 'leche 🥛')
    && !after.some((row) => ['leche', 'sm rrebr d', 'docena de huevos', 'de eso', 'coca cola', 'tofu'].includes(row.item_key)), JSON.stringify(after.map((r) => r.item_key)));
  const merged = rowOf(listA, 'leche 🥛');
  check('The product remembered before and the one typed since are one row: the uses of both, the section and amount kept, the last use',
    merged?.uses === 7 && merged.item_category_id === dairy && merged.quantity === 2 && merged.unit === 'l' && merged.last_used === '2026-11-15 10:00:00'
    && after.filter((row) => row.list_id === listA && row.title === 'Leche 🥛').length === 1, JSON.stringify(merged));
  check('Every key is what the app computes from the title, but the one a copy brought',
    after.filter((row) => row.id !== odd).every((row) => row.item_key === itemKey(row.title)), JSON.stringify(after.filter((row) => row.item_key !== itemKey(row.title))));
  check('No use is lost in either list, and no row is left aside under "~rekey~…"',
    [listA, listB].every((id) => after.filter((row) => row.list_id === id).reduce((n, row) => n + row.uses, 0)
      === before.filter((row) => row.list_id === id).reduce((n, row) => n + row.uses, 0))
    && after.filter((row) => row.item_key.startsWith('~')).map((row) => row.id).join() === String(odd), JSON.stringify(after.map((r) => r.item_key)));
  const changed = [...LEFT, odd].filter((id) => JSON.stringify(after.find((row) => row.id === id)) !== JSON.stringify(before.find((row) => row.id === id)));
  check('Rows the fold before already keyed as today\'s, and the copy\'s, are left exactly as they were', !changed.length, JSON.stringify(changed));

  const again = boot();
  check('Starting again changes nothing and migrates nothing', JSON.stringify(snapshot()) === JSON.stringify(after) && !/migration app 20/.test(again), again.trim().slice(-160));
  forget20();
  boot();
  check('…and run again over rows already re-keyed it changes nothing either', JSON.stringify(snapshot()) === JSON.stringify(after));
}));
