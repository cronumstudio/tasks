/**
 * A completed task named by its title (server/resolve.js, resolveTask): uncomplete_task looks for
 * it among the completed ones first and offers those when it finds none; the tools that take any
 * task (get_task, update_task, complete_subtask…) find a completed one too, even when several
 * pending tasks share none of its words; and complete_task, on one already done, says so.
 * Through the MCP tools, as an assistant calls them, against a temporary database of this
 * process, deleted at the end.
 *
 *   npm test (node --test test/resolve-done.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-resolve-done-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false',
});

const { suite } = await import('../server/platform.js');
const { get, run } = suite.database;
const store = await import('../server/store.js');
const { TOOLS: tools } = await import('../server/mcp-tools.js');
const { resolveErrorText } = await import('../server/suite/resolve.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const ana = suite.accounts.create({ username: 'ana', password: 'ana-secret-1', email: 'ana@example.com', displayName: 'Ana' });
const newList = (name, settings = {}) => Number(run(
  'INSERT INTO lists (owner_id, name, sort_order, settings) VALUES (?, ?, 0, ?)', ana.id, name, JSON.stringify(settings),
).lastInsertRowid);
const row = (id) => get('SELECT * FROM tasks_tasks WHERE id = ?', id);
const tool = (name) => tools.find((t) => t.name === name);
const say = (name, args) => tool(name).handler({ ...ana, via: null }, args).content.map((c) => c.text).join('\n');
/** What the assistant reads when the tool cannot resolve: the message and its options. */
const refused = (name, args) => {
  try {
    say(name, args);
  } catch (err) {
    if (err.name === 'ResolveError') return resolveErrorText(err);
    throw err;
  }
  assert.fail(`${name} ${JSON.stringify(args)} answered instead of asking`);
};

// The case reported: a personal list with several pending tasks, none of them like the one completed.
const personal = newList('Personal');
const make = (list, title, done = false) => {
  const task = store.createTask(list, ana.id, { title });
  return done ? store.updateTask(task.id, ana.id, { done: true }) : task;
};
for (const title of ['Renew the passport', 'Call grandma', 'Water the plants', "Pick up Mia's present"]) make(personal, title);
const dentist = make(personal, 'Book the dentist');

test('a task completed by its title goes back to pending by its title, with or without its list', () => {
  assert.match(say('complete_task', { task_ref: 'Book the dentist', list: 'Personal' }), /^Done: \[x\] Book the dentist/);
  assert.match(say('uncomplete_task', { task_ref: 'Book the dentist', list: 'Personal' }), /^Marked as pending: \[ \] Book the dentist/);
  assert.equal(row(dentist.id).done, 0);
  say('complete_task', { task_ref: 'Book the dentist' });
  assert.match(say('uncomplete_task', { task_ref: 'book the DENTIST' }), /^Marked as pending: \[ \] Book the dentist/);
  assert.equal(row(dentist.id).done, 0);
});

test('an approximate title finds the completed one, even when a pending one starts like it', () => {
  // "Pick up Mia" right after "Pick up Mia's present" was completed, with "Pick up Mia's shoes" still to do.
  const shoes = make(personal, "Pick up Mia's shoes");
  say('complete_task', { task_ref: "Pick up Mia's present" });
  const present = get("SELECT id FROM tasks_tasks WHERE title = 'Pick up Mia''s present'");
  assert.match(say('uncomplete_task', { task_ref: 'Pick up Mia' }), /^Marked as pending: \[ \] Pick up Mia's present/);
  assert.equal(row(present.id).done, 0);
  assert.equal(row(shoes.id).done, 0, 'the pending one was not touched');
  // And by "#number" and by "id N", as the tools show them.
  say('complete_task', { task_ref: 'Book the dentist' });
  assert.match(say('uncomplete_task', { task_ref: `#${row(dentist.id).list_number}`, list: 'Personal' }), /Marked as pending: \[ \] Book the dentist/);
  say('complete_task', { task_ref: 'Book the dentist' });
  assert.match(say('uncomplete_task', { task_ref: `id ${dentist.id}` }), /Marked as pending: \[ \] Book the dentist/);
});

test('when nothing completed matches, the options are the completed tasks, the latest first', () => {
  say('complete_task', { task_ref: 'Call grandma' });
  say('complete_task', { task_ref: 'Water the plants' });
  const text = refused('uncomplete_task', { task_ref: 'Feed the cat', list: 'Personal' });
  assert.match(text, /completed task "Feed the cat"/);
  const options = text.split('\n').filter((l) => l.startsWith('- '));
  assert.deepEqual(options, ['- Water the plants', '- Call grandma'], 'the completed ones, never those still to do');
  say('uncomplete_task', { task_ref: 'Call grandma' });
  say('uncomplete_task', { task_ref: 'Water the plants' });
  assert.match(refused('uncomplete_task', { task_ref: 'Feed the cat', list: 'Personal' }), /no completed tasks/i);
});

test('a pending task is said to be pending already, and nothing changes', () => {
  assert.match(say('uncomplete_task', { task_ref: 'Renew the passport' }), /already pending/);
  assert.equal(get("SELECT done FROM tasks_tasks WHERE title = 'Renew the passport'").done, 0);
});

test('complete_task on one already done says it is done, not that it cannot find it', () => {
  say('complete_task', { task_ref: 'Book the dentist' });
  assert.match(refused('complete_task', { task_ref: 'Book the dentist' }), /already completed/);
  assert.match(refused('complete_task', { task_ref: String(dentist.id) }), /already completed/);
  say('uncomplete_task', { task_ref: 'Book the dentist' });
});

test('the tools that take any task find a completed one by its title', () => {
  const shop = newList('Weekly shop');
  for (const title of ['Milk', 'Eggs', 'Apples']) make(shop, title);
  const bread = make(shop, 'Bread', true);
  assert.match(say('get_task', { task_ref: 'Bread' }), new RegExp(`^\\[x\\] Bread — id ${bread.id} — in "Weekly shop"`));
  assert.match(say('update_task', { task_ref: 'Bread', notes: 'Wholemeal' }), /^Updated: \[x\] Bread/);
  assert.equal(row(bread.id).notes, 'Wholemeal');
  assert.match(say('star_task', { task_ref: 'Bread' }), /^Starred: \[x\] ⭐ Bread/);
  // A step of a completed task, checked back to pending by its text.
  const trip = make(personal, 'Plan the trip');
  say('add_subtasks', { task_ref: 'Plan the trip', titles: ['Book the hotel', 'Buy the tickets'] });
  say('complete_subtask', { task_ref: 'Plan the trip', subtask_ref: 'Book the hotel' });
  say('complete_subtask', { task_ref: 'Plan the trip', subtask_ref: 'Buy the tickets' });
  say('complete_task', { task_ref: 'Plan the trip' });
  assert.equal(row(trip.id).done, 1);
  assert.match(say('complete_subtask', { task_ref: 'Plan the trip', subtask_ref: 'hotel', done: false }), /^Pending: "Book the hotel"/);
  // "Mark the bread as not bought": the bread bought this week, among the weeks before.
  const older = make(shop, 'Bread', true);
  run("UPDATE tasks_tasks SET completed_at = '2026-01-01T10:00:00.000Z' WHERE id = ?", older.id);
  assert.match(say('uncomplete_task', { task_ref: 'the bread', list: 'Weekly shop' }), /^Marked as pending: \[ \] ⭐ Bread/);
  assert.equal(row(bread.id).done, 0, 'the latest one bought');
  assert.equal(row(older.id).done, 1);
});

test('a pending task still wins a tie with a completed one of the same title', () => {
  const chores = newList('Chores');
  const doneOne = make(chores, 'Take out the bins', true);
  const pendingOne = make(chores, 'Take out the bins');
  assert.match(say('update_task', { task_ref: 'Take out the bins', notes: 'Tuesday' }), /^Updated: \[ \] Take out the bins/);
  assert.equal(row(pendingOne.id).notes, 'Tuesday');
  assert.equal(row(doneOne.id).notes, null);
  // And uncompleting it, the completed one is the one meant.
  assert.match(say('uncomplete_task', { task_ref: 'Take out the bins' }), /^Marked as pending/);
  assert.equal(row(doneOne.id).done, 0);
});

test('a step checked or unchecked by its text is the one it can change, when two read the same', () => {
  const vet = make(newList('Pets'), 'Take Luna to the vet');
  say('add_subtasks', { task_ref: 'Luna', titles: ['Call the vet', 'Call the vet'] });
  const [first, second] = store.listSubtasks(vet.id);
  store.updateSubtask(first.id, ana.id, { done: true });
  const stepDone = (id) => get('SELECT done FROM subtasks WHERE id = ?', id).done;
  say('complete_subtask', { task_ref: 'Luna', subtask_ref: 'Call the vet' });
  assert.equal(stepDone(second.id), 1, 'checked: the one still to do');
  store.updateSubtask(second.id, ana.id, { done: false });
  say('complete_subtask', { task_ref: 'Luna', subtask_ref: 'call the vet', done: false });
  assert.equal(stepDone(first.id), 0, 'unchecked: the one done');
  // Both in the same state, it still asks.
  assert.match(refused('complete_subtask', { task_ref: 'Luna', subtask_ref: 'Call the vet' }), /ambiguous/);
});
