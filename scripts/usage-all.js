/**
 * The admin's list of every account at Cronum Work asks each module what each
 * person has (suite-core usage.js peaksOf): one by one with createModule()
 * `usage(id)` and `storage(id)`, or all at once with `usageAll(ids)` and
 * `storageAll(ids)`. This checks that both ways answer the same, and counts
 * the SQL statements and the time of each, on a throwaway database.
 *
 *   node scripts/usage-all.js                  a table, for 500 accounts with synthetic data
 *   node scripts/usage-all.js --accounts 200   the same, for another number of accounts
 *   node scripts/usage-all.js --json           what the smoke test reads
 *
 * The many-at-once answers cost a fixed number of statements per 500 people,
 * however many there are: the point of them.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 && argv[at + 1] && !argv[at + 1].startsWith('--') ? argv[at + 1] : fallback;
};
const flag = (name) => argv.includes(`--${name}`);

const ROOT = path.resolve(option('root', path.join(path.dirname(fileURLToPath(import.meta.url)), '..')));
const ACCOUNTS = Number(option('accounts', 500));
const RUNS = Number(option('runs', 5));

// The database is opened when the first server module is imported: a fresh one, never the install's.
const ownDir = !process.env.DATA_DIR;
const DATA_DIR = process.env.DATA_DIR || mkdtempSync(path.join(os.tmpdir(), 'tasks-usage-'));
process.env.DATA_DIR = DATA_DIR;
process.env.PORT ??= '0';
const load = (file) => import(pathToFileURL(path.join(ROOT, 'server', file)).href);

const { database, run, tx, createUser } = await load('db.js');
const { createModule } = await load('module.js');
const { usage, storage, usageAll, storageAll } = createModule();

/* -------------------------- counting the statements ------------------------- */

let statements = 0;
const prepare = database.db.prepare.bind(database.db);
database.db.prepare = (sql) => {
  statements++;
  return prepare(sql);
};

/* ------------------------------- the accounts ------------------------------- */

const list = (owner, name, createdAt = null) => Number(run(
  `INSERT INTO lists (owner_id, name, created_at) VALUES (?, ?, COALESCE(?, '2026-02-02 02:02:02'))`, owner, name, createdAt,
).lastInsertRowid);
const task = (listId, by, { deleted = null, updatedBy = null, at = null } = {}) => Number(run(
  `INSERT INTO tasks_tasks (list_id, title, created_by, updated_by, created_at, updated_at, deleted_at, deleted_by)
   VALUES (?, 'A task', ?, ?, COALESCE(?, '2026-02-02 02:02:02'), COALESCE(?, '2026-02-02 02:02:02'), ?, ?)`,
  listId, by, updatedBy, at, at, deleted?.at ?? null, deleted?.by ?? null,
).lastInsertRowid);
const step = (taskId) => run("INSERT INTO subtasks (task_id, title) VALUES (?, 'A step')", taskId);
let fileSeq = 0;
const file = (taskId, by, size, { trashedBy = null, at = null } = {}) => run(
  `INSERT INTO tasks_task_files (task_id, user_id, path, name, mime, size, created_at, deleted_at, deleted_by)
   VALUES (?, ?, ?, 'photo.jpg', 'image/jpeg', ?, COALESCE(?, '2026-02-02 02:02:02'), ?, ?)`,
  taskId, by, `usage/${++fileSeq}.jpg`, size, at, trashedBy ? '2026-10-20T09:00:00.000Z' : null, trashedBy,
);
const template = (by, at) => run(
  "INSERT INTO tasks_category_templates (user_id, name, updated_at) VALUES (?, 'Mine', ?)", by, at,
);

// A handful of people unlike each other, each with what usage() counts and what it leaves out.
const people = tx(() => {
  const [ana, ben, cai, dot, eve, fay] = ['ana', 'ben', 'cai', 'dot', 'eve', 'fay']
    .map((username) => createUser({ username, display_name: username }).id);
  // What every new account starts with, made long ago: the dates below are the ones that count.
  run("UPDATE lists SET created_at = '2025-12-01 10:00:00'");
  // Ana: her own lists (and the ones every new account starts with), tasks done and in the trash,
  // steps (some on a binned task), files, one in the trash, and a template.
  const anaList = list(ana, 'Ana’s', '2026-01-02 10:00:00');
  const kept = task(anaList, ana);
  step(kept); step(kept);
  const binned = task(anaList, ana, { deleted: { at: '2026-10-21T18:22:00.000Z', by: ana } });
  step(binned);
  file(kept, ana, 1000);
  file(binned, ana, 2500, { trashedBy: ana });
  template(ana, '2026-10-22T08:00:00.000Z');
  // Ben shares a list with Ana: he adds tasks and files there. Ana's count has them (her list),
  // Ben's has his files and his dates, not those tasks.
  run("INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'edit', 1)", anaList, ben);
  const bens = task(anaList, ben, { updatedBy: ana, at: '2026-10-25 07:30:00' });
  step(bens);
  file(bens, ben, 4096, { at: '2026-10-25T07:31:00.000Z' });
  // Cai: only things in the trash, a template, and dates in both ways of writing them.
  const caiList = list(cai, 'Cai’s', '2026-03-01 12:00:00');
  task(caiList, cai, { deleted: { at: '2026-04-01 09:00:00', by: cai }, at: '2026-03-02T10:00:00.000Z' });
  template(cai, '2026-05-05 05:05:05');
  // Dot changed a task of someone else's and threw away a file of Ana's: nothing counts as hers but the dates.
  run('UPDATE tasks_tasks SET updated_by = ?, updated_at = ? WHERE id = ?', dot, '2026-10-26T01:00:00.000Z', kept);
  file(kept, ana, 10, { trashedBy: dot });
  // Eve and Fay: what every new account starts with, and nothing else (Fay without even that).
  run('DELETE FROM lists WHERE owner_id = ?', fay);
  return { ana, ben, cai, dot, eve, fay };
});

const sameAnswers = (ids) => {
  const all = usageAll(ids);
  const bytes = storageAll(ids);
  const wrong = [];
  for (const id of ids) {
    if (!all.has(id) || !isDeepStrictEqual(all.get(id), usage(id))) wrong.push({ id, usageAll: all.get(id), usage: usage(id) });
    if (!bytes.has(id) || bytes.get(id) !== storage(id)) wrong.push({ id, storageAll: bytes.get(id), storage: storage(id) });
  }
  if (all.size !== new Set(ids).size || bytes.size !== new Set(ids).size) wrong.push({ sizes: [all.size, bytes.size] });
  return wrong;
};

// The ids as the host passes them (numbers), and those it never should: unknown, no number, a string.
const asked = [...Object.values(people), 999999, 'nobody', null, String(people.ana), people.ana];
const wrongSmall = sameAnswers(asked);
// And what they come to, worked out by hand: both ways could be wrong alike.
const figures = (id) => [...usage(id).counts.map((c) => c.count), usage(id).active_at, storage(id)];
const expected = {
  ana: [4, 2, 3, 3, '2026-10-25T07:30:00.000Z', 3510],
  ben: [3, 0, 0, 1, '2026-10-25T07:31:00.000Z', 4096],
  cai: [4, 0, 0, 0, '2026-05-05T05:05:05.000Z', 0],
  dot: [3, 0, 0, 0, '2026-10-26T01:00:00.000Z', 0],
  eve: [3, 0, 0, 0, '2025-12-01T10:00:00.000Z', 0],
  fay: [0, 0, 0, 0, null, 0],
};
for (const [name, want] of Object.entries(expected)) {
  if (!isDeepStrictEqual(figures(people[name]), want)) wrongSmall.push({ name, figures: figures(people[name]), want });
}
const smallUsage = (() => { statements = 0; usageAll(asked); return statements; })();
const smallStorage = (() => { statements = 0; storageAll(asked); return statements; })();

// With { activity: false } (suite-core 0.275.0: Settings › Plan and the admin's list): the same
// counts, active_at null, and its query not run. { activity: true }, or nothing said: as before.
const quiet = (() => {
  const wrong = [];
  const all = usageAll(asked);
  statements = 0;
  const none = usageAll(asked, { activity: false });
  const usageAllStatements = statements;
  statements = 0;
  usage(people.ana, { activity: false });
  const usageStatements = statements;
  for (const id of asked) {
    const want = { ...all.get(id), active_at: null };
    if (!isDeepStrictEqual(none.get(id), want)) wrong.push({ id, activity: false, usageAll: none.get(id), want });
    if (!isDeepStrictEqual(usage(id, { activity: false }), want)) wrong.push({ id, activity: false, usage: usage(id, { activity: false }), want });
    if (!isDeepStrictEqual(usage(id, { activity: true }), usage(id))) wrong.push({ id, activity: true, usage: usage(id, { activity: true }) });
  }
  if (!isDeepStrictEqual(usageAll(asked, { activity: true }), all)) wrong.push({ activity: true, usageAll: 'differs' });
  if (!all.get(people.ana).active_at) wrong.push({ vacuous: 'Ana has no date when asked' });
  return { wrong, usageAll: usageAllStatements, usage: usageStatements };
})();

/* ----------------------- 500 accounts, synthetic data ----------------------- */

const many = tx(() => {
  const ids = [];
  for (let u = 0; u < ACCOUNTS; u++) {
    const id = Number(run("INSERT INTO users (username, display_name, password_hash, mcp_token) VALUES (?, 'Someone', '!', ?)", `bulk-${u}`, `bulk-token-${u}`).lastInsertRowid);
    ids.push(id);
    if (u % 10 === 9) continue;   // one in ten has nothing here
    for (let l = 0; l < 1 + (u % 4); l++) {
      const listId = list(id, `List ${l}`);
      for (let t = 0; t < 5 + (u % 7); t++) {
        const taskId = task(listId, id, t % 6 === 5 ? { deleted: { at: '2026-10-20 10:00:00', by: id } } : {});
        if (t % 3 === 0) { step(taskId); step(taskId); }
        if (t % 4 === 0) file(taskId, id, 1000 + t, t % 8 === 0 ? { trashedBy: id } : {});
      }
    }
    if (u % 3 === 0) template(id, '2026-10-10T10:00:00.000Z');
  }
  return ids;
});
const wrongMany = sameAnswers(many);

const measure = (fn) => {
  statements = 0;
  fn();
  const queries = statements;
  const times = [];
  for (let r = 0; r < Math.max(RUNS, 1); r++) {
    const start = process.hrtime.bigint();
    fn();
    times.push(Number(process.hrtime.bigint() - start) / 1e6);
  }
  times.sort((a, b) => a - b);
  return { queries, ms: Number(times[Math.floor(times.length / 2)].toFixed(1)) };
};
const results = {
  usageOneByOne: measure(() => many.map((id) => usage(id))),
  usageAll: measure(() => usageAll(many)),
  storageOneByOne: measure(() => many.map((id) => storage(id))),
  storageAll: measure(() => storageAll(many)),
};

if (flag('json')) {
  process.stdout.write(`RESULT${JSON.stringify({
    accounts: ACCOUNTS, wrong: [...wrongSmall, ...wrongMany], quiet, small: { people: asked.length, usageAll: smallUsage, storageAll: smallStorage }, results,
  })}\n`);
} else {
  const row = (name, r) => `| ${name} | ${r.queries.toLocaleString('en')} | ${r.ms} |`;
  process.stdout.write(`${ACCOUNTS} accounts (median of ${RUNS} runs); answers the same: ${wrongSmall.length + wrongMany.length === 0 ? 'yes' : JSON.stringify([...wrongSmall, ...wrongMany]).slice(0, 2000)}\n\n`
    + `| | Statements | ms |\n|---|---:|---:|\n${[
      row(`usage(id) one by one ×${ACCOUNTS}`, results.usageOneByOne),
      row(`usageAll(${ACCOUNTS} ids)`, results.usageAll),
      row(`storage(id) one by one ×${ACCOUNTS}`, results.storageOneByOne),
      row(`storageAll(${ACCOUNTS} ids)`, results.storageAll),
    ].join('\n')}\n\nFor ${asked.length} ids: usageAll ${smallUsage} statements, storageAll ${smallStorage}.\n`);
}

database.db.close?.();
if (ownDir) {
  try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch (err) { console.error(err.message); }
}
