/**
 * Tasks' part of Cronum Work's sample data (server/sample-data.js): either example, «Café Alba»
 * (`cafe`) or «Ritmo» (`app`), made in one go in an account, and taken back whole, also what the
 * person added or changed in it, leaving the rest of the account as it was. Called as the host
 * calls it (suite-core sample-data.js): in the person's zone and in a transaction of its own.
 * Against a temporary database of this process, with the suite's plans (PLANS=cronum-work, where
 * Free has a cap of lists), deleted at the end.
 *
 *   npm test (node --test test/sample-data.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-sample-data-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false', PLANS: 'cronum-work',
});

const { suite } = await import('../server/platform.js');
const { get, run, all } = suite.database;
const { createUser } = await import('../server/db.js');
const store = await import('../server/store.js');
const { createModule } = await import('../server/module.js');
const { cards } = await import('../server/cards.js');
const { catalogFor } = await import('../server/catalog.js');
const { requireListRoom } = await import('../server/plans.js');
const { visibleListIds } = await import('../server/auth.js');
const { inZoneOf, todayFor, addDays } = await import('../server/suite/time.js');

after(() => {
  suite.database.close();
  try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* left for the system */ }
});

const LANGS = ['en', 'es', 'fr', 'de', 'it'];
const CATALOGS = Object.fromEntries(LANGS.map((lang) => [lang,
  JSON.parse(readFileSync(new URL(`../public/i18n/${lang}.json`, import.meta.url), 'utf8'))]));
const { sampleData } = createModule();

/**
 * The two stories as the tests read them: their looks, the list's tasks in order (the same shape
 * in both: due today with a reminder, star and My Day; overdue and high; My Day without a date; in
 * two days; in four with steps; in six; every Monday; done yesterday), which ones carry notes, the
 * fifth one's steps, and which task each anchor names.
 */
const STORIES = {
  cafe: {
    color: '#8a6a45', groupIcon: '☕', listIcon: '☕',
    tasks: ['electrician', 'insurance', 'buns', 'tasting', 'cups', 'sign', 'countdown', 'machine'],
    notes: { 0: 'electricianNotes', 2: 'bunsNotes', 3: 'tastingNotes' },
    steps: ['cupsStep1', 'cupsStep2', 'cupsStep3'],
    anchors: { electricity: 0, coffee: 3, sign: 5, social: 6 },
  },
  app: {
    color: '#56708a', groupIcon: '📱', listIcon: '🚀',
    tasks: ['review', 'certificate', 'releaseNotes', 'betaCall', 'screenshots', 'submit', 'bugs', 'scope'],
    notes: { 0: 'reviewNotes', 2: 'releaseNotesNotes', 3: 'betaCallNotes' },
    steps: ['screenshotsStep1', 'screenshotsStep2', 'screenshotsStep3'],
    anchors: { login: 0, 'release-notes': 2, beta: 3, store: 4 },
  },
};
const EXAMPLES = Object.keys(STORIES);
const ITEMS = ['oatMilk', 'coffeeBeans', 'bananas', 'bread', 'eggs', 'cinnamon'];
const text = (lang, example, key) => CATALOGS[lang][`sample.${example}.${key}`];

let people = 0;
/** An account as a new one starts (its starter groups and lists, in `locale`), living in `tz`. */
function person({ locale = 'es', tz = 'Europe/Madrid' } = {}) {
  people += 1;
  const { id } = createUser({ username: `person${people}`, locale });
  run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ tz }), id);
  return get('SELECT * FROM users WHERE id = ?', id);
}
/** The host's call: in the person's zone, in a transaction of its own (suite-core sample-data.js). */
const seedFor = (user, example, locale = 'es') => inZoneOf(user, () => suite.database.tx(() => {
  const answer = sampleData.seed({ user, userId: user.id, locale, today: todayFor(user), example });
  assert.equal(typeof answer?.then, 'undefined', 'synchronous');
  return answer;
}));
const removeFor = (user, items) => inZoneOf(user, () => suite.database.tx(() => sampleData.remove({ user, userId: user.id, items })));
/** As the person, in their zone, the way their routes run. */
const as = (user, fn) => inZoneOf(user, fn);

const taskRow = (id) => get('SELECT * FROM tasks_tasks WHERE id = ?', Number(id));
const listRow = (id) => get('SELECT * FROM lists WHERE id = ?', Number(id));
const groupRow = (id) => get('SELECT * FROM list_groups WHERE id = ?', Number(id));
const listNamed = (user, name) => get('SELECT * FROM lists WHERE owner_id = ? AND name = ? AND deleted_at IS NULL ORDER BY id', user.id, name);
const groupNamed = (user, name) => get('SELECT * FROM list_groups WHERE user_id = ? AND name = ? ORDER BY id', user.id, name);
const tasksOf = (listId) => all('SELECT * FROM tasks_tasks WHERE list_id = ? ORDER BY sort_order, id', listId);
const stepsOf = (taskId) => all('SELECT * FROM subtasks WHERE task_id = ? ORDER BY sort_order, id', taskId);
const sectionOf = (task) => get('SELECT name FROM item_categories WHERE id = ?', task.item_category_id)?.name ?? null;
const weekdayOf = (day) => new Date(`${day}T12:00:00Z`).getUTCDay() || 7;
/** The first `weekday` (1 Monday … 7 Sunday) on or after `day`. */
const firstOn = (day, weekday) => {
  let d = day;
  while (weekdayOf(d) !== weekday) d = addDays(d, 1);
  return d;
};
const ids = (items, type) => items.filter((entry) => entry.type === type).map((entry) => Number(entry.id));
const keysOf = (list) => list.map((entry) => `${entry.type}:${entry.id}`).sort();
const sampleList = (user, example) => listNamed(user, text('es', example, 'list'));
const sampleGroup = (user, example) => groupNamed(user, text('es', example, 'group'));

/**
 * What the account has, to compare before and after: its groups, lists, tasks, steps, sections and
 * history, and, unless left out, its preferences. Not a list's counter of numbers, which never goes
 * back (store.js nextListNumber: a number given is never given again).
 */
function accountState(user, { prefs = true } = {}) {
  const lists = 'SELECT id FROM lists WHERE owner_id = ?';
  return JSON.stringify({
    prefs: prefs ? get('SELECT prefs FROM users WHERE id = ?', user.id).prefs : null,
    groups: all('SELECT id, name, color, icon, sort_order, sort_mode, deleted_at FROM list_groups WHERE user_id = ? ORDER BY id', user.id),
    lists: all('SELECT id, group_id, name, color, icon, sort_order, settings, deleted_at FROM lists WHERE owner_id = ? ORDER BY id', user.id),
    shares: all('SELECT list_id, user_id, permission, accepted FROM list_shares WHERE user_id = ? ORDER BY list_id', user.id),
    tasks: all(`SELECT * FROM tasks_tasks WHERE list_id IN (${lists}) ORDER BY id`, user.id),
    steps: all(`SELECT * FROM subtasks WHERE task_id IN (SELECT id FROM tasks_tasks WHERE list_id IN (${lists})) ORDER BY id`, user.id),
    sections: all(`SELECT * FROM item_categories WHERE list_id IN (${lists}) ORDER BY id`, user.id),
    history: all(`SELECT * FROM item_history WHERE list_id IN (${lists}) ORDER BY id`, user.id),
  });
}

/** A file of a task, on disk under DATA_DIR/uploads as the suite keeps them. → its row. */
function fileOn(taskId, user, name) {
  const rel = `${user.id}/${name}`;
  mkdirSync(path.join(DATA_DIR, 'uploads', String(user.id)), { recursive: true });
  writeFileSync(path.join(DATA_DIR, 'uploads', rel), 'x');
  run(`INSERT INTO tasks_task_files (task_id, user_id, path, name, mime, size) VALUES (?, ?, ?, ?, 'application/pdf', 1)`,
    taskId, user.id, rel, name);
  return get('SELECT * FROM tasks_task_files WHERE path = ?', rel);
}
const onDisk = (file) => existsSync(path.join(DATA_DIR, 'uploads', file.path));

/** The live events published while `fn` runs. */
function eventsOf(fn) {
  const seen = [];
  const publish = suite.live.publish;
  suite.live.publish = (event) => { seen.push(event.data); return publish.call(suite.live, event); };
  try { fn(); } finally { suite.live.publish = publish; }
  return seen;
}

/** Everything seeded is gone for good: no row, nothing in the trash. */
function allGone(user, items) {
  for (const id of ids(items, 'task')) assert.equal(taskRow(id), undefined, `task ${id} gone`);
  for (const id of ids(items, 'list')) assert.equal(listRow(id), undefined, `list ${id} gone`);
  for (const id of ids(items, 'group')) assert.equal(groupRow(id), undefined, `group ${id} gone`);
  assert.deepEqual(store.getTrash(user.id), []);
  assert.deepEqual(store.getTrashLists(user.id), []);
  assert.deepEqual(store.getTrashGroups(user.id), []);
}

for (const example of EXAMPLES) {
  const story = STORIES[example];

  test(`${example}: seeded in Spanish, its group and list, two chores and six things to buy, as the story says`, () => {
    // Asia/Kolkata, +05:30 all year: 10:00 there is 04:30 UTC on its day, whatever the date of the run.
    const ana = person({ tz: 'Asia/Kolkata' });
    const es = CATALOGS.es;
    const chores = listNamed(ana, es['seed.lists.chores']);
    const shopping = listNamed(ana, es['seed.lists.shopping']);
    const own = store.createTask(chores.id, ana.id, { title: 'Sacar la basura' }).id;
    const historyBefore = all('SELECT * FROM item_history WHERE list_id IN (?, ?) ORDER BY id', chores.id, shopping.id);
    const listsBefore = all('SELECT id FROM lists WHERE owner_id = ?', ana.id).length;
    const today = todayFor(ana);

    const { items, anchors } = seedFor(ana, example);

    // The group and its list.
    const group = sampleGroup(ana, example);
    assert.ok(group, 'its group');
    assert.equal(group.user_id, ana.id);
    assert.equal(group.icon, story.groupIcon);
    assert.equal(group.color, story.color);
    const list = sampleList(ana, example);
    assert.equal(list.group_id, group.id);
    assert.equal(list.owner_id, ana.id);
    assert.equal(list.icon, story.listIcon);
    const settings = JSON.parse(list.settings);
    for (const key of ['show_notes', 'show_due_dates', 'show_reminders', 'show_priority', 'show_subtasks', 'in_important', 'in_my_day']) {
      assert.equal(settings[key], true, `its list allows ${key}`);
    }
    assert.equal(all('SELECT id FROM lists WHERE owner_id = ?', ana.id).length, listsBefore + 1, 'one new list: the starter ones were there');

    // Its list, in its order, every text from the catalog.
    const tasks = tasksOf(list.id);
    assert.deepEqual(tasks.map((t) => t.title), story.tasks.map((key) => text('es', example, `task.${key}`)));
    assert.deepEqual(tasks.map((t) => t.notes), tasks.map((_, i) => (story.notes[i] ? text('es', example, `task.${story.notes[i]}`) : null)));
    const [first, overdue, planned, inTwo, withSteps, inSix, repeating, done] = tasks;
    for (const task of tasks) assert.equal(task.created_by, ana.id, 'made by the person');

    assert.equal(first.due_date, today);
    assert.equal(first.remind_at, `${today}T04:30:00.000Z`, 'the reminder at 10:00 in their zone');
    assert.equal(Boolean(first.reminded_at), Date.parse(first.remind_at) <= Date.now(),
      'one whose hour has gone is marked as sent, so no push goes out for it now');
    assert.equal(first.important, 1, 'starred');
    assert.equal(first.my_day_date, today, 'in My Day');
    assert.equal(overdue.due_date, addDays(today, -1), 'overdue');
    assert.equal(overdue.priority, 'high');
    assert.equal(planned.due_date, null);
    assert.equal(planned.my_day_date, today);
    assert.equal(inTwo.due_date, addDays(today, 2));
    assert.equal(withSteps.due_date, addDays(today, 4));
    assert.deepEqual(stepsOf(withSteps.id).map((s) => [s.title, s.done]),
      story.steps.map((key, i) => [text('es', example, `task.${key}`), i === 0 ? 1 : 0]), 'its steps, the first one ticked');
    assert.equal(inSix.due_date, addDays(today, 6));
    assert.deepEqual(JSON.parse(repeating.repeat_rule), { every: 'week', interval: 1, from: 'due', days: [1] }, 'every week on Mondays');
    assert.equal(repeating.due_date, firstOn(addDays(today, 1), 1), 'the next Monday from tomorrow');
    assert.equal(done.done, 1);
    assert.equal(done.completed_by, ana.id);
    assert.equal(done.completed_at, `${addDays(today, -1)}T05:00:00.000Z`, 'completed yesterday at 10:30 in their zone');
    assert.ok(Date.parse(`${done.created_at.replace(' ', 'T')}Z`) < Date.parse(done.completed_at), 'made before it was done');
    for (const task of tasks.slice(1)) {
      assert.equal(task.remind_at, null);
      assert.equal(task.important, 0);
    }

    // The starter chores: the person's own task stays, two of the example after it.
    const choreTasks = tasksOf(chores.id);
    assert.deepEqual(choreTasks.map((t) => t.title), ['Sacar la basura', es['sample.home.plants'], es['sample.home.laundry']]);
    const [, plants, laundry] = choreTasks;
    assert.deepEqual(JSON.parse(plants.repeat_rule).days, [7], 'every Sunday');
    assert.equal(plants.due_date, firstOn(addDays(today, 1), 7));
    assert.equal(laundry.my_day_date, today);

    // The starter shopping list: each thing with its amount, in its section.
    const bought = tasksOf(shopping.id);
    assert.deepEqual(bought.map((t) => t.title), ITEMS.map((key) => es[`sample.home.item.${key}`]));
    const section = (id) => catalogFor('es').find((entry) => entry.id === id).name;
    assert.deepEqual(bought.map((t) => [t.quantity, t.unit, sectionOf(t)]), [
      [2, 'ud', es['seed.categories.dairy']],
      [1, 'kg', section('breakfast')],
      [6, 'ud', es['seed.categories.produce']],
      [null, null, es['seed.categories.bakery']],
      [12, 'ud', es['seed.categories.dairy']],
      [null, null, section('seasonings')],
    ]);
    assert.deepEqual(all('SELECT * FROM item_history WHERE list_id IN (?, ?) ORDER BY id', chores.id, shopping.id), historyBefore,
      'nothing of the example in the lists\' history: no suggestions of it left behind');
    assert.equal(get('SELECT COUNT(*) AS n FROM item_history WHERE list_id = ?', list.id).n, 0);

    // My Day: exactly three of the example marked for today, and the overdue one under it.
    const myDay = as(ana, () => store.getMyDay(ana.id));
    assert.deepEqual(myDay.my_day.map((t) => t.title).sort(), [first.title, planned.title, es['sample.home.laundry']].sort());
    assert.deepEqual(myDay.overdue.map((t) => t.title), [overdue.title]);

    // What it says it made: every task, the group and the list.
    assert.equal(items.length, 18);
    assert.deepEqual(ids(items, 'group'), [group.id]);
    assert.deepEqual(ids(items, 'list'), [list.id]);
    assert.deepEqual(ids(items, 'task').sort((a, b) => a - b),
      [...tasks, plants, laundry, ...bought].map((t) => t.id).sort((a, b) => a - b));
    assert.equal(ids(items, 'task').includes(own), false);
    for (const entry of items) {
      assert.deepEqual(Object.keys(entry), ['type', 'id'], 'no stamps any more');
      assert.match(entry.type, /^[a-z][a-z0-9_]{0,30}$/);
      assert.match(entry.id, /^[A-Za-z0-9_-]{1,64}$/);
    }
    assert.deepEqual(anchors, Object.fromEntries(Object.entries(story.anchors)
      .map(([name, at]) => [name, { type: 'task', id: String(tasks[at].id) }])));
    for (const [name, anchor] of Object.entries(anchors)) {
      assert.match(name, /^[a-z][a-z0-9-]{0,40}$/);
      assert.ok(anchor.type in cards, 'one of its cards');
      assert.equal(cards[anchor.type].editable(ana, anchor.id), true, 'and the person edits it');
    }
  });

  test(`${example}: removed right after, all of it goes for good, and the account is as it was`, () => {
    const bea = person();
    const es = CATALOGS.es;
    store.createTask(listNamed(bea, es['seed.lists.chores']).id, bea.id, { title: 'Sacar la basura' });
    const before = accountState(bea);
    const { items } = seedFor(bea, example);
    const chores = listNamed(bea, es['seed.lists.chores']);
    const shopping = listNamed(bea, es['seed.lists.shopping']);

    let removed;
    const events = eventsOf(() => { ({ removed } = removeFor(bea, items)); });
    assert.deepEqual(keysOf(removed), keysOf(items), 'every one of them');
    allGone(bea, items);
    assert.equal(accountState(bea), before, 'its own groups, lists, tasks, sections and history, untouched');
    assert.ok(events.some((e) => e.type === 'task' && e.list_id === chores.id), 'the chores\' tabs repaint');
    assert.ok(events.some((e) => e.type === 'task' && e.list_id === shopping.id), 'and the shopping\'s');
    assert.ok(events.some((e) => e.type === 'list'), 'the list is told gone');
    assert.ok(events.some((e) => e.type === 'group'), 'and the group');

    // Asked again (a second click), nothing is left and all counts as gone.
    assert.deepEqual(keysOf(removeFor(bea, items).removed), keysOf(items));
  });

  test(`${example}: what the person wrote, added or moved inside goes with it; what is theirs outside stays`, () => {
    const cris = person();
    const lea = person();
    const es = CATALOGS.es;
    const chores = listNamed(cris, es['seed.lists.chores']);
    const ownChore = store.createTask(chores.id, cris.id, { title: 'Sacar la basura' }).id;
    const trips = Number(run('INSERT INTO lists (owner_id, name) VALUES (?, ?)', cris.id, 'Viajes').lastInsertRowid);
    const ownTrip = store.createTask(trips, cris.id, { title: 'Reservar el tren' }).id;
    // A list of someone else's, shared with the person.
    const leas = Number(run('INSERT INTO lists (owner_id, name) VALUES (?, ?)', lea.id, 'De Lea').lastInsertRowid);
    run("INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'edit', 1)", leas, cris.id);
    const before = accountState(cris, { prefs: false });
    const leaBefore = accountState(lea);

    const { items } = seedFor(cris, example);
    const list = sampleList(cris, example);
    const group = sampleGroup(cris, example);
    const [first, second, , , withSteps] = tasksOf(list.id);
    const eggs = tasksOf(listNamed(cris, es['seed.lists.shopping']).id).find((t) => t.title === es['sample.home.item.eggs']);

    as(cris, () => {
      // Texts changed, a step too, and one of the example's taken to the person's own list.
      store.updateTask(first.id, cris.id, { title: 'Llamar hoy sin falta', notes: 'Lo mío' });
      store.updateSubtask(stepsOf(withSteps.id)[1].id, cris.id, { title: 'Comparar con calma' });
      store.updateTask(eggs.id, cris.id, { title: 'Huevos camperos' });
      store.updateTask(second.id, cris.id, { list_id: trips });
    });
    // Their own things inside it: tasks in its list (one in the trash, one with a file), and a list of
    // their own put in its group, with its tasks.
    const mine = store.createTask(list.id, cris.id, { title: 'Pedir el CIF' }).id;
    const thrown = store.createTask(list.id, cris.id, { title: 'Tirada' }).id;
    store.deleteTask(thrown, cris.id);
    const file = fileOn(mine, cris, 'cif.pdf');
    const filed = Number(run('INSERT INTO lists (owner_id, group_id, name) VALUES (?, ?, ?)', cris.id, group.id, 'Proveedores').lastInsertRowid);
    const filedTask = store.createTask(filed, cris.id, { title: 'Llamar al tostador' }).id;
    // The list shared with them, filed in its group; and its list, shared with someone who accepted.
    const prefs = JSON.parse(get('SELECT prefs FROM users WHERE id = ?', cris.id).prefs);
    run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ ...prefs, shared_lists_group: { [leas]: group.id } }), cris.id);
    run("INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'edit', 1)", list.id, lea.id);
    assert.ok(visibleListIds(lea.id).includes(list.id));
    // And the example's list and group renamed.
    run('UPDATE lists SET name = ? WHERE id = ?', 'Mi lista', list.id);
    run('UPDATE list_groups SET name = ? WHERE id = ?', 'Mi grupo', group.id);

    const { removed } = removeFor(cris, items);
    assert.deepEqual(keysOf(removed), keysOf(items));
    allGone(cris, items);
    for (const id of [mine, thrown, filedTask, first.id, second.id, eggs.id]) assert.equal(taskRow(id), undefined, `task ${id} gone`);
    assert.equal(listRow(filed), undefined, 'their list in its group goes with it');
    assert.equal(onDisk(file), false, 'with the files of what was in it');
    assert.equal(visibleListIds(lea.id).includes(list.id), false, 'whoever it was shared with no longer has it');
    assert.equal(get('SELECT COUNT(*) AS n FROM list_shares WHERE list_id = ?', list.id).n, 0);

    // Outside it, all as it was: their own list and its task, their task in the starter chores.
    assert.ok(taskRow(ownChore));
    assert.ok(taskRow(ownTrip));
    assert.deepEqual(tasksOf(trips).map((t) => t.id), [ownTrip]);
    assert.equal(accountState(cris, { prefs: false }), before);
    // The list shared with them is still theirs to use, and Lea's, only out of the group.
    assert.ok(visibleListIds(cris.id).includes(leas));
    assert.equal(accountState(lea), leaBefore, 'Lea\'s own things untouched');
    assert.equal(listRow(leas).owner_id, lea.id);
    const placement = JSON.parse(get('SELECT prefs FROM users WHERE id = ?', cris.id).prefs).shared_lists_group || {};
    assert.equal(leas in placement, false, 'taken out of the group: back in Shared with me');
    assert.equal(JSON.parse(get('SELECT prefs FROM users WHERE id = ?', cris.id).prefs).tz, 'Europe/Madrid', 'their other preferences kept');
  });

  test(`${example}: only used —completed, ticked, moved, starred, in My Day, reordered, to the trash, repeated— it all goes`, () => {
    const eva = person({ tz: 'America/Mexico_City' });
    const es = CATALOGS.es;
    const before = accountState(eva);
    const { items } = seedFor(eva, example);
    const list = sampleList(eva, example);
    const chores = listNamed(eva, es['seed.lists.chores']);
    const shopping = listNamed(eva, es['seed.lists.shopping']);
    const [first, overdue, planned, inTwo, withSteps, inSix, repeating] = tasksOf(list.id);
    const [plants, laundry] = tasksOf(chores.id);
    const bought = tasksOf(shopping.id);
    const file = fileOn(inTwo.id, eva, 'presupuesto.pdf');
    const today = todayFor(eva);

    const made = as(eva, () => {
      store.updateTask(first.id, eva.id, { done: true });
      store.updateTask(overdue.id, eva.id, { due_date: addDays(today, 3), priority: 'low' });
      store.updateTask(planned.id, eva.id, { my_day: false, important: true });
      store.updateTask(inSix.id, eva.id, { my_day: true });
      for (const step of stepsOf(withSteps.id)) store.updateSubtask(step.id, eva.id, { done: true });
      store.reorderTasks(list.id, eva.id, [withSteps.id, inSix.id, planned.id]);
      store.deleteTask(inTwo.id, eva.id);
      store.updateTask(laundry.id, eva.id, { done: true });
      store.updateTask(bought[0].id, eva.id, { done: true });
      store.updateTask(bought[1].id, eva.id, { quantity: 2 });
      // The weekly one completed twice: two occurrences the host never heard of, one done, one to come.
      const next = store.updateTask(repeating.id, eva.id, { done: true }).next;
      const third = store.updateTask(next.id, eva.id, { done: true }).next;
      const nextPlants = store.updateTask(plants.id, eva.id, { done: true }).next;
      return { next: next.id, third: third.id, nextPlants: nextPlants.id };
    });
    assert.equal(taskRow(made.third).due_date, addDays(taskRow(repeating.id).due_date, 14), 'a week after a week');
    assert.ok(onDisk(file));

    const { removed } = removeFor(eva, items);
    assert.deepEqual(keysOf(removed), keysOf(items));
    allGone(eva, items);
    for (const id of [made.next, made.third, made.nextPlants]) assert.equal(taskRow(id), undefined, 'its repeats too');
    assert.equal(get('SELECT COUNT(*) AS n FROM tasks_tasks WHERE list_id = ?', list.id).n, 0, 'nothing left in its list');
    assert.equal(onDisk(file), false, 'the file of one in the trash, from the disk');
    assert.equal(accountState(eva), before);
  });

  test(`${example}: in each of the five languages, every text from that language's catalog`, () => {
    const keys = Object.keys(CATALOGS.es).filter((key) => key.startsWith(`sample.${example}.`) || key.startsWith('sample.home.'));
    for (const lang of LANGS) {
      for (const key of keys) assert.ok(String(CATALOGS[lang][key] ?? '').trim(), `${lang}.json has ${key}`);
    }
    for (const lang of LANGS) {
      const user = person({ locale: lang });
      const { items } = seedFor(user, example, lang);
      const group = groupNamed(user, text(lang, example, 'group'));
      const list = listNamed(user, text(lang, example, 'list'));
      assert.ok(group && list, `${lang}: the group and the list`);
      assert.equal(list.group_id, group.id);
      const tasks = tasksOf(list.id);
      assert.deepEqual(tasks.map((task) => task.title), story.tasks.map((key) => text(lang, example, `task.${key}`)), `${lang}: its list`);
      assert.deepEqual(tasks.map((task) => task.notes).filter(Boolean),
        Object.values(story.notes).map((key) => text(lang, example, `task.${key}`)));
      assert.deepEqual(stepsOf(tasks[4].id).map((s) => s.title), story.steps.map((key) => text(lang, example, `task.${key}`)));
      // The starter lists of an account of that language, found by their names.
      const t = CATALOGS[lang];
      const chores = listNamed(user, t['seed.lists.chores']);
      const shopping = listNamed(user, t['seed.lists.shopping']);
      assert.deepEqual(tasksOf(chores.id).map((task) => task.title), [t['sample.home.plants'], t['sample.home.laundry']]);
      assert.deepEqual(tasksOf(shopping.id).map((task) => task.title), ITEMS.map((key) => t[`sample.home.item.${key}`]));
      assert.ok(tasksOf(shopping.id).every((task) => task.item_category_id != null), `${lang}: each in a section`);
      assert.equal(items.length, 18, `${lang}: no list made again`);
      assert.deepEqual(keysOf(removeFor(user, items).removed), keysOf(items));
      allGone(user, items);
    }

    // An account that started in English, seeded in Spanish: its starter lists are still found.
    const finn = person({ locale: 'en' });
    const { items } = seedFor(finn, example, 'es');
    assert.equal(items.length, 18);
    assert.equal(tasksOf(listNamed(finn, CATALOGS.en['seed.lists.chores']).id).length, 2);
    assert.equal(tasksOf(listNamed(finn, CATALOGS.en['seed.lists.shopping']).id).length, 6);
  });
}

test('two accounts at once, one with each example: neither sees nor touches the other\'s', () => {
  const gala = person();
  const hugo = person();
  const first = seedFor(gala, 'cafe');
  const second = seedFor(hugo, 'app');
  const hugoTasks = ids(second.items, 'task');
  assert.equal(ids(first.items, 'task').some((id) => hugoTasks.includes(id)), false);
  for (const id of hugoTasks) assert.equal(get('SELECT owner_id FROM lists l JOIN tasks_tasks t ON t.list_id = l.id WHERE t.id = ?', id).owner_id, hugo.id);
  assert.equal(store.getWorkspace(gala.id).lists.some((l) => l.name === text('es', 'app', 'list')), false);

  // Someone else's items, given with gala's id, take nothing of hugo's.
  const state = accountState(hugo);
  removeFor(gala, second.items);
  assert.equal(accountState(hugo), state);

  assert.deepEqual(keysOf(removeFor(gala, first.items).removed), keysOf(first.items));
  allGone(gala, first.items);
  assert.equal(accountState(hugo), state, 'gala\'s going leaves hugo\'s as it was');
  assert.deepEqual(keysOf(removeFor(hugo, second.items).removed), keysOf(second.items));
  allGone(hugo, second.items);
});

test('a starter list gone, renamed or shared is made for the example, recorded and taken away', () => {
  const es = CATALOGS.es;

  // Home and its lists in the trash: a Home group and both lists made, in Spanish, set up as the starter ones.
  const ines = person();
  as(ines, () => store.trashGroup(groupNamed(ines, es['seed.groups.home']), ines.id));
  const trashed = accountState(ines);
  const { items } = seedFor(ines, 'app');
  assert.equal(items.length, 21, 'the example\'s, and a group and two lists more');
  const madeHome = get('SELECT * FROM list_groups WHERE user_id = ? AND name = ? AND deleted_at IS NULL', ines.id, es['seed.groups.home']);
  const chores = listNamed(ines, es['seed.lists.chores']);
  const shopping = listNamed(ines, es['seed.lists.shopping']);
  assert.equal(chores.group_id, madeHome.id);
  assert.equal(shopping.group_id, madeHome.id);
  assert.deepEqual(ids(items, 'group').sort(), [sampleGroup(ines, 'app').id, madeHome.id].sort());
  assert.ok(ids(items, 'list').includes(chores.id) && ids(items, 'list').includes(shopping.id));
  assert.equal(JSON.parse(shopping.settings).group_by_item_category, true, 'set up for the shopping');
  assert.ok(get('SELECT COUNT(*) AS n FROM item_categories WHERE list_id = ?', shopping.id).n > 5, 'with the supermarket\'s sections');
  assert.ok(tasksOf(shopping.id).every((task) => task.item_category_id != null), 'and each thing in one');
  assert.equal(tasksOf(chores.id).length, 2);
  assert.deepEqual(keysOf(removeFor(ines, items).removed), keysOf(items), 'all of it goes, what was made again too');
  assert.equal(accountState(ines), trashed, 'and the starter ones in the trash are as they were');

  // The chores renamed: a new one in the account's own Home, which stays.
  const juan = person();
  const ownChores = listNamed(juan, es['seed.lists.chores']);
  run('UPDATE lists SET name = ? WHERE id = ?', 'Limpieza', ownChores.id);
  const before = accountState(juan);
  const second = seedFor(juan, 'cafe');
  const madeChores = listNamed(juan, es['seed.lists.chores']);
  assert.equal(madeChores.group_id, groupNamed(juan, es['seed.groups.home']).id);
  assert.deepEqual(ids(second.items, 'list').sort(), [sampleList(juan, 'cafe').id, madeChores.id].sort());
  assert.equal(ids(second.items, 'group').length, 1, 'the Home group was the account\'s');
  assert.deepEqual(tasksOf(ownChores.id), []);
  assert.deepEqual(keysOf(removeFor(juan, second.items).removed), keysOf(second.items));
  assert.equal(accountState(juan), before);

  // The shopping shared with someone: the example doesn't land in their list.
  const kai = person();
  const lea = person();
  const shared = listNamed(kai, es['seed.lists.shopping']);
  run("INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'edit', 1)", shared.id, lea.id);
  const third = seedFor(kai, 'cafe');
  assert.deepEqual(tasksOf(shared.id), [], 'nothing in the shared one');
  const madeShopping = all('SELECT * FROM lists WHERE owner_id = ? AND name = ? AND deleted_at IS NULL', kai.id, es['seed.lists.shopping'])
    .find((l) => l.id !== shared.id);
  assert.equal(tasksOf(madeShopping.id).length, 6);
  assert.deepEqual(keysOf(removeFor(kai, third.items).removed), keysOf(third.items));
  assert.equal(listRow(madeShopping.id), undefined);
  assert.ok(listRow(shared.id), 'the shared one stays');
});

test('starter chores without My Day or dates: only those switched on, and off again on removing', () => {
  const es = CATALOGS.es;
  const mar = person();
  const chores = listNamed(mar, es['seed.lists.chores']);
  run('UPDATE lists SET settings = ? WHERE id = ?', JSON.stringify({ ...JSON.parse(chores.settings), in_my_day: false, show_due_dates: false }), chores.id);
  const before = accountState(mar);
  const { items } = seedFor(mar, 'cafe');
  assert.deepEqual(items.filter((entry) => entry.type === 'setting').map((entry) => entry.id).sort(),
    [`${chores.id}-in_my_day`, `${chores.id}-show_due_dates`]);
  const settings = JSON.parse(listNamed(mar, es['seed.lists.chores']).settings);
  assert.equal(settings.in_my_day, true);
  assert.equal(settings.show_due_dates, true);
  const [plants, laundry] = tasksOf(chores.id);
  assert.ok(plants.repeat_rule && plants.due_date, 'the repeat shows');
  assert.equal(laundry.my_day_date, todayFor(mar), 'and My Day');
  assert.deepEqual(keysOf(removeFor(mar, items).removed), keysOf(items));
  assert.equal(accountState(mar), before, 'the list as the person had it');

  // While something of theirs there goes by it now, the switch stays on.
  const ona = person();
  const onaChores = listNamed(ona, es['seed.lists.chores']);
  run('UPDATE lists SET settings = ? WHERE id = ?', JSON.stringify({ in_my_day: false }), onaChores.id);
  const second = seedFor(ona, 'app');
  const mine = as(ona, () => store.createTask(onaChores.id, ona.id, { title: 'Planchar', my_day: true }).id);
  removeFor(ona, second.items);
  assert.equal(JSON.parse(get('SELECT settings FROM lists WHERE id = ?', onaChores.id).settings).in_my_day, true);
  assert.ok(taskRow(mine), 'their own task in a starter list stays');
});

test('where 10:00 is still to come, the reminder waits to go out, and the phone is given it', async () => {
  const { upcomingReminders } = await import('../server/reminders.js');
  // Some zone of the fixed ones (UTC-12 … UTC+14) is always before 09:00 now.
  const hourIn = (zone) => Number(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  const zone = Array.from({ length: 27 }, (_, i) => i - 12).map((offset) => (offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`))
    .find((name) => hourIn(name) < 9);
  const quim = person({ tz: zone });
  const { items } = seedFor(quim, 'app');
  const first = taskRow(items.find((entry) => entry.type === 'task').id);
  const [y, m, d] = todayFor(quim).split('-').map(Number);
  const offset = -Number(zone.replace('Etc/GMT', '') || 0);
  assert.equal(first.remind_at, new Date(Date.UTC(y, m - 1, d, 10 - offset, 0)).toISOString(), `10:00 in ${zone}`);
  assert.ok(Date.parse(first.remind_at) > Date.now());
  assert.equal(first.reminded_at, null, 'still to go out');
  assert.deepEqual(upcomingReminders(quim.id).map((r) => r.id), [first.id]);
  removeFor(quim, items);
});

test('the example fits an account at its plan\'s cap of lists (Free)', () => {
  const pau = person();
  const max = suite.entitlements.limit(pau, 'lists.max');
  assert.ok(max > 0, 'Free has a cap of lists');
  const have = all('SELECT id FROM lists WHERE owner_id = ? AND deleted_at IS NULL', pau.id).length;
  for (let i = have; i < max; i += 1) run('INSERT INTO lists (owner_id, name) VALUES (?, ?)', pau.id, `Lista ${i}`);
  assert.throws(() => requireListRoom(pau), 'no room for one more by hand');
  for (const example of EXAMPLES) {
    const { items } = seedFor(pau, example);
    assert.equal(all('SELECT id FROM lists WHERE owner_id = ? AND deleted_at IS NULL', pau.id).length, max + 1);
    removeFor(pau, items);
  }
});

test('an example that isn\'t one is refused, and leaves nothing', () => {
  const rut = person();
  const before = accountState(rut);
  for (const example of ['shop', undefined, null, '', 'CAFE', 'toString', '__proto__']) {
    assert.throws(() => seedFor(rut, example), /unknown example/, String(example));
  }
  assert.equal(accountState(rut), before);
});
