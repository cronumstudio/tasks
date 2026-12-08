/**
 * Microsoft To Do into Tasks, whole: To Do read from a fake Graph by the page's own reader
 * (public/js/import/microsoft-todo.js readTodo), turned into bundles (toBundle), and sent as the
 * page sends them (POST /api/import, a dry run and then for real, then the photo through the task's
 * upload), to a Tasks of its own. Then the same To Do imported again: nothing twice. What each half
 * does alone is in test/import-microsoft-todo.test.js and test/import.test.js; this is that the two
 * halves agree.
 *
 *   node --test test/import-todo-flow.test.js
 */
import test from 'node:test';
import { startApp, client } from '../server/suite/tools/test-kit.mjs';
import { checks, SERVER, COOKIE_NAME } from './checks.js';
import { readTodo, readAttachment, toBundle } from '../public/js/import/microsoft-todo.js';

const ZONE = 'Europe/Madrid';
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
/** The smallest PNG there is (1×1): the server looks at a file's first bytes. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

/** Graph's To Do, as its docs show its objects: one page each, the steps along with the tasks. */
function fakeGraph() {
  const lists = [
    { id: 'L1==', displayName: 'Tasks', wellknownListName: 'defaultList', isOwner: true, isShared: false },
    { id: 'L2==', displayName: '🛒 Compras', wellknownListName: 'none', isOwner: true, isShared: true },
    { id: 'L3==', displayName: 'Flagged email', wellknownListName: 'flaggedEmails', isOwner: true, isShared: false },
  ];
  const base = { importance: 'normal', status: 'notStarted', isReminderOn: false, hasAttachments: false, categories: [], body: { content: '', contentType: 'text' }, createdDateTime: '2026-03-01T09:00:00Z' };
  const tasks = {
    'L1==': [
      { ...base, id: 'T1/a=', title: 'Pagar el alquiler', importance: 'high', dueDateTime: { dateTime: '2026-11-30T23:00:00.0000000', timeZone: 'UTC' }, recurrence: { pattern: { type: 'absoluteMonthly', interval: 1, dayOfMonth: 1, daysOfWeek: [], index: 'first', month: 0 }, range: { type: 'noEnd', startDate: '2026-12-01', endDate: '0001-01-01', numberOfOccurrences: 0 } } },
      { ...base, id: 'T2/b=', title: 'Pasaporte', status: 'completed', completedDateTime: { dateTime: '2026-11-20T10:00:00.0000000', timeZone: 'UTC' }, hasAttachments: true },
      { ...base, id: 'T3/c=', title: 'Llamar a Ana', isReminderOn: true, reminderDateTime: { dateTime: '2030-12-01T09:00:00.0000000', timeZone: ZONE }, body: { content: '<p>Lo de <b>mañana</b></p>', contentType: 'html' }, status: 'inProgress', categories: ['Familia'] },
    ],
    'L2==': [{ ...base, id: 'T4/d=', title: 'Leche' }, { ...base, id: 'T5/e=', title: 'Pan' }],
    'L3==': [{ ...base, id: 'T6/f=', title: 'Re: factura' }],
  };
  const steps = { 'T1/a=': [{ id: 's1', displayName: 'Transferencia', isChecked: true, createdDateTime: '2026-03-01T09:00:00Z' }, { id: 's2', displayName: 'Guardar el recibo', isChecked: false, createdDateTime: '2026-03-01T09:01:00Z' }] };
  const files = { 'T2/b=': [{ id: 'F1=', name: 'pasaporte.png', contentType: 'image/png', size: PNG.length, contentBytes: PNG.toString('base64') }] };
  const requests = [];
  const fetch = async (url) => {
    const at = new URL(url);
    requests.push(at.href);
    const parts = at.pathname.replace(/^\/v1\.0\//, '').split('/').map(decodeURIComponent);
    if (parts.join('/') === 'me/todo/lists') return json({ value: lists });
    const [, , , listId, , taskId, sub, fileId] = parts;
    if (!taskId) {
      const withSteps = at.searchParams.get('$expand') === 'checklistItems';
      return json({ value: (tasks[listId] || []).map((t) => (withSteps ? { ...t, checklistItems: steps[t.id] || [] } : t)) });
    }
    if (sub === 'checklistItems') return json({ value: steps[taskId] || [] });
    if (sub === 'attachments' && !fileId) return json({ value: (files[taskId] || []).map(({ contentBytes, ...meta }) => meta) });
    const found = (files[taskId] || []).find((f) => f.id === fileId);
    return found ? json(found) : new Response('{}', { status: 404 });
  };
  return { fetch, requests };
}

/** Sends the bundles as the page does: each a dry run first, then for real, then the photos. */
async function bring(who, site, graph) {
  const raw = await readTodo({ token: 'tok', fetch: graph.fetch, timeZone: ZONE });
  const { bundles, report, uploads } = await toBundle({ ...raw, timeZone: ZONE, now: Date.parse('2026-11-26T10:00:00Z'), groupName: 'Microsoft To Do' });
  const dry = [];
  const real = [];
  const created = new Map();
  for (const bundle of bundles) dry.push(await who('POST', '/api/import', { ...bundle, dry_run: true }));
  for (const bundle of bundles) {
    const answer = await who('POST', '/api/import', { ...bundle, dry_run: false });
    real.push(answer);
    for (const task of answer.data?.tasks || []) created.set(task.ref, task.id);
  }
  const sent = [];
  for (const file of uploads.filter((f) => created.has(f.task))) {
    const { name, contentType, bytes } = await readAttachment({ token: 'tok', fetch: graph.fetch, listId: file.listId, taskId: file.taskId, attachmentId: file.attachmentId });
    const res = await fetch(`${site.base}/api/tasks/${created.get(file.task)}/files?name=${encodeURIComponent(name)}`, {
      method: 'POST', headers: { 'Content-Type': contentType, Cookie: site.cookie() }, body: bytes,
    });
    sent.push(res.status);
  }
  return { bundles, report, uploads, dry, real, sent };
}

test('Microsoft To Do into Tasks, from Graph to the lists', (t) => checks(t, async ({ check, started }) => {
  const app = await startApp(SERVER, { prefix: 'tasks-todo-flow-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' } });
  t.after(() => app.stop());
  started('It starts', app.down, app.log);
  const admin = client(app.base, { cookieName: COOKIE_NAME });
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  await admin('POST', '/api/admin/users', { username: 'lia', password: 'lia-secret-1', display_name: 'Lía' });
  let cookie = '';
  const lia = client(app.base, { cookieName: COOKIE_NAME, onAnswer: ({ headers }) => {
    const set = (headers.getSetCookie?.() || []).find((c) => c.startsWith(`${COOKIE_NAME}=`));
    if (set) cookie = set.split(';')[0];
  } });
  const site = { base: app.base, cookie: () => cookie };
  await lia('POST', '/api/auth/login', { username: 'lia', password: 'lia-secret-1' });

  const graph = fakeGraph();
  const first = await bring(lia, site, graph);
  check('Two lists to bring: the flagged e-mails stay at Microsoft', first.bundles.length === 2 && first.report.lost.flaggedEmails === 1,
    JSON.stringify(first.report));
  check('Every dry run is taken as it is sent, and writes nothing', first.dry.every((a) => a.status === 200 && a.data.dry_run === true),
    JSON.stringify(first.dry.map((a) => a.data)));
  check('Every real one too', first.real.every((a) => a.status === 200 && a.data.dry_run === false), JSON.stringify(first.real.map((a) => a.data)));
  check('The photo goes up to its task; the document isn’t asked for', first.uploads.length === 1 && first.sent.length === 1 && first.sent[0] === 201,
    JSON.stringify({ uploads: first.uploads, sent: first.sent }));

  const ws = (await lia('GET', '/api/bootstrap')).data;
  const group = (await lia('GET', '/api/groups')).data.find((g) => g.name === 'Microsoft To Do');
  const lists = ws.lists.filter((l) => l.group_id === group?.id);
  check('The lists are in a group of their own, «Microsoft To Do»', Boolean(group) && lists.length === 2, JSON.stringify(ws.lists));
  const compras = lists.find((l) => l.name === 'Compras');
  check('A list’s emoji is its icon', compras?.icon === '🛒', JSON.stringify(compras));
  const tasksList = lists.find((l) => l.name === 'Tasks');
  const tasks = (await lia('GET', `/api/lists/${tasksList.id}/tasks`)).data;
  const byTitle = (title) => (tasks.tasks || tasks).find((x) => x.title === title);
  const rent = byTitle('Pagar el alquiler');
  check('The star is Important, the due date is the day in Madrid, the repeat is monthly on the 1st',
    rent?.important === true && rent.due_date === '2026-12-01' && rent.repeat?.every === 'month' && rent.repeat.day === 1, JSON.stringify(rent));
  check('Its steps, the done one done', rent?.subtasks?.length === 2 && rent.subtasks.find((x) => x.title === 'Transferencia')?.done === true && rent.subtasks.find((x) => x.title === 'Guardar el recibo')?.done === false && rent.subtasks.find((x) => x.title === 'Transferencia')?.sort_order === 0,
    JSON.stringify(rent?.subtasks));
  const passport = byTitle('Pasaporte');
  check('A completed one is done, with its date, and carries its photo', passport?.done === true && String(passport.completed_at).startsWith('2026-11-20')
    && (passport.attachments?.length ?? passport.files?.length ?? passport.attachment_count) >= 1, JSON.stringify(passport));
  const call = byTitle('Llamar a Ana');
  check('Notes from HTML are text, with the status and the categories written under them',
    /mañana/.test(call?.notes || '') && !/<b>/.test(call?.notes || '') && /In progress|in progress/.test(call?.notes || '') && /Familia/.test(call?.notes || ''),
    JSON.stringify(call?.notes));
  check('Its reminder is the instant in UTC', call?.remind_at === '2030-12-01T08:00:00Z' || String(call?.remind_at).startsWith('2030-12-01T08:00'), JSON.stringify(call?.remind_at));

  const again = await bring(lia, site, graph);
  check('Brought again, nothing comes twice: no list, no task, no photo',
    again.real.every((a) => a.data.counts.lists === 0 && a.data.counts.tasks === 0) && again.sent.length === 0,
    JSON.stringify(again.real.map((a) => a.data)));
  check('…and the dry run said so first', again.dry.reduce((n, a) => n + a.data.skipped.tasks, 0) === 5, JSON.stringify(again.dry.map((a) => a.data.skipped)));
  const after = (await lia('GET', '/api/bootstrap')).data.lists.filter((l) => l.group_id === group.id);
  check('Still the same two lists', after.length === 2, JSON.stringify(after));
}));
