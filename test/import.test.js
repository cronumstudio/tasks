/**
 * Lists and tasks brought in from another app (POST /api/import, server/import.js), Microsoft To
 * Do first: the dry run, the real one with everything a task carries, an import made again, the
 * plan's ceiling of lists, the bundles refused, and a copy of the account that carries what came
 * in. On an install of its own, with a plans catalog whose Free allows five lists: whoever brings
 * many in is on Pro, as the most generous plan someone has is the one that counts.
 *
 *   node --test test/import.test.js
 */
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { startApp, client } from '../server/suite/tools/test-kit.mjs';
import { openZip } from '../server/suite/zip.js';
import { checks, SERVER, COOKIE_NAME } from './checks.js';

test('Import from another app', (t) => checks(t, async ({ check, section, started }) => {
  const PLANS = JSON.stringify({ free: { nombre: 'Free', 'lists.max': 5 }, pro: { nombre: 'Pro' } });
  const app = await startApp(SERVER, {
    prefix: 'tasks-import-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', PLANS },
  });
  t.after(() => app.stop());
  started('It starts with a plans catalog', app.down, app.log);

  const admin = client(app.base, { cookieName: COOKIE_NAME });
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  const person = async (username, { plan = null } = {}) => {
    await admin('POST', '/api/admin/users', { username, password: `${username}-secret-1`, display_name: username });
    const who = client(app.base, { cookieName: COOKIE_NAME });
    await who('POST', '/api/auth/login', { username, password: `${username}-secret-1` });
    who.id = (await who('GET', '/api/me')).data.user.id;
    if (plan) await admin('PUT', `/api/admin/users/${who.id}/plan`, { plan });
    return who;
  };
  const eva = await person('eva', { plan: 'pro' });
  // The server's database, read apart: what no route shows (the refs, a task's owner_since).
  const readDb = (fn) => {
    const db = new DatabaseSync(path.join(app.dataDir, 'tasks.db'), { readOnly: true });
    try { return fn(db); } finally { db.close(); }
  };
  const refsOf = (userId) => readDb((db) => db.prepare('SELECT * FROM tasks_import_refs WHERE user_id = ? ORDER BY id').all(userId));
  const workspace = async (who) => (await who('GET', '/api/bootstrap')).data;
  const tasksOf = async (who, listId) => (await who('GET', `/api/lists/${listId}/tasks`)).data;

  const NOTES = 'n'.repeat(12000);
  const LONG_TITLE = 't'.repeat(600);
  const WEEKLY = { every: 'week', interval: 1, days: [1, 3], from: 'due', until: '2027-06-30' };
  const shopping = {
    ref: 'list-compras-01',
    name: 'Compras',
    icon: '🛒',
    tasks: [
      { ref: 'task-leche-0001', title: 'Leche' },
      {
        ref: 'task-done-00001', title: 'Hecha con pasos', done: true, completed_at: '2026-11-20T10:00:00Z',
        created_at: '2026-01-02T09:00:00Z', important: true,
        steps: [{ title: 'Paso uno', done: true }, { title: 'Paso dos', done: false }, { title: '   ' }],
      },
      { ref: 'task-remind-001', title: 'Con aviso', due_date: '2026-12-01', remind_at: '2030-01-01T08:00:00Z' },
      { ref: 'task-remind-old', title: 'Aviso pasado', remind_at: '2026-01-01T08:00:00Z' },
      { ref: 'task-weekly-001', title: 'Semanal', due_date: '2026-11-30', repeat: WEEKLY },
      { ref: 'task-done-rep-1', title: 'Diaria hecha', done: true, completed_at: '2026-11-24T07:00:00Z', due_date: '2026-11-23', repeat: { every: 'day' } },
      { ref: 'task-notes-0001', title: 'Notas largas', notes: NOTES },
      { ref: 'task-badrep-001', title: 'Regla rara', due_date: '2026-12-02', repeat: { every: 'fortnight' } },
      { ref: 'task-long-title', title: LONG_TITLE, priority: 'none' },
    ],
  };
  const work = {
    ref: 'list-trabajo-1', name: 'Trabajo', icon: null,
    tasks: [{ ref: 'task-work-00001', title: 'Informe' }, { ref: 'task-work-00002', title: 'Llamar', important: true }],
  };
  const bundle = (lists, extra = {}) => ({
    source: 'microsoft-todo', import_id: 'run-0000000001', dry_run: false, group: { name: 'Microsoft To Do' }, lists, ...extra,
  });

  section('A dry run');
  const listsBefore = (await workspace(eva)).lists.length;
  const groupsBefore = (await eva('GET', '/api/groups')).data.length;
  const dry = await eva('POST', '/api/import', bundle([shopping, work], { dry_run: true }));
  check('A dry run answers what would be made: two lists, eleven tasks, two steps, two done, one rule left out',
    dry.status === 200 && dry.data.dry_run === true
    && JSON.stringify(dry.data.counts) === JSON.stringify({ lists: 2, tasks: 11, steps: 2, done: 2 })
    && JSON.stringify(dry.data.skipped) === JSON.stringify({ tasks: 0, trashed: 0, repeat: 1 }) && dry.data.limits === null
    && dry.data.room?.feature === 'lists.max' && dry.data.room.limit === null,
    JSON.stringify(dry.data));
  check('…with the group and the lists it would make, no ids yet, and no tasks',
    dry.data.group?.id === null && dry.data.group.name === 'Microsoft To Do' && dry.data.group.created === true
    && dry.data.lists.every((l) => l.id === null && l.created === true) && dry.data.tasks.length === 0,
    JSON.stringify([dry.data.group, dry.data.lists]));
  check('…and changes nothing', (await workspace(eva)).lists.length === listsBefore
    && (await eva('GET', '/api/groups')).data.length === groupsBefore && refsOf(eva.id).length === 0);

  section('The real one');
  const real = await eva('POST', '/api/import', bundle([shopping, work]));
  check('The import answers what it made: the group, two lists, eleven tasks with their ids',
    real.status === 200 && real.data.dry_run === false && real.data.group?.created === true && real.data.group.id > 0
    && real.data.lists.length === 2 && real.data.lists.every((l) => l.created && l.id > 0)
    && real.data.tasks.length === 11 && real.data.tasks.every((task) => task.id > 0)
    && JSON.stringify(real.data.counts) === JSON.stringify({ lists: 2, tasks: 11, steps: 2, done: 2 }),
    JSON.stringify(real.data).slice(0, 400));
  const groupId = real.data.group.id;
  const listId = real.data.lists[0].id;
  const workId = real.data.lists[1].id;
  const ws = await workspace(eva);
  const group = (await eva('GET', '/api/groups')).data.find((g) => g.id === groupId);
  const made = ws.lists.find((l) => l.id === listId);
  const madeWork = ws.lists.find((l) => l.id === workId);
  check('The group is the person\'s, named as the bundle said, and both lists are in it, at the end of their order',
    group?.name === 'Microsoft To Do' && made?.group_id === groupId && madeWork?.group_id === groupId
    && made.icon === '🛒' && madeWork.icon === '📋' && made.name === 'Compras'
    && Math.min(made.sort_order, madeWork.sort_order) > Math.max(...ws.lists.filter((l) => l.group_id !== groupId).map((l) => l.sort_order)),
    JSON.stringify([group, made, madeWork]));
  const settings = made?.settings || {};
  check('A new list has the person\'s defaults with what imported tasks carry switched on, and files for their attachments',
    ['show_due_dates', 'show_reminders', 'show_notes', 'show_subtasks', 'in_important', 'in_my_day', 'allow_files'].every((key) => settings[key] === true),
    JSON.stringify(settings));

  const tasks = await tasksOf(eva, listId);
  const byTitle = (title) => tasks.find((task) => task.title === title);
  const idOf = (refValue) => real.data.tasks.find((task) => task.ref === refValue)?.id;
  check('Every task came in, numbered 1 to 9 in the bundle\'s order, made by the person, by nobody\'s assistant',
    tasks.length === 9 && JSON.stringify([...tasks].sort((a, b) => a.sort_order - b.sort_order).map((task) => task.list_number)) === '[1,2,3,4,5,6,7,8,9]'
    && tasks.every((task) => task.created_by === eva.id && task.created_via === null),
    JSON.stringify(tasks.map((task) => [task.title.slice(0, 12), task.list_number, task.sort_order])));
  const done = byTitle('Hecha con pasos');
  check('A done task comes in done, when it was, by the person, starred, with the day it was made',
    done?.done === true && done.completed_at === '2026-11-20T10:00:00.000Z' && done.important === true
    && done.created_at === '2026-01-02 09:00:00' && done.id === idOf('task-done-00001'),
    JSON.stringify(done));
  check('…and its steps with theirs (the empty one left out), numbered',
    done?.subtasks.length === 2 && done.subtasks.find((s) => s.title === 'Paso uno')?.done === true
    && done.subtasks.find((s) => s.title === 'Paso dos')?.done === false
    && done.subtasks.map((s) => s.task_number).sort().join() === '1,2', JSON.stringify(done?.subtasks));
  const remind = byTitle('Con aviso');
  const oldRemind = byTitle('Aviso pasado');
  check('A due date and a reminder to come: as they were, the reminder not sent yet',
    remind?.due_date === '2026-12-01' && remind.remind_at === '2030-01-01T08:00:00.000Z' && remind.reminded_at === null,
    JSON.stringify(remind));
  check('A reminder whose time went by comes in as sent, so it doesn\'t ring now', oldRemind?.remind_at === '2026-01-01T08:00:00.000Z'
    && typeof oldRemind.reminded_at === 'string', JSON.stringify(oldRemind));
  const weekly = byTitle('Semanal');
  check('A repeating task keeps its rule, as normalizeRepeat stores it',
    isDeepStrictEqual(weekly?.repeat, WEEKLY) && weekly.due_date === '2026-11-30', JSON.stringify(weekly));
  const doneDaily = byTitle('Diaria hecha');
  check('A repeating task that came in done made no next one',
    doneDaily?.done === true && doneDaily.repeat?.every === 'day' && doneDaily.repeated_as === null
    && tasks.filter((task) => task.title === 'Diaria hecha').length === 1, JSON.stringify(doneDaily));
  check('A rule not understood is left out of its task, which comes in', byTitle('Regla rara')?.repeat === null
    && byTitle('Regla rara').due_date === '2026-12-02');
  const notes = byTitle('Notas largas')?.notes || '';
  check('Notes over 10000 are cut to 10000, the last an ellipsis', notes.length === 10000 && notes.endsWith('…') && notes.startsWith('nnn'),
    String(notes.length));
  const long = tasks.find((task) => task.title.startsWith('ttt'));
  check('A title over 500 is cut to 500, the last an ellipsis', long?.title.length === 500 && long.title.endsWith('…'), String(long?.title.length));
  const workTasks = await tasksOf(eva, workId);
  check('The second list has its own, numbered from 1, one starred',
    workTasks.length === 2 && workTasks.map((task) => task.list_number).sort().join() === '1,2'
    && workTasks.find((task) => task.title === 'Llamar')?.important === true, JSON.stringify(workTasks.map((task) => task.title)));
  const refs = refsOf(eva.id);
  check('What came in is kept by its ref: the group, the two lists and the eleven tasks',
    refs.length === 14 && refs.filter((r) => r.group_id === groupId && r.ref === ':group').length === 1
    && refs.filter((r) => r.list_id != null).length === 2 && refs.filter((r) => r.task_id != null).length === 11
    && refs.every((r) => r.source === 'microsoft-todo'), JSON.stringify(refs.map((r) => r.ref)));
  const owned = readDb((db) => db.prepare(`SELECT COUNT(*) AS n FROM tasks_tasks WHERE list_id IN (?, ?) AND owner_since IS NOT NULL`).get(listId, workId).n);
  check('Each task is the person\'s since the import, so a plan\'s days for done tasks count from it', owned === 11, String(owned));
  const audit = (await admin('GET', `/api/admin/audit?actor=${eva.id}&action=tasks.import`)).data.entries || [];
  check('One line in the audit log, with the counts and no titles',
    audit.length === 1 && audit[0].meta?.source === 'microsoft-todo' && audit[0].meta.tasks === 11 && audit[0].meta.lists === 2
    && audit[0].meta.module === 'tasks' && !/Leche|Compras|Informe/.test(JSON.stringify(audit[0])), JSON.stringify(audit));

  section('The same import again');
  const again = await eva('POST', '/api/import', bundle([shopping, work], { import_id: 'run-0000000002' }));
  check('Its tasks are left as they are, its lists are the ones made before, and the group too',
    again.status === 200 && again.data.skipped.tasks === 11 && again.data.counts.tasks === 0 && again.data.counts.lists === 0
    && again.data.tasks.length === 0 && again.data.lists.every((l) => l.created === false)
    && again.data.lists.map((l) => l.id).join() === [listId, workId].join()
    && again.data.group?.id === groupId && again.data.group.created === false, JSON.stringify(again.data));
  check('…and nothing is made twice', (await tasksOf(eva, listId)).length === 9
    && (await eva('GET', '/api/groups')).data.length === groupsBefore + 1 && refsOf(eva.id).length === 14);
  const more = { ...shopping, tasks: [...shopping.tasks, { ref: 'task-new-000001', title: 'Pan' }] };
  const third = await eva('POST', '/api/import', bundle([more], { import_id: 'run-0000000003' }));
  check('A task new at the source goes into the list made before',
    third.status === 200 && third.data.counts.tasks === 1 && third.data.tasks.length === 1 && third.data.lists[0].id === listId
    && third.data.lists[0].created === false && (await tasksOf(eva, listId)).some((task) => task.title === 'Pan' && task.list_number === 10),
    JSON.stringify(third.data));
  const leche = idOf('task-leche-0001');
  await eva('DELETE', `/api/tasks/${leche}`);
  const fromTrash = await eva('POST', '/api/import', bundle([shopping], { import_id: 'run-0000000004' }));
  check('One in the trash is not brought in again', fromTrash.data.counts.tasks === 0 && fromTrash.data.skipped.tasks === 9,
    JSON.stringify(fromTrash.data.counts));
  check('…and the answer says it is in the trash, for the page to tell where it is',
    fromTrash.data.skipped.trashed === 1 && again.data.skipped.trashed === 0, JSON.stringify([fromTrash.data.skipped, again.data.skipped]));
  await eva('DELETE', `/api/trash/${leche}`);
  const afterPurge = await eva('POST', '/api/import', bundle([shopping], { import_id: 'run-0000000005' }));
  check('Purged from the trash, its ref went with it, and it comes in again',
    afterPurge.data.counts.tasks === 1 && afterPurge.data.tasks[0]?.ref === 'task-leche-0001'
    && (await tasksOf(eva, listId)).some((task) => task.title === 'Leche'), JSON.stringify(afterPurge.data));
  await eva('DELETE', `/api/lists/${workId}`);
  const listsBeforeTrash = (await workspace(eva)).lists.length;
  const dryTrash = await eva('POST', '/api/import', bundle([work], { import_id: 'run-0000000006', dry_run: true }));
  const workAgain = await eva('POST', '/api/import', bundle([work], { import_id: 'run-0000000006' }));
  check('A list in the trash with nothing new at the source stays there: no list made again empty, its tasks said to be in the trash',
    [dryTrash, workAgain].every((x) => x.status === 200 && x.data.counts.lists === 0 && x.data.counts.tasks === 0
      && x.data.lists.length === 0 && x.data.skipped.tasks === 2 && x.data.skipped.trashed === 2)
    && (await workspace(eva)).lists.length === listsBeforeTrash, JSON.stringify([dryTrash.data, workAgain.data]));
  const workMore = { ...work, tasks: [...work.tasks, { ref: 'task-new-000002', title: 'Nuevo informe' }, { ref: 'task-new-000003', title: 'Hecho sin fecha', done: true }] };
  const importedAt = Date.now();
  const workNew = await eva('POST', '/api/import', bundle([workMore], { import_id: 'run-0000000007' }));
  check('…and with a task new at the source, a new one is made for it, in the same group, the others left where they are',
    workNew.data.lists[0]?.created === true && workNew.data.lists[0].id !== workId && workNew.data.group?.id === groupId
    && workNew.data.counts.tasks === 2 && workNew.data.skipped.tasks === 2 && workNew.data.skipped.trashed === 2
    && (await tasksOf(eva, workNew.data.lists[0].id)).map((task) => task.title).sort().join() === 'Hecho sin fecha,Nuevo informe', JSON.stringify(workNew.data));
  const undated = (await tasksOf(eva, workNew.data.lists[0].id)).find((task) => task.title === 'Hecho sin fecha');
  check('A task done at the source without the moment it was is done as of the import, not undated for good',
    undated?.done === true && Date.parse(undated.completed_at) >= importedAt - 1000 && Date.parse(undated.completed_at) <= Date.now() + 1000,
    JSON.stringify(undated));

  section('The plan\'s lists');
  const teo = await person('teo');
  const three = [1, 2, 3].map((n) => ({ ref: `list-plan-000${n}`, name: `Lista ${n}`, tasks: [{ ref: `task-plan-000${n}`, title: `Tarea ${n}` }] }));
  const teoLists = (await workspace(teo)).lists.length;
  const tooMany = await teo('POST', '/api/import', bundle(three, { dry_run: true }));
  check('A dry run says what the plan doesn\'t allow: three lists more, with three of five',
    tooMany.status === 200 && JSON.stringify(tooMany.data.limits) === JSON.stringify({ feature: 'lists.max', limit: 5, current: teoLists, needed: 3 }),
    JSON.stringify(tooMany.data.limits));
  check('…and the room as it is, for a page that sends one list at a time to add up',
    JSON.stringify(tooMany.data.room) === JSON.stringify({ feature: 'lists.max', limit: 5, current: teoLists }), JSON.stringify(tooMany.data.room));
  const refused = await teo('POST', '/api/import', bundle(three));
  check('The real one is refused with the suite\'s 402 plan_limit and its details',
    refused.status === 402 && refused.data?.error === 'plan_limit' && refused.data.feature === 'lists.max' && refused.data.limit === 5
    && refused.data.current === teoLists && refused.data.plan === 'free' && refused.data.plan_name === 'Free', JSON.stringify(refused.data));
  check('…and nothing of it is written', (await workspace(teo)).lists.length === teoLists && refsOf(teo.id).length === 0
    && !(await teo('GET', '/api/groups')).data.some((g) => g.name === 'Microsoft To Do'));
  const fits = await teo('POST', '/api/import', bundle(three.slice(0, 2)));
  check('Two lists fit, and come in', fits.status === 200 && fits.data.counts.lists === 2 && (await workspace(teo)).lists.length === teoLists + 2,
    JSON.stringify(fits.data.counts));

  section('Bundles refused');
  const refsBefore = refsOf(eva.id).length;
  const refusedWith = async (body, expect, name) => {
    const res = await eva('POST', '/api/import', body);
    const ok = res.status === 400 && Object.entries(expect).every(([key, value]) => res.data?.[key] === value);
    check(name, ok, `${res.status} ${JSON.stringify(res.data)}`);
  };
  await refusedWith({ ...bundle([work]), colour: 'red' }, { error: 'field_invalid', field: 'colour', reason: 'unknown' }, 'A key the bundle doesn\'t have: 400 field_invalid, unknown');
  await refusedWith(bundle([work], { dry_run: 'yes' }), { error: 'field_invalid', field: 'dry_run', reason: 'type' }, 'A value of the wrong type: 400 field_invalid, type');
  await refusedWith(bundle({ list: work }), { error: 'field_invalid', field: 'lists', reason: 'type' }, 'Lists that are not a list');
  await refusedWith(bundle([work], { source: 'Microsoft To Do' }), { error: 'field_invalid', field: 'source', reason: 'format' }, 'A source not written as one');
  await refusedWith(bundle([work], { import_id: undefined }), { error: 'field_required', field: 'import_id' }, 'A bundle without its run\'s id');
  await refusedWith(bundle([{ ...work, tasks: [{ ref: 'task-no-title-1', title: '  ' }] }]),
    { error: 'field_required', field: 'title', path: 'lists[0].tasks[0].title' }, 'A task without a title, and where it is');
  await refusedWith(bundle([{ ...work, tasks: [{ ref: 'task-due-typo-1', title: 'Due', due: '2026-12-01' }] }]),
    { error: 'field_invalid', field: 'due', path: 'lists[0].tasks[0].due', reason: 'unknown' }, 'A misspelled key of a task, which would lose its date');
  await refusedWith(bundle([{ ...work, tasks: [{ ref: 'task-bad-day-01', title: 'Día', due_date: '2026-02-31' }] }]),
    { error: 'field_invalid', field: 'due_date', path: 'lists[0].tasks[0].due_date' }, 'A day the calendar doesn\'t have');
  await refusedWith(bundle([{ ...work, tasks: [{ ref: 'task-bad-rem-01', title: 'Aviso', remind_at: '2026-12-01T08:00' }] }]),
    { error: 'field_invalid', field: 'remind_at' }, 'A reminder without its zone');
  await refusedWith(bundle([{ ...work, tasks: [{ ref: 'short', title: 'Ref' }] }]),
    { error: 'field_invalid', field: 'ref', reason: 'format' }, 'A ref not written as one');
  await refusedWith(bundle([{ ...work, tasks: [{ ref: 'task-twice-0001', title: 'A' }, { ref: 'task-twice-0001', title: 'B' }] }]),
    { error: 'field_invalid', field: 'ref', reason: 'duplicate' }, 'The same ref twice in a request');
  await refusedWith(bundle([{ ...work, tasks: [{ ref: 'task-priority-1', title: 'P', priority: 'urgent' }] }]),
    { error: 'field_invalid', field: 'priority', reason: 'format' }, 'A priority the app doesn\'t have');
  await refusedWith(bundle([{ ...work, tasks: [{ ref: 'task-steps-0001', title: 'S', steps: Array.from({ length: 101 }, (_, i) => ({ title: `p${i}` })) }] }]),
    { error: 'too_many_subtasks', max: 100 }, 'More than 100 steps in a task');
  await refusedWith(bundle(Array.from({ length: 21 }, (_, i) => ({ ref: `list-many-${String(i).padStart(4, '0')}`, name: `L${i}`, tasks: [] }))),
    { error: 'field_too_long', field: 'lists', max: 20 }, 'More than 20 lists in a request: 400, with the most');
  await refusedWith(bundle([{ ...work, tasks: Array.from({ length: 2001 }, (_, i) => ({ ref: `task-many-${String(i).padStart(5, '0')}`, title: `T${i}` })) }]),
    { error: 'too_many_tasks', max: 2000 }, 'More than 2000 tasks in a request: 400, with the most');
  check('…and none of them wrote anything', refsOf(eva.id).length === refsBefore);
  const anonymous = await client(app.base)('POST', '/api/import', bundle([work]));
  check('Signed out, nothing: 401', anonymous.status === 401, String(anonymous.status));

  section('A copy of the account');
  const zipFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-import-copy-')), 'eva.zip');
  t.after(() => fs.rmSync(path.dirname(zipFile), { recursive: true, force: true }));
  const copy = await fetch(`${app.base}/api/me/export`, { headers: { Cookie: eva.cookie } });
  fs.writeFileSync(zipFile, Buffer.from(await copy.arrayBuffer()));
  const zip = await openZip(zipFile);
  let carried = [];
  try {
    carried = JSON.parse((await zip.read('data/tasks_import_refs.json')).toString('utf8'));
  } catch { /* checked below */ } finally { zip.close(); }
  check('The copy carries what came in, by its ref', copy.status === 200 && carried.length === refsOf(eva.id).length
    && carried.some((row) => row.ref === 'task-leche-0001'), `${copy.status} ${carried.length}`);
  const ada = await person('ada', { plan: 'pro' });
  const upload = await fetch(`${app.base}/api/me/import`, {
    method: 'POST', headers: { 'Content-Type': 'application/zip', Cookie: ada.cookie }, body: fs.readFileSync(zipFile),
  });
  const planned = await upload.json().catch(() => null);
  const applied = planned?.import_id ? await ada('POST', `/api/me/import/${planned.import_id}`, { replace: false }) : { status: upload.status };
  check('Brought into another account', applied.status === 200, JSON.stringify(applied.data ?? planned).slice(0, 300));
  const adaShopping = (await workspace(ada)).lists.find((l) => l.name === 'Compras');
  const intoCopy = await ada('POST', '/api/import', bundle([shopping], { import_id: 'run-0000000007' }));
  check('…the same import there finds what the copy brought: the list it made, its tasks already in',
    intoCopy.status === 200 && intoCopy.data.lists[0]?.id === adaShopping?.id && intoCopy.data.lists[0].created === false
    && intoCopy.data.counts.tasks === 0 && intoCopy.data.skipped.tasks === 9, JSON.stringify(intoCopy.data));
}));
