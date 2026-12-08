/**
 * Tasks that repeat (public/js/repeat.js, store.js): the next day of each kind of rule, the words
 * an assistant writes, and what completing one does — the next one made with its list, notes,
 * steps undone and reminder moved, once; ticked back as pending, that one taken back while
 * untouched — through the store and through the MCP tools. Against a temporary database of this
 * process, deleted at the end.
 *
 *   npm test (node --test test/repeat.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeRepeat, nextDue, nextAfter, firstOnOrAfter, describeRepeat, reanchor, isComingDay, RepeatError,
} from '../public/js/repeat.js';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-repeat-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false',
});

const { suite } = await import('../server/platform.js');
const { get, run } = suite.database;
const store = await import('../server/store.js');
const { TOOLS: tools } = await import('../server/mcp-tools.js');
const { TASKS_DATA } = await import('../server/portable.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const ana = suite.accounts.create({ username: 'ana', password: 'ana-secret-1', email: 'ana@example.com', displayName: 'Ana' });
const newList = (name, settings = null) => Number(run(
  'INSERT INTO lists (owner_id, name, sort_order, settings) VALUES (?, ?, 0, ?)', ana.id, name, settings ? JSON.stringify(settings) : '{}',
).lastInsertRowid);
const row = (id) => get('SELECT * FROM tasks_tasks WHERE id = ?', id);
const today = store.todayStr();
const tool = (name) => tools.find((t) => t.name === name);
const say = (name, args) => tool(name).handler({ ...ana, via: null }, args).content.map((c) => c.text).join('\n');

test('each kind of rule falls on its next day', () => {
  const N = normalizeRepeat;
  const cases = [
    ['daily', N('daily', '2026-11-10'), '2026-11-10', '2026-11-10', '2026-11-11'],
    ['daily, done three days late: the next is ahead, not overdue', N('daily', '2026-11-08'), '2026-11-08', '2026-11-11', '2026-11-12'],
    ['weekdays from a Friday', N('weekdays', '2026-11-13'), '2026-11-13', '2026-11-13', '2026-11-16'],
    ['weekly on Mon and Thu, from a Tuesday', N({ every: 'week', days: ['mon', 'thu'] }, '2026-11-10'), '2026-11-10', '2026-11-10', '2026-11-12'],
    ['every 2 weeks on Monday', N({ every: 'week', interval: 2, days: [1] }, '2026-11-09'), '2026-11-09', '2026-11-09', '2026-11-23'],
    ['monthly on the 31st, into February', N('monthly', '2026-01-31'), '2026-01-31', '2026-01-31', '2026-02-28'],
    ['…and back to the 31st after it', N('monthly', '2026-01-31'), '2026-02-28', '2026-02-28', '2026-03-31'],
    ['every 3 months', N({ every: 'month', interval: 3 }, '2026-11-15'), '2026-11-15', '2026-11-15', '2027-02-15'],
    ['December into January', N('monthly', '2026-12-05'), '2026-12-05', '2026-12-05', '2027-01-05'],
    ['yearly on 29 February', N('yearly', '2028-02-29'), '2028-02-29', '2028-02-29', '2029-02-28'],
    ['every 10 days from completion', N({ every: 'day', interval: 10, from: 'done' }, '2026-11-01'), '2026-11-01', '2026-11-12', '2026-11-22'],
    ['monthly from completion: the day it was done', N({ every: 'month', from: 'done' }, '2026-11-01'), '2026-11-01', '2026-11-12', '2026-12-12'],
  ];
  for (const [name, rule, due, on, want] of cases) assert.equal(nextDue(rule, due, on), want, name);
  assert.equal(firstOnOrAfter(N('weekdays', '2026-11-14'), '2026-11-14'), '2026-11-16', 'a Saturday starts on Monday');
  assert.deepEqual(reanchor(N('monthly', '2026-11-15'), '2026-11-20').day, 20, 'a date moved by hand moves the day of the month');
});

test('an assistant\'s words become a rule, and the rule its words', () => {
  const read = (text) => describeRepeat(normalizeRepeat(text, '2026-03-14'));
  assert.equal(read('every 2 weeks on mon, thu'), 'every 2 weeks on mon, thu');
  assert.equal(read('every other month'), 'every 2 months on the 14th');
  assert.equal(read('weekly on friday'), 'weekly on fri');
  assert.equal(read('every 10 days after done'), 'every 10 days after done');
  assert.equal(read('monthly on the 15th'), 'monthly on the 15th');
  assert.equal(read('weekdays'), 'weekdays');
  assert.equal(read('yearly'), 'yearly on Mar 14');
  assert.equal(normalizeRepeat('none', '2026-03-14'), null);
  assert.throws(() => normalizeRepeat('whenever', '2026-03-14'), RepeatError);
  assert.throws(() => normalizeRepeat({ every: 'week', interval: 0 }, '2026-03-14'), RepeatError);
});

test('completing a repeating task makes the next one, with what it had, once', () => {
  const list = newList('Casa');
  const due = store.todayStr(-1);
  const remindAt = new Date(`${due}T08:00:00Z`).toISOString();
  const task = store.createTask(list, ana.id, {
    title: 'Regar', notes: 'Las de la terraza', due_date: due, remind_at: remindAt, priority: 'high', important: true,
    subtasks: ['Balcón', 'Salón'], repeat: { every: 'day', interval: 2 },
  });
  assert.deepEqual(task.repeat, { every: 'day', interval: 2, from: 'due' });
  store.updateSubtask(task.subtasks[0].id, ana.id, { done: true });

  const done = store.updateTask(task.id, ana.id, { done: true });
  assert.equal(done.done, true);
  assert.ok(done.next, 'the answer carries the next one');
  const next = done.next;
  assert.equal(next.due_date, store.todayStr(1), 'two days after the due date, which is ahead of today');
  assert.equal(next.list_id, list);
  assert.equal(next.title, 'Regar');
  assert.equal(next.notes, 'Las de la terraza');
  assert.equal(next.priority, 'high');
  assert.equal(next.important, true, 'the star completing took away comes back on the next one');
  assert.deepEqual(next.subtasks.map((s) => [s.title, s.done]), [['Balcón', false], ['Salón', false]]);
  assert.deepEqual(next.repeat, task.repeat);
  assert.equal(Date.parse(next.remind_at) - Date.parse(remindAt), 2 * 86400000, 'the reminder moves with the date');
  assert.notEqual(next.list_number, task.list_number, 'its own number in the list');
  assert.equal(row(task.id).repeated_as, next.id);

  const again = store.updateTask(task.id, ana.id, { done: true });
  assert.equal(again.next, undefined, 'completed twice, still one next');
  assert.equal(get('SELECT COUNT(*) AS n FROM tasks_tasks WHERE list_id = ? AND title = ?', list, 'Regar').n, 2);
});

test('ticked back as pending, the next one goes while untouched, and stays once touched', () => {
  const list = newList('Oficina');
  const task = store.createTask(list, ana.id, { title: 'Informe', due_date: today, repeat: 'weekly' });
  const { next } = store.updateTask(task.id, ana.id, { done: true });
  const back = store.updateTask(task.id, ana.id, { done: false });
  assert.equal(back.taken_back, next.id);
  assert.equal(row(next.id), undefined, 'the twin a mistaken tick made is gone');
  assert.ok(back.repeat, 'and the first one still repeats');

  const second = store.updateTask(task.id, ana.id, { done: true }).next;
  store.updateTask(second.id, ana.id, { title: 'Informe semanal' });
  const kept = store.updateTask(task.id, ana.id, { done: false });
  assert.equal(kept.taken_back, undefined);
  assert.ok(row(second.id), 'touched, it stays');
  assert.equal(kept.repeat, null, 'and the chain goes on in it alone');
});

test('a repeat needs dates: one without gets its first day, a list without them refuses it', () => {
  const list = newList('Sin fecha');
  const task = store.createTask(list, ana.id, { title: 'Pesar', repeat: 'daily' });
  assert.equal(task.due_date, today);
  const plain = newList('Simple', { show_due_dates: false });
  const simple = store.createTask(plain, ana.id, { title: 'Pan', repeat: 'daily' });
  assert.equal(simple.repeat, null, 'ignored where dates are off, like the due date');
  assert.throws(() => store.updateTask(simple.id, ana.id, { repeat: 'daily' }), (err) => err.code === 'list_no_due_dates');
  assert.throws(() => store.updateTask(task.id, ana.id, { repeat: 'sometimes' }), (err) => err.code === 'repeat_invalid');
  const undated = store.updateTask(task.id, ana.id, { due_date: null });
  assert.equal(undated.repeat, null, 'taking the date away stops it repeating');
  const monthly = store.createTask(list, ana.id, { title: 'Alquiler', due_date: '2026-12-01', repeat: 'monthly' });
  assert.equal(store.updateTask(monthly.id, ana.id, { due_date: '2026-12-05' }).repeat.day, 5);
});

test('the MCP sets, shows and follows a repeat', () => {
  newList('Hogar');
  assert.match(say('add_task', { list: 'Hogar', title: 'Basura', repeat: 'every 2 weeks on mon, thu' }), /🔁 every 2 weeks on mon, thu/);
  assert.match(say('get_task', { task_ref: 'Basura', list: 'Hogar' }), /🔁 every 2 weeks on mon, thu/);
  assert.match(say('complete_task', { task_ref: 'Basura', list: 'Hogar' }), /It repeats; next: \[ \] Basura/);
  assert.match(say('update_task', { task_ref: 'Basura', list: 'Hogar', repeat: 'none' }), /^Updated: (?!.*🔁)/);
  assert.throws(() => say('update_task', { task_ref: 'Basura', list: 'Hogar', repeat: 'whenever' }), /Unknown repeat/);
});

test('a copy of the data takes the rule, not the link to the next one', () => {
  assert.ok(TASKS_DATA.tables.tasks_tasks.omit.includes('repeated_as'));
  assert.equal(TASKS_DATA.tables.tasks_tasks.limits.repeat_rule, 200);
});

/* ------------------------ only this one, or the following ------------------------ */

const day = (n) => store.todayStr(n);
const ruleOf = (id) => store.serializeTask(row(id)).repeat;

test('a rule can end and leave days out, and every next day respects both', () => {
  const rule = normalizeRepeat('weekly on mon, thu until 2026-12-10 except 2026-11-19, 2026-11-23', '2026-11-12');
  assert.deepEqual(rule, { every: 'week', interval: 1, from: 'due', days: [1, 4], until: '2026-12-10', skip: ['2026-11-19', '2026-11-23'] });
  assert.equal(describeRepeat(rule), 'weekly on mon, thu until 2026-12-10 except 2026-11-19, 2026-11-23');
  const days = [];
  for (let d = nextAfter(rule, '2026-11-12'); d; d = nextAfter(rule, d)) days.push(d);
  assert.deepEqual(days, ['2026-11-16', '2026-11-26', '2026-11-30', '2026-12-03', '2026-12-07', '2026-12-10']);
  assert.equal(nextDue(rule, '2026-12-10', '2026-12-10'), null, 'past its last day there is no next');
  assert.equal(firstOnOrAfter(rule, '2026-11-19'), '2026-11-26', 'a day left out is never the first');
  assert.equal(isComingDay(rule, '2026-11-12', '2026-11-12', '2026-11-26'), true);
  assert.equal(isComingDay(rule, '2026-11-12', '2026-11-12', '2026-11-19'), false, 'left out');
  assert.equal(isComingDay(rule, '2026-11-12', '2026-11-12', '2026-11-17'), false, 'not on the rule');
  assert.throws(() => normalizeRepeat({ every: 'day', until: '2026-02-31' }, '2026-01-01'), RepeatError);
  assert.deepEqual(normalizeRepeat({ every: 'day', until: '2026-01-05', skip: ['2026-01-09', '2026-01-03', '2026-01-03'] }, '2026-01-01').skip,
    ['2026-01-03'], 'sorted, once each, none past its last day');
  assert.deepEqual(reanchor(normalizeRepeat('weekly on mon, thu', '2026-11-12'), '2026-11-14', '2026-11-12').days, [1, 6],
    'a weekly one moved from Thursday to Saturday swaps that day');
});

test('the last day of a series makes no next one, and the MCP says so', () => {
  const task = store.createTask(newList('Final 2'), ana.id, { title: 'Riego', due_date: today, repeat: { every: 'day', until: today } });
  assert.equal(store.updateTask(task.id, ana.id, { done: true }).next, undefined);
  assert.equal(row(task.id).repeated_as, null);
  store.createTask(newList('Huerto'), ana.id, { title: 'Abonar', due_date: today, repeat: `daily until ${today}` });
  assert.match(say('complete_task', { task_ref: 'Abonar', list: 'Huerto' }), /It was the last of its repeats/);
});

test('a day ahead: only this one leaves it out, or makes it a task on its own with what changed', () => {
  const list = newList('Ahead');
  const left = store.createTask(list, ana.id, { title: 'Basura', due_date: today, repeat: 'daily' });
  store.repeatDay(left.id, ana.id, { day: day(2), action: 'skip' });
  assert.deepEqual(ruleOf(left.id).skip, [day(2)]);
  assert.equal(isComingDay(ruleOf(left.id), today, today, day(2)), false);
  assert.equal(isComingDay(ruleOf(left.id), today, today, day(3)), true);

  const one = store.repeatDay(left.id, ana.id, { day: day(3), scope: 'this', changes: { title: 'Basura grande', due_date: day(4) } });
  assert.equal(one.created.title, 'Basura grande');
  assert.equal(one.created.due_date, day(4));
  assert.equal(one.created.repeat, null, 'on its own');
  assert.deepEqual(ruleOf(left.id).skip, [day(2), day(3)]);
  assert.equal(one.task.title, 'Basura', 'the series is as it was');
});

test('a day ahead: this one and the following end the series there, or start a new one with the changes', () => {
  const list = newList('Following');
  const stop = store.createTask(list, ana.id, { title: 'Gimnasio', due_date: today, repeat: 'daily' });
  store.repeatDay(stop.id, ana.id, { day: day(5), action: 'stop' });
  assert.equal(ruleOf(stop.id).until, day(4));

  const split = store.createTask(list, ana.id, { title: 'Clase', due_date: today, repeat: 'daily', subtasks: ['Libro'] });
  const out = store.repeatDay(split.id, ana.id, { day: day(3), scope: 'following', changes: { title: 'Clase avanzada', repeat: 'every 2 days' } });
  assert.equal(ruleOf(split.id).until, day(2), 'the old series ends the day before');
  assert.equal(out.created.title, 'Clase avanzada');
  assert.equal(out.created.due_date, day(3));
  assert.deepEqual(out.created.repeat, { every: 'day', interval: 2, from: 'due' });
  assert.deepEqual(out.created.subtasks.map((s) => [s.title, s.done]), [['Libro', false]]);
  // Completing the last of the old one makes nothing: the new one is already there.
  run('UPDATE tasks_tasks SET due_date = ? WHERE id = ?', day(2), split.id);
  assert.equal(store.updateTask(split.id, ana.id, { done: true }).next, undefined);
});

test('its own day: only this one moves on, or moves the date without moving the rule', () => {
  const list = newList('Own');
  const remindAt = new Date(`${today}T08:00:00Z`).toISOString();
  const skip = store.createTask(list, ana.id, { title: 'Pastillas', due_date: today, remind_at: remindAt, repeat: 'daily', subtasks: ['Una'] });
  store.updateSubtask(skip.subtasks[0].id, ana.id, { done: true });
  const moved = store.repeatDay(skip.id, ana.id, { day: today, action: 'skip' });
  assert.equal(moved.task.due_date, day(1), 'on to its next day, as if done');
  assert.equal(moved.task.done, false);
  assert.equal(moved.task.subtask_done, 0, 'its steps pending again');
  assert.equal(Date.parse(moved.task.remind_at) - Date.parse(remindAt), 86400000, 'its reminder moved with it');

  const monthly = store.createTask(list, ana.id, { title: 'Alquiler', due_date: '2027-01-15', repeat: 'monthly' });
  const once = store.repeatDay(monthly.id, ana.id, { day: '2027-01-15', scope: 'this', changes: { due_date: '2027-01-20' } });
  assert.equal(once.task.due_date, '2027-01-20');
  assert.equal(once.task.repeat.day, 15, 'only this one: the rule keeps its day');
  assert.equal(store.updateTask(monthly.id, ana.id, { due_date: '2027-01-22' }).repeat.day, 22, 'moved without saying: this and the following');
  const kept = store.updateTask(monthly.id, ana.id, { due_date: '2027-01-25', repeat_scope: 'this' });
  assert.equal(kept.repeat.day, 22, 'repeat_scope this, as the page sends it');

  const renamed = store.createTask(list, ana.id, { title: 'Reunión', due_date: today, repeat: 'daily' });
  const alone = store.repeatDay(renamed.id, ana.id, { day: today, scope: 'this', changes: { title: 'Reunión con Bea' } });
  assert.equal(alone.created.title, 'Reunión con Bea');
  assert.equal(alone.created.due_date, today);
  assert.equal(alone.task.title, 'Reunión', 'the series goes on with its own title');
  assert.equal(alone.task.due_date, day(1));

  const gone = store.createTask(list, ana.id, { title: 'Curso', due_date: today, repeat: 'daily' });
  assert.deepEqual(store.repeatDay(gone.id, ana.id, { day: today, action: 'stop' }), { task: null, created: null });
  assert.ok(row(gone.id).deleted_at, 'this one and the following: to the trash');
});

test('a day that is not one of the series is refused', () => {
  const monthly = store.createTask(newList('Wrong'), ana.id, { title: 'Factura', due_date: '2027-03-10', repeat: 'monthly' });
  assert.throws(() => store.repeatDay(monthly.id, ana.id, { day: '2027-03-11', action: 'skip' }), (err) => err.code === 'repeat_day_invalid');
  const plain = store.createTask(newList('Plain'), ana.id, { title: 'Sin repetir', due_date: today });
  assert.throws(() => store.repeatDay(plain.id, ana.id, { day: today, action: 'skip' }), (err) => err.code === 'repeat_day_invalid');
});

test("Cronum Work's calendar shows a series as it was left: days out gone, its end kept, the new one after it", async () => {
  const { calendar } = await import('../server/calendar.js');
  const list = newList('Calendario');
  const task = store.createTask(list, ana.id, { title: 'Paseo', due_date: today, repeat: 'daily' });
  store.repeatDay(task.id, ana.id, { day: day(2), action: 'skip' });
  const split = store.repeatDay(task.id, ana.id, { day: day(4), scope: 'following', changes: { title: 'Paseo largo' } });
  const shown = calendar.range(ana, { from: today, to: day(6), today })
    .filter((item) => String(item.id).startsWith(`${task.id}-`) || item.id === task.id || item.id === split.created.id
      || String(item.id).startsWith(`${split.created.id}-`))
    .map((item) => `${item.start} ${item.title}`);
  assert.deepEqual(shown, [
    `${today} Paseo`, `${day(1)} Paseo`, `${day(3)} Paseo`,
    `${day(4)} Paseo largo`, `${day(5)} Paseo largo`, `${day(6)} Paseo largo`,
  ]);
});
