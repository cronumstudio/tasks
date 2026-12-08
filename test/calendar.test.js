/**
 * Tasks on the calendar of Cronum Work (server/calendar.js).
 *
 * The calendar asks each module what someone has with a date between two days: Tasks answers
 * with the tasks due then, in the lists that person sees and no others, done ones as done. Run in
 * this process on a throwaway database of its own, never the install's: no server.
 *
 *   node --test test/calendar.test.js
 */
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checks, ROOT } from './checks.js';

// The database is opened when the first server module is imported: a fresh one.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-calendar-'));
process.env.DATA_DIR = DATA_DIR;
process.env.PORT = '0';
const load = (file) => import(pathToFileURL(path.join(ROOT, 'server', file)).href);

test('Tasks on the calendar of Cronum Work', (t) => checks(t, async ({ check }) => {
  const { database, run, get, createUser } = await load('db.js');
  const { calendar, REPEATS_PER_TASK } = await load('calendar.js');
  const { createModule } = await load('module.js');
  t.after(() => {
    database.db.close?.();
    // On Windows the file may take a moment to be released: a temporary directory left behind is no failure.
    try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* left for the system */ }
  });

  const me = createUser({ username: 'me' });
  const friend = createUser({ username: 'friend' });
  const stranger = createUser({ username: 'stranger' });
  const list = (owner, name, settings = {}) => Number(run(
    'INSERT INTO lists (owner_id, name, settings) VALUES (?, ?, ?)', owner.id, name, JSON.stringify(settings),
  ).lastInsertRowid);
  const task = (listId, title, due, { done = false, assigned = null, deleted = false } = {}) => Number(run(
    `INSERT INTO tasks_tasks (list_id, title, due_date, done, completed_at, assigned_to, deleted_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    listId, title, due, done ? 1 : 0, done ? '2026-11-02 10:00:00' : null, assigned, deleted ? '2026-11-02 10:00:00' : null, me.id,
  ).lastInsertRowid);

  const mine = list(me, 'Inbox');
  const shared = list(friend, 'Home', { assign_tasks: true });
  run("INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'edit', 1)", shared, me.id);
  const offered = list(friend, 'Offered');
  run("INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'edit', 0)", offered, me.id);
  const theirs = list(stranger, 'Secret');
  // Shared to look at only, and one shared to edit that doesn't assign tasks.
  const looking = list(friend, 'Look only', { assign_tasks: true });
  run("INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'view', 1)", looking, me.id);
  const plain = list(friend, 'No assigning');
  run("INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'edit', 1)", plain, me.id);

  const first = task(mine, 'First day', '2026-11-01');
  const last = task(mine, 'Last day', '2026-11-30');
  task(mine, 'Day before', '2026-10-31');
  task(mine, 'Day after', '2026-12-01');
  task(mine, 'No date', null);
  const finished = task(mine, 'Finished', '2026-11-10', { done: true });
  task(mine, 'Thrown away', '2026-11-10', { deleted: true });
  const sharedOne = task(shared, 'Shared, unassigned', '2026-11-05');
  const forMe = task(shared, 'Shared, for me', '2026-11-06', { assigned: me.id });
  const forFriend = task(shared, 'Shared, for friend', '2026-11-07', { assigned: friend.id });
  task(offered, 'Offered, not accepted', '2026-11-08');
  task(theirs, 'Their secret', '2026-11-09');
  const lookedAt = task(looking, 'Look only, unassigned', '2026-11-11');
  const lookedForMe = task(looking, 'Look only, for me', '2026-11-11', { assigned: me.id });
  const oldAssignment = task(plain, 'No assigning, an old assignment', '2026-11-12', { assigned: friend.id });
  run('INSERT INTO subtasks (task_id, title, sort_order) VALUES (?, ?, 0)', first, 'A step');

  const user = get('SELECT * FROM users WHERE id = ?', me.id);
  const items = await calendar.range(user, { from: '2026-11-01', to: '2026-11-30' });
  const byId = new Map(items.map((item) => [item.id, item]));
  const titles = items.map((item) => item.title);

  check('createModule() hands the calendar to the host, next to its cards',
    createModule().calendar === calendar && typeof calendar.range === 'function');
  check('Both ends of the range are in, the days around them are not',
    byId.has(first) && byId.has(last) && !titles.includes('Day before') && !titles.includes('Day after'), titles.join(', '));
  check('Tasks of a list shared with them and accepted are there; a stranger’s, or one only offered, are not',
    byId.has(sharedOne) && byId.has(forMe) && byId.has(forFriend)
    && !titles.includes('Their secret') && !titles.includes('Offered, not accepted'), titles.join(', '));
  check('Done ones come as done, the rest as open; the trash, tasks without a date and steps do not',
    byId.get(finished)?.state === 'done' && byId.get(first)?.state === 'open'
    && !titles.includes('Thrown away') && !titles.includes('No date') && !titles.includes('A step'), JSON.stringify(items));
  check('Each one, a day long, with its list, its link and its id',
    JSON.stringify(byId.get(sharedOne)) === JSON.stringify({
      type: 'task', id: sharedOne, title: 'Shared, unassigned', start: '2026-11-05', end: '2026-11-05',
      state: 'open', where: 'Home', url: `?list=${shared}&task=${sharedOne}`, mine: true,
    }), JSON.stringify(byId.get(sharedOne)));
  check('Mine: assigned to them or to nobody, not someone else’s',
    byId.get(forMe)?.mine === true && byId.get(sharedOne)?.mine === true && byId.get(forFriend)?.mine === false);
  check('…to nobody only where they may edit: a list they only look at gives them what is assigned to them, no more',
    byId.get(lookedAt)?.mine === false && byId.get(lookedForMe)?.mine === true, JSON.stringify([byId.get(lookedAt), byId.get(lookedForMe)]));
  check('…and where a list doesn’t assign tasks, an old assignment is nobody’s, as the daily summary counts it',
    byId.get(oldAssignment)?.mine === true, JSON.stringify(byId.get(oldAssignment)));
  check('In order of the day they are due', items.every((item, at) => !at || items[at - 1].start <= item.start),
    items.map((item) => item.start).join(', '));

  const one = await calendar.range(user, { from: '2026-11-10', to: '2026-11-10' });
  check('A range of a single day', one.length === 1 && one[0].id === finished, JSON.stringify(one));

  const strangerSees = await calendar.range(get('SELECT * FROM users WHERE id = ?', stranger.id), { from: '2026-11-01', to: '2026-11-30' });
  check('The stranger sees only their own', strangerSees.map((item) => item.title).join() === 'Their secret', JSON.stringify(strangerSees));

  const nobody = createUser({ username: 'nobody' });
  check('Nothing there is nothing, not an error: no lists, an empty range, dates that are none',
    (await calendar.range(nobody, { from: '2026-11-01', to: '2026-11-30' })).length === 0
    && (await calendar.range(user, { from: '2027-01-01', to: '2027-01-31' })).length === 0
    && (await calendar.range(user, { from: '2026-11-30', to: '2026-11-01' })).length === 0
    && (await calendar.range(user, { from: 'soon', to: '2026-11-30' })).length === 0);

  // Tasks that repeat: the next of each chain is a task, the days after it come as `repeat`.
  const repeating = list(me, 'Routines');
  const repeats = (listId, title, due, rule, { done = false } = {}) => {
    const id = task(listId, title, due, { done });
    run('UPDATE tasks_tasks SET repeat_rule = ? WHERE id = ?', JSON.stringify(rule), id);
    return id;
  };
  const gym = repeats(repeating, 'Gym', '2026-11-16', { every: 'week', interval: 1, days: [1, 4], from: 'due' });
  const rent = repeats(repeating, 'Rent', '2026-10-31', { every: 'month', interval: 1, day: 31, from: 'due' });
  repeats(repeating, 'Water the plants', '2026-11-14', { every: 'day', interval: 3, from: 'done' });
  repeats(repeating, 'Done already', '2026-11-13', { every: 'day', interval: 1, from: 'due' }, { done: true });
  repeats(theirs, 'Their routine', '2026-11-13', { every: 'day', interval: 1, from: 'due' });
  const today = '2026-11-12';
  const comingOf = (got, title) => got.filter((item) => item.type === 'repeat' && item.title === title).map((item) => item.start);

  const november = await calendar.range(user, { from: '2026-11-01', to: '2026-11-30', today });
  check('A weekly one on Mondays and Thursdays: the task on its day, the days after it as repeats',
    november.some((item) => item.type === 'task' && item.id === gym && item.start === '2026-11-16')
    && comingOf(november, 'Gym').join() === '2026-11-19,2026-11-23,2026-11-26,2026-11-30', comingOf(november, 'Gym').join());
  check('Each day ahead: open, its own id, and the task’s title, list, link and whose it is',
    JSON.stringify(november.find((item) => item.id === `${gym}-2026-11-19`)) === JSON.stringify({
      type: 'repeat', id: `${gym}-2026-11-19`, title: 'Gym', start: '2026-11-19', end: '2026-11-19',
      state: 'open', where: 'Routines', url: `?list=${repeating}&task=${gym}`, mine: true,
    }), JSON.stringify(november.find((item) => item.id === `${gym}-2026-11-19`)));
  check('Late, it skips what it left behind: none on today or earlier, the next after today',
    comingOf(november, 'Rent').join() === '2026-11-30', comingOf(november, 'Rent').join());
  check('Counted from completion, a done one, or someone else’s list: no days ahead',
    !comingOf(november, 'Water the plants').length && !comingOf(november, 'Done already').length
    && !comingOf(november, 'Their routine').length, november.filter((item) => item.type === 'repeat').map((item) => item.title).join());
  check('Still in order of the day, the repeats among the tasks', november.every((item, at) => !at || november[at - 1].start <= item.start),
    november.map((item) => item.start).join(', '));

  const winter = await calendar.range(user, { from: '2026-12-01', to: '2027-02-28', today });
  check('Monthly on the 31st: on the last day of the shorter months, as Tasks does',
    comingOf(winter, 'Rent').join() === '2026-12-31,2027-01-31,2027-02-28', comingOf(winter, 'Rent').join());
  check('A range ahead starts where it starts', comingOf(winter, 'Gym')[0] === '2026-12-03', comingOf(winter, 'Gym').join());
  check('A range all before today has no days ahead',
    !(await calendar.range(user, { from: '2026-11-01', to: '2026-11-12', today })).some((item) => item.type === 'repeat'));

  repeats(repeating, 'Every day', '2026-11-13', { every: 'day', interval: 1, from: 'due' });
  const year = await calendar.range(user, { from: '2026-11-13', to: '2027-11-13', today });
  const daily = comingOf(year, 'Every day');
  check('A daily one fills the year once, each day once, and no more than its cap',
    daily.length === 365 && new Set(daily).size === daily.length && daily.length <= REPEATS_PER_TASK
    && daily[0] === '2026-11-14' && daily.at(-1) === '2027-11-13', `${daily.length}: ${daily[0]} … ${daily.at(-1)}`);
}));
