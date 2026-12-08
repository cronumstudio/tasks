/**
 * The assistant's tools and the daily summary, as 1.158.0 left them.
 *
 * Run in this process on a throwaway database of its own, never the install's: no server. The
 * suite's push is a stand-in that keeps what would be sent.
 *
 *   node --test test/mcp-tools-day.test.js
 */
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checks, ROOT } from './checks.js';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-mcp-day-'));
process.env.DATA_DIR = DATA_DIR;
process.env.PORT = '0';
const load = (file) => import(pathToFileURL(path.join(ROOT, 'server', file)).href);

const TODAY = '2026-11-04';

test('The assistant’s tools and the daily summary', (t) => checks(t, async ({ check }) => {
  const { database, run, get, createUser } = await load('db.js');
  const { day, DAY_LIMIT } = await load('day.js');
  const { createModule } = await load('module.js');
  const { updateTask } = await load('store.js');
  const { cards } = await load('cards.js');
  const { api } = await load('api.js');
  const { suite } = await load('platform.js');
  const { flushPending } = await load('notify.js');
  const { notifyShare } = await load('notify.js');
  t.after(() => {
    database.db.close?.();
    try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* left for the system */ }
  });

  // What would go to people's devices: every device in Spanish, one per person.
  const sent = [];
  suite.push = {
    subscriptionsOf: (ids) => ids.map((id) => ({ id, user_id: id, endpoint: `https://push.example/${id}`, lang: 'es' })),
    deliver: async (subscriptions, payload) => { sent.push({ to: subscriptions.map((s) => s.user_id), ...payload }); return []; },
  };

  const person = (username) => get('SELECT * FROM users WHERE id = ?', createUser({ username, display_name: username }).id);
  const ana = person('ana');
  const bob = person('bob');
  const list = (owner, name, settings = {}) => Number(run('INSERT INTO lists (owner_id, name, settings) VALUES (?, ?, ?)',
    owner.id, name, JSON.stringify(settings)).lastInsertRowid);
  const share = (listId, user, permission = 'edit') => run(
    'INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, ?, 1)', listId, user.id, permission);
  const task = (listId, title, { due = null, done = false, by = ana, assigned = null } = {}) => Number(run(
    `INSERT INTO tasks_tasks (list_id, title, due_date, done, completed_at, assigned_to, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    listId, title, due, done ? 1 : 0, done ? '2026-11-03T09:00:00.000Z' : null, assigned, by.id, by.id,
  ).lastInsertRowid);
  const { mcp } = createModule();
  const tool = (name) => mcp.tools.find((x) => x.name === name);
  const call = async (user, name, args) => {
    try {
      const out = await tool(name).handler(user, args);
      return { text: out.content?.[0]?.text ?? '', isError: Boolean(out.isError) };
    } catch (error) {
      return { text: mcp.describeError(error) ?? String(error?.message), isError: true };
    }
  };

  /* -------------------------------- the plan gate ------------------------------- */
  check('every tool needs the plan’s mcp feature, asked by the suite before it runs, and none asks it again',
    mcp.tools.every((x) => x.feature === 'mcp') && typeof mcp.recordChange === 'function'
    && !/requirePlan|requireListRoom|entitlements\.require/.test(String(tool('list_lists').handler)));

  /* ------------------------------- create_list emoji -------------------------- */
  const made = await call(ana, 'create_list', { name: 'Coders', icon: '👩‍💻 and more' });
  const coders = get("SELECT * FROM lists WHERE owner_id = ? AND name = 'Coders'", ana.id);
  check('create_list keeps a composed emoji whole, not its first four characters',
    !made.isError && coders?.icon === '👩‍💻', JSON.stringify([made, coders?.icon]));
  const tooLong = await call(ana, 'create_list', { name: 'Family', icon: '👨‍👩‍👧‍👦', group: 'Made on the way' });
  check('…an emoji longer than the app’s 8 characters is refused, as the app does, with no group left behind',
    tooLong.isError && /emoji/.test(tooLong.text)
    && !get("SELECT 1 FROM list_groups WHERE user_id = ? AND name = 'Made on the way'", ana.id), tooLong.text);
  await call(ana, 'manage_item_category', { list: String(coders.id), action: 'create', name: 'Spain', icon: '🇪🇸' });
  await call(ana, 'manage_item_category', { list: String(coders.id), action: 'create', name: 'Labels' });
  await call(ana, 'manage_item_category', { list: String(coders.id), action: 'rename', name: 'Labels', icon: '🏳️‍🌈' });
  const icons = Object.fromEntries(database.db.prepare('SELECT name, icon FROM item_categories WHERE list_id = ?').all(coders.id)
    .map((c) => [c.name, c.icon]));
  check('…and so does manage_item_category, creating and changing one (a flag, a default, a composed one)',
    icons.Spain === '🇪🇸' && icons.Labels === '🏳️‍🌈', JSON.stringify(icons));

  /* ------------------------------- templates by an editor --------------------- */
  const hers = list(ana, 'Hardware');
  share(hers, bob);
  const byEditor = await call(bob, 'apply_category_template', { list: String(hers), template: 'hardware' });
  const settingsOf = (id) => JSON.parse(get('SELECT settings FROM lists WHERE id = ?', id).settings || '{}');
  check('an editor adds a template’s categories but leaves the owner’s setting, and hears that she can group it',
    !byEditor.isError && settingsOf(hers).group_by_item_category !== true && /only its owner, ana/.test(byEditor.text)
    && Number(get('SELECT COUNT(*) AS n FROM item_categories WHERE list_id = ?', hers).n) > 0, byEditor.text);
  const byOwner = await call(ana, 'apply_category_template', { list: String(hers), template: 'hardware' });
  check('…the owner applying it groups the list, as before', settingsOf(hers).group_by_item_category === true
    && /now grouped/.test(byOwner.text), byOwner.text);

  /* ------------------------- the daily summary and lists to look at ------------------------ */
  const busy = person('busy');
  const pile = list(busy, 'Pile');
  for (let n = 0; n < 230; n++) task(pile, `Overdue ${n}`, { due: '2026-10-01', by: busy });
  const todays = [task(pile, 'Today 1', { due: TODAY, by: busy }), task(pile, 'Today 2', { due: TODAY, by: busy }),
    task(pile, 'Today 3', { due: TODAY, by: busy })];
  const agenda = await day.agenda(busy, { today: TODAY });
  check('with 230 overdue and 3 for today, today’s are all there, with the oldest 200 overdue',
    todays.every((id) => agenda.some((item) => item.id === id && item.date === TODAY))
    && agenda.filter((item) => item.date < TODAY).length === DAY_LIMIT && agenda.length === DAY_LIMIT + 3,
    `${agenda.length} items, ${agenda.filter((item) => item.date === TODAY).length} today`);
  check('…a list, as an older host takes it, when no limit is asked', Array.isArray(agenda));
  // suite-core ≥ 0.280.0 passes `limit`, and takes { items, overdueTotal }.
  const limited = await day.agenda(busy, { today: TODAY, limit: 50 });
  check('With the host’s limit: the oldest 50 overdue, today’s besides, and how many are overdue in all',
    !Array.isArray(limited) && limited.overdueTotal === 230 && limited.items.length === 53
    && limited.items.filter((item) => item.date === TODAY).length === 3, JSON.stringify({ n: limited.items?.length, total: limited.overdueTotal }));
  const fewer = await createModule().day.agenda(ana, { today: TODAY, limit: 200 });
  check('…a few overdue are counted too, and nothing is { items: [], overdueTotal: 0 }',
    fewer.overdueTotal === 0 && Array.isArray(fewer.items)
    && JSON.stringify(await day.agenda(person('empty'), { today: TODAY, limit: 200 })) === '{"items":[],"overdueTotal":0}');
  check('done and the calendar keep to the host’s limit',
    (await day.done(busy, { day: TODAY, limit: 5 })).length === 0
    && (await createModule().calendar.range(busy, { from: '2026-10-01', to: TODAY, today: TODAY, limit: 7 })).length === 7);

  /* --------------------------- start's host jobs --------------------------- */
  const guarded = [];
  const stop = createModule().start({
    failed: (name) => (err) => guarded.push(['failed', name, err?.message]),
    safely: (name, fn) => { guarded.push(['safely', name]); return () => { try { fn(); } catch { /* reported */ } }; },
  });
  await stop();
  check('start takes the host’s safely for its clean-ups (suite-core ≥ 0.282.0)',
    guarded.filter(([kind]) => kind === 'safely').map(([, name]) => name).join() === 'My Day clean-up,attachment sweep', JSON.stringify(guarded));

  const looked = list(ana, 'Looked at', { assign_tasks: true });
  share(looked, bob, 'view');
  const unassigned = task(looked, 'Nobody’s', { due: TODAY });
  const forBob = task(looked, 'For Bob', { due: TODAY, assigned: bob.id });
  const bobsDay = await day.agenda(bob, { today: TODAY });
  check('a list one only looks at gives them what is assigned to them, not its unassigned tasks',
    bobsDay.some((item) => item.id === forBob) && !bobsDay.some((item) => item.id === unassigned), JSON.stringify(bobsDay));
  const bobsCalendar = await createModule().calendar.range(bob, { from: TODAY, to: TODAY, today: TODAY });
  check('…and the calendar counts it the same way',
    bobsCalendar.find((item) => item.id === unassigned)?.mine === false && bobsCalendar.find((item) => item.id === forBob)?.mine === true,
    JSON.stringify(bobsCalendar));

  /* ------------------------------- what a task allows ------------------------- */
  const asked = (user, id) => {
    const found = api.match('GET', `/api/tasks/${id}`);
    const res = { writeHead(status) { this.status = status; }, end(body) { this.body = body; } };
    found.handler({ user, params: found.params, res, query: new URLSearchParams(), req: { headers: {} } });
    return { status: res.status, data: JSON.parse(res.body) };
  };
  check('GET /api/tasks/:id says what the person may do with it',
    asked(bob, unassigned).data.permission === 'view' && asked(ana, unassigned).data.permission === 'owner'
    && asked(bob, task(hers, 'Shared to edit')).data.permission === 'edit'
    && asked(ana, unassigned).data.title === 'Nobody’s',
    JSON.stringify(asked(bob, unassigned).data).slice(0, 200));

  /* ------------------------------- completing again ---------------------------- */
  const together = task(hers, 'Done together');
  updateTask(together, ana.id, { done: true });
  await flushPending();
  const told = sent.filter((x) => x.tag === `lista-${hers}`).length;
  cards.task.complete(bob, together, true);
  updateTask(together, bob.id, { done: true });
  await flushPending();
  const row = get('SELECT updated_by, done FROM tasks_tasks WHERE id = ?', together);
  check('completing again what is done tells nobody a second time; from its link, it isn’t even touched',
    told === 1 && sent.filter((x) => x.tag === `lista-${hers}`).length === 1, JSON.stringify(sent.map((x) => x.tag)));
  const linked = task(hers, 'Linked, done by Ana');
  updateTask(linked, ana.id, { done: true });
  cards.task.complete(bob, linked, true);
  check('…and the task keeps who completed it', get('SELECT updated_by FROM tasks_tasks WHERE id = ?', linked).updated_by === ana.id
    && row.done === 1);
  cards.task.complete(bob, linked, false);
  check('…while unticking it from its link still does', get('SELECT done FROM tasks_tasks WHERE id = ?', linked).done === 0);

  /* ------------------------------- lists one may add to ------------------------ */
  const places = cards.task.places(bob);
  check('the lists one may add to, in one go: theirs, and the ones shared to edit, not to look at',
    places.some((p) => p.id === hers) && !places.some((p) => p.id === looked), JSON.stringify(places));

  /* -------------------------------- the notice of a shared list ---------------- */
  const invited = list(ana, 'Groceries');
  run('INSERT INTO list_shares (list_id, user_id, permission, accepted) VALUES (?, ?, \'edit\', 0)', invited, bob.id);
  await notifyShare(invited, bob.id, ana.id);
  const notice = sent.find((x) => x.tag === `share-tasks-${invited}`);
  check('the notice of a list shared reads as in the other modules, with its own tag per list',
    notice?.title === 'Compartido contigo'
    && notice.body === 'ana te ha compartido la lista «Groceries». Ábrela para aceptarla o rechazarla.'
    && JSON.stringify(notice.to) === JSON.stringify([bob.id]), JSON.stringify(notice));
}));
