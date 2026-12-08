/**
 * Tasks in the daily summary of Cronum Work (server/day.js).
 *
 * In the morning the host asks each module what someone has to do today, and in the evening what
 * they did: Tasks answers with what My Day shows of theirs (overdue, due today, marked for today)
 * and with the tasks they completed on their day, read in their zone. Run in this process on a
 * throwaway database of its own, never the install's: no server.
 *
 *   node --test test/day.test.js
 */
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checks, ROOT } from './checks.js';

// The database is opened when the first server module is imported: a fresh one.
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-day-'));
process.env.DATA_DIR = DATA_DIR;
process.env.PORT = '0';
const load = (file) => import(pathToFileURL(path.join(ROOT, 'server', file)).href);

const TODAY = '2026-11-04';

test('Tasks in the daily summary of Cronum Work', (t) => checks(t, async ({ check }) => {
  const { database, run, get, createUser } = await load('db.js');
  const { day, DAY_LIMIT } = await load('day.js');
  const { createModule } = await load('module.js');
  const { updateTask } = await load('store.js');
  const { inZoneOf } = await load('suite/time.js');
  /** A part of the summary as the host asks it: in the person's zone (suite-core day.js). */
  const asked = (part, user, args) => inZoneOf(user, () => createModule().day[part](user, args));
  t.after(() => {
    database.db.close?.();
    // On Windows the file may take a moment to be released: a temporary directory left behind is no failure.
    try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* left for the system */ }
  });

  const person = (username, tz) => {
    const { id } = createUser({ username });
    if (tz) run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({ tz }), id);
    return get('SELECT * FROM users WHERE id = ?', id);
  };
  const me = person('me', 'Europe/Madrid');
  const friend = person('friend', 'Europe/Madrid');
  const stranger = person('stranger');
  const list = (owner, name, settings = {}) => Number(run('INSERT INTO lists (owner_id, name, settings) VALUES (?, ?, ?)',
    owner.id, name, JSON.stringify(settings)).lastInsertRowid);
  const share = (listId, user, accepted = 1) => run(
    "INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, 'edit', ?)", listId, user.id, accepted);
  const task = (listId, title, {
    due = null, myDay = null, done = false, completedAt = null, by = me, assigned = null, deleted = false,
  } = {}) => Number(run(
    `INSERT INTO tasks_tasks (list_id, title, due_date, my_day_date, done, completed_at, assigned_to, deleted_at,
                              created_by, updated_by, completed_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    listId, title, due, myDay, done ? 1 : 0, completedAt, assigned, deleted ? '2026-11-02 10:00:00' : null, by.id, by.id,
    done ? by.id : null,
  ).lastInsertRowid);

  const inbox = list(me, 'Inbox');
  const shopping = list(me, 'Shopping', { in_my_day: false });
  const noCarry = list(me, 'No carry', { carry_over: false });
  const loose = list(me, 'Loose', { assign_tasks: false });
  const home = list(friend, 'Home', { assign_tasks: true });
  share(home, me);
  const offered = list(friend, 'Offered');
  share(offered, me, 0);
  const secret = list(stranger, 'Secret');

  /* --------------------------------- agenda -------------------------------- */

  const ids = {
    ancient: task(inbox, 'Long overdue', { due: '2026-09-01' }),
    dueToday: task(inbox, 'Due today', { due: TODAY }),
    planned: task(inbox, 'Planned', { myDay: TODAY }),
    plannedLater: task(inbox, 'Planned, due later', { myDay: TODAY, due: '2026-11-20' }),
    plannedLate: task(inbox, 'Planned and late', { myDay: TODAY, due: '2026-11-01' }),
    carried: task(inbox, 'Carried from yesterday', { myDay: '2026-11-03' }),
    sharedOne: task(home, 'Shared, unassigned', { due: TODAY, by: friend }),
    forMe: task(home, 'Shared, for me', { due: '2026-11-02', assigned: me.id, by: friend }),
    oldAssignment: task(loose, 'Kept assignment', { due: TODAY, assigned: friend.id }),
  };
  task(inbox, 'Due tomorrow', { due: '2026-11-05' });
  task(inbox, 'Planned for tomorrow', { myDay: '2026-11-05' });
  task(noCarry, 'Not carried', { myDay: '2026-11-03' });
  task(inbox, 'Done already', { due: TODAY, done: true, completedAt: '2026-11-03T09:00:00.000Z' });
  task(inbox, 'Thrown away', { due: TODAY, deleted: true });
  task(shopping, 'Milk', { due: TODAY });
  task(home, 'Shared, for friend', { due: TODAY, assigned: friend.id, by: friend });
  task(offered, 'Offered, not accepted', { due: TODAY, by: friend });
  task(secret, 'Their secret', { due: TODAY, by: stranger });
  run('INSERT INTO subtasks (task_id, title, sort_order) VALUES (?, ?, 0)', ids.dueToday, 'A step');

  const agenda = await asked('agenda', me, { today: TODAY });
  const byId = new Map(agenda.map((item) => [item.id, item]));
  const titles = agenda.map((item) => item.title);

  check('createModule() hands the host a daily summary: agenda and done',
    typeof createModule().day?.agenda === 'function' && typeof createModule().day?.done === 'function');
  check('What is due today and everything overdue, however old; not tomorrow',
    byId.get(ids.dueToday)?.date === TODAY && byId.get(ids.ancient)?.date === '2026-09-01'
    && !titles.includes('Due tomorrow') && !titles.includes('Planned for tomorrow'), titles.join(', '));
  check('Each one with its list, its link and its id, mine',
    JSON.stringify(byId.get(ids.dueToday)) === JSON.stringify({
      type: 'task', id: ids.dueToday, title: 'Due today', date: TODAY, where: 'Inbox',
      url: `?list=${inbox}&task=${ids.dueToday}`, mine: true,
    }), JSON.stringify(byId.get(ids.dueToday)));
  check('My Day: planned for today, dated today unless it is due earlier',
    byId.get(ids.planned)?.planned === true && byId.get(ids.planned)?.date === TODAY
    && byId.get(ids.plannedLater)?.planned === true && byId.get(ids.plannedLater)?.date === TODAY
    && byId.get(ids.plannedLate)?.planned === true && byId.get(ids.plannedLate)?.date === '2026-11-01'
    && !('planned' in byId.get(ids.dueToday)), JSON.stringify(agenda.filter((item) => item.planned)));
  check('A mark of yesterday is today’s where the list carries it over, and gone where it doesn’t',
    byId.get(ids.carried)?.planned === true && byId.get(ids.carried)?.date === TODAY && !titles.includes('Not carried'),
    titles.join(', '));
  check('…and reading it moves nothing: the mark still has its day',
    get('SELECT my_day_date FROM tasks_tasks WHERE id = ?', ids.carried).my_day_date === '2026-11-03');
  check('Only open ones: not done, not in the trash, no steps',
    !titles.includes('Done already') && !titles.includes('Thrown away') && !titles.includes('A step'), titles.join(', '));
  check('Only the lists in My Day: one kept out of it stays out', !titles.includes('Milk'), titles.join(', '));
  check('A shared list: unassigned and for them, not someone else’s',
    byId.has(ids.sharedOne) && byId.has(ids.forMe) && !titles.includes('Shared, for friend'), titles.join(', '));
  check('In a list that doesn’t assign, an old assignment is nobody’s', byId.has(ids.oldAssignment), titles.join(', '));
  check('Not a list only offered, nor a stranger’s',
    !titles.includes('Offered, not accepted') && !titles.includes('Their secret'), titles.join(', '));
  check('The oldest first', agenda.every((item, at) => !at || agenda[at - 1].date <= item.date),
    agenda.map((item) => item.date).join(', '));
  check('Every one with a date on or before today', agenda.every((item) => item.date <= TODAY));

  const busy = person('busy');
  const pile = list(busy, 'Pile');
  for (let n = 0; n < DAY_LIMIT + 5; n++) task(pile, `Overdue ${n}`, { due: n < 5 ? '2026-01-01' : '2026-10-01', by: busy });
  const capped = await day.agenda(busy, { today: TODAY });
  check(`At most ${DAY_LIMIT}, the oldest kept`,
    capped.length === DAY_LIMIT && capped.slice(0, 5).every((item) => item.date === '2026-01-01'), String(capped.length));

  check('Nothing there is nothing, not an error: no lists, a day that is none',
    (await day.agenda(person('nobody'), { today: TODAY })).length === 0
    && (await day.agenda(me, { today: 'today' })).length === 0
    && (await day.agenda(me, {})).length === 0);

  /* ---------------------------------- done --------------------------------- */

  // Madrid is UTC+1 in November: its 4th runs from 23:00 UTC on the 3rd to 23:00 UTC on the 4th.
  const did = {
    justAfterMidnight: task(inbox, 'Just after midnight', { done: true, completedAt: '2026-11-03T23:30:00.000Z' }),
    evening: task(inbox, 'Late evening', { done: true, completedAt: '2026-11-04T22:30:00.000Z' }),
    oldStamp: task(inbox, 'Old stamp', { done: true, completedAt: '2026-11-04 10:00:00' }),
    sharedByMe: task(home, 'Shared, done by me', { done: true, completedAt: '2026-11-04T12:00:00.000Z', assigned: me.id }),
  };
  task(inbox, 'Before midnight', { done: true, completedAt: '2026-11-03T22:30:00.000Z' });
  task(inbox, 'Past midnight here', { done: true, completedAt: '2026-11-04T23:30:00.000Z' });
  task(home, 'Done by friend', { done: true, completedAt: '2026-11-04T12:00:00.000Z', by: friend });
  task(home, 'Mine, done by friend', { done: true, completedAt: '2026-11-04T12:30:00.000Z', by: friend, assigned: me.id });
  task(inbox, 'Done, then thrown away', { done: true, completedAt: '2026-11-04T12:00:00.000Z', deleted: true });
  task(secret, 'Done where I no longer am', { done: true, completedAt: '2026-11-04T12:00:00.000Z' });

  const done = await asked('done', me, { day: TODAY });
  const doneTitles = done.map((item) => item.title);
  const doneById = new Map(done.map((item) => [item.id, item]));

  check('What they completed on their day, in their zone: not the UTC date of the stamp',
    doneById.has(did.justAfterMidnight) && doneById.has(did.evening)
    && !doneTitles.includes('Before midnight') && !doneTitles.includes('Past midnight here'), doneTitles.join(', '));
  check('Each one with the instant it was completed, its list and its link',
    JSON.stringify(doneById.get(did.evening)) === JSON.stringify({
      type: 'task', id: did.evening, title: 'Late evening', at: '2026-11-04T22:30:00.000Z', where: 'Inbox',
      url: `?list=${inbox}&task=${did.evening}`, kind: 'completed',
    }), JSON.stringify(doneById.get(did.evening)));
  check('An older stamp without a zone is UTC', doneById.get(did.oldStamp)?.at === '2026-11-04T10:00:00.000Z',
    JSON.stringify(doneById.get(did.oldStamp)));
  check('What they did in a shared list counts; what someone else completed doesn’t, even if it was theirs',
    doneById.has(did.sharedByMe) && !doneTitles.includes('Done by friend') && !doneTitles.includes('Mine, done by friend'),
    doneTitles.join(', '));
  // Completed by me, then a note added by my friend: still what I did.
  const noted = task(home, 'Done by me, noted by friend', { by: friend });
  updateTask(noted, me.id, { done: true });
  run("UPDATE tasks_tasks SET completed_at = '2026-11-04T13:00:00.000Z' WHERE id = ?", noted);
  updateTask(noted, friend.id, { notes: 'Bought the blue one' });
  check('Who completed it counts, not who touched it after: a note added later moves nothing',
    (await day.done(me, { day: TODAY })).some((item) => item.id === noted)
    && !(await day.done(friend, { day: TODAY })).some((item) => item.id === noted));

  check('Not the trash, nor a list they no longer see',
    !doneTitles.includes('Done, then thrown away') && !doneTitles.includes('Done where I no longer am'), doneTitles.join(', '));
  check('The latest first', done.every((item, at) => !at || done[at - 1].at >= item.at), done.map((item) => item.at).join(', '));

  const far = person('far', 'Pacific/Auckland');
  const farList = list(far, 'Far');
  // Auckland is UTC+13 in November: noon UTC on the 3rd is one in the morning of the 4th there.
  const early = task(farList, 'Early there', { done: true, completedAt: '2026-11-03T12:00:00.000Z', by: far });
  const farDone = await asked('done', far, { day: TODAY });
  check('Far ahead of UTC, the day starts on the day before in UTC',
    farDone.length === 1 && farDone[0].id === early, JSON.stringify(farDone));

  check('Nothing done is nothing, not an error',
    (await day.done(me, { day: '2026-10-01' })).length === 0 && (await day.done(me, { day: 'yesterday' })).length === 0
    && (await day.done(person('idle'), { day: TODAY })).length === 0);

  /* ------------------------- when a task became done ------------------------ */

  const again = task(inbox, 'Completed twice', { done: true, completedAt: '2026-11-01T09:00:00.000Z' });
  updateTask(again, me.id, { done: true });
  check('Completing again what is already done keeps when it was done',
    get('SELECT completed_at FROM tasks_tasks WHERE id = ?', again).completed_at === '2026-11-01T09:00:00.000Z');
  updateTask(again, me.id, { done: false });
  const reopened = get('SELECT done, completed_at FROM tasks_tasks WHERE id = ?', again);
  updateTask(again, me.id, { done: true });
  const redone = get('SELECT completed_at FROM tasks_tasks WHERE id = ?', again).completed_at;
  check('Reopened, it has no time; completed once more, it has the new one',
    reopened.done === 0 && reopened.completed_at === null && redone > '2026-11-01T09:00:00.000Z', `${JSON.stringify(reopened)} ${redone}`);
}));
