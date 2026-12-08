/**
 * What Tasks reports for the Usage tab of Cronum Work's /admin (server/metrics.js).
 *
 * createModule().metrics({ since, excluded, lang }): the tasks created by person and day (trashed
 * ones too), a few figures, whoever is excluded left out of all of them, the words in five
 * languages, and no more statements for more people. Run in this process on a throwaway database.
 *
 *   node --test test/metrics.test.js
 */
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checks, ROOT } from './checks.js';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-metrics-'));
process.env.DATA_DIR = DATA_DIR;
process.env.PORT = '0';
const load = (file) => import(pathToFileURL(path.join(ROOT, 'server', file)).href);

test('Tasks usage metrics for the admin', (t) => checks(t, async ({ check }) => {
  const { database, run, createUser } = await load('db.js');
  const { createModule } = await load('module.js');
  t.after(() => {
    database.db.close?.();
    try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* left for the system */ }
  });

  const ana = createUser({ username: 'ana' });
  const ben = createUser({ username: 'ben' });
  const tester = createUser({ username: 'tester' });
  // A new account starts with example lists and tasks: this test counts only its own.
  run('DELETE FROM tasks_tasks');
  run('DELETE FROM lists');

  const list = (owner, trashed = false) => Number(run(
    'INSERT INTO lists (owner_id, name, deleted_at) VALUES (?, ?, ?)', owner.id, 'L', trashed ? '2026-11-20 10:00:00' : null,
  ).lastInsertRowid);
  const task = (listId, by, created, more = {}) => run(
    `INSERT INTO tasks_tasks (list_id, title, created_by, created_at, done, completed_at, completed_by, due_date, repeat_rule, deleted_at)
     VALUES (?, 't', ?, ?, ?, ?, ?, ?, ?, ?)`,
    listId, by?.id ?? null, created, more.done ? 1 : 0, more.done ?? null, more.done ? by.id : null,
    more.due ?? null, more.repeat ?? null, more.trashed ? '2026-11-25 09:00:00' : null,
  );

  const anas = list(ana);
  const bens = list(ben);
  const testers = list(tester);
  list(ana, true);
  run("INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'edit', 1)", anas, ben.id);
  run("INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'edit', 0)", bens, ana.id);
  run("INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'edit', 1)", testers, ana.id);

  task(anas, ana, '2026-11-23T08:00:00.000Z');
  task(anas, ana, '2026-11-23 18:00:00', { trashed: true });         // made, then trashed: counts
  task(anas, ben, '2026-11-24T10:00:00.000Z', { done: '2026-11-25T10:00:00.000Z', due: '2026-12-01' }); // by a collaborator
  task(anas, ana, '2026-11-24T11:00:00.000Z', { due: '2026-12-02', repeat: '{"every":"day"}' });
  task(anas, ana, '2026-11-24T12:00:00.000Z', { due: '2026-12-03', trashed: true });                    // trashed: not open
  task(bens, ben, '2026-11-24T09:00:00.000Z', { done: '2026-11-22T10:00:00.000Z' });                    // done before the period
  task(anas, ana, '2026-11-20T09:00:00.000Z');                                                          // before the period
  task(testers, tester, '2026-11-24T09:00:00.000Z', { due: '2026-12-01', repeat: '{"every":"day"}' });
  task(anas, null, '2026-11-24T09:30:00.000Z');                                                         // maker gone

  const SINCE = '2026-11-23T00:00:00.000Z';
  const { metrics } = createModule();
  const out = metrics({ since: SINCE, excluded: [tester.id], lang: 'es' });
  const key = (r) => `${r.user_id}|${r.day}|${r.count}`;
  check('made: by who made it and UTC day, trashed ones included, from `since` on, nobody excluded or unknown',
    out.made.rows.map(key).sort().join(',') === [`${ana.id}|2026-11-23|2`, `${ana.id}|2026-11-24|2`, `${ben.id}|2026-11-24|2`].sort().join(','),
    JSON.stringify(out.made.rows));
  const figure = (name) => out.figures.find((f) => f.label.en === name)?.value;
  check('completed: done since the first week by non-excluded people', figure('Tasks completed') === 1, JSON.stringify(out.figures));
  check('people with a list: owners of live lists, not the excluded', figure('People with a list') === 2);
  check('lists shared: accepted shares only, not the excluded person\'s lists', figure('Lists shared with someone') === 1);
  check('repeating: open, live, not the excluded person\'s', figure('Open repeating tasks') === 1);
  check('due date: open and live, not the excluded person\'s', figure('Open tasks with a due date') === 1);

  const all = metrics({ since: SINCE, excluded: [] });
  check('without exclusions the excluded person is counted too',
    all.made.rows.some((r) => r.user_id === tester.id) && all.figures.find((f) => f.label.en === 'People with a list').value === 3);

  const LANGS = ['en', 'es', 'fr', 'de', 'it'];
  const labels = [out.made.label, ...out.figures.flatMap((f) => [f.label, f.hint])];
  check('every label and hint has all five languages, filled', labels.every((l) => LANGS.every((c) => typeof l[c] === 'string' && l[c].length > 2)),
    JSON.stringify(labels.filter((l) => !LANGS.every((c) => l[c]))));
  check('the Spanish is Spanish', out.made.label.es === 'Tareas creadas' && out.figures[0].label.es === 'Tareas completadas');
  check('2 to 6 figures, each with a number', out.figures.length >= 2 && out.figures.length <= 6 && out.figures.every((f) => Number.isInteger(f.value)));

  // A fixed number of statements: the same with many more people.
  for (let i = 0; i < 40; i++) { const u = createUser({ username: `u${i}` }); task(list(u), u, '2026-11-25T10:00:00.000Z'); }
  let statements = 0;
  const original = database.db.prepare.bind(database.db);
  database.db.prepare = (sql) => { statements++; return original(sql); };
  metrics({ since: SINCE, excluded: [] });
  database.db.prepare = original;
  check('two statements with 43 people as with 3', statements >= 1 && statements <= 2, String(statements));
}));
