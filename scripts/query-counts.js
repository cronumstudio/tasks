/**
 * How many SQL statements, and how long, the busiest MCP answers take on a
 * large account: the agenda, My Day, Important, a search, a list, and an edit
 * by reference (by name, by "#n" and by id), plus a batch of cards for the
 * other modules of Cronum Work. It runs the tools in this process, on a
 * throwaway database filled with synthetic data, and counts every statement
 * prepared on it.
 *
 *   node scripts/query-counts.js                     a table (2,000 tasks in 20 lists, and a
 *                                                    shopping list with 1,000 things bought)
 *   node scripts/query-counts.js --tasks 300 --json  what test/query-counts.test.js reads
 *   node scripts/query-counts.js --dump              each tool's whole answer, to diff two checkouts
 *   node scripts/query-counts.js --root <checkout>   the same, against another checkout of Tasks
 *   node scripts/query-counts.js --lists 30         more lists: the workspace's answers cost the same
 *
 * A fixed number of statements is the point: an answer whose count grows with
 * the tasks in it costs everyone on the one process that serves Cronum Work.
 */
import { mkdtempSync, rmSync } from 'node:fs';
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
const TASKS = Number(option('tasks', 2000));
const LISTS = Number(option('lists', 20));
const HISTORY = Number(option('history', 1000));
const RUNS = Number(option('runs', 15));

// The database is opened when the first server module is imported: a fresh one, never the install's.
const ownDir = !process.env.DATA_DIR;
const DATA_DIR = process.env.DATA_DIR || mkdtempSync(path.join(os.tmpdir(), 'tasks-queries-'));
process.env.DATA_DIR = DATA_DIR;
process.env.PORT ??= '0';
const load = (file) => import(pathToFileURL(path.join(ROOT, 'server', file)).href);

const { database, run, get, tx, createUser } = await load('db.js');
const { TOOLS } = await load('mcp-tools.js');
const { cards } = await load('cards.js');
const store = await load('store.js');
const { todayStr } = store;

/* -------------------------- counting the statements ------------------------- */

let statements = 0;
const prepare = database.db.prepare.bind(database.db);
database.db.prepare = (sql) => {
  statements++;
  return prepare(sql);
};

/* ------------------------------- the account -------------------------------- */

const WORDS = ['milk', 'bread', 'invoice', 'call', 'garden', 'report', 'tap', 'tyres', 'dentist', 'gift',
  'paint', 'boxes', 'review', 'tickets', 'laptop', 'printer', 'shelf', 'keys', 'plants', 'stamps'];

const owner = createUser({ username: 'many-tasks', display_name: 'Many Tasks' });
const friend = createUser({ username: 'friend', display_name: 'A Friend' });
const listIds = [];
let taskSeq = 0;
tx(() => {
  for (let l = 0; l < LISTS; l++) {
    // Every few lists numbers its tasks, assigns them or keeps them out of a view, as real ones do.
    const settings = {
      number_tasks: l % 2 === 0,
      assign_tasks: l % 3 === 0,
      show_reminders: l % 4 !== 1,
      ...(l === LISTS - 1 ? { in_my_day: false } : {}),
    };
    // One in five is someone else's, shared with this person.
    const by = l % 5 === 4 ? friend.id : owner.id;
    const listId = Number(run('INSERT INTO lists (owner_id, name, sort_order, settings) VALUES (?, ?, ?, ?)',
      by, `List ${l + 1}`, l, JSON.stringify(settings)).lastInsertRowid);
    if (by !== owner.id) run("INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'edit', 1)", listId, owner.id);
    else if (settings.assign_tasks) run("INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'edit', 1)", listId, friend.id);
    listIds.push(listId);
  }
  const perList = Math.ceil(TASKS / LISTS);
  for (let i = 0; i < TASKS; i++) {
    const l = i % LISTS;
    const listId = listIds[l];
    const number = Math.floor(i / LISTS) + 1;
    const done = i % 4 === 3;
    const due = i % 3 === 0 ? todayStr((i % 50) - 10) : null;
    const taskId = Number(run(
      `INSERT INTO tasks_tasks (list_id, title, done, completed_at, notes, due_date, priority, sort_order, created_by,
         list_number, important, my_day_date, assigned_to, remind_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      listId, `Item ${i + 1} ${WORDS[i % WORDS.length]}`, done ? 1 : 0, done ? '2026-01-01 10:00:00' : null,
      i % 7 === 0 ? `Some notes for item ${i + 1}` : null, due, ['none', 'low', 'medium', 'high'][i % 4], number,
      owner.id, number, i % 10 === 0 ? 1 : 0, i % 20 === 1 ? todayStr() : (i % 20 === 6 ? todayStr(1) : null),
      l % 3 === 0 && i % 2 === 0 ? (i % 4 === 0 ? owner.id : friend.id) : null,
      i % 9 === 0 ? `${todayStr((i % 5) + 1)}T09:30:00.000Z` : null,
    ).lastInsertRowid);
    taskSeq++;
    if (i % 5 === 0) {
      for (let s = 0; s < 3; s++) {
        run('INSERT INTO subtasks (task_id, title, done, sort_order, task_number) VALUES (?, ?, ?, ?, ?)',
          taskId, `Step ${s + 1}`, s === 0 ? 1 : 0, s, s + 1);
      }
      run('UPDATE tasks_tasks SET next_subtask_number = 4 WHERE id = ?', taskId);
    }
    if (i % 10 === 0) {
      run('INSERT INTO tasks_task_files (task_id, user_id, path, name, mime, size) VALUES (?, ?, ?, ?, ?, ?)',
        taskId, owner.id, `bench/${taskId}.jpg`, `photo-${taskId}.jpg`, 'image/jpeg', 2048);
    }
  }
  for (const listId of listIds) run('UPDATE lists SET next_task_number = ? WHERE id = ?', perList + 1, listId);
  // A shopping list as they end up: a few things to buy and a long history of what was bought.
  const shopping = Number(run("INSERT INTO lists (owner_id, name, sort_order, settings) VALUES (?, 'Groceries', ?, '{}')",
    owner.id, LISTS).lastInsertRowid);
  for (let h = 0; h < HISTORY + 10; h++) {
    const bought = h >= 10;
    run(`INSERT INTO tasks_tasks (list_id, title, done, completed_at, sort_order, created_by, list_number)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
    shopping, `${WORDS[h % WORDS.length]} ${Math.floor(h / WORDS.length) + 1}`, bought ? 1 : 0,
    bought ? '2026-01-01 10:00:00' : null, h, owner.id, h + 1);
  }
  run('UPDATE lists SET next_task_number = ? WHERE id = ?', HISTORY + 11, shopping);
  // Sections, in the hand-set order and by name; an offer by email waiting; an invitation not answered.
  for (const [name, sort] of [['Fruit', 2], ['Bakery', 0], ['Cleaning', 1]]) {
    run('INSERT INTO item_categories (list_id, name, sort_order) VALUES (?, ?, ?)', shopping, name, sort);
    run('INSERT INTO item_categories (list_id, name, sort_order) VALUES (?, ?, ?)', listIds[1], name, sort);
  }
  run(`UPDATE lists SET settings = json_set(settings, '$.item_category_sort', 'alpha') WHERE id = ?`, listIds[1]);
  run("INSERT INTO tasks_address_offers (list_id, email, permission, created_at) VALUES (?, 'someone@example.com', 'view', '2026-01-01T10:00:00.000Z')", listIds[0]);
  const invite = Number(run("INSERT INTO lists (owner_id, name) VALUES (?, 'Invite me')", friend.id).lastInsertRowid);
  run("INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'edit', 0)", invite, owner.id);
  // What this person must not see (someone else's list, not shared) and what is in the trash.
  const theirs = Number(run("INSERT INTO lists (owner_id, name) VALUES (?, 'Not yours')", friend.id).lastInsertRowid);
  run("INSERT INTO tasks_tasks (list_id, title, created_by, list_number) VALUES (?, 'Their secret', ?, 1)", theirs, friend.id);
  run("INSERT INTO tasks_tasks (list_id, title, created_by, list_number, deleted_at, deleted_by) VALUES (?, 'Thrown away', ?, 999, datetime('now'), ?)",
    listIds[0], owner.id, owner.id);
});
const user = get('SELECT * FROM users WHERE id = ?', owner.id);

/* -------------------------------- the answers ------------------------------- */

const tool = (name) => TOOLS.find((t) => t.name === name);
// As the MCP server answers: a reference that resolves to nothing is text for the assistant, not a failure.
const answer = (name, args) => {
  try {
    const out = tool(name).handler(user, args);
    return out?.content?.[0]?.text ?? JSON.stringify(out);
  } catch (err) {
    return `ERROR ${err.message}`;
  }
};
// A task in a list that numbers its tasks, edited by its title, by "#n" (with its list) and by its id.
const target = get("SELECT t.*, l.name AS list_name FROM tasks_tasks t JOIN lists l ON l.id = t.list_id WHERE t.title = 'Item 41 milk'");
const second = get("SELECT id FROM tasks_tasks WHERE title = 'Item 61 milk'");
const tyres = get("SELECT id FROM tasks_tasks WHERE title = 'tyres 1'");
let flip = 0;
const priority = () => ['high', 'low'][flip++ % 2];
// Cards asked for by the other modules: some of the person's, someone else's, one in the trash, and ids of nothing.
const someTaskIds = [
  ...[...Array(26)].map((_, i) => String(1 + ((i * 37) % taskSeq))),
  String(get("SELECT id FROM tasks_tasks WHERE title = 'Their secret'").id),
  String(get("SELECT id FROM tasks_tasks WHERE title = 'Thrown away'").id),
  '999999', 'nothing',
];
const someListIds = [...listIds.map(String), String(get("SELECT id FROM lists WHERE name = 'Not yours'").id), '999999'];
const cardsOf = (kind, ids) => JSON.stringify(cards[kind].readMany
  ? [...cards[kind].readMany(user, ids)]
  : ids.map((id) => [id, cards[kind].read(user, id)]));

const SCENARIOS = [
  ['get_agenda (30 days)', () => answer('get_agenda', { days: 30 })],
  ['list_my_day', () => answer('list_my_day', {})],
  ['list_my_day (tomorrow)', () => answer('list_my_day', { tomorrow: true })],
  ['list_important', () => answer('list_important', {})],
  ['search_tasks ("item 77", 11 found)', () => answer('search_tasks', { query: 'item 77' })],
  ['search_tasks ("item 1", 1,111 found)', () => answer('search_tasks', { query: 'item 1' })],
  ['list_tasks (one list)', () => answer('list_tasks', { list: 'List 3' })],
  ['update_task by name', () => answer('update_task', { task_ref: target.title, priority: priority() })],
  ['update_task by #n', () => answer('update_task', { task_ref: `#${target.list_number}`, list: target.list_name, priority: priority() })],
  ['update_task by id', () => answer('update_task', { task_ref: String(target.id), priority: priority() })],
  // Ticked off by its title, then back to pending by its id (repeatable, run after run).
  ['complete by name + uncomplete by id', () => {
    const done = answer('complete_task', { task_ref: 'Item 61 milk' });
    return `${done}\n${answer('uncomplete_task', { task_ref: String(second.id) })}`;
  }],
  // In the groceries list, among a thousand things already bought.
  ['complete in Groceries by name + back by id', () => {
    const done = answer('complete_task', { task_ref: 'tyres 1', list: 'Groceries' });
    return `${done}\n${answer('uncomplete_task', { task_ref: String(tyres.id) })}`;
  }],
  ['cards: 30 task cards', () => cardsOf('task', someTaskIds)],
  ['cards: every list card', () => cardsOf('list', someListIds)],
  // What the web asks on starting, on every notice of a list and as the safety net (GET /api/bootstrap's
  // lists and counters), and the MCP's two answers that told every list.
  ['workspace + smart counts', () => JSON.stringify([store.getWorkspace(user.id), store.smartCounts(user.id)])],
  ['summary', () => answer('summary', {})],
  ['list_lists', () => answer('list_lists', {})],
  // The sidebar's counters alone, after a notice of tasks (GET /api/counts, 1.159.0).
  ...(store.listCounts ? [['counters (GET /api/counts)', () => JSON.stringify([store.listCounts(user.id), store.smartCounts(user.id)])]] : []),
];

const results = [];
for (const [name, fn] of SCENARIOS) {
  statements = 0;
  const output = fn();
  const queries = statements;
  const times = [];
  for (let r = 0; r < RUNS; r++) {
    const start = process.hrtime.bigint();
    fn();
    times.push(Number(process.hrtime.bigint() - start) / 1e6);
  }
  times.sort((a, b) => a - b);
  const ms = times.length ? Number(times[Math.floor(times.length / 2)].toFixed(1)) : null;
  results.push({ name, queries, ms, lines: output.split('\n').length, output });
}

function sameCounters() {
  const told = (lists) => JSON.stringify(lists.map(({ id, pending_count: p, total_count: n }) => [id, p, n])
    .sort((a, b) => a[0] - b[0]));
  const { lists, shared_lists: shared } = store.getWorkspace(user.id);
  return told([...lists, ...shared]) === told(store.listCounts(user.id));
}

if (flag('json')) {
  // A card read in a batch is the one read() gives for that id, whatever the id is.
  const sameCards = (kind, ids) => !cards[kind].readMany
    || JSON.stringify([...cards[kind].readMany(user, ids)]) === JSON.stringify(ids.map((id) => [id, cards[kind].read(user, id)]));
  process.stdout.write(`RESULT${JSON.stringify({
    results: results.map(({ output, ...r }) => ({ ...r, last: output.split('\n').at(-1) })),
    sameCards: sameCards('task', someTaskIds) && sameCards('list', someListIds),
    // GET /api/counts tells each list's counters as the workspace does, for the same lists.
    sameCounters: !store.listCounts || sameCounters(),
  })}\n`);
} else if (flag('dump')) {
  for (const r of results) process.stdout.write(`===== ${r.name}\n${r.output}\n`);
  // And what the web gets from the same views (REST), which must not change at all.
  const listId = listIds[2];
  const rest = {
    agenda: store.getAgenda(user.id, 30),
    agendaDone: store.getAgenda(user.id, 30, { includeDone: true }),
    myDay: store.getMyDay(user.id),
    tomorrow: store.getTomorrow(user.id),
    important: store.getImportant(user.id),
    importantDone: store.getImportant(user.id, { includeDone: true }),
    search: store.searchTasks(user.id, 'item 1'),
    list: store.getListTasks(listId, user.id),
    listPending: store.getListTasks(listId, user.id, { includeDone: false }),
    trash: store.getTrash(user.id),
    workspace: store.getWorkspace(user.id),
    workspaceEs: store.getWorkspace(user.id, 'es'),
    summary: store.getSummary(user.id),
    cardSearch: cards.task.search(user, 'item 1'),
    cardLatest: cards.task.search(user, ''),
  };
  for (const [name, value] of Object.entries(rest)) process.stdout.write(`===== REST ${name}\n${JSON.stringify(value)}\n`);
} else {
  const rows = results.map((r) => `| ${r.name} | ${r.queries} | ${r.ms} | ${r.lines} |`);
  process.stdout.write(`${TASKS} tasks in ${LISTS} lists + a shopping list with ${HISTORY} bought (median of ${RUNS} runs)\n\n`
    + `| Answer | Statements | ms | Lines |\n|---|---:|---:|---:|\n${rows.join('\n')}\n`);
}

database.db.close?.();
if (ownDir) {
  try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch (err) { console.error(err.message); }
}
