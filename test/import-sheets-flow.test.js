/**
 * The importers of tables into Tasks, whole, one source at a time: TickTick's backup (in its zip),
 * a spreadsheet (the template, filled in, and a CSV saved by Excel) and Any.do's export (a zip of
 * CSVs), each read as the page reads it (files.js, table.js), its columns given the meaning the
 * mapping step proposes (spreadsheet.js guessMapping), turned into bundles and sent as the page sends
 * them (flow.js: the dry run, then the pieces for real) to a Tasks of its own. Then the same files
 * brought again: nothing twice; and a newer sheet: only its new rows. Each half alone is in
 * test/import-sheets.test.js and test/import.test.js.
 *
 *   node --test test/import-sheets-flow.test.js
 */
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { startApp, client } from '../server/suite/tools/test-kit.mjs';
import { checks, SERVER, COOKIE_NAME, ROOT } from './checks.js';
import { zipOf, fileOf } from './zip-kit.js';
import { readChosen } from '../public/js/import/files.js';
import { pieces, dryRun } from '../public/js/import/flow.js';
import { fromTickTick, wanted } from '../public/js/import/ticktick.js';
import { readTables, writeXlsx } from '../public/js/import/table.js';
import { guessMapping, fromTables } from '../public/js/import/spreadsheet.js';

const ZONE = 'Europe/Madrid';
const NOW = Date.parse('2026-11-27T10:00:00Z');
const fixture = (name) => fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'import', name));
const EN = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'i18n', 'en.json'), 'utf8'));

/** TickTick, as the page does it: the CSV out of what was chosen, then converted. */
async function tickTick(files) {
  return fromTickTick(await readChosen(files, wanted), { timeZone: ZONE, now: NOW });
}

/** A spreadsheet, as the page does it: its tables, the mapping proposed (left as it is), then converted. */
async function sheet(files, preset = 'csv') {
  const { tables } = await readTables(files);
  const mapping = guessMapping(tables, { preset, locale: 'en-GB' });
  return fromTables(tables, mapping, { timeZone: ZONE, now: NOW, preset });
}

test('TickTick, a spreadsheet and Any.do into Tasks, from their files to the lists', (t) => checks(t, async ({ check, started }) => {
  const app = await startApp(SERVER, { prefix: 'tasks-sheets-flow-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' } });
  t.after(() => app.stop());
  started('It starts', app.down, app.log);
  const admin = client(app.base, { cookieName: COOKIE_NAME });
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  await admin('POST', '/api/admin/users', { username: 'noa', password: 'noa-secret-1', display_name: 'Noa' });
  const noa = client(app.base, { cookieName: COOKIE_NAME });
  await noa('POST', '/api/auth/login', { username: 'noa', password: 'noa-secret-1' });

  /** Converted, then a dry run and each piece for real, as the page sends them. */
  const bring = async (convert) => {
    const { bundles, report } = await convert();
    const post = async (body) => {
      const answer = await noa('POST', '/api/import', body);
      if (answer.status !== 200) throw new Error(`${answer.status} ${JSON.stringify(answer.data)}`);
      return answer.data;
    };
    const dry = await dryRun(bundles, post);
    const real = [];
    for (const bundle of bundles) for (const piece of pieces(bundle)) real.push(await post({ ...piece, dry_run: false }));
    return { bundles, report, dry, real };
  };
  // The newest group of that name: a new account's own sample groups are called Work and Home too.
  const groupLists = async (name) => {
    const group = (await noa('GET', '/api/groups')).data.filter((g) => g.name === name).sort((x, y) => y.id - x.id)[0];
    const lists = (await noa('GET', '/api/bootstrap')).data.lists.filter((l) => l.group_id === group?.id);
    return { group, lists };
  };
  const tasksOf = async (list) => {
    const data = (await noa('GET', `/api/lists/${list?.id}/tasks`)).data;
    return data.tasks || data;
  };

  // TickTick, from its backup in a zip.
  const backup = fileOf('TickTick-backup.zip', zipOf([{ name: 'TickTick-backup-2026-11-26.csv', data: fixture('ticktick-backup.csv') }]));
  const tt = await bring(() => tickTick([backup]));
  check('TickTick: the dry run said five lists and twelve tasks', tt.dry.lists === 5 && tt.dry.tasks === 12, JSON.stringify(tt.dry));
  const work = await groupLists('Work');
  const home = await groupLists('Home');
  const rest = await groupLists('TickTick');
  check('TickTick: each folder is a group with its lists; the lists in none, a group "TickTick"',
    work.lists.map((l) => l.name).sort().join() === 'Meetings,Website' && home.lists.map((l) => l.name).sort().join() === 'House,Shopping'
    && rest.lists.map((l) => l.name).join() === 'Inbox', JSON.stringify([work.lists, home.lists, rest.lists]));
  check('TickTick: a list’s emoji is its icon', home.lists.find((l) => l.name === 'Shopping')?.icon === '🛒', JSON.stringify(home.lists));
  const website = await tasksOf(work.lists.find((l) => l.name === 'Website'));
  const demo = website.find((x) => x.title === 'Prepare the demo');
  check('TickTick: priority 5 is high; the day in Madrid, its reminder at 9:00; start, column and tags in the notes',
    demo?.priority === 'high' && demo.due_date === '2026-12-04' && String(demo.remind_at).startsWith('2026-12-04T08:00')
    && /Start: 2026-12-02/.test(demo.notes) && /#client, #urgent/.test(demo.notes), JSON.stringify(demo));
  const copy = website.find((x) => x.title === 'Write the copy');
  check('TickTick: subtasks are steps, the deeper one marked, the done one done',
    [...(copy?.subtasks || [])].sort((a, b) => a.sort_order - b.sort_order).map((s) => `${s.done ? '✓' : ''}${s.title}`).join('|') === '✓Home page|› Headline', JSON.stringify(copy?.subtasks));
  const meeting = (await tasksOf(work.lists.find((l) => l.name === 'Meetings')))[0];
  check('TickTick: a weekly repeat on Mondays, 15 minutes before', meeting?.repeat?.every === 'week' && meeting.repeat.days?.join() === '1'
    && String(meeting.remind_at).startsWith('2026-11-30T08:45'), JSON.stringify(meeting));
  const groceries = (await tasksOf(home.lists.find((l) => l.name === 'Shopping')))[0];
  check('TickTick: a checklist’s items are steps', groceries?.subtasks?.length === 3 && groceries.subtasks.find((s) => s.title === 'Bread')?.done === true,
    JSON.stringify(groceries));
  const house = await tasksOf(home.lists.find((l) => l.name === 'House'));
  check('TickTick: completed, archived and won’t-do ones are done', ['Change the filter', 'Service the boiler', 'Paint the balcony']
    .every((title) => house.find((x) => x.title === title)?.done === true), JSON.stringify(house.map((x) => [x.title, x.done])));

  // A spreadsheet: the template as the page offers it, filled in, and a CSV saved by Excel in Spain.
  const col = (k) => EN[`import.csv.template.columns.${k}`];
  const template = (extra = []) => fileOf('Tasks template.xlsx', writeXlsx([
    ['title', 'list', 'due', 'notes', 'done', 'important'].map(col),
    ['Buy paint', 'Home jobs', '2026-11-30', 'White, matte', '', 'x'],
    ['Call the plumber', 'Home jobs', '2026-12-07', '', 'x', ''],
    ['Buy paint', 'Home jobs', '2026-12-14', 'Second coat', '', ''],
    ...extra,
  ], 'Tasks'));
  const csv = fileOf('Pendientes.csv', Buffer.from('Tarea;Fecha límite;Hecha\r\nRenew the passport;15/01/2027;\r\nPay the gym;03/12/2026;sí\r\n', 'latin1'));
  const s = await bring(() => sheet([template(), csv]));
  check('Spreadsheet: two lists, five tasks', s.dry.lists === 2 && s.dry.tasks === 5, JSON.stringify(s.dry));
  const sheets = await groupLists('Excel / CSV');
  check('Spreadsheet: a group "Excel / CSV": a list from the List column, one named after the CSV',
    sheets.lists.map((l) => l.name).sort().join() === 'Home jobs,Pendientes', JSON.stringify(sheets.lists));
  const jobs = await tasksOf(sheets.lists.find((l) => l.name === 'Home jobs'));
  const paint = jobs.filter((x) => x.title === 'Buy paint').sort((a, b) => a.due_date.localeCompare(b.due_date));
  check('Spreadsheet: the same title twice is two tasks; the template’s marks are Important and done',
    paint.length === 2 && paint[0].important === true && paint[0].notes === 'White, matte' && paint[1].due_date === '2026-12-14'
    && jobs.find((x) => x.title === 'Call the plumber')?.done === true, JSON.stringify(jobs));
  const pend = await tasksOf(sheets.lists.find((l) => l.name === 'Pendientes'));
  check('Spreadsheet: a CSV in Windows-1252 with days first', pend.find((x) => x.title === 'Pay the gym')?.done === true
    && pend.find((x) => x.title === 'Renew the passport')?.due_date === '2027-01-15', JSON.stringify(pend));

  // Any.do: a zip of CSVs, as it emails the completed tasks.
  const anydoZip = () => fileOf('Any.do export.zip', zipOf([
    { name: 'Personal.csv', data: 'Title,Due Date,Priority,Notes,Status\nBook flights,2026-12-12 09:00,High,Window seat,Completed\nPay the gym,2026-11-20,Normal,,Completed\n' },
    { name: 'Work.csv', data: 'Title,Due Date,Priority,Notes,Status\nSend the report,2026-11-25,Normal,Monthly,Completed\n' },
  ]));
  const a = await bring(() => sheet([anydoZip()], 'anydo'));
  const anydo = await groupLists('Any.do');
  check('Any.do: a group "Any.do", a list per CSV', anydo.lists.map((l) => l.name).sort().join() === 'Personal,Work' && a.report.done === 3,
    JSON.stringify({ lists: anydo.lists, report: a.report }));
  const flights = (await tasksOf(anydo.lists.find((l) => l.name === 'Personal'))).find((x) => x.title === 'Book flights');
  check('Any.do: high priority is Important; done, with its notes', flights?.important === true && flights.done === true && flights.notes === 'Window seat',
    JSON.stringify(flights));

  // Each again: nothing twice. A newer sheet: only its new row.
  const groupsBefore = (await noa('GET', '/api/groups')).data.map((x) => x.id).sort((x, y) => x - y).join();
  const again = [await bring(() => tickTick([backup])), await bring(() => sheet([template(), csv])), await bring(() => sheet([anydoZip()], 'anydo'))];
  check('Brought again, nothing comes twice: no list, no task',
    again.every((x) => x.real.every((r) => r.counts.lists === 0 && r.counts.tasks === 0)), JSON.stringify(again.map((x) => x.real.map((r) => r.counts))));
  check('…and each dry run said so first', again.every((x) => x.dry.tasks === 0 && x.dry.skipped === x.report.tasks),
    JSON.stringify(again.map((x) => [x.dry, x.report.tasks])));
  const newer = await bring(() => sheet([template([['Fix the tap', 'Home jobs', '2026-12-20', '', '', '']]), csv]));
  check('A newer sheet brings only its new row', newer.dry.tasks === 1 && newer.dry.lists === 0, JSON.stringify(newer.dry));
  const groups = (await noa('GET', '/api/groups')).data;
  check('Still one group per folder and source: no new one', groups.map((x) => x.id).sort((x, y) => x - y).join() === groupsBefore
    && ['TickTick', 'Excel / CSV', 'Any.do'].every((n) => groups.filter((x) => x.name === n).length === 1), JSON.stringify(groups.map((x) => x.name)));
}));
