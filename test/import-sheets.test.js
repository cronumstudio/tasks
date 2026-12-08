/**
 * The importers of tables, each half alone: table.js (a CSV's encoding, delimiter and quotes; an
 * Excel workbook's sheets, shared texts and days; the template written and read back), TickTick's
 * backup (ticktick.js) and any spreadsheet with its columns given a meaning (spreadsheet.js).
 *
 * test/fixtures/import/ticktick-backup.csv follows the backup's layout, with invented content: the
 * lines about the file, then its 24 columns, as TickTick writes them and as open-source importers
 * read them (Vikunja's TickTick migrator among them). The workbooks are made here, part by part, as
 * Excel and LibreOffice write theirs. That the bundles go through the server is
 * test/import-sheets-flow.test.js.
 *
 *   node --test test/import-sheets.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './checks.js';
import { zipOf, fileOf } from './zip-kit.js';
import { readChosen } from '../public/js/import/files.js';
import {
  decodeText, guessDelimiter, parseDelimited, columnIndex, isDateFormat, serialDay, readTables, writeXlsx, stem,
} from '../public/js/import/table.js';
import {
  fromTickTick, backupRows, momentOf, durationOf, priorityOf as tickPriority, contentOf, wanted,
} from '../public/js/import/ticktick.js';
import {
  fieldOfHeader, normHeader, truthy, priorityOf, importantOf, splitTime, guessOrder, readWhen, hasHeader,
  guessMapping, stepsIn, tasksOf, fromTables, FIELDS, shareTable, needsOrder,
} from '../public/js/import/spreadsheet.js';

const ZONE = 'Europe/Madrid';
const NOW = Date.parse('2026-11-27T10:00:00Z');
const TODAY = '2026-11-27';
const REF = /^[\w-]{8,64}$/;
const SOURCE = /^[a-z][a-z0-9-]{1,31}$/;
const fixture = (name) => fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'import', name));
const opts = { timeZone: ZONE, now: NOW, importId: 'run-0001-sheets' };
const serial = (day) => (Date.parse(`${day}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400000;
const tasksIn = (bundles) => bundles.flatMap((b) => b.lists[0].tasks);
const byTitle = (bundles, title) => tasksIn(bundles).find((x) => x.title === title);

/** The bundle's contract (server/import.js): every key it sends is one the server takes. */
function assertContract(bundles) {
  const taskKeys = ['ref', 'title', 'notes', 'done', 'completed_at', 'created_at', 'due_date', 'remind_at', 'important', 'priority', 'repeat', 'steps'];
  const refs = new Set();
  for (const bundle of bundles) {
    assert.deepEqual(Object.keys(bundle).sort(), ['dry_run', 'group', 'import_id', 'lists', 'source']);
    assert.match(bundle.source, SOURCE);
    assert.ok(bundle.group.name.length > 0);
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
      if (task.due_date) assert.match(task.due_date, /^\d{4}-\d{2}-\d{2}$/);
      for (const at of [task.completed_at, task.created_at, task.remind_at]) if (at) assert.match(at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    }
  }
}

/* --------------------------------- CSV ------------------------------------ */

test('A text’s encoding: a BOM, UTF-8 without one, Windows-1252 as Excel saves a CSV, UTF-16', () => {
  assert.deepEqual(decodeText(Buffer.from('﻿Task\n', 'utf8')), { text: 'Task\n', encoding: 'utf-8' });
  assert.deepEqual(decodeText(Buffer.from('Café;Día\n', 'utf8')), { text: 'Café;Día\n', encoding: 'utf-8' });
  assert.deepEqual(decodeText(Buffer.from('Café;Día\n', 'latin1')), { text: 'Café;Día\n', encoding: 'windows-1252' });
  assert.equal(decodeText(Buffer.from([0x31, 0x30, 0x80])).text, '10€', 'Windows-1252, not Latin-1: 0x80 is the euro');
  assert.deepEqual(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Task\tDue\n', 'utf16le')])), { text: 'Task\tDue\n', encoding: 'utf-16le' });
  assert.equal(decodeText(Buffer.from('Task\tDue\nBuy milk\t2026-12-01\n', 'utf16le')).encoding, 'utf-16le', 'UTF-16 without its BOM');
});

test('A CSV’s delimiter and quotes: semicolons where the comma is the decimal mark, tabs, "sep=", line breaks in quotes', () => {
  assert.equal(guessDelimiter('Task;Cost\nPaint;12,50\nTap;8,00\n'), ';');
  assert.equal(guessDelimiter('Task,Cost\nPaint,"12,50"\nTap,8\n'), ',');
  assert.equal(guessDelimiter('Task\tDue\nPaint\t2026-12-01\n'), '\t');
  assert.equal(guessDelimiter('sep=|\nTask|Due\n'), '|');
  assert.equal(guessDelimiter('One column\nSecond row\n'), ',');
  assert.deepEqual(parseDelimited('sep=;\nTask;Due\nPaint;1\n'), [['Task', 'Due'], ['Paint', '1']]);
  assert.deepEqual(parseDelimited('﻿Title,Notes\r\n"Paint","White, matte\r\nsecond line"\r\n"Say ""hi""",x', ','),
    [['Title', 'Notes'], ['Paint', 'White, matte\r\nsecond line'], ['Say "hi"', 'x']]);
  assert.deepEqual(parseDelimited('a;b;\n;;\n'), [['a', 'b', ''], ['', '', '']], 'empty fields kept');
});

/* -------------------------------- .xlsx ----------------------------------- */

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const RELS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';

/** A workbook's zip: sheets as XML bodies, with what Excel writes around them. */
function workbook({ sheets, shared = [], styles = '', date1904 = false, prefix = '' }) {
  const p = prefix ? `${prefix}:` : '';
  const ns = prefix ? NS.replace('xmlns=', `xmlns:${prefix}=`) : NS;
  return zipOf([
    { name: '[Content_Types].xml', data: `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>` },
    { name: 'xl/workbook.xml', data: `${XML}<${p}workbook ${ns}>${date1904 ? `<${p}workbookPr date1904="1"/>` : ''}<${p}sheets>${
      sheets.map((s, i) => `<${p}sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</${p}sheets></${p}workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `${XML}<Relationships ${RELS}>${
      sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${i % 2 ? '/xl/' : ''}worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>` },
    { name: 'xl/sharedStrings.xml', data: `${XML}<${p}sst ${ns} count="${shared.length}" uniqueCount="${shared.length}">${shared.join('')}</${p}sst>` },
    { name: 'xl/styles.xml', data: `${XML}<${p}styleSheet ${ns}>${styles}</${p}styleSheet>` },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: `${XML}<${p}worksheet ${ns}><${p}sheetData>${s.xml}</${p}sheetData></${p}worksheet>` })),
  ]);
}

const STYLES = '<numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy;@"/><numFmt numFmtId="165" formatCode="0&quot; days&quot;"/></numFmts>'
  + '<cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="2"/><xf numFmtId="165"/></cellXfs>';

test('Excel’s days: serial numbers, the formats that are days, and cells by their place', () => {
  assert.equal(serialDay(serial('2026-12-31')), '2026-12-31');
  assert.equal(serialDay(serial('2026-12-31') + 0.75), '2026-12-31 18:00');
  assert.equal(serialDay(serial('2026-12-31') - 1462, true), '2026-12-31', 'from 1904');
  assert.equal(serialDay('not a number'), null);
  for (const code of ['dd/mm/yyyy;@', 'm/d/yy', '[$-409]mmmm d, yyyy', 'h:mm AM/PM', 'yyyy-mm-dd hh:mm']) assert.ok(isDateFormat(code), code);
  for (const code of ['0.00', '0" days"', '[Red]0.00', '#,##0.00 [$€-C0A]', '@']) assert.ok(!isDateFormat(code), code);
  assert.equal(columnIndex('A1'), 0);
  assert.equal(columnIndex('B7'), 1);
  assert.equal(columnIndex('AA12'), 26);
});

test('An Excel workbook: sheets in order, shared texts with their runs, days by format, booleans, gaps, a prefix', async () => {
  const shared = [
    '<si><t>Task</t></si>', '<si><t>Due</t></si>', '<si><t>Done</t></si>', '<si><t>Hours</t></si>', '<si><t>Notes</t></si>',
    '<si><r><rPr><b/></rPr><t xml:space="preserve">Buy </t></r><r><t>paint</t></r></si>',
    '<si><t>Tom &amp; Ana</t><rPh sb="0" eb="1"><t>ignored</t></rPh></si>',
    '<si><t>Call the plumber</t></si>',
  ];
  const home = '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c></row>'
    + `<row r="2"><c r="A2" t="s"><v>5</v></c><c r="B2" s="1"><v>${serial('2026-12-03')}</v></c><c r="C2" t="b"><v>0</v></c><c r="D2" s="3"><v>2.5</v></c><c r="E2" t="s"><v>6</v></c></row>`
    + `<row r="4"><c r="A4" t="s"><v>7</v></c><c r="B4" s="2"><v>${serial('2026-12-10') + 0.375}</v></c><c r="C4" t="b"><v>1</v></c><c r="E4" s="4"><v>3</v></c><c r="F4" t="e"><v>#REF!</v></c></row>`;
  const work = '<row><c t="inlineStr"><is><t>Task</t></is></c><c t="inlineStr"><is><t>List</t></is></c></row>'
    + '<row><c t="inlineStr"><is><r><t>Send </t></r><r><t>the &lt;draft&gt;</t></r></is></c><c t="str"><v>Office</v></c></row>';
  const zip = workbook({ sheets: [{ name: 'Home', xml: home }, { name: 'Work', xml: work }, { name: 'Empty', xml: '' }], shared, styles: STYLES });
  const { tables, unread } = await readTables([fileOf('Plan.xlsx', zip)]);
  assert.deepEqual(unread, []);
  assert.deepEqual(tables.map((t) => [t.file, t.sheet]), [['Plan.xlsx', 'Home'], ['Plan.xlsx', 'Work']], 'the empty sheet is left out');
  assert.deepEqual(tables[0].rows, [
    ['Task', 'Due', 'Done', 'Hours', 'Notes'],
    ['Buy paint', '2026-12-03', 'FALSE', '2.5', 'Tom & Ana'],
    [],
    ['Call the plumber', '2026-12-10 09:00', 'TRUE', '', '3', ''],
  ]);
  assert.deepEqual(tables[1].rows, [['Task', 'List'], ['Send the <draft>', 'Office']]);

  const prefixed = workbook({ prefix: 'x', sheets: [{ name: 'Tasks', xml: home.replace(/<(\/?)(row|c|v)\b/g, '<$1x:$2') }], shared, styles: STYLES.replace(/<(\/?)(numFmts|numFmt|cellXfs|xf)\b/g, '<$1x:$2') });
  const again = await readTables([fileOf('Prefixed.xlsx', prefixed)]);
  assert.deepEqual(again.tables[0].rows, tables[0].rows, 'the same with every element prefixed, as some writers do');
});

test('A workbook from 1904, an old .xls, a zip of CSVs, and a CSV in Windows-1252', async () => {
  const mac = workbook({ date1904: true, styles: STYLES, sheets: [{ name: 'S', xml: `<row r="1"><c r="A1" t="inlineStr"><is><t>When</t></is></c></row><row r="2"><c r="A2" s="1"><v>${serial('2026-12-31') - 1462}</v></c></row>` }] });
  assert.equal((await readTables([fileOf('Mac.xlsx', mac)])).tables[0].rows[1][0], '2026-12-31');

  const xls = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
  const old = await readTables([fileOf('Old.xls', xls)]);
  assert.deepEqual([old.tables.length, old.unread], [0, ['Old.xls']]);

  const zip = zipOf([
    { name: 'Personal.csv', data: 'Title,Due Date\nBook flights,2026-12-12\n' },
    { name: '__MACOSX/._Personal.csv', data: 'x' },
    { name: 'Work/Office.csv', data: Buffer.from('Title;Note\nPrinter;Tóner\n', 'latin1') },
    { name: 'readme.pdf', data: '%PDF' },
  ]);
  const read = await readTables([fileOf('export.zip', zip)]);
  assert.deepEqual(read.tables.map((t) => [t.file, t.rows, t.encoding]), [
    ['Personal.csv', [['Title', 'Due Date'], ['Book flights', '2026-12-12']], 'utf-8'],
    ['Office.csv', [['Title', 'Note'], ['Printer', 'Tóner']], 'windows-1252'],
  ]);
  assert.deepEqual(read.unread, ['readme.pdf']);
  assert.equal(stem('Work/Shopping 2026.xlsx'), 'Shopping 2026');
});

test('The template is a workbook that reads back as it was written, its days as days', async () => {
  const rows = [['Task', 'List', 'Due', 'Notes', 'Done', 'Important'], ['Buy paint', 'Home', '2026-11-30', 'White, matte & <cheap>', '', 'x'], ['Call the plumber', 'Home', '2026-12-07', '', 'x', '']];
  const bytes = writeXlsx(rows, 'Tasks: [mine]');
  assert.ok(bytes instanceof Uint8Array && bytes[0] === 0x50 && bytes[1] === 0x4b, 'a zip');
  const { tables } = await readTables([fileOf('Template.xlsx', bytes)]);
  assert.equal(tables.length, 1);
  assert.equal(tables[0].sheet, 'Tasks   mine ', 'a sheet name without the characters Excel refuses');
  assert.deepEqual(tables[0].rows, rows);
});

/* ------------------------------- TickTick ---------------------------------- */

test('TickTick’s backup: its header found after the lines about the file, its moments, triggers, priorities and checklists', () => {
  const text = fixture('ticktick-backup.csv').toString('utf8');
  const backup = backupRows(text);
  assert.equal(backup.header.length, 24);
  assert.deepEqual(backup.header.slice(0, 3), ['folder name', 'list name', 'title']);
  assert.equal(backup.rows.length, 14);
  assert.equal(backupRows('Title,Due\nBuy milk,2026-12-01\n'), null, 'another CSV is not a backup');
  assert.ok(backupRows('"List Name";"Title"\n"Inbox";"Buy milk"\n'), 'a backup saved again with semicolons');
  assert.ok(wanted('TickTick-backup.csv') && !wanted('notes.txt'));

  assert.equal(momentOf('2026-12-03T23:00:00+0000'), Date.parse('2026-12-03T23:00:00Z'));
  assert.equal(momentOf('2026-12-03T23:00:00.000+0100'), Date.parse('2026-12-03T22:00:00Z'));
  assert.equal(momentOf('2026-03-15 10:20:00'), Date.parse('2026-03-15T10:20:00Z'));
  assert.equal(momentOf('2026-03-15'), Date.parse('2026-03-15T00:00:00Z'));
  assert.equal(momentOf(''), null);
  assert.equal(momentOf('soon'), null);

  assert.equal(durationOf('-PT15M'), -15 * 60000);
  assert.equal(durationOf('PT0S'), 0);
  assert.equal(durationOf('P0DT9H0M0S'), 9 * 3600000);
  assert.equal(durationOf('-P1DT12H'), -36 * 3600000);
  assert.equal(durationOf('TRIGGER:-P1W'), -7 * 86400000);
  for (const bad of ['', 'P', 'PT', '15M', 'later']) assert.equal(durationOf(bad), null, bad);

  assert.deepEqual(['0', '1', '3', '5', 'p5', '', '2'].map(tickPriority), ['none', 'low', 'medium', 'high', 'high', 'none', 'none']);

  assert.deepEqual(contentOf('For Saturday\r▫Milk\r▪Bread\n- [x] Eggs\n- [ ] Rice', true), {
    steps: [{ title: 'Milk', done: false }, { title: 'Bread', done: true }, { title: 'Eggs', done: true }, { title: 'Rice', done: false }],
    text: 'For Saturday',
  });
  assert.deepEqual(contentOf('Line one\rLine two', false), { steps: [], text: 'Line one\nLine two' });
});

test('TickTick: folders as groups, subtasks and checklists as steps, days in the task’s zone, repeats, reminders, statuses', async () => {
  const files = [{ name: 'TickTick-backup-2026-11-26.csv', text: fixture('ticktick-backup.csv').toString('utf8') }];
  const { bundles, report, unread } = await fromTickTick(files, opts);
  assertContract(bundles);
  assert.deepEqual(unread, []);
  assert.deepEqual(report, {
    lists: 5, tasks: 12, steps: 5, done: 3, groups: ['Work', 'Home', 'TickTick'],
    lost: { sections: 2, labels: 1, unsupportedRepeat: 2, starts: 1, deepSteps: 1, stepDetails: 1, extraReminders: 1, times: 1, wontDo: 1, noteTasks: 1 },
  });
  assert.deepEqual(bundles.map((b) => [b.group.name, b.lists[0].name, b.lists[0].icon ?? null]), [
    ['Work', 'Website', null], ['Work', 'Meetings', null], ['Home', 'Shopping', '🛒'], ['Home', 'House', null], ['TickTick', 'Inbox', null],
  ]);
  const sources = bundles.map((b) => b.source);
  assert.equal(new Set(sources).size, 3, 'one source per folder, so each folder keeps its group');
  assert.equal(sources[0], sources[1]);
  assert.equal(sources[4], 'ticktick');
  assert.ok(sources.every((s) => s.startsWith('ticktick')));

  assert.deepEqual(byTitle(bundles, 'Prepare the demo'), {
    ref: byTitle(bundles, 'Prepare the demo').ref,
    title: 'Prepare the demo',
    notes: 'Go over the script\nand the screenshots\n\nStart: 2026-12-02\nSection: In progress\nLabels: #client, #urgent',
    done: false, completed_at: null, created_at: '2026-11-20T08:12:00Z',
    due_date: '2026-12-04', remind_at: '2026-12-04T08:00:00Z', important: false, priority: 'high', repeat: null, steps: [],
  });
  assert.deepEqual(bundles[0].lists[0].tasks.map((x) => x.title), ['Prepare the demo', 'Write the copy'], 'in TickTick’s order');
  const copy = byTitle(bundles, 'Write the copy');
  assert.deepEqual(copy.steps, [{ title: 'Home page', done: true }, { title: '› Headline', done: false }]);
  assert.equal(copy.notes, '“Headline”: 2026-12-11 — Short\nSection: To do');
  assert.equal(copy.priority, 'medium');

  const meeting = byTitle(bundles, 'Team meeting');
  assert.deepEqual([meeting.due_date, meeting.remind_at, meeting.priority], ['2026-11-30', '2026-11-30T08:45:00Z', 'low']);
  assert.deepEqual(meeting.repeat, { every: 'week', interval: 1, from: 'due', days: [1] });
  const groceries = byTitle(bundles, 'Groceries');
  assert.deepEqual([groceries.notes, groceries.steps.map((s) => `${s.done ? '▪' : '▫'}${s.title}`).join(' ')], ['For Saturday', '▫Milk ▪Bread ▫Eggs']);
  const rent = byTitle(bundles, 'Pay the rent');
  assert.deepEqual([rent.due_date, rent.remind_at, rent.repeat], ['2026-12-01', '2026-11-30T08:00:00Z', { every: 'month', interval: 1, from: 'due', day: 1 }],
    'all day on the 1st in Madrid; the earlier of its two reminders');
  const plants = byTitle(bundles, 'Water the plants');
  assert.deepEqual([plants.due_date, plants.repeat, plants.notes], ['2026-11-28', null, 'Repeated: FREQ=WEEKLY;INTERVAL=1;BYDAY=SA;TT_SKIP=HOLIDAY']);
  assert.deepEqual(['Change the filter', 'Service the boiler', 'Paint the balcony'].map((title) => {
    const x = byTitle(bundles, title);
    return [x.done, x.completed_at, x.notes];
  }), [[true, '2026-11-02T18:30:00Z', null], [true, '2026-03-15T10:20:00Z', null], [true, null, 'Won’t do']]);
  assert.equal(byTitle(bundles, 'Trip ideas').notes, 'Lisbon in spring\n\nPorto in autumn: São Bento station');
  const bank = byTitle(bundles, 'Call the bank');
  assert.deepEqual([bank.due_date, bank.remind_at], ['2026-12-02', null], 'a time without a reminder: the day, in the person’s zone');
  const passport = byTitle(bundles, 'Renew the passport');
  assert.deepEqual([passport.due_date, passport.repeat, passport.notes], ['2027-01-15', null, 'Repeated: FREQ=YEARLY;INTERVAL=1 · FREQ=MONTHLY;INTERVAL=6']);

  const again = await fromTickTick(files, { ...opts, importId: 'run-0002-sheets' });
  assert.deepEqual(tasksIn(again.bundles).map((x) => x.ref), tasksIn(bundles).map((x) => x.ref), 'the same refs every time');
  const spanish = await fromTickTick(files, { ...opts, labels: { start: 'Inicio: {date}', wontDo: 'No se hará' } });
  assert.match(byTitle(spanish.bundles, 'Prepare the demo').notes, /Inicio: 2026-12-02/);
  assert.equal(byTitle(spanish.bundles, 'Paint the balcony').notes, 'No se hará');
});

test('TickTick: the backup in its zip, another file said not to be one', async () => {
  const zip = fileOf('backup.zip', zipOf([{ name: 'TickTick-backup.csv', data: fixture('ticktick-backup.csv') }, { name: 'readme.txt', data: 'hi' }]));
  const texts = await readChosen([zip], wanted);
  assert.deepEqual(texts.map((x) => x.name), ['TickTick-backup.csv']);
  assert.equal((await fromTickTick(texts, opts)).report.tasks, 12);
  const other = await fromTickTick([{ name: 'list.csv', text: 'Title,Due\nBuy milk,2026-12-01\n' }], opts);
  assert.deepEqual([other.bundles.length, other.unread], [0, ['list.csv']]);
});

/* ------------------------------ spreadsheets ------------------------------- */

test('Column names in five languages, without case or accents; the template’s own in each', () => {
  assert.equal(normHeader('  Fecha límite: '), 'fecha limite');
  assert.equal(normHeader('Fällig am'), 'fallig am');
  const said = {
    title: ['Task', 'Task name', 'TODO', 'Tarea', 'Título', 'Tâche', 'Aufgabe', 'Attività'],
    list: ['List', 'Project', 'Lista', 'Proyecto', 'Liste', 'Projekt', 'Progetto'],
    due: ['Due date', 'Deadline', 'Fecha límite', 'Vencimiento', 'Échéance', 'Fällig am', 'Scadenza'],
    done: ['Done', 'Completed', 'Hecha', 'Estado', 'Faite', 'Erledigt', 'Fatta'],
    completed: ['Completed date', 'Completed on', 'Erledigt am'],
    important: ['Important', 'Starred', 'Importante', 'Wichtig'],
    notes: ['Notes', 'Description', 'Notas', 'Remarques', 'Notizen', 'Descrizione'],
    priority: ['Priority', 'Prioridad', 'Priorität', 'Priorità'],
    steps: ['Subtasks', 'Checklist', 'Subtareas', 'Schritte'],
    tags: ['Tags', 'Labels', 'Etiquetas'],
    time: ['Time', 'Reminder', 'Hora', 'Uhrzeit'],
  };
  for (const [field, names] of Object.entries(said)) for (const name of names) assert.equal(fieldOfHeader(name), field, name);
  assert.equal(fieldOfHeader('Cost'), null);
  for (const lang of ['en', 'es', 'fr', 'de', 'it']) {
    const texts = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'i18n', `${lang}.json`), 'utf8'));
    for (const field of ['title', 'list', 'due', 'notes', 'done', 'important']) {
      assert.equal(fieldOfHeader(texts[`import.csv.template.columns.${field}`]), field, `${lang}: the template’s ${field} column`);
    }
  }
  assert.ok(FIELDS.includes('extra') && FIELDS.includes('skip'));
});

test('A cell’s yes, priority, time and day; the order of days from the data', () => {
  for (const yes of ['x', 'X', 'TRUE', 'Yes', 'Sí', 'si', '✓', '✅', 'Completed', 'ja', 'oui', 'fatto']) assert.ok(truthy(yes), yes);
  for (const no of ['', 'no', '0', 'FALSE', 'Open', 'maybe']) assert.ok(!truthy(no), no);
  assert.deepEqual(['High', 'alta', '!!!', 'p1', 'Medium', '!!', 'Low', 'baja', 'Normal', ''].map(priorityOf),
    ['high', 'high', 'high', 'high', 'medium', 'medium', 'low', 'low', 'none', 'none']);
  assert.ok(importantOf('★') && importantOf('High') && importantOf('yes') && !importantOf('Low'));
  assert.deepEqual(splitTime('7.30 pm'), { date: '', time: '19:30', zone: null });
  assert.deepEqual(splitTime('31/12/2026 9h15'), { date: '31/12/2026', time: '09:15', zone: null });
  assert.deepEqual(splitTime('2026-12-31T18:00:00+01:00'), { date: '2026-12-31', time: '18:00', zone: '+01:00' });
  assert.equal(splitTime('12:75').time, null);

  assert.equal(guessOrder(['03/12/2026', '13/12/2026']), 'dmy');
  assert.equal(guessOrder(['12/13/2026', '']), 'mdy');
  assert.equal(guessOrder(['03/04/2026']), null, 'nothing says it');
  assert.equal(guessOrder(['13/01/2026', '01/13/2026']), null, 'both say it');

  const when = (text, order) => readWhen(text, { order, today: TODAY, zone: ZONE });
  assert.deepEqual(when('03/12/2026', 'dmy'), { day: '2026-12-03', time: null });
  assert.deepEqual(when('03/12/2026', 'mdy'), { day: '2026-03-12', time: null });
  assert.deepEqual(when('31.12.26', 'dmy'), { day: '2026-12-31', time: null });
  assert.deepEqual(when('2026/12/31', 'mdy'), { day: '2026-12-31', time: null });
  assert.deepEqual(when('Dec 12, 2026 9:00 AM', 'mdy'), { day: '2026-12-12', time: '09:00' });
  assert.deepEqual(when('31 de diciembre', 'dmy'), { day: '2026-12-31', time: null });
  assert.deepEqual(when('2026-12-31T09:30:00Z', 'dmy'), { day: '2026-12-31', time: '10:30' }, 'a moment, in the person’s zone');
  assert.deepEqual(when('2026-12-31 18:00', 'dmy'), { day: '2026-12-31', time: '18:00' });
  assert.deepEqual(when('7:00 PM', 'mdy'), { day: null, time: '19:00' });
  assert.equal(when('next week', 'mdy'), null);

  assert.deepEqual(stepsIn('Milk; Bread | Eggs').map((s) => s.title), ['Milk', 'Bread', 'Eggs']);
  assert.deepEqual(stepsIn('- [x] Bread\n- [ ] Milk\n▪Eggs').map((s) => [s.title, s.done]), [['Bread', true], ['Milk', false], ['Eggs', true]]);
});

test('A sheet saved by Excel in Spain: Windows-1252, semicolons, Spanish names, days first; what matches nothing goes to the notes', async () => {
  const csv = Buffer.from([
    'Tarea;Fecha límite;Notas;Hecha;Lista;Coste',
    'Buy paint;03/12/2026;White, matte;;Home;12,50',
    'Call the plumber;15/12/2026 17:30;;sí;Home;',
    'Renew the passport;mañana;;;;',
    'Fix the bike;pronto;;;;',
    ';;An empty title;;;',
    'Buy paint;20/12/2026;Second coat;;Home;',
  ].join('\r\n'), 'latin1');
  const { tables } = await readTables([fileOf('Pendientes.csv', csv)]);
  assert.equal(tables[0].encoding, 'windows-1252');
  assert.ok(hasHeader(tables[0].rows));
  const mapping = guessMapping(tables, { locale: 'es-ES' });
  assert.deepEqual(mapping, {
    header: true, order: 'dmy', ambiguous: false,
    fields: { 'h:tarea': 'title', 'h:fecha limite': 'due', 'h:notas': 'notes', 'h:hecha': 'done', 'h:lista': 'list', 'h:coste': 'extra' },
  });
  const { bundles, report } = await fromTables(tables, mapping, { ...opts, labels: { field: '{name}: {value}' } });
  assertContract(bundles);
  assert.deepEqual(report, { lists: 2, tasks: 5, steps: 0, done: 1, lost: { untitled: 1, unreadDates: 1 } });
  assert.deepEqual(bundles.map((b) => [b.source, b.group.name, b.lists[0].name, b.lists[0].tasks.length]),
    [['csv', 'Excel / CSV', 'Home', 3], ['csv', 'Excel / CSV', 'Pendientes', 2]], 'rows without a list go to one named after the file');
  const paint = bundles[0].lists[0].tasks;
  assert.deepEqual(paint.filter((x) => x.title === 'Buy paint').map((x) => [x.due_date, x.notes]),
    [['2026-12-03', 'White, matte\n\nCoste: 12,50'], ['2026-12-20', 'Second coat']]);
  assert.notEqual(paint[0].ref, paint[2].ref, 'the same title twice is two tasks');
  const plumber = byTitle(bundles, 'Call the plumber');
  assert.deepEqual([plumber.done, plumber.due_date, plumber.remind_at], [true, '2026-12-15', null], 'done: no reminder');
  assert.equal(byTitle(bundles, 'Renew the passport').due_date, '2026-11-28', 'a word for a day, in the language days first are written in');
  assert.equal(byTitle(bundles, 'Fix the bike').notes, 'Date: pronto', 'a day not understood is a line in the notes');

  const again = await fromTables(tables, mapping, { ...opts, importId: 'run-0002-sheets' });
  assert.deepEqual(tasksIn(again.bundles).map((x) => x.ref), tasksIn(bundles).map((x) => x.ref), 'the same refs every time');
});

test('A sheet without names: the columns guessed from their values; the order of days from the locale when nothing says it', async () => {
  const tables = [{ file: 'week.csv', sheet: null, encoding: 'utf-8', rows: parseDelimited('Buy paint,12/03/2026,x,\nCall the plumber,12/04/2026,,\n') }];
  assert.ok(!hasHeader(tables[0].rows));
  const us = guessMapping(tables, { locale: 'en-US' });
  assert.deepEqual(us, { header: false, order: 'mdy', ambiguous: true, fields: { 'c:0': 'title', 'c:1': 'due', 'c:2': 'done', 'c:3': 'skip' } });
  assert.equal(guessMapping(tables, { locale: 'en-GB' }).order, 'dmy');
  const { bundles } = await fromTables(tables, us, opts);
  assert.deepEqual(tasksIn(bundles).map((x) => [x.title, x.due_date, x.done]), [['Buy paint', '2026-12-03', true], ['Call the plumber', '2026-12-04', false]]);
  assert.equal(bundles[0].lists[0].name, 'week');

  const said = guessMapping(tables, { header: true });
  assert.equal(said.header, true, 'the person says the first row names the columns');
  assert.equal(said.fields['h:buy paint'], 'title');

  const columnWord = 'Spalte {letter}';
  const { lists } = tasksOf(tables, { ...us, fields: { ...us.fields, 'c:1': 'extra' } }, { zone: ZONE, now: NOW, columnWord });
  assert.equal(lists[0].tasks[0].notes, 'Spalte B: 12/03/2026', 'a column without a name is named by its letter, in the person’s language');
});

test('The order of days is asked only when a day is written so that it matters: not for a workbook’s real days', async () => {
  // A workbook as Excel saves one: its date cells come out of the zip as the days they are.
  const bytes = writeXlsx([['Task', 'Due', 'Completed date'], ['Buy paint', '2026-12-03', '2026-11-20'], ['Call the plumber', '2026-12-04', '']], 'Tasks');
  const { tables: book } = await readTables([fileOf('Week.xlsx', bytes)]);
  const fromBook = guessMapping(book, { locale: 'en-GB' });
  assert.deepEqual(Object.values(fromBook.fields), ['title', 'due', 'completed']);
  assert.equal(needsOrder(book, fromBook), false, 'real days: nothing to ask');
  const slashed = [{ file: 'week.csv', sheet: null, encoding: 'utf-8', rows: [['Task', 'Due'], ['Buy paint', '03/12/2026'], ['Call the plumber', '2026-12-04']] }];
  const fromCsv = guessMapping(slashed, { locale: 'en-GB' });
  assert.equal(needsOrder(slashed, fromCsv), true, 'one day between slashes: asked');
  assert.equal(needsOrder(slashed, { ...fromCsv, fields: { ...fromCsv.fields, 'h:due': 'notes' } }), false, 'the column not read as days: not asked');
});

test('Two files with their own column names: each has its own title and day', async () => {
  const tables = [
    { file: 'mine.csv', sheet: null, encoding: 'utf-8', rows: [['Task', 'Due'], ['Buy paint', '2026-12-03']] },
    { file: 'theirs.csv', sheet: null, encoding: 'utf-8', rows: [['Tarea', 'Fecha'], ['Call the plumber', '2026-12-04']] },
  ];
  const mapping = guessMapping(tables);
  assert.deepEqual(mapping.fields, { 'h:task': 'title', 'h:due': 'due', 'h:tarea': 'title', 'h:fecha': 'due' });
  assert.ok(!shareTable(tables, true, 'h:task', 'h:tarea'), 'not in one table: both can be the title');
  assert.ok(shareTable(tables, true, 'h:task', 'h:due'));
  const { bundles } = await fromTables(tables, mapping, opts);
  assert.deepEqual(tasksIn(bundles).map((x) => [x.title, x.due_date]), [['Buy paint', '2026-12-03'], ['Call the plumber', '2026-12-04']]);
});

test('Any.do’s preset, and a workbook of several sheets: high priority is Important, steps, tags, a time is the reminder', async () => {
  const sheet = (name, rows) => ({ file: 'Board.xlsx', sheet: name, encoding: null, rows });
  const tables = [
    sheet('🏠 Home', [
      ['Title', 'Due Date', 'Priority', 'Notes', 'Subtasks', 'Tags', 'Completed Date'],
      ['Book flights', 'Dec 12, 2026 9:00 AM', 'High', 'Window seat', 'Passports; Taxi', 'travel, family', ''],
      ['Pay the gym', '2026-11-20', 'Normal', '', '', '', '2026-11-21'],
      ['Old reminder', '2026-11-26 09:00', '', '', '', '', ''],
    ]),
    sheet('Work', [['Title', 'Due Date'], ['Send the report', '12/31/2026']]),
  ];
  const mapping = guessMapping(tables, { preset: 'anydo', locale: 'en-US' });
  assert.deepEqual(mapping.fields, {
    'h:title': 'title', 'h:due date': 'due', 'h:priority': 'important', 'h:notes': 'notes', 'h:subtasks': 'steps', 'h:tags': 'tags', 'h:completed date': 'completed',
  });
  assert.equal(mapping.order, 'mdy');
  assert.equal(guessMapping(tables, { preset: 'csv' }).fields['h:priority'], 'priority', 'any other sheet keeps it a priority');
  const { bundles, report } = await fromTables(tables, mapping, { ...opts, preset: 'anydo' });
  assertContract(bundles);
  assert.deepEqual(bundles.map((b) => [b.source, b.group.name, b.lists[0].name, b.lists[0].icon ?? null]),
    [['anydo', 'Any.do', 'Home', '🏠'], ['anydo', 'Any.do', 'Work', null]], 'each sheet a list, its emoji the icon');
  assert.equal(report.steps, 2);
  const flights = byTitle(bundles, 'Book flights');
  assert.deepEqual([flights.important, flights.priority, flights.due_date, flights.remind_at, flights.notes, flights.steps.map((s) => s.title)],
    [true, 'none', '2026-12-12', '2026-12-12T08:00:00Z', 'Window seat\n\nLabels: #travel, #family', ['Passports', 'Taxi']]);
  const gym = byTitle(bundles, 'Pay the gym');
  assert.deepEqual([gym.done, gym.completed_at, gym.important], [true, '2026-11-21T11:00:00Z', false]);
  assert.equal(byTitle(bundles, 'Old reminder').remind_at, null, 'a reminder that has rung stays behind');
  assert.equal(byTitle(bundles, 'Send the report').due_date, '2026-12-31');
});
