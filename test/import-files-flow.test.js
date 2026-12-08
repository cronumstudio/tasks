/**
 * The file importers into Tasks, whole, one source at a time: the export read as the page reads it
 * (public/js/import/files.js, from a zip where the app gives one), turned into bundles by its
 * converter, and sent as the page sends them (flow.js: the dry run, then the pieces for real) to a
 * Tasks of its own. Then the same export brought again: nothing twice. Each half alone is in
 * test/import-files.test.js and test/import.test.js; this is that the two agree.
 *
 *   node --test test/import-files-flow.test.js
 */
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { startApp, client } from '../server/suite/tools/test-kit.mjs';
import { checks, SERVER, COOKIE_NAME, ROOT } from './checks.js';
import { zipOf, fileOf } from './zip-kit.js';
import { readChosen } from '../public/js/import/files.js';
import { pieces, dryRun } from '../public/js/import/flow.js';
import * as google from '../public/js/import/google-tasks.js';
import * as todoist from '../public/js/import/todoist.js';
import * as trello from '../public/js/import/trello.js';

const ZONE = 'Europe/Madrid';
const NOW = Date.parse('2026-11-27T10:00:00Z');
const fixture = (name) => fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'import', name));

/** As the page does it: read, convert, a dry run, then each piece for real. */
async function bring(who, source, files) {
  const texts = await readChosen(files, source.wanted ?? ((name) => /\.json$/i.test(name)));
  const convert = source.fromGoogleTasks ?? source.fromTodoist ?? source.fromTrello;
  const { bundles, report } = await convert(texts, { timeZone: ZONE, now: NOW });
  const post = async (body) => {
    const answer = await who('POST', '/api/import', body);
    if (answer.status !== 200) throw new Error(`${answer.status} ${JSON.stringify(answer.data)}`);
    return answer.data;
  };
  const dry = await dryRun(bundles, post);
  const real = [];
  for (const bundle of bundles) for (const piece of pieces(bundle)) real.push(await post({ ...piece, dry_run: false }));
  return { bundles, report, dry, real };
}

test('Google Tasks, Todoist and Trello into Tasks, from their export files to the lists', (t) => checks(t, async ({ check, started }) => {
  const app = await startApp(SERVER, { prefix: 'tasks-files-flow-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' } });
  t.after(() => app.stop());
  started('It starts', app.down, app.log);
  const admin = client(app.base, { cookieName: COOKIE_NAME });
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  await admin('POST', '/api/admin/users', { username: 'lia', password: 'lia-secret-1', display_name: 'Lía' });
  const lia = client(app.base, { cookieName: COOKIE_NAME });
  await lia('POST', '/api/auth/login', { username: 'lia', password: 'lia-secret-1' });

  const anyone = client(app.base, { cookieName: COOKIE_NAME });
  const pageHtml = await anyone('GET', '/import.html');
  check('The page is a plain file of the app, with the app’s own policy, and loads its script',
    pageHtml.status === 200 && /src="js\/import\/file-page\.js"/.test(String(pageHtml.data)), String(pageHtml.status));
  check('Its script is there', (await anyone('GET', '/js/import/file-page.js')).status === 200);

  const groupLists = async (name) => {
    const group = (await lia('GET', '/api/groups')).data.find((g) => g.name === name);
    const lists = (await lia('GET', '/api/bootstrap')).data.lists.filter((l) => l.group_id === group?.id);
    return { group, lists };
  };
  const tasksOf = async (list) => {
    const data = (await lia('GET', `/api/lists/${list.id}/tasks`)).data;
    return data.tasks || data;
  };

  // Google Tasks, from a full Takeout's Tasks.json, in the zip as Google gives it.
  const takeout = fileOf('takeout-20261121T092500Z-1-001.zip', zipOf([
    { name: 'Takeout/Tareas/Tasks.json', data: fixture('google-takeout-full.json') },
  ]));
  const g = await bring(lia, google, [takeout]);
  check('Google: the dry run said two lists and ten tasks', g.dry.lists === 2 && g.dry.tasks === 10, JSON.stringify(g.dry));
  const gl = await groupLists('Google Tasks');
  check('Google: its lists are in a group of their own, «Google Tasks»', gl.lists.length === 2, JSON.stringify(gl));
  const testList = await tasksOf(gl.lists.find((l) => l.name === 'Errands'));
  const call = testList.find((x) => x.title === 'Call the plumber');
  check('Google: a starred task is Important, on its day (midnight in Madrid), with its details as notes',
    call?.important === true && call.due_date === '2026-11-23' && call.notes === 'Ask about the kitchen tap', JSON.stringify(call));
  const passport = testList.find((x) => x.title === 'Renew the passport');
  check('Google: a subtask is a step', passport?.due_date === '2026-11-24' && passport.subtasks?.length === 1 && passport.subtasks[0].title === 'Book an appointment', JSON.stringify(passport));
  const plants = testList.find((x) => x.title === 'Water the plants');
  check('Google: the list’s recurrence is the task’s repeat: Saturdays, 30 times',
    plants?.repeat?.every === 'week' && plants.repeat.days?.[0] === 6 && plants.repeat.until === '2027-06-19' && plants.due_date === '2026-11-28', JSON.stringify(plants));

  // Todoist, from a backup zip of three projects, one as Todoist exports it by default (relative dates).
  const backup = fileOf('Todoist backup.zip', zipOf([
    { name: 'Inbox [100].csv', data: 'TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,AUTHOR,RESPONSIBLE,DATE,DATE_LANG,TIMEZONE\ntask,Comprar sellos,,4,1,Lía (1),,tomorrow,en,Europe/Madrid\n' },
    { name: 'Casa [2203306141].csv', data: fixture('todoist-casa.csv') },
    { name: 'Errands [2203306142].csv', data: fixture('todoist-relative-es.csv') },
  ]));
  const d = await bring(lia, todoist, [backup]);
  check('Todoist: every piece went in', d.real.length === 3 && d.real.every((a) => a.dry_run === false), JSON.stringify(d.real));
  const tl = await groupLists('Todoist');
  check('Todoist: one list per project, in a group «Todoist»', tl.lists.map((l) => l.name).sort().join() === 'Casa,Errands,Inbox', JSON.stringify(tl.lists));
  const real = await tasksOf(tl.lists.find((l) => l.name === 'Errands'));
  const dentist = real.find((x) => x.title === 'Dentista');
  check('Todoist: «in 3 days at 10:00» is the day, and 10:00 in Madrid its reminder',
    dentist?.due_date === '2026-11-30' && String(dentist.remind_at).startsWith('2026-11-30T09:00'), JSON.stringify(dentist));
  const daily = real.find((x) => x.title === 'Pagar el alquiler');
  check('Todoist: "every day 1" in Spanish repeats every day, as Todoist has it', daily?.repeat?.every === 'day' && daily.priority === 'high', JSON.stringify(daily));
  const casa = await tasksOf(tl.lists.find((l) => l.name === 'Casa'));
  const rent = casa.find((x) => x.title === 'Pagar el alquiler');
  check('Todoist: p1 is high, the monthly repeat is on the 1st, and the labels are in the notes',
    rent?.priority === 'high' && rent.repeat?.every === 'month' && rent.repeat.day === 1 && /@casa/.test(rent.notes || ''), JSON.stringify(rent));
  const trip = casa.find((x) => x.title === 'Plan del viaje');
  check('Todoist: sub-tasks four deep are steps', [...(trip?.subtasks || [])].sort((a, b) => a.sort_order - b.sort_order).map((s) => s.title).join('|') === 'Billetes|› Ida|› › Vuelta', JSON.stringify(trip?.subtasks));

  // Trello, a board's JSON as saved from its menu.
  const r = await bring(lia, trello, [fileOf('reforma.json', fixture('trello-board.json'), 'application/json')]);
  const rl = await groupLists('Reforma del piso');
  check('Trello: the board is a group named after it, with its three open lists',
    rl.lists.length === 3 && r.report.lost.archivedListCards === 1, JSON.stringify({ lists: rl.lists, lost: r.report.lost }));
  const todo = await tasksOf(rl.lists.find((l) => l.name === 'Por hacer'));
  const taps = todo.find((x) => x.title === 'Cambiar los grifos del baño');
  check('Trello: checklists are steps, the reminder is still to come, the attachment is a link',
    taps?.subtasks?.length === 3 && String(taps.remind_at).startsWith('2030-12-03T16:00') && /presupuesto\.pdf/.test(taps.notes || ''), JSON.stringify(taps));

  // Each one again: nothing comes twice.
  const again = [await bring(lia, google, [takeout]), await bring(lia, todoist, [backup]),
    await bring(lia, trello, [fileOf('reforma.json', fixture('trello-board.json'))])];
  check('Brought again, nothing comes twice: no list, no task',
    again.every((a) => a.real.every((x) => x.counts.lists === 0 && x.counts.tasks === 0)), JSON.stringify(again.map((a) => a.real.map((x) => x.counts))));
  check('…and each dry run said so first', again.every((a) => a.dry.tasks === 0 && a.dry.skipped === a.report.tasks),
    JSON.stringify(again.map((a) => [a.dry, a.report.tasks])));
  const groups = (await lia('GET', '/api/groups')).data.map((x) => x.name);
  check('Still one group per source', ['Google Tasks', 'Todoist', 'Reforma del piso'].every((n) => groups.filter((x) => x === n).length === 1), JSON.stringify(groups));
}));
