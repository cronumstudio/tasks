/**
 * Microsoft To Do's importer in the browser (public/js/import/microsoft-todo.js): Graph read with a
 * fake Graph here (paging, the steps with the tasks or one by one, attachments, four requests at a
 * time, busy answers tried again, a token gone, a read stopped), and what toBundle makes of To Do's
 * data: every field of a task, the due dates Graph moves to UTC, each kind of repeat (and the ones
 * ours can't say), the lengths the server takes, and the report of what stays behind. The objects
 * are Graph's own (todoTaskList, todoTask, checklistItem, taskFileAttachment, as its docs show them).
 *
 *   node --test test/import-microsoft-todo.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  readTodo, readAttachment, toBundle, refOf, htmlToMarkdown, plainBody, decodeEntities, LABELS, LIMITS, GRAPH, TodoError,
} from '../public/js/import/microsoft-todo.js';
import { normalizeRepeat } from '../public/js/repeat.js';

const ZONE = 'Europe/Madrid';
const NOW = Date.parse('2026-11-26T10:00:00Z');
const IMPORT_ID = 'run-0001-test';
const REF = /^[\w-]{8,64}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/* ------------------------------ Graph's data ------------------------------ */

const list = (id, over = {}) => ({
  '@odata.etag': 'W/"m1fdwWoFiE2YS9yegTKoYwAA/ZGllQ=="',
  displayName: `List ${id}`,
  isOwner: true,
  isShared: false,
  wellknownListName: 'none',
  id: `AAMkADIyAAAhrbP${id}AAA=`,
  ...over,
});

const task = (id, over = {}) => ({
  '@odata.etag': 'W/"xzyPKP0BiUGgld+lMKXwbQAAgdhkVw=="',
  importance: 'normal',
  isReminderOn: false,
  status: 'notStarted',
  title: `Task ${id}`,
  createdDateTime: '2026-03-01T09:15:19.9359889Z',
  lastModifiedDateTime: '2026-03-01T09:15:20.0614375Z',
  hasAttachments: false,
  categories: [],
  id: `AAkALgAAAAAAHYQDEapmEc2byACqAC-EWg0AxzyPKP0BiUGgld-lMKXwbQAAgdgJq/${id}=`,
  body: { content: '', contentType: 'text' },
  ...over,
});

const recurrence = (pattern, range = {}) => ({
  pattern: {
    type: 'weekly', interval: 1, month: 0, dayOfMonth: 0, daysOfWeek: [], firstDayOfWeek: 'sunday', index: 'first', ...pattern,
  },
  range: {
    type: 'noEnd', startDate: '2026-12-03', endDate: '0001-01-01', recurrenceTimeZone: 'UTC', numberOfOccurrences: 0, ...range,
  },
});

const step = (id, displayName, createdDateTime, isChecked = false) => ({
  displayName, createdDateTime, isChecked, checkedDateTime: isChecked ? '2026-03-02T10:00:00Z' : null, id: `51d8a471-2e9d-4f53-9937-c33a8742d2${id}`,
});

const file = (id, name, contentType, size, contentBytes = 'AAEC') => ({
  id: `AAMkAGUzY5QKjAAABEgAQAMkpJI_X-LBFgvrv1PlZ${id}=`, name, contentType, size, lastModifiedDateTime: '2026-03-01T09:24:36Z', contentBytes,
});

/** An Outlook body, as Graph gives one: the style block in the head, a line per div. */
const OUTLOOK_HTML = '<html>\r\n<head>\r\n<meta http-equiv="Content-Type" content="text/html; charset=utf-8">\r\n'
  + '<meta content="text/html; charset=us-ascii">\r\n<style type="text/css" style="display:none">\r\n<!--\r\np\r\n\t{margin-top:0;\r\n\tmargin-bottom:0}\r\n-->\r\n</style>\r\n'
  + '</head>\r\n<body dir="ltr">\r\n<div class="elementToProof" style="font-family:Aptos,Calibri,Helvetica,sans-serif;font-size:12pt;color:rgb(0,0,0)">'
  + 'Call <b>Ana </b>about the <i>flat</i> &amp; the caf&eacute;<br>before Friday</div>\r\n'
  + '<p>Her page: <a href="https://example.com/ana?x=1&amp;y=2">Ana&#39;s page</a></p>\r\n'
  + '<ul><li>keys</li><li>contract<ol><li>sign</li><li>copy</li></ol></li></ul>\r\n<p>&nbsp;</p>\r\n<p>Thanks &#8364; &#x1F600;</p>\r\n</body>\r\n</html>\r\n';

/** One list of tasks through toBundle, for the tests of single fields. */
async function convert(tasks, { steps = {}, files = {}, listOver = {}, ...options } = {}) {
  const only = list('A', listOver);
  const { bundles, report, uploads } = await toBundle({
    lists: [only], tasksByList: { [only.id]: tasks }, stepsByTask: steps, attachmentsByTask: files,
    timeZone: ZONE, now: NOW, importId: IMPORT_ID, ...options,
  });
  return { bundle: bundles[0], tasks: bundles[0].lists[0].tasks, report, uploads };
}

/* --------------------------------- refs ----------------------------------- */

test('refOf is "todo-" and the first 40 hex digits of the id\'s SHA-256, the same every time, as the bundle wants refs', async () => {
  const id = 'AAkALgAAAAAAHYQDEapmEc2byACqAC-EWg0AxzyPKP0BiUGgld-lMKXwbQAAgdgJqAAA/x+y=';
  const ref = await refOf(id);
  assert.equal(ref, `todo-${createHash('sha256').update(id).digest('hex').slice(0, 40)}`);
  assert.equal(await refOf(id), ref);
  assert.match(ref, REF);
  assert.notEqual(await refOf(`${id}B`), ref);
  assert.equal(await refOf('abc'), 'todo-ba7816bf8f01cfea414140de5dae2223b00361a3');
});

/* ------------------------------- the lists -------------------------------- */

test('one bundle per list, all of one import, in the group; the flagged e-mails left in Outlook and counted, shared lists counted, a leading emoji as the icon', async () => {
  const lists = [
    list('1', { displayName: 'Tasks', wellknownListName: 'defaultList' }),
    list('2', { displayName: '🛒 Shopping', isShared: true }),
    list('3', { displayName: 'Flagged email', wellknownListName: 'flaggedEmails' }),
    list('4', { displayName: '👩🏽‍💻Work', isOwner: false, isShared: true }),
    list('5', { displayName: '🇪🇸 Spain trip' }),
    list('6', { displayName: '🎉' }),
    list('7', { displayName: '2026 plans' }),
    list('8', { displayName: 'L'.repeat(100) }),
  ];
  const tasksByList = {
    [lists[0].id]: [task('a'), task('b')],
    [lists[1].id]: [task('c')],
    [lists[2].id]: [task('d'), task('e'), task('f')],
  };
  const { bundles, report } = await toBundle({
    lists, tasksByList, stepsByTask: {}, attachmentsByTask: {}, timeZone: ZONE, now: NOW, importId: IMPORT_ID, groupName: 'From To Do',
  });
  assert.equal(bundles.length, 7);
  for (const bundle of bundles) {
    assert.deepEqual(Object.keys(bundle), ['source', 'import_id', 'dry_run', 'group', 'lists']);
    assert.equal(bundle.source, 'microsoft-todo');
    assert.equal(bundle.import_id, IMPORT_ID);
    assert.equal(bundle.dry_run, false);
    assert.deepEqual(bundle.group, { name: 'From To Do' });
    assert.equal(bundle.lists.length, 1);
    assert.match(bundle.lists[0].ref, REF);
  }
  assert.deepEqual(bundles.map((b) => [b.lists[0].name, b.lists[0].icon]), [
    ['Tasks', null],
    ['Shopping', '🛒'],
    ['Work', '👩🏽‍💻'],
    ['Spain trip', '🇪🇸'],
    ['🎉', '🎉'],
    ['2026 plans', null],
    [`${'L'.repeat(79)}…`, null],
  ]);
  assert.equal(bundles[0].lists[0].tasks.length, 2);
  assert.equal(bundles[0].lists[0].ref, await refOf(lists[0].id));
  assert.equal(report.lists, 7);
  assert.equal(report.tasks, 3);
  assert.equal(report.lost.flaggedEmails, 3);
  assert.equal(report.lost.shared, 2);
  assert.equal(report.lost.groups, true);
  // Without a name for the run, the run gets a new id; the group is To Do's.
  const fresh = await toBundle({ lists: lists.slice(0, 2), tasksByList, timeZone: ZONE, now: NOW });
  assert.match(fresh.bundles[0].import_id, REF);
  assert.equal(fresh.bundles[0].import_id, fresh.bundles[1].import_id);
  assert.deepEqual(fresh.bundles[0].group, { name: 'Microsoft To Do' });
});

/* ------------------------------- the tasks -------------------------------- */

test('a completed task comes done, with the moment it was completed; the other states come pending, with a line in the notes, counted', async () => {
  const { tasks, report } = await convert([
    task('done', { status: 'completed', completedDateTime: { dateTime: '2026-11-20T10:00:00.0000000', timeZone: 'UTC' } }),
    task('open'),
    task('going', { status: 'inProgress', body: { content: 'Half way', contentType: 'text' } }),
    task('waiting', { status: 'waitingOnOthers' }),
    task('later', { status: 'deferred' }),
  ]);
  assert.deepEqual(tasks.map((t) => [t.done, t.completed_at]), [
    [true, '2026-11-20T10:00:00Z'], [false, null], [false, null], [false, null], [false, null],
  ]);
  assert.deepEqual(tasks.map((t) => t.notes), [null, null, 'Half way\n\nStatus: In progress', 'Status: Waiting on others', 'Status: Deferred']);
  assert.equal(report.done, 1);
  assert.equal(report.lost.statusNoted, 3);

  // The page passes its own words.
  const labels = { status: 'Estado: {status}', statuses: { inProgress: 'en curso', waitingOnOthers: 'esperando', deferred: 'aplazada' } };
  const spanish = await convert([task('going', { status: 'inProgress' })], { labels });
  assert.equal(spanish.tasks[0].notes, 'Estado: en curso');
  assert.equal(LABELS.status, 'Status: {status}');
});

test('the star (importance high) is Important; low and normal are not, and the priority is always none', async () => {
  const { tasks } = await convert([task('h', { importance: 'high' }), task('n'), task('l', { importance: 'low' })]);
  assert.deepEqual(tasks.map((t) => [t.important, t.priority]), [[true, 'none'], [false, 'none'], [false, 'none']]);
});

test('a text body comes as it is, an HTML one as Markdown; created_at is createdDateTime in UTC', async () => {
  const { tasks } = await convert([
    task('text', { body: { content: 'Milk\r\n2 litres\r\n\r\n**not bold** <b>as typed</b>', contentType: 'text' } }),
    task('html', { body: { content: OUTLOOK_HTML, contentType: 'html' } }),
    task('empty', { body: { content: '<html><head><style>p{margin:0}</style></head><body><div></div></body></html>', contentType: 'html' } }),
  ]);
  assert.equal(tasks[0].notes, 'Milk\n2 litres\n\n**not bold** <b>as typed</b>');
  assert.equal(tasks[1].notes, [
    'Call **Ana** about the *flat* & the café',
    'before Friday',
    '',
    "Her page: Ana's page (https://example.com/ana?x=1&y=2)",
    '',
    '- keys',
    '- contract',
    '  1. sign',
    '  2. copy',
    '',
    'Thanks € 😀',
  ].join('\n'));
  assert.equal(tasks[2].notes, null);
  assert.equal(tasks[0].created_at, '2026-03-01T09:15:19Z');
});

test('HTML as Markdown: paragraphs and line breaks, links, lists, bold and italic, entities; the rest is its text', () => {
  const cases = [
    ['<p>One</p><p>Two</p>', 'One\n\nTwo'],
    ['<div>One</div><div>Two</div>', 'One\nTwo'],
    ['One<br>Two<br><br>Three', 'One\nTwo\n\nThree'],
    ['<p>  lots   of\n\t space  </p>', 'lots of space'],
    ['<a href="https://example.com">https://example.com</a>', 'https://example.com'],
    ['<a href="mailto:ana@example.com">ana@example.com</a>', 'ana@example.com'],
    ['<a href="https://example.com/a b">a (b)</a>', 'a (b) (https://example.com/a%20b)'],
    ['<a href="https://example.com/">https://example.com</a>', 'https://example.com'],
    ['Write to <a href="mailto:ana@example.com">Ana</a>.', 'Write to Ana (ana@example.com).'],
    ['<a href="javascript:alert(1)">click</a>', 'click'],
    ['<a href="https://example.com"></a>', 'https://example.com'],
    ['<b>bold</b> <strong>strong</strong> <i>it</i> <em>em</em>', '**bold** **strong** *it* *em*'],
    ['x<b> spaced </b>y', 'x **spaced** y'],
    ['<b><strong>once</strong></b>', '**once**'],
    ['<b> </b>empty', 'empty'],
    ['<b>never closed', 'never closed'],
    ['<ol start="3"><li>c</li><li>d</li></ol>', '3. c\n4. d'],
    ['<ul><li><p>in a paragraph</p></li><li></li><li>last</li></ul>', '- in a paragraph\n- last'],
    ['<h1>Title</h1>text', 'Title\n\ntext'],
    ['<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>', 'a b\nc'],
    ['<span style="color:red">red</span> <u>under</u> <font face="Arial">font</font><o:p></o:p>', 'red under font'],
    ['<script>alert(1)</script><style>p{}</style>shown', 'shown'],
    ['<!--[if gte mso 9]><xml>x</xml><![endif]--><![if !supportLists]>·<![endif]>item', '·item'],
    ['a &lt;b&gt; c &quot;d&quot; &apos;e&apos;', 'a <b> c "d" \'e\''],
    ['1 < 2 and 3 > 2', '1 < 2 and 3 > 2'],
    ['<pre>  kept\n    as is</pre>after', 'kept\n    as is\n\nafter'],
  ];
  for (const [html, markdown] of cases) assert.equal(htmlToMarkdown(html), markdown, html);
  // The notes show a bare address as a link, so "words (address)" links all of the address and nothing else.
  assert.doesNotMatch(htmlToMarkdown(OUTLOOK_HTML), /\]\(/);
  assert.equal(decodeEntities('&aacute;&Eacute;&ntilde;&Ntilde;&uuml;&ccedil;&agrave;&ocirc;&szlig;&iquest;&iexcl;&hellip;&mdash;'), 'áÉñÑüçàôß¿¡…—');
  assert.equal(decodeEntities('&#225;&#xE9;&#0;&#x110000;&nosuch;&constructor;'), 'áé��&nosuch;&constructor;');
});

test('a formatted note Graph gives as Outlook text: its links and list marks become plain text, the rest stays as typed', async () => {
  const outlook = 'Hello bold and italic\r\n\r\n  *   one\r\n  *   two\r\n      *   nested\r\n\r\n  1.  first\r\n  2.  second\r\n\r\n'
    + 'link<https://cronumstudio.com> & more, https://example.com<https://example.com/> and Ana<mailto:ana@example.com>';
  assert.equal(plainBody(outlook), [
    'Hello bold and italic',
    '',
    '- one',
    '- two',
    '    - nested',
    '',
    '1. first',
    '2. second',
    '',
    'link (https://cronumstudio.com) & more, https://example.com and Ana (ana@example.com)',
  ].join('\n'));
  const typed = '**not bold** <b>as typed</b>\n* a list as typed\n1. one\nsee <https://example.com/a (b)>';
  assert.equal(plainBody(typed), '**not bold** <b>as typed</b>\n* a list as typed\n1. one\nsee <https://example.com/a (b)>');
  assert.equal(plainBody('see <https://example.com/a>'), 'see (https://example.com/a)');
  const { tasks } = await convert([task('outlook', { body: { content: outlook, contentType: 'text' } })]);
  assert.equal(tasks[0].notes, plainBody(outlook));
});

test('due dates: one Graph moved to UTC goes back to the person\'s zone (15 April in Madrid comes as 14 April 22:00 UTC); one in a zone is its day as written', async () => {
  const due = (dateTime, timeZone) => task(dateTime, { dueDateTime: { dateTime, timeZone } });
  const madrid = await convert([
    due('2023-04-14T22:00:00.0000000', 'UTC'),
    due('2026-12-14T23:00:00.0000000', 'UTC'),
    due('2026-04-15T00:00:00.0000000', 'Europe/Madrid'),
    due('2026-04-15T00:00:00.0000000', 'Romance Standard Time'),
    task('none'),
  ]);
  assert.deepEqual(madrid.tasks.map((t) => t.due_date), ['2023-04-15', '2026-12-15', '2026-04-15', '2026-04-15', null]);

  // West of UTC: midnight there is 04:00 UTC in summer; a day written at midnight UTC is that day, not the one before.
  const newYork = await convert([
    due('2026-04-15T04:00:00.0000000', 'UTC'),
    due('2026-04-15T00:00:00.0000000', 'UTC'),
    due('2026-04-15T00:00:00.0000000', 'America/New_York'),
  ], { timeZone: 'America/New_York' });
  assert.deepEqual(newYork.tasks.map((t) => t.due_date), ['2026-04-15', '2026-04-15', '2026-04-15']);

  const tokyo = await convert([due('2026-04-14T15:00:00.0000000', 'UTC')], { timeZone: 'Asia/Tokyo' });
  assert.equal(tokyo.tasks[0].due_date, '2026-04-15');
});

test('a reminder comes when it is on, as a UTC moment: from the zone Graph says, in summer and winter, and a zone it names its own way as the person\'s', async () => {
  const remind = (dateTime, timeZone, isReminderOn = true) => task(`${dateTime}${timeZone}`, { isReminderOn, reminderDateTime: { dateTime, timeZone } });
  const { tasks } = await convert([
    remind('2026-12-04T09:00:00.0000000', 'Europe/Madrid'),
    remind('2026-07-01T09:00:00.0000000', 'Europe/Madrid'),
    remind('2026-12-04T08:30:00.0000000', 'UTC'),
    remind('2026-12-04T09:00:00.0000000', 'W. Europe Standard Time'),
    remind('2026-12-04T09:00:00.0000000', 'America/New_York'),
    remind('2026-12-04T09:00:00.0000000', 'Europe/Madrid', false),
  ]);
  assert.deepEqual(tasks.map((t) => t.remind_at), [
    '2026-12-04T08:00:00Z', '2026-07-01T07:00:00Z', '2026-12-04T08:30:00Z', '2026-12-04T08:00:00Z', '2026-12-04T14:00:00Z', null,
  ]);
});

/* ------------------------------- repeats ---------------------------------- */

test('each kind of repeat To Do has that ours can say becomes our rule, with its interval and its end, and passes normalizeRepeat as it is', async () => {
  const inZone = (day) => ({ dateTime: `${day}T00:00:00.0000000`, timeZone: ZONE });
  const cases = [
    ['every 2 days', recurrence({ type: 'daily', interval: 2 }), '2026-12-02', { every: 'day', interval: 2, from: 'due' }],
    ['weekly on Thursday and Monday', recurrence({ daysOfWeek: ['thursday', 'monday'] }), '2026-12-03', { every: 'week', interval: 1, from: 'due', days: [1, 4] }],
    ['every 2 weeks on Sunday', recurrence({ interval: 2, daysOfWeek: ['sunday'] }), '2026-12-06', { every: 'week', interval: 2, from: 'due', days: [7] }],
    ['weekdays', recurrence({ daysOfWeek: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'] }), '2026-12-03', { every: 'week', interval: 1, from: 'due', days: [1, 2, 3, 4, 5] }],
    ['monthly on the 31st', recurrence({ type: 'absoluteMonthly', dayOfMonth: 31 }), '2026-12-31', { every: 'month', interval: 1, from: 'due', day: 31 }],
    ['every 3 months on the 15th', recurrence({ type: 'absoluteMonthly', interval: 3, dayOfMonth: 15 }), '2026-12-15', { every: 'month', interval: 3, from: 'due', day: 15 }],
    ['yearly on 15 March', recurrence({ type: 'absoluteYearly', month: 3, dayOfMonth: 15 }), '2027-03-15', { every: 'year', interval: 1, from: 'due', day: 15, month: 3 }],
    ['weekly on Friday until 30 June', recurrence({ daysOfWeek: ['friday'] }, { type: 'endDate', startDate: '2026-12-04', endDate: '2027-06-30' }), '2026-12-04',
      { every: 'week', interval: 1, from: 'due', days: [5], until: '2027-06-30' }],
    // Thu 3, Mon 7, Thu 10, Mon 14, Thu 17 December.
    ['Mon and Thu, 5 times', recurrence({ daysOfWeek: ['monday', 'thursday'] }, { type: 'numbered', numberOfOccurrences: 5 }), '2026-12-03',
      { every: 'week', interval: 1, from: 'due', days: [1, 4], until: '2026-12-17' }],
    ['daily, 10 times', recurrence({ type: 'daily' }, { type: 'numbered', startDate: '2026-12-01', numberOfOccurrences: 10 }), '2026-12-01',
      { every: 'day', interval: 1, from: 'due', until: '2026-12-10' }],
    // 31 January, 28 February, 31 March.
    ['on the 31st, 3 times', recurrence({ type: 'absoluteMonthly', dayOfMonth: 31 }, { type: 'numbered', startDate: '2027-01-31', numberOfOccurrences: 3 }), '2027-01-31',
      { every: 'month', interval: 1, from: 'due', day: 31, until: '2027-03-31' }],
    ['yearly, twice', recurrence({ type: 'absoluteYearly', month: 2, dayOfMonth: 29 }, { type: 'numbered', startDate: '2028-02-29', numberOfOccurrences: 2 }), '2028-02-29',
      { every: 'year', interval: 1, from: 'due', day: 29, month: 2, until: '2029-02-28' }],
    ['weekly with no day said: the due date\'s', recurrence({ daysOfWeek: [] }), '2026-12-02', { every: 'week', interval: 1, from: 'due', days: [3] }],
  ];
  const { tasks, report } = await convert(cases.map(([name, rec, day]) => task(name, { title: name, recurrence: rec, dueDateTime: inZone(day) })));
  cases.forEach(([name, , day, rule], at) => {
    assert.equal(tasks[at].due_date, day, name);
    assert.deepEqual(tasks[at].repeat, rule, name);
    assert.deepEqual(normalizeRepeat(tasks[at].repeat, tasks[at].due_date), tasks[at].repeat, name);
    assert.equal(tasks[at].notes, null, name);
  });
  assert.equal(report.lost.unsupportedRepeat, 0);
});

test('a repeating task with no due date takes the first day of its series (Graph\'s startDate), else today', async () => {
  const { tasks } = await convert([
    task('fri', { recurrence: recurrence({ daysOfWeek: ['friday'] }, { startDate: '2026-12-04' }) }),
    task('wed-start', { recurrence: recurrence({ daysOfWeek: ['friday'] }, { startDate: '2026-12-02' }) }),
    task('monthly', { recurrence: recurrence({ type: 'absoluteMonthly', dayOfMonth: 10 }, { startDate: '2026-12-10', type: 'endDate', endDate: '2027-03-10' }) }),
    task('nothing', { recurrence: recurrence({ type: 'daily' }, { startDate: null }) }),
  ]);
  assert.deepEqual(tasks.map((t) => t.due_date), ['2026-12-04', '2026-12-04', '2026-12-10', '2026-11-26']);
  assert.deepEqual(tasks[2].repeat, { every: 'month', interval: 1, from: 'due', day: 10, until: '2027-03-10' });
  for (const t of tasks) assert.deepEqual(normalizeRepeat(t.repeat, t.due_date), t.repeat);
});

test('a repeat ours can\'t say ("the second Tuesday", every 120 days) comes as words in the notes, counted, and no rule', async () => {
  const { tasks, report } = await convert([
    task('second-tuesday', { recurrence: recurrence({ type: 'relativeMonthly', index: 'second', daysOfWeek: ['tuesday'] }) }),
    task('last-friday', { recurrence: recurrence({ type: 'relativeMonthly', interval: 2, index: 'last', daysOfWeek: ['friday'] }, { type: 'endDate', endDate: '2027-06-30' }) }),
    task('first-monday-march', {
      dueDateTime: { dateTime: '2027-03-01T00:00:00.0000000', timeZone: ZONE },
      recurrence: recurrence({ type: 'relativeYearly', index: 'first', daysOfWeek: ['monday'], month: 3 }, { type: 'numbered', numberOfOccurrences: 10 }),
    }),
    task('every-120-days', { recurrence: recurrence({ type: 'daily', interval: 120 }), body: { content: 'Filter', contentType: 'text' } }),
  ]);
  assert.deepEqual(tasks.map((t) => t.repeat), [null, null, null, null]);
  assert.deepEqual(tasks.map((t) => t.notes), [
    'Repeated: every month on the second Tuesday',
    'Repeated: every 2 months on the last Friday, until 2027-06-30',
    'Repeated: every year on the first Monday of March, 10 times',
    'Filter\n\nRepeated: every 120 days',
  ]);
  // Without a rule a task needs no due date: none is made up.
  assert.deepEqual(tasks.map((t) => t.due_date), [null, null, '2027-03-01', null]);
  assert.equal(report.lost.unsupportedRepeat, 4);
});

test('a done task repeats no more: To Do made its next one, which comes as a task of its own', async () => {
  const { tasks, report } = await convert([
    task('done-weekly', { status: 'completed', recurrence: recurrence({ daysOfWeek: ['friday'] }), dueDateTime: { dateTime: '2026-11-20T00:00:00.0000000', timeZone: ZONE } }),
    task('done-relative', { status: 'completed', recurrence: recurrence({ type: 'relativeMonthly', index: 'first', daysOfWeek: ['monday'] }) }),
    task('next-weekly', { recurrence: recurrence({ daysOfWeek: ['friday'] }), dueDateTime: { dateTime: '2026-11-27T00:00:00.0000000', timeZone: ZONE } }),
  ]);
  assert.deepEqual(tasks.map((t) => t.repeat?.every ?? null), [null, null, 'week']);
  assert.deepEqual(tasks.map((t) => t.notes), [null, null, null]);
  assert.equal(report.lost.unsupportedRepeat, 0);
});

/* ---------------------------- steps and the rest -------------------------- */

test('steps come in the order they were made, with their tick, at most 100 of 300 characters each', async () => {
  const one = task('steps');
  const many = task('many');
  const { tasks, report } = await convert([one, many], {
    steps: {
      [one.id]: [
        step('03', 'Third', '2026-03-01T09:30:00.0000000Z'),
        step('01', 'First', '2026-03-01T09:10:00.1000000Z', true),
        step('02', '  Second\tone  ', '2026-03-01T09:20:00Z'),
        step('04', '   ', '2026-03-01T09:40:00Z'),
        step('05', 'S'.repeat(400), '2026-03-01T09:50:00Z'),
      ],
      [many.id]: Array.from({ length: 130 }, (_, i) => step(String(i).padStart(3, '0'), `Step ${i}`, new Date(Date.UTC(2026, 2, 1, 10, 0, i)).toISOString())),
    },
  });
  assert.deepEqual(tasks[0].steps.slice(0, 3), [{ title: 'First', done: true }, { title: 'Second one', done: false }, { title: 'Third', done: false }]);
  assert.equal(tasks[0].steps.length, 4);
  assert.equal(tasks[0].steps[3].title.length, 300);
  assert.ok(tasks[0].steps[3].title.endsWith('…'));
  assert.equal(tasks[1].steps.length, 100);
  assert.equal(tasks[1].steps[0].title, 'Step 0');
  assert.equal(tasks[1].steps[99].title, 'Step 99');
  assert.equal(report.steps, 104);
});

test('categories and linked items come as lines in the notes; categories and start dates are counted as left behind', async () => {
  const { tasks, report } = await convert([
    task('tagged', { categories: ['Red category', 'Work'], body: { content: 'Ring the bank', contentType: 'text' } }),
    task('started', { startDateTime: { dateTime: '2026-11-20T00:00:00.0000000', timeZone: 'UTC' } }),
    task('linked', {
      linkedResources: [
        { applicationName: 'Outlook', displayName: 'Re: the flat', externalId: 'AAMkAD', webUrl: 'https://outlook.live.com/mail/0/inbox/id/AAQk', id: '30911960-7321-4cba-9ba0-cdb68e2984d1' },
        { applicationName: 'Partner App Name', displayName: '', externalId: 'teset1243434', webUrl: 'http://microsoft.com', id: '30911960-7321-4cba-9ba0-cdb68e2984d2' },
        { applicationName: 'Bad', displayName: 'Bad', externalId: 'x', webUrl: 'javascript:alert(1)', id: '30911960-7321-4cba-9ba0-cdb68e2984d3' },
      ],
    }),
  ]);
  assert.deepEqual(tasks.map((t) => t.notes), [
    'Ring the bank\n\nCategories: Red category, Work',
    null,
    'Link: Re: the flat (https://outlook.live.com/mail/0/inbox/id/AAQk)\nLink: Partner App Name (http://microsoft.com)',
  ]);
  assert.equal(report.lost.categories, 1);
  assert.equal(report.lost.startDates, 1);
  assert.equal(report.lost.myDay, 0);
});

test('titles are cut at 500 and notes at 10000 characters, with an ellipsis; the lines added here are never what is cut', async () => {
  const { tasks } = await convert([
    task('long', { title: 'T'.repeat(600), status: 'inProgress', categories: ['Blue'], body: { content: 'n'.repeat(12_000), contentType: 'text' } }),
    task('blank', { title: '  ' }),
    task('emoji', { title: `${'x'.repeat(498)}😀😀` }),
  ]);
  assert.equal(tasks[0].title.length, LIMITS.title);
  assert.ok(tasks[0].title.endsWith('…'));
  assert.equal(tasks[0].notes.length, LIMITS.notes);
  assert.ok(tasks[0].notes.endsWith('…\n\nStatus: In progress\nCategories: Blue'));
  assert.equal(tasks[1].title, 'Untitled');
  // Never half an emoji.
  assert.equal(tasks[2].title, `${'x'.repeat(498)}…`);
});

test('attachments: images and PDFs under 10 MB are counted and listed for uploading, by the task\'s ref; the rest named with their task', async () => {
  const one = task('files', { title: 'Passport', hasAttachments: true });
  const two = task('more', { title: 'Budget', hasAttachments: true });
  const { report, uploads, tasks } = await convert([one, two], {
    files: {
      [one.id]: [
        file('1', 'flower.jpg', 'image/jpeg', 2000),
        file('2', 'scan.pdf', 'application/pdf', 1_000_000),
        file('3', 'photo.JPG', 'application/octet-stream', 3000),
        file('4', 'big.png', 'image/png', 12 * 1024 * 1024),
      ],
      [two.id]: [
        file('5', 'budget.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 5000),
        file('6', 'IMG_0001.HEIC', 'image/heic', 3000),
      ],
    },
  });
  assert.equal(report.attachments.images, 3);
  assert.deepEqual(report.attachments.other, [
    { name: 'big.png', task: 'Passport' }, { name: 'budget.xlsx', task: 'Budget' }, { name: 'IMG_0001.HEIC', task: 'Budget' },
  ]);
  assert.deepEqual(uploads.map((u) => u.name), ['flower.jpg', 'scan.pdf', 'photo.JPG']);
  assert.deepEqual(Object.keys(uploads[0]), ['list', 'task', 'listId', 'taskId', 'attachmentId', 'name', 'contentType', 'size']);
  assert.equal(uploads[0].task, tasks[0].ref);
  assert.equal(uploads[0].taskId, one.id);
  assert.equal(uploads[0].attachmentId, file('1').id);
  assert.equal(uploads[0].size, 2000);
});

test('the report has the contract\'s shape, and toBundle changes nothing it is given and gives the same each time', async () => {
  const lists = [list('1'), list('2', { wellknownListName: 'flaggedEmails' })];
  const tasksByList = {
    [lists[0].id]: [
      task('a', { status: 'completed', categories: ['Red'], hasAttachments: true, recurrence: recurrence({ type: 'relativeYearly', month: 1, daysOfWeek: ['monday'] }) }),
      task('b', { body: { content: OUTLOOK_HTML, contentType: 'html' }, recurrence: recurrence({ type: 'daily' }) }),
    ],
    [lists[1].id]: [task('c')],
  };
  const stepsByTask = { [tasksByList[lists[0].id][0].id]: [step('1', 'One', '2026-03-01T09:00:00Z')] };
  const attachmentsByTask = { [tasksByList[lists[0].id][0].id]: [file('1', 'a.png', 'image/png', 10)] };
  const input = {
    lists, tasksByList, stepsByTask, attachmentsByTask, timeZone: ZONE, now: NOW, importId: IMPORT_ID,
  };
  const before = structuredClone(input);
  const first = await toBundle(input);
  assert.deepEqual(input, before);
  assert.deepEqual(await toBundle(input), first);
  assert.deepEqual(first.report, {
    lists: 1,
    tasks: 2,
    steps: 1,
    done: 1,
    attachments: { images: 1, other: [], denied: 0 },
    lost: {
      groups: true, myDay: 0, categories: 1, startDates: 0, flaggedEmails: 1, shared: 0, unsupportedRepeat: 0, statusNoted: 0,
    },
  });
  const [done, open] = first.bundles[0].lists[0].tasks;
  assert.deepEqual(Object.keys(done), ['ref', 'title', 'notes', 'done', 'completed_at', 'created_at', 'due_date', 'remind_at', 'important', 'priority', 'repeat', 'steps']);
  assert.equal(open.due_date, '2026-12-03');
  assert.deepEqual(open.repeat, { every: 'day', interval: 1, from: 'due' });
});

/* ------------------------------ a fake Graph ------------------------------ */

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const notFound = () => json(404, { error: { code: 'ErrorItemNotFound', message: 'The specified object was not found in the store.' } });

/**
 * Graph's To Do, answered from `data` ({ lists, tasks: { listId: [] }, steps: { taskId: [] },
 * files: { taskId: [] } }), two items a page. `faults[path]`: answers given first, one per request.
 */
function fakeGraph(data, { pageSize = 2, refuseExpand = false, faults = {}, delay = 0 } = {}) {
  const graph = { requests: [], maxActive: 0 };
  let active = 0;
  const page = (items, at) => {
    const skip = Number(at.searchParams.get('$skip') || 0);
    const body = { '@odata.context': `${GRAPH}/$metadata#collection`, value: items.slice(skip, skip + pageSize) };
    if (skip + pageSize < items.length) {
      const next = new URL(at.href);
      next.searchParams.set('$skip', String(skip + pageSize));
      body['@odata.nextLink'] = next.href;
    }
    return json(200, body);
  };
  const route = (at) => {
    const parts = at.pathname.replace(/^\/v1\.0\//, '').split('/').map(decodeURIComponent);
    if (parts.join('/') === 'me/todo/lists') return page(data.lists, at);
    const [, , , listId, kind, taskId, sub, fileId] = parts;
    const tasks = data.tasks[listId];
    if (!tasks || kind !== 'tasks') return notFound();
    if (!taskId) {
      const expand = at.searchParams.get('$expand');
      if (expand && refuseExpand) {
        return json(400, { error: { code: 'BadRequest', message: "Could not find a property named 'checklistItems' on type 'microsoft.graph.todoTask'." } });
      }
      return page(expand === 'checklistItems'
        ? tasks.map((t) => ({ ...t, 'checklistItems@odata.context': `${GRAPH}/$metadata#checklistItems`, checklistItems: data.steps[t.id] || [] }))
        : tasks, at);
    }
    if (!tasks.some((t) => t.id === taskId)) return notFound();
    if (sub === 'checklistItems') return page(data.steps[taskId] || [], at);
    if (sub === 'attachments' && !fileId) {
      return page((data.files[taskId] || []).map(({ contentBytes, ...meta }) => ({ '@odata.type': '#microsoft.graph.taskFileAttachment', ...meta })), at);
    }
    const found = (data.files[taskId] || []).find((f) => f.id === fileId);
    return found ? json(200, { '@odata.context': `${GRAPH}/$metadata#attachments/$entity`, '@odata.type': '#microsoft.graph.taskFileAttachment', ...found }) : notFound();
  };
  graph.fetch = async (url, init = {}) => {
    const at = new URL(url);
    // The path with its ids as Graph has them (they go encoded, one segment each: `url` shows it).
    const path = decodeURIComponent(at.pathname.replace(/^\/v1\.0/, ''));
    graph.requests.push({ url: at.href, path, expand: at.searchParams.get('$expand'), headers: init.headers });
    active += 1;
    graph.maxActive = Math.max(graph.maxActive, active);
    try {
      await new Promise((resolve) => { setTimeout(resolve, delay); });
      init.signal?.throwIfAborted();
      const fault = faults[path]?.shift();
      if (fault) return fault();
      return route(at);
    } finally {
      active -= 1;
    }
  };
  return graph;
}

/** A To Do with a bit of everything: three lists (the flagged e-mails one too), paged tasks, steps, attachments. */
function sampleData() {
  const lists = [
    list('1', { displayName: 'Tasks', wellknownListName: 'defaultList' }),
    list('2', { displayName: '🛒 Shopping', isShared: true }),
    list('3', { displayName: 'Flagged email', wellknownListName: 'flaggedEmails' }),
  ];
  const home = [
    task('a', { title: 'Pay rent', importance: 'high', dueDateTime: { dateTime: '2026-11-30T23:00:00.0000000', timeZone: 'UTC' }, recurrence: recurrence({ type: 'absoluteMonthly', dayOfMonth: 1 }) }),
    task('b', { title: 'Passport', hasAttachments: true, status: 'completed', completedDateTime: { dateTime: '2026-11-20T10:00:00.0000000', timeZone: 'UTC' } }),
    task('c', { title: 'Call Ana', isReminderOn: true, reminderDateTime: { dateTime: '2026-12-01T09:00:00.0000000', timeZone: ZONE } }),
  ];
  const shopping = [task('d', { title: 'Milk' }), task('e', { title: 'Bread', hasAttachments: true })];
  const flagged = [task('f', { title: 'Re: invoice', hasAttachments: true }), task('g', { title: 'Re: meeting' })];
  return {
    lists,
    tasks: { [lists[0].id]: home, [lists[1].id]: shopping, [lists[2].id]: flagged },
    steps: {
      [home[0].id]: [step('1', 'Transfer', '2026-03-01T09:00:00Z', true), step('2', 'Keep the receipt', '2026-03-01T09:05:00Z')],
      [shopping[0].id]: [step('3', 'Oat', '2026-03-01T09:00:00Z')],
    },
    files: {
      [home[1].id]: [file('1', 'passport.jpg', 'image/jpeg', 2000, Buffer.from('JPEGDATA').toString('base64')), file('2', 'form.docx', 'application/msword', 9000)],
      [shopping[1].id]: [file('3', 'receipt.pdf', 'application/pdf', 4000)],
      [flagged[0].id]: [file('4', 'invoice.pdf', 'application/pdf', 4000)],
    },
  };
}

/** What readTodo should give for `data`: Graph's objects, the steps and the attachments' metadata apart. */
function expectedRead(data) {
  const flagged = data.lists.find((l) => l.wellknownListName === 'flaggedEmails');
  const steps = {};
  const files = {};
  for (const l of data.lists) {
    if (l === flagged) continue;
    for (const t of data.tasks[l.id]) {
      steps[t.id] = data.steps[t.id] || [];
      if (t.hasAttachments) files[t.id] = (data.files[t.id] || []).map(({ id, name, contentType, size }) => ({ id, name, contentType, size }));
    }
  }
  return { lists: data.lists, tasksByList: data.tasks, stepsByTask: steps, attachmentsByTask: files, attachmentsDenied: 0 };
}

/* -------------------------------- readTodo -------------------------------- */

test('readTodo reads every list and task page by page, the steps with the tasks, what the attachments are; with the token and the person\'s zone', async () => {
  const data = sampleData();
  const graph = fakeGraph(data);
  const progress = [];
  const read = await readTodo({ token: 'eyJ0eXAi.token', fetch: graph.fetch, timeZone: ZONE, onProgress: (p) => progress.push(p) });
  assert.deepEqual(read, expectedRead(data));
  // Two pages of lists, two of the first list's tasks, the rest one each; steps came with them; attachments for the two tasks with any.
  assert.deepEqual(graph.requests.map((r) => r.path).sort(), [
    '/me/todo/lists', '/me/todo/lists',
    `/me/todo/lists/${data.lists[0].id}/tasks`, `/me/todo/lists/${data.lists[0].id}/tasks`,
    `/me/todo/lists/${data.lists[0].id}/tasks/${data.tasks[data.lists[0].id][1].id}/attachments`,
    `/me/todo/lists/${data.lists[1].id}/tasks`,
    `/me/todo/lists/${data.lists[1].id}/tasks/${data.tasks[data.lists[1].id][1].id}/attachments`,
    `/me/todo/lists/${data.lists[2].id}/tasks`,
  ].sort());
  assert.ok(graph.requests.filter((r) => r.path.endsWith('/tasks')).every((r) => r.expand === 'checklistItems'));
  // Graph's ids have "/" and "=" in them: each goes as one segment.
  assert.ok(graph.requests.some((r) => r.url.includes('%2F') && r.url.includes('%3D')));
  for (const { headers } of graph.requests) {
    assert.equal(headers.Authorization, 'Bearer eyJ0eXAi.token');
    assert.equal(headers.Prefer, 'outlook.timezone="Europe/Madrid"');
  }
  assert.deepEqual(progress.map((p) => p.phase).filter((p, i, all) => all[i - 1] !== p), ['lists', 'tasks', 'steps', 'attachments']);
  assert.deepEqual(progress.at(-1), { phase: 'attachments', done: 2, total: 2 });
  assert.deepEqual(progress.filter((p) => p.phase === 'tasks').at(-1), { phase: 'tasks', done: 3, total: 3 });
  assert.deepEqual(progress.filter((p) => p.phase === 'steps'), [{ phase: 'steps', done: 0, total: 0 }]);
});

test('when Graph refuses $expand=checklistItems, the steps are asked for task by task (not the flagged e-mails\')', async () => {
  const data = sampleData();
  const graph = fakeGraph(data, { refuseExpand: true });
  const read = await readTodo({ token: 't', fetch: graph.fetch, timeZone: ZONE });
  assert.deepEqual(read, expectedRead(data));
  const asked = graph.requests.filter((r) => r.path.endsWith('/checklistItems')).map((r) => r.path);
  assert.equal(asked.length, 5);
  assert.ok(!asked.some((p) => p.includes(data.lists[2].id)));
  // Refused once per list read before it knew, never after.
  assert.ok(graph.requests.filter((r) => r.expand).length <= 3);
});

test('readTodo keeps to four requests at a time', async () => {
  const lists = Array.from({ length: 12 }, (_, i) => list(`L${i}`));
  const tasks = Object.fromEntries(lists.map((l, i) => [l.id, [task(`${i}a`, { hasAttachments: true }), task(`${i}b`, { hasAttachments: true })]]));
  const files = Object.fromEntries(Object.values(tasks).flat().map((t) => [t.id, [file('1', 'a.png', 'image/png', 10)]]));
  const graph = fakeGraph({ lists, tasks, steps: {}, files }, { pageSize: 50, delay: 3 });
  const read = await readTodo({ token: 't', fetch: graph.fetch, timeZone: ZONE });
  assert.equal(Object.keys(read.attachmentsByTask).length, 24);
  assert.equal(graph.maxActive, 4);
});

test('a busy Graph (429, 503, 504) is asked again after the Retry-After it says, within a cap, a limited number of times', async () => {
  const data = sampleData();
  const busy = (status, retry) => () => json(status, { error: { code: 'TooManyRequests', message: 'Please retry again later.' } }, retry == null ? {} : { 'Retry-After': retry });
  const waits = [];
  const graph = fakeGraph(data, {
    faults: {
      '/me/todo/lists': [busy(429, '2'), busy(503, '3600')],
      [`/me/todo/lists/${data.lists[1].id}/tasks`]: [busy(504)],
    },
  });
  const read = await readTodo({ token: 't', fetch: graph.fetch, timeZone: ZONE, wait: async (ms) => { waits.push(ms); } });
  assert.deepEqual(read, expectedRead(data));
  assert.deepEqual(waits.sort((a, b) => a - b), [1000, 2000, 60_000]);

  const always = fakeGraph(data, { faults: { '/me/todo/lists': Array.from({ length: 10 }, () => busy(429, '1')) } });
  await assert.rejects(readTodo({ token: 't', fetch: always.fetch, timeZone: ZONE, wait: async () => {} }), { name: 'TodoError', code: 'throttled', status: 429 });
  assert.equal(always.requests.length, 5);
});

test('a network that fails for a moment is tried again; one that stays down is a "network" error', async () => {
  const data = sampleData();
  const broken = () => { throw new TypeError('fetch failed'); };
  const graph = fakeGraph(data, { faults: { '/me/todo/lists': [broken] } });
  const waits = [];
  assert.deepEqual(await readTodo({ token: 't', fetch: graph.fetch, timeZone: ZONE, wait: async (ms) => { waits.push(ms); } }), expectedRead(data));
  assert.deepEqual(waits, [1000]);
  const down = fakeGraph(data, { faults: { '/me/todo/lists': Array.from({ length: 5 }, () => broken) } });
  await assert.rejects(readTodo({ token: 't', fetch: down.fetch, timeZone: ZONE, wait: async () => {} }), { code: 'network' });
});

test('a token Microsoft no longer takes (401) is an "auth" error, at once; so is no token at all', async () => {
  const data = sampleData();
  const gone = () => json(401, { error: { code: 'InvalidAuthenticationToken', message: 'Access token has expired or is not yet valid.' } });
  const graph = fakeGraph(data, { faults: { [`/me/todo/lists/${data.lists[0].id}/tasks`]: [gone] } });
  const error = await readTodo({ token: 't', fetch: graph.fetch, timeZone: ZONE, wait: async () => {} }).catch((e) => e);
  assert.ok(error instanceof TodoError);
  assert.equal(error.code, 'auth');
  assert.equal(error.status, 401);
  assert.equal(error.graph, 'InvalidAuthenticationToken');
  assert.equal(graph.requests.filter((r) => r.path === `/me/todo/lists/${data.lists[0].id}/tasks`).length, 1);
  await assert.rejects(readTodo({ token: '', fetch: graph.fetch }), { code: 'auth' });
});

test('attachments Graph won\'t let be read (401, as a personal account\'s with Tasks.Read) don\'t stop the read: counted, the rest comes', async () => {
  const data = sampleData();
  const withFiles = data.lists.filter((l) => l.wellknownListName !== 'flaggedEmails')
    .flatMap((l) => data.tasks[l.id].filter((t) => t.hasAttachments).map((t) => `/me/todo/lists/${l.id}/tasks/${t.id}/attachments`));
  assert.equal(withFiles.length, 2);
  const denied = () => json(401, { error: { code: 'accessDenied', message: 'Access denied' } });
  const graph = fakeGraph(data, { faults: Object.fromEntries(withFiles.map((p) => [p, [denied, denied]])) });
  const read = await readTodo({ token: 't', fetch: graph.fetch, timeZone: ZONE, wait: async () => {} });
  const expected = expectedRead(data);
  assert.deepEqual(read.tasksByList, expected.tasksByList);
  assert.deepEqual(read.stepsByTask, expected.stepsByTask);
  assert.deepEqual(read.attachmentsByTask, {});
  assert.equal(read.attachmentsDenied, 2);
  // Once Graph has said no, it is not asked again for every other task.
  assert.ok(graph.requests.filter((r) => /\/attachments$/.test(r.path)).length <= 2);

  // A 403 there is the same; anywhere else a 401 is still a session gone (the test above).
  const forbidden = () => json(403, { error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } });
  const other = fakeGraph(data, { faults: Object.fromEntries(withFiles.map((p) => [p, [forbidden]])) });
  assert.equal((await readTodo({ token: 't', fetch: other.fetch, timeZone: ZONE })).attachmentsDenied, 2);

  // toBundle says it in the report, for the page's list of what stays behind.
  const { report, uploads } = await toBundle({ ...read, timeZone: ZONE, now: NOW, importId: IMPORT_ID });
  assert.equal(report.attachments.denied, 2);
  assert.equal(report.attachments.images, 0);
  assert.deepEqual(uploads, []);
  assert.equal((await toBundle({ ...expectedRead(data), timeZone: ZONE, now: NOW, importId: IMPORT_ID })).report.attachments.denied, 0);
});

test('any other answer is a "graph" error with its status; a list gone while it was read is left out', async () => {
  const data = sampleData();
  const refused = () => json(403, { error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } });
  const graph = fakeGraph(data, { faults: { '/me/todo/lists': [refused] } });
  await assert.rejects(readTodo({ token: 't', fetch: graph.fetch, timeZone: ZONE }), { code: 'graph', status: 403, graph: 'ErrorAccessDenied' });

  const gone = fakeGraph(data, { faults: { [`/me/todo/lists/${data.lists[1].id}/tasks`]: [notFound] } });
  const read = await readTodo({ token: 't', fetch: gone.fetch, timeZone: ZONE });
  assert.deepEqual(Object.keys(read.tasksByList).sort(), [data.lists[0].id, data.lists[2].id].sort());
});

test('a next page somewhere other than Graph is not followed: the token goes nowhere else', async () => {
  const data = sampleData();
  const elsewhere = () => json(200, { value: [data.lists[0]], '@odata.nextLink': 'https://evil.example/v1.0/me/todo/lists?$skip=1' });
  const graph = fakeGraph(data, { faults: { '/me/todo/lists': [elsewhere] } });
  await assert.rejects(readTodo({ token: 't', fetch: graph.fetch, timeZone: ZONE }), { code: 'graph' });
  assert.ok(graph.requests.every((r) => r.url.startsWith(GRAPH)));
});

test('a read stopped with its signal stops asking Graph and rejects with the abort', async () => {
  const data = sampleData();
  const graph = fakeGraph(data, { delay: 2 });
  const stop = new AbortController();
  let asked = null;
  const read = readTodo({
    token: 't',
    fetch: graph.fetch,
    timeZone: ZONE,
    signal: stop.signal,
    onProgress: ({ phase }) => {
      if (phase === 'lists') {
        stop.abort();
        asked = graph.requests.length;
      }
    },
  });
  await assert.rejects(read, { name: 'AbortError' });
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  assert.equal(graph.requests.length, asked);
  await assert.rejects(readTodo({ token: 't', fetch: graph.fetch, signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('readAttachment brings one attachment\'s bytes', async () => {
  const data = sampleData();
  const graph = fakeGraph(data);
  const [listId, taskId] = [data.lists[0].id, data.tasks[data.lists[0].id][1].id];
  const attachmentId = data.files[taskId][0].id;
  const got = await readAttachment({ token: 't', fetch: graph.fetch, listId, taskId, attachmentId, timeZone: ZONE });
  assert.equal(got.name, 'passport.jpg');
  assert.equal(got.contentType, 'image/jpeg');
  assert.ok(got.bytes instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(got.bytes), 'JPEGDATA');
  assert.equal(graph.requests[0].url, `${GRAPH}/me/todo/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}/attachments/${encodeURIComponent(attachmentId)}`);
});

/* ------------------------------- all of it -------------------------------- */

test('read and converted, a To Do becomes bundles the contract takes, and the attachments to send', async () => {
  const data = sampleData();
  const graph = fakeGraph(data);
  const read = await readTodo({ token: 't', fetch: graph.fetch, timeZone: ZONE });
  const { bundles, report, uploads } = await toBundle({ ...read, timeZone: ZONE, now: NOW, importId: IMPORT_ID });
  assert.equal(bundles.length, 2);
  for (const bundle of bundles) {
    assert.match(bundle.source, /^[a-z][a-z0-9-]{1,31}$/);
    assert.match(bundle.import_id, REF);
    const [only] = bundle.lists;
    assert.match(only.ref, REF);
    assert.ok(only.name.length <= 80);
    for (const t of only.tasks) {
      assert.match(t.ref, REF);
      assert.ok(t.title && t.title.length <= 500);
      assert.ok(t.notes === null || t.notes.length <= 10_000);
      assert.ok(t.completed_at === null || (t.done && INSTANT.test(t.completed_at)));
      for (const stamp of [t.created_at, t.remind_at]) assert.ok(stamp === null || INSTANT.test(stamp));
      assert.ok(t.due_date === null || DAY.test(t.due_date));
      assert.ok(['none', 'low', 'medium', 'high'].includes(t.priority));
      if (t.repeat) assert.deepEqual(normalizeRepeat(t.repeat, t.due_date), t.repeat);
      assert.ok(t.steps.length <= 100 && t.steps.every((s) => s.title.length <= 300 && typeof s.done === 'boolean'));
    }
  }
  const [rent, passport, call] = bundles[0].lists[0].tasks;
  assert.deepEqual([rent.title, rent.important, rent.due_date, rent.repeat], ['Pay rent', true, '2026-12-01', { every: 'month', interval: 1, from: 'due', day: 1 }]);
  assert.deepEqual(rent.steps, [{ title: 'Transfer', done: true }, { title: 'Keep the receipt', done: false }]);
  assert.deepEqual([passport.done, passport.completed_at], [true, '2026-11-20T10:00:00Z']);
  assert.equal(call.remind_at, '2026-12-01T08:00:00Z');
  assert.deepEqual([bundles[1].lists[0].name, bundles[1].lists[0].icon], ['Shopping', '🛒']);
  assert.deepEqual(report.attachments, { images: 2, other: [{ name: 'form.docx', task: 'Passport' }], denied: 0 });
  assert.equal(report.lost.flaggedEmails, 2);
  assert.equal(report.lost.shared, 1);
  assert.deepEqual(uploads.map((u) => [u.name, u.task === (u.name === 'passport.jpg' ? passport.ref : bundles[1].lists[0].tasks[1].ref)]), [['passport.jpg', true], ['receipt.pdf', true]]);
  const bytes = await readAttachment({ token: 't', fetch: graph.fetch, listId: uploads[0].listId, taskId: uploads[0].taskId, attachmentId: uploads[0].attachmentId });
  assert.equal(new TextDecoder().decode(bytes.bytes), 'JPEGDATA');
});
