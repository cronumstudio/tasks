/**
 * The file importers, each half alone: the zip reader (public/js/import/files.js), and the
 * converters of Google Tasks (google-tasks.js), Todoist (todoist.js) and Trello (trello.js) on
 * fixtures in test/fixtures/import. Two follow each app's own export field for field, with invented
 * content: google-takeout-full.json (Takeout's Tasks.json, recurrences included) and
 * todoist-relative-es.csv (a project's CSV, in Spanish, as Todoist exports it by default, with
 * relative dates). The others are written from each app's export as documented and as open-source importers read it (Google's
 * Tasks API resources; Todoist's CSV columns; Trello's board JSON, with the field names
 * Focalboard's and WeKan's importers use). That the bundles go through the server is
 * test/import-files-flow.test.js.
 *
 *   node --test test/import-files.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './checks.js';
import { zipOf, fileOf } from './zip-kit.js';
import { readZip, readChosen, isZip, ImportFileError } from '../public/js/import/files.js';
import { pieces, dryRun } from '../public/js/import/flow.js';
import { fromGoogleTasks, parseRrule, scheduleRule } from '../public/js/import/google-tasks.js';
import { fromTodoist, readTodoistDate, timeOf, parseCsv, titleOf, projectOf } from '../public/js/import/todoist.js';
import { fromTrello } from '../public/js/import/trello.js';

const ZONE = 'Europe/Madrid';
const NOW = Date.parse('2026-11-27T10:00:00Z');
const TODAY = '2026-11-27';
const REF = /^[\w-]{8,64}$/;
const SOURCE = /^[a-z][a-z0-9-]{1,31}$/;
const fixture = (name) => fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'import', name), 'utf8');
const opts = { timeZone: ZONE, now: NOW, importId: 'run-0001-files' };
const byTitle = (bundle, title) => bundle.lists[0].tasks.find((x) => x.title === title);

/** The bundle's contract (server/import.js): every key it sends is one the server takes. */
function assertContract(bundles) {
  const taskKeys = ['ref', 'title', 'notes', 'done', 'completed_at', 'created_at', 'due_date', 'remind_at', 'important', 'priority', 'repeat', 'steps'];
  const refs = new Set();
  for (const bundle of bundles) {
    assert.deepEqual(Object.keys(bundle).sort(), ['dry_run', 'group', 'import_id', 'lists', 'source']);
    assert.match(bundle.source, SOURCE);
    assert.equal(bundle.lists.length, 1);
    assert.match(bundle.lists[0].ref, REF);
    for (const task of bundle.lists[0].tasks) {
      assert.deepEqual(Object.keys(task).sort(), [...taskKeys].sort());
      assert.match(task.ref, REF);
      assert.ok(!refs.has(`${bundle.source}:${task.ref}`), `ref said twice: ${task.ref}`);
      refs.add(`${bundle.source}:${task.ref}`);
      assert.ok(task.title.length > 0 && task.title.length <= 500);
      assert.ok(['none', 'low', 'medium', 'high'].includes(task.priority));
      assert.ok(task.steps.length <= 100);
      for (const day of [task.due_date]) if (day) assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
      for (const at of [task.completed_at, task.created_at, task.remind_at]) if (at) assert.match(at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    }
  }
}

/* --------------------------------- zips ----------------------------------- */

test('A zip is read in the browser: stored and deflated entries, folders left out, only the ones asked for', async () => {
  const zip = zipOf([
    { name: 'Takeout/', data: '', store: true },
    { name: 'Takeout/Tareas/Tasks.json', data: '{"kind":"tasks#taskLists","items":[]}' },
    { name: 'Takeout/archive_browser.html', data: '<html>…</html>', store: true },
    { name: 'Takeout/Tareas/ñandú.json', data: 'x'.repeat(5000) },
  ]);
  const file = fileOf('takeout-20261127.zip', zip);
  assert.equal(await isZip(file), true);
  assert.equal(await isZip(fileOf('Tasks.json', Buffer.from('{}'))), false);
  const entries = await readZip(file);
  assert.deepEqual(entries.map((e) => e.name), ['Takeout/Tareas/Tasks.json', 'Takeout/archive_browser.html', 'Takeout/Tareas/ñandú.json']);
  assert.equal(new TextDecoder().decode(await entries[2].read()), 'x'.repeat(5000));
  const chosen = await readChosen([file, fileOf('other.json', Buffer.from('﻿{"a":1}'))], (name) => name.endsWith('.json'));
  assert.deepEqual(chosen.map((c) => c.name), ['Takeout/Tareas/Tasks.json', 'Takeout/Tareas/ñandú.json', 'other.json']);
  assert.equal(chosen[2].text, '{"a":1}', 'the BOM is left out');
});

test('A zip with a password, or one that is broken, is refused with the reason', async () => {
  const locked = await readZip(fileOf('locked.zip', zipOf([{ name: 'a.csv', data: 'TYPE', encrypted: true }])));
  await assert.rejects(locked[0].read(), (err) => err instanceof ImportFileError && err.code === 'encrypted');
  await assert.rejects(readZip(fileOf('nope.zip', Buffer.from('PK\u0003\u0004 not really'))), (err) => err.code === 'not_zip');
});

/** A name in the old DOS code page: text and single bytes (numbers), as a zip without the UTF-8 flag keeps it. */
const oem = (...parts) => Buffer.concat(parts.map((part) => (typeof part === 'number' ? Buffer.from([part]) : Buffer.from(part, 'latin1'))));

test('A Todoist backup zipped again by Windows\' "Compressed (zipped) folder": names in code page 850, projects named right', async () => {
  // No UTF-8 flag, the folder listed too, and the names in code page 850, where 0xa4, 0xb5 and 0xd6 are U+00F1, U+00C1 and U+00CD.
  const zip = zipOf([
    { name: 'Todoist export/', data: '', store: true, utf8: false },
    { name: oem('Todoist export/Cumplea', 0xa4, 'os [2203385500].csv'), data: 'TYPE,CONTENT\ntask,Cake', utf8: false },
    { name: oem('Todoist export/Viaje a ', 0xb5, 'vila [2203385501].csv'), data: 'TYPE,CONTENT\ntask,Walls', utf8: false },
    { name: oem('Todoist export/', 0xd6, 'ndice de compras [2203385502].csv'), data: 'TYPE,CONTENT\ntask,Milk', utf8: false },
  ]);
  const entries = await readZip(fileOf('Todoist export.zip', zip));
  assert.deepEqual(entries.map((e) => e.name), [
    'Todoist export/Cumpleaños [2203385500].csv',
    'Todoist export/Viaje a Ávila [2203385501].csv',
    'Todoist export/Índice de compras [2203385502].csv',
  ]);
  assert.deepEqual(entries.map((e) => projectOf(e.name)), ['Cumpleaños', 'Viaje a Ávila', 'Índice de compras']);
  assert.ok(entries.every((e) => !e.name.includes('�')), 'no replacement characters');
});

test('UTF-8 names stay as they were, with the UTF-8 flag or without it', async () => {
  const entries = await readZip(fileOf('names.zip', zipOf([
    { name: 'Todoist export/Cumpleaños [1].csv', data: 'a' },
    { name: 'Todoist export/Viaje a Ávila [2].csv', data: 'b', utf8: false },
    { name: 'Takeout/Tareas/Crème brûlée.json', data: 'c', utf8: false },
  ])));
  assert.deepEqual(entries.map((e) => e.name), [
    'Todoist export/Cumpleaños [1].csv',
    'Todoist export/Viaje a Ávila [2].csv',
    'Takeout/Tareas/Crème brûlée.json',
  ]);
});

/* -------------------------------- the flow -------------------------------- */

test('Pieces stay under 500 tasks each, and the dry run counts a list once and the room against them all', async () => {
  const tasks = Array.from({ length: 1201 }, (_, i) => ({ ref: `task-${String(i).padStart(6, '0')}`, title: `Task ${i}`, steps: [] }));
  const bundle = { source: 'todoist', import_id: 'run-0001-files', dry_run: false, group: { name: 'Todoist' }, lists: [{ ref: 'list-000001', name: 'Big', icon: null, tasks }] };
  const split = pieces(bundle);
  assert.deepEqual(split.map((p) => p.lists[0].tasks.length), [500, 500, 201]);
  const sent = [];
  const sum = await dryRun([bundle, { ...bundle, lists: [{ ...bundle.lists[0], ref: 'list-000002', tasks: [] }] }], async (body) => {
    sent.push(body);
    return { counts: { lists: 1, tasks: body.lists[0].tasks.length, steps: 0 }, skipped: { tasks: 0 }, room: { feature: 'lists', limit: 5, current: 4 } };
  });
  assert.ok(sent.every((b) => b.dry_run === true));
  assert.deepEqual([sum.lists, sum.tasks], [2, 1201]);
  assert.deepEqual(sum.limits, { feature: 'lists', limit: 5, current: 4, needed: 2 });
});

/* ------------------------------ Google Tasks ------------------------------ */

test('Google Takeout: lists, tasks, subtasks as steps, stars, dates, done and a weekly repeat', async () => {
  const { bundles, report, unread } = await fromGoogleTasks([
    { name: 'Takeout/Tasks/Tasks.json', text: fixture('google-takeout-tasks.json') },
    { name: 'Takeout/archive_browser.json', text: '{"something":"else"}' },
  ], opts);
  assertContract(bundles);
  assert.deepEqual(unread, ['archive_browser.json']);
  assert.deepEqual(bundles.map((b) => [b.source, b.group.name, b.lists[0].name, b.lists[0].icon]),
    [['google-tasks', 'Google Tasks', 'My Tasks', null], ['google-tasks', 'Google Tasks', 'Compra', '🛒']]);
  const [mine, shop] = bundles;
  assert.deepEqual(mine.lists[0].tasks.map((x) => x.title),
    ['Renovar el DNI', 'Regar las plantas', 'Reunión de la comunidad', 'Enviar la declaración de la renta'], 'the blank one and the deleted one stay out');
  const dni = byTitle(mine, 'Renovar el DNI');
  assert.equal(dni.important, true);
  assert.equal(dni.due_date, '2026-12-03');
  assert.equal(dni.created_at, '2026-11-01T08:00:00Z');
  assert.deepEqual(dni.steps, [{ title: 'Foto de carnet', done: true }, { title: 'Pagar la tasa', done: false }]);
  assert.match(dni.notes, /^Cita previa en la web de la policía\n\n/);
  assert.match(dni.notes, /Link: Correo de la cita: https:\/\/mail\.google\.com/);
  assert.match(dni.notes, /“Pagar la tasa”: 12 € con tarjeta/);
  const plants = byTitle(mine, 'Regar las plantas');
  assert.deepEqual(plants.repeat, { every: 'week', interval: 1, from: 'due', days: [6] });
  assert.equal(plants.due_date, '2026-11-28');
  const meeting = byTitle(mine, 'Reunión de la comunidad');
  assert.equal(meeting.repeat, null);
  assert.match(meeting.notes, /Repeated: .*FREQ=MONTHLY;BYDAY=2TU/);
  const tax = byTitle(mine, 'Enviar la declaración de la renta');
  assert.deepEqual([tax.done, tax.completed_at], [true, '2026-06-29T18:40:00Z']);
  assert.equal(byTitle(shop, 'Pan').done, true);
  assert.deepEqual(report, { lists: 2, tasks: 6, steps: 2, done: 2, lost: { deleted: 1, unsupportedRepeat: 1, stepDetails: 1 } });
  const again = await fromGoogleTasks([{ name: 'Tasks.json', text: fixture('google-takeout-tasks.json') }], { ...opts, importId: 'run-0002-files' });
  assert.deepEqual(again.bundles.flatMap((b) => b.lists[0].tasks.map((x) => x.ref)), bundles.flatMap((b) => b.lists[0].tasks.map((x) => x.ref)), 'the same refs every time');
});

test('An RRULE becomes our rule; what ours can’t say is null', () => {
  assert.deepEqual(parseRrule('RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH'), { rule: { every: 'week', interval: 2, days: [1, 4] }, count: null });
  assert.deepEqual(parseRrule('FREQ=MONTHLY;BYMONTHDAY=15;UNTIL=20271231T000000Z'), { rule: { every: 'month', interval: 1, day: 15, until: '2027-12-31' }, count: null });
  assert.deepEqual(parseRrule('RRULE:FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=14;COUNT=3'), { rule: { every: 'year', interval: 1, day: 14, month: 3 }, count: 3 });
  for (const text of ['RRULE:FREQ=MONTHLY;BYDAY=-1FR', 'RRULE:FREQ=HOURLY', 'RRULE:FREQ=DAILY;BYHOUR=9', 'every week']) assert.equal(parseRrule(text), null, text);
});

test('A full Takeout: days from scheduled_time, the list’s recurrences, a star, done ones, an old time of day', async () => {
  const { bundles, report, unread } = await fromGoogleTasks([{ name: 'Takeout/Tareas/Tasks.json', text: fixture('google-takeout-full.json') }], opts);
  assertContract(bundles);
  assert.deepEqual(unread, []);
  const [own, test] = bundles;
  assert.deepEqual([own.lists[0].name, test.lists[0].name], ['Default List', 'Errands']);
  assert.deepEqual(own.lists[0].tasks.map((x) => [x.title, x.due_date, x.remind_at]),
    [['Return the library books', '2019-03-14', null], ['Buy coffee filters', '2019-03-14', null]], 'the blank one stays out; a time long gone is no reminder');
  const call = byTitle(test, 'Call the plumber');
  assert.deepEqual([call.due_date, call.important, call.notes], ['2026-11-23', true, 'Ask about the kitchen tap'], 'midnight in Madrid is the 23rd');
  assert.deepEqual(byTitle(test, 'Anniversary dinner').repeat, { every: 'year', interval: 1, from: 'due', day: 23, month: 11 });
  assert.deepEqual(byTitle(test, 'Pay the internet bill').repeat, { every: 'month', interval: 1, from: 'due', day: 23 });
  const plants = byTitle(test, 'Water the plants');
  assert.deepEqual([plants.due_date, plants.repeat], ['2026-11-28', { every: 'week', interval: 1, from: 'due', days: [6], until: '2027-06-19' }], '30 times from the 28th of November');
  const club = byTitle(test, 'Book club');
  assert.deepEqual([club.due_date, club.repeat, club.notes], ['2026-11-30', null, 'Repeated: every month on the last monday'], 'on its day, the rule in the notes');
  const passport = byTitle(test, 'Renew the passport');
  assert.deepEqual([passport.due_date, passport.steps], ['2026-11-24', [{ title: 'Book an appointment', done: false }]]);
  assert.deepEqual(['Buy batteries', 'Passport photos'].map((title) => byTitle(test, title).done), [true, true], 'a done subtask without its parent comes as a done task');
  for (const task of test.lists[0].tasks) assert.doesNotMatch(task.notes ?? '', /Repeated: \w{16,}/, 'a recurrence id is no rule');
  assert.deepEqual(report.lost, { deleted: 0, unsupportedRepeat: 1, stepDetails: 0 });
  // A time of day still to come is the reminder; a schedule's end day and daily ones are read.
  const later = await fromGoogleTasks([{ name: 'Tasks.json', text: JSON.stringify({
    kind: 'tasks#tasks', id: 'list-later', title: 'Later', items: [{ kind: 'tasks#task', id: 'task-later', title: 'Dentista', status: 'needsAction', scheduled_time: [{ current: true, start: '2030-12-03T09:30:00Z' }] }],
  }) }], opts);
  assert.deepEqual(['due_date', 'remind_at'].map((k) => later.bundles[0].lists[0].tasks[0][k]), ['2030-12-03', '2030-12-03T09:30:00Z']);
  assert.deepEqual(scheduleRule({ interval: { interval_multiplier: 2, daily: {} }, end_condition: { end_date: { year: 2027, month: 3, day: 1 } } }),
    { rule: { every: 'day', interval: 2, until: '2027-03-01' }, count: null });
  assert.equal(scheduleRule({ interval: { monthly: { monthly_day_of_week: { week_number: -1, day_of_week: 'MONDAY' } } } }), null);
});

/* -------------------------------- Todoist --------------------------------- */

test('Todoist’s repeats and days in words, in English and Spanish', () => {
  const read = (text, lang = 'en') => readTodoistDate(text, { today: TODAY, lang });
  const rule = (text, lang) => read(text, lang).repeat;
  assert.deepEqual(rule('every day'), { every: 'day', interval: 1, from: 'due' });
  assert.deepEqual(rule('every! 3 days'), { every: 'day', interval: 3, from: 'done' });
  assert.deepEqual(rule('every other monday'), { every: 'week', interval: 2, from: 'due', days: [1] });
  assert.deepEqual(rule('every mon, wed and fri at 9am'), { every: 'week', interval: 1, from: 'due', days: [1, 3, 5] });
  assert.deepEqual(rule('every workday'), { every: 'week', interval: 1, from: 'due', days: [1, 2, 3, 4, 5] });
  assert.deepEqual(rule('every 2 weeks on tuesday'), { every: 'week', interval: 2, from: 'due', days: [2] });
  assert.deepEqual(rule('every month on the 15th'), { every: 'month', interval: 1, from: 'due', day: 15 });
  assert.deepEqual(rule('every last day'), { every: 'month', interval: 1, from: 'due', day: 31 });
  assert.deepEqual(rule('every jan 15'), { every: 'year', interval: 1, from: 'due', day: 15, month: 1 });
  assert.deepEqual(rule('cada lunes y jueves', 'es'), { every: 'week', interval: 1, from: 'due', days: [1, 4] });
  assert.deepEqual(rule('todos los días', 'es'), { every: 'day', interval: 1, from: 'due' });
  assert.deepEqual(rule('cada dos semanas', 'es'), { every: 'week', interval: 2, from: 'due', days: [5] });
  assert.deepEqual(rule('cada día laborable', 'es'), { every: 'week', interval: 1, from: 'due', days: [1, 2, 3, 4, 5] });
  assert.deepEqual(rule('cada mes el 15', 'es'), { every: 'month', interval: 1, from: 'due', day: 15 });
  assert.deepEqual(rule('cada 14 de marzo', 'es'), { every: 'year', interval: 1, from: 'due', day: 14, month: 3 });
  assert.deepEqual(rule('every day until dec 31'), { every: 'day', interval: 1, from: 'due', until: '2026-12-31' });
  assert.equal(read('every month on the 1st').due, '2026-12-01', 'the first day it falls on, from today');
  assert.deepEqual(read('every hour'), { due: null, repeat: null, recurring: true, unreadable: true });
  // A weekday of the month: no rule of ours, but the task is on its next day.
  for (const [text, due] of [['every 2nd monday', '2026-12-14'], ['every 3rd friday', '2026-12-18'], ['cada primer lunes', '2026-12-07'],
    ['cada 2º lunes', '2026-12-14'], ['cada último viernes', '2026-11-27'], ['every last monday', '2026-11-30']]) {
    assert.deepEqual(read(text, 'es'), { due, repeat: null, recurring: true, unreadable: true }, text);
  }
  // Todoist's own short forms, as its export writes them back.
  assert.deepEqual(rule('cada día 1', 'es'), { every: 'day', interval: 1, from: 'due' }, 'every day to Todoist, not the 1st');
  assert.deepEqual(rule('cada 15', 'es'), { every: 'month', interval: 1, from: 'due', day: 15 });
  assert.deepEqual(rule('cada 2 semanas martes', 'es'), { every: 'week', interval: 2, from: 'due', days: [2] });
  assert.deepEqual(rule('cada 14 marzo', 'es'), { every: 'year', interval: 1, from: 'due', day: 14, month: 3 });
  assert.deepEqual(rule('cada lunes fin 2027-03-01', 'es'), { every: 'week', interval: 1, from: 'due', days: [1], until: '2027-03-01' });
  assert.deepEqual(rule('cada fin semana', 'es'), { every: 'week', interval: 1, from: 'due', days: [6, 7] });
  assert.deepEqual(rule('cada día 12:00', 'es'), { every: 'day', interval: 1, from: 'due' });
  assert.deepEqual(rule('cada lunes, miércoles, viernes', 'es'), { every: 'week', interval: 1, from: 'due', days: [1, 3, 5] });
  // A relative export's days, in English whatever the language, from today.
  assert.equal(read('in 15 days').due, '2026-12-12');
  assert.equal(read('in 3 days at 10:00').due, '2026-11-30');
  assert.equal(read('in 2 months').due, '2027-01-27');
  assert.equal(read('2 days ago').due, '2026-11-25');
  assert.equal(read('yesterday').due, '2026-11-26');
  // And an export without them: Spanish months, a year only when it isn't this one, a time maybe.
  assert.equal(read('15 Dic', 'es').due, '2026-12-15');
  assert.equal(read('23 Ene 2027', 'es').due, '2027-01-23');
  assert.equal(read('3 Dic 10:00', 'es').due, '2026-12-03');
  for (const [text, time] of [['3 Dic 10:00', '10:00'], ['in 3 days at 10:00', '10:00'], ['cada día a las 8', '08:00'],
    ['every day at 9pm', '21:00'], ['cada día 12:00', '12:00'], ['cada día 15', null], ['cada 15', null], ['tomorrow', null]]) {
    assert.equal(timeOf(text), time, text);
  }
  assert.equal(read('30 Nov 2026').due, '2026-11-30');
  assert.equal(read('Dec 15').due, '2026-12-15');
  assert.equal(read('2026-12-01T10:00:00').due, '2026-12-01');
  assert.equal(read('15 de diciembre de 2026', 'es').due, '2026-12-15');
  assert.equal(read('12/01/2026', 'en').due, '2026-12-01');
  assert.equal(read('01/12/2026', 'es').due, '2026-12-01');
  assert.equal(read('mañana', 'es').due, '2026-11-28');
  assert.equal(read('next friday').due, '2026-12-04');
  assert.deepEqual(read('someday soon'), { due: null, repeat: null, recurring: false, unreadable: true });
});

test('Todoist’s CSV: quotes, a BOM, commas or semicolons; titles without their labels; projects from file names', () => {
  assert.deepEqual(parseCsv('﻿TYPE,CONTENT\r\ntask,"Buy ""good"" bread, milk"\n'), [['TYPE', 'CONTENT'], ['task', 'Buy "good" bread, milk']]);
  assert.deepEqual(parseCsv('TYPE;CONTENT\ntask;"a;b"'), [['TYPE', 'CONTENT'], ['task', 'a;b']]);
  assert.deepEqual(titleOf('Call ana@example.com @phone @/munich'), { title: 'Call ana@example.com', labels: ['phone', '/munich'] });
  assert.equal(projectOf('backup/Casa [2203306141].csv'), 'Casa');
  assert.equal(projectOf('Inbox.csv'), 'Inbox');
});

test('Todoist: a project with sections, sub-tasks four deep, comments, priorities, repeats and what can’t come', async () => {
  const { bundles, report } = await fromTodoist([{ name: 'Casa [2203306141].csv', text: fixture('todoist-casa.csv') }], opts);
  assertContract(bundles);
  assert.equal(bundles.length, 1);
  const [casa] = bundles;
  assert.deepEqual([casa.source, casa.group.name, casa.lists[0].name], ['todoist', 'Todoist', 'Casa']);
  assert.deepEqual(casa.lists[0].tasks.map((x) => x.title),
    ['Pagar el alquiler', 'Llamar al fontanero', 'Revisar la caldera', 'Pan, leche y huevos', 'Regalo de Ana', 'Plan del viaje', 'Gimnasio']);
  const rent = byTitle(casa, 'Pagar el alquiler');
  assert.deepEqual([rent.priority, rent.due_date], ['high', '2026-12-01'], 'p1 is the highest');
  assert.deepEqual(rent.repeat, { every: 'month', interval: 1, from: 'due', day: 1 });
  assert.deepEqual(rent.steps, [{ title: 'Hacer la transferencia', done: false }]);
  assert.match(rent.notes, /^Antes del día 5\n\nLabels: @casa, @banco\nComments:\n2026-10-01, Lía: Recibo de octubre\nAttachment: recibo-octubre\.pdf \(https:\/\/files\.todoist\.com\/Abc123\/by_id\/recibo-octubre\.pdf\)$/);
  const plumber = byTitle(casa, 'Llamar al fontanero');
  assert.deepEqual([plumber.priority, plumber.due_date, plumber.notes], ['medium', '2026-11-30', 'Grifo de la cocina, gotea']);
  const boiler = byTitle(casa, 'Revisar la caldera');
  assert.deepEqual([boiler.priority, boiler.repeat, boiler.due_date], ['low', null, '2026-12-14'], 'on its next 2nd Monday');
  assert.equal(boiler.notes, 'Repeated: every 2nd monday');
  const shop = byTitle(casa, 'Pan, leche y huevos');
  assert.deepEqual([shop.priority, shop.repeat?.days, shop.due_date, shop.notes], ['none', [1, 4], '2026-11-30', 'Section: Compras']);
  const gift = byTitle(casa, 'Regalo de Ana');
  assert.equal(gift.due_date, '2026-12-20', 'the deadline is the due date when there is none');
  const trip = byTitle(casa, 'Plan del viaje');
  assert.deepEqual(trip.steps.map((s) => s.title), ['Billetes', '› Ida', '› › Vuelta']);
  assert.equal(trip.notes, 'Section: Viaje\n“Billetes”: 15 Dec');
  const gym = byTitle(casa, 'Gimnasio');
  assert.deepEqual(gym.repeat, { every: 'day', interval: 3, from: 'done' });
  assert.equal(gym.notes, 'Section: Viaje\nComments:\n2026-11-20, Lía: Llevar toalla');
  assert.deepEqual(report.lost, {
    sections: 4, labels: 1, unsupportedRepeat: 1, unreadDates: 0, deepSteps: 2, stepDetails: 1, comments: 2, files: 1, assigned: 1, durations: 1,
  });
  assert.deepEqual([report.lists, report.tasks, report.steps], [1, 7, 4]);
});

test('A Todoist CSV as it comes by default (relative dates), read as Todoist showed it', async () => {
  // Exported on 30/11/2026 at 20:00 in Madrid: "tomorrow" and "in 15 days" count from then.
  const { bundles, report } = await fromTodoist([{ name: 'Errands.csv', text: fixture('todoist-relative-es.csv') }], { ...opts, now: Date.parse('2026-11-30T19:00:00Z') });
  assertContract(bundles);
  const [project] = bundles;
  const task = (title) => byTitle(project, title);
  const shown = (title) => [task(title).due_date, task(title).repeat, task(title).remind_at];
  assert.deepEqual(shown('Pagar el alquiler'), ['2026-11-30', { every: 'day', interval: 1, from: 'due' }, null], '«cada día 1» is every day, as Todoist shows it');
  assert.deepEqual(shown('Pagar la comunidad'), ['2026-12-15', { every: 'month', interval: 1, from: 'due', day: 15 }, null]);
  assert.deepEqual(shown('Limpiar la nevera'), ['2026-12-01', { every: 'week', interval: 2, from: 'due', days: [2] }, null]);
  assert.deepEqual(shown('Estirar'), ['2026-11-30', { every: 'week', interval: 1, from: 'due', days: [1], until: '2027-03-01' }, null]);
  assert.deepEqual(shown('Reunión de vecinos'), ['2026-12-14', null, null]);
  assert.equal(task('Reunión de vecinos').notes, 'Repeated: cada 2º lunes');
  assert.deepEqual(shown('Renovar el DNI'), ['2026-12-15', null, null], '«in 15 days»');
  assert.deepEqual(shown('Comprar sellos'), ['2026-12-11', null, null]);
  assert.deepEqual(shown('Pagar la multa'), ['2026-11-29', null, null], '«yesterday»');
  assert.deepEqual(shown('Dentista'), ['2026-12-03', null, '2026-12-03T09:00:00Z'], '«in 3 days at 10:00»: 10:00 in Madrid, the reminder');
  assert.deepEqual(shown('Sacar al perro'), ['2026-12-01', { every: 'day', interval: 1, from: 'due' }, '2026-12-01T07:00:00Z'], 'today’s 8:00 gone: tomorrow at 8, as Todoist shows it');
  assert.deepEqual(shown('Cena de empresa'), ['2027-01-23', null, null], '«in 54 days»');
  assert.deepEqual([task('Pagar el alquiler').priority, task('Gimnasio').priority, task('Revisar el correo').priority], ['high', 'medium', 'low']);
  assert.deepEqual(task('Plan del viaje').steps.map((s) => s.title), ['Billetes', '› Ida', 'Hotel']);
  assert.equal(task('Plan del viaje').notes, 'Lisboa en enero, con Ana\n\nComments:\n2026-11-30, Lía: Mirar vuelos baratos el martes');
  assert.equal(task('Comprar papel de regalo').notes, 'Section: Compras');
  assert.deepEqual(report.lost, {
    sections: 1, labels: 2, unsupportedRepeat: 1, unreadDates: 0, deepSteps: 1, stepDetails: 0, comments: 1, files: 0, assigned: 0, durations: 0,
  });
  assert.deepEqual([report.lists, report.tasks], [1, 25]);
});

test('Todoist’s backup: a zip of CSVs, one list each; another file is said not to be Todoist’s', async () => {
  const zip = fileOf('Todoist backup 2026-11-27.zip', zipOf([
    { name: 'Inbox [100].csv', data: 'TYPE,CONTENT,PRIORITY,INDENT,DATE,DATE_LANG\ntask,Comprar sellos,4,1,tomorrow,en\n' },
    { name: 'Casa [2203306141].csv', data: fixture('todoist-casa.csv') },
    { name: 'readme.txt', data: 'hello' },
  ]));
  const texts = await readChosen([zip], (name) => /\.csv$/i.test(name));
  const { bundles, unread } = await fromTodoist([...texts, { name: 'notes.csv', text: 'a,b\n1,2' }], opts);
  assert.deepEqual(bundles.map((b) => b.lists[0].name), ['Inbox', 'Casa']);
  assert.equal(bundles[0].lists[0].tasks[0].due_date, '2026-11-28');
  assert.deepEqual(unread, ['notes.csv']);
});

/* --------------------------------- Trello --------------------------------- */

test('Trello: a board is a group, its open lists in order, cards with checklists, labels, comments and attachments as links', async () => {
  const { bundles, report, unread } = await fromTrello([
    { name: 'reforma.json', text: fixture('trello-board.json') },
    { name: 'not-a-board.json', text: '{"name":"x"}' },
  ], opts);
  assertContract(bundles);
  assert.deepEqual(unread, ['not-a-board.json']);
  assert.deepEqual(bundles.map((b) => [b.source, b.group.name, b.lists[0].name, b.lists[0].icon]), [
    ['trello-6543a1b2c3d4e5f60718293a', 'Reforma del piso', 'Por hacer', null],
    ['trello-6543a1b2c3d4e5f60718293a', 'Reforma del piso', 'En marcha', '🔨'],
    ['trello-6543a1b2c3d4e5f60718293a', 'Reforma del piso', 'Hecho', null],
  ]);
  const [todo, doing, done] = bundles;
  assert.deepEqual(todo.lists[0].tasks.map((x) => x.title), ['Pedir presupuesto de pintura', 'Cambiar los grifos del baño']);
  const paint = byTitle(todo, 'Pedir presupuesto de pintura');
  assert.deepEqual([paint.due_date, paint.remind_at], ['2030-12-10', null], 'no reminder is dueReminder null, not one at the due time');
  const taps = byTitle(todo, 'Cambiar los grifos del baño');
  assert.deepEqual(taps.steps, [
    { title: 'Antes: Comprar los grifos', done: true },
    { title: 'Antes: Cerrar la llave de paso', done: false },
    { title: 'Después: Sellar con silicona', done: false },
  ]);
  assert.equal(taps.due_date, '2030-12-04');
  assert.equal(taps.remind_at, '2030-12-03T16:00:00Z', 'a day before, as Trello was told');
  assert.equal(taps.created_at, new Date(0x6543a1b2 * 1000).toISOString().replace('.000Z', 'Z'));
  assert.equal(taps.notes, [
    'Los dos del lavabo. **Monomando**.',
    '',
    'Start: 2030-12-01',
    'Labels: Urgente, blue',
    'Presupuesto: 240',
    'Gremio: Fontanería',
    'Attachment: presupuesto.pdf (https://trello.com/1/cards/6543a1b2c3d4e5f607182b01/attachments/6543a1b2c3d4e5f607182e01/download/presupuesto.pdf)',
    'Link: https://www.example.com/grifo-monomando',
    'Comments:',
    '2026-11-03, Lía García: El fontanero puede el jueves',
  ].join('\n'));
  const wall = byTitle(doing, 'Quitar el gotelé');
  assert.deepEqual([wall.done, wall.completed_at, wall.remind_at], [true, '2026-11-21T19:30:00Z', null], 'its due date ticked: done, no reminder');
  assert.equal(byTitle(done, 'Elegir azulejos').done, true, 'an archived card comes done');
  assert.deepEqual(report.lost, {
    archivedListCards: 1, archivedCards: 1, labels: 1, files: 1, comments: 1, startDates: 1, members: 1, customFields: 1,
  });
  assert.deepEqual(report.groups, ['Reforma del piso']);
});
