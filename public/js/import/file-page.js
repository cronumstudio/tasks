/**
 * The page that brings lists from another app's export file (public/import.html?from=…):
 * Google Tasks (a Takeout zip, or the Tasks JSON in it), Todoist (a project's CSV, or a backup's
 * zip of them), Trello (a board's JSON), TickTick (its backup CSV), Any.do (its CSV export) and any
 * spreadsheet (a CSV or an Excel workbook). Settings › Bring from other apps opens it. A list pasted
 * as text (?from=paste) has a page of its own, drawn with these same pieces (paste-page.js).
 *
 * The file is read in this browser (files.js, table.js) and turned into bundles by its source's
 * converter (google-tasks.js, todoist.js, trello.js, ticktick.js, spreadsheet.js); only those reach
 * the server, through POST /api/import, as the Microsoft To Do page sends its own (flow.js: the same
 * pieces and the same dry run). So the page needs nothing but the app's own policy, and it is a
 * plain file of the app.
 *
 * 1. What comes and what doesn't, how to get the file out of the other app, and the file box (and
 *    for a spreadsheet, a template to fill in).
 * 2. The file read and converted; a spreadsheet's columns given their meaning first (mapping.js).
 * 3. What was found, list by list, each with its box, what can't come over as it is, and what the
 *    server says it would do (a dry run): what is new, what an earlier import already brought,
 *    whether the plan has room.
 * 4. The import, in pieces under the server's 1 MB, and 5. what arrived. Bringing a newer export
 *    later brings only what is new: the server knows what each import brought.
 */
import { el, clear, append } from '../../suite/dom.js';
import { t, loadLanguage, savedLanguage } from '../../suite/i18n.js';
import { api, Offline } from '../../suite/api.js';
import { at } from '../../suite/base.js';
import { pieces, dryRun } from './flow.js';
import { readChosen, ImportFileError } from './files.js';
import { WORDS } from './common.js';
import * as google from './google-tasks.js';
import * as todoist from './todoist.js';
import * as trello from './trello.js';
import * as ticktick from './ticktick.js';
import { fromTables } from './spreadsheet.js';
import { readTables, writeXlsx } from './table.js';
import { mappingStep } from './mapping.js';
import { pastePage } from './paste-page.js';

const page = document.getElementById('page');

/** The person's time zone: the one dates are read in; and their locale, the order of days a spreadsheet's may be in. */
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const LOCALE = navigator.language || 'en';
/** What a spreadsheet's file box takes. */
const TABLES = '.csv,.tsv,.txt,.xlsx,.zip,text/csv,text/tab-separated-values,text/plain,application/zip,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * Each source: how its file is read and converted, what the file box takes, and the keys of what
 * comes and what doesn't (import.<source>.comes.*, import.<source>.stays.*, import.<source>.how.*).
 */
const SOURCES = {
  google: {
    convert: google.fromGoogleTasks, wanted: google.wanted, group: google.GROUP_NAME, multiple: false,
    accept: '.zip,.json,application/zip,application/json',
    comes: ['lists', 'tasks', 'subtasks', 'dates', 'repeats', 'done', 'starred', 'notes'],
    stays: ['monthlyWeekday', 'deleted'],
    how: 3,
  },
  todoist: {
    convert: todoist.fromTodoist, wanted: todoist.wanted, group: todoist.GROUP_NAME, multiple: true,
    accept: '.csv,.zip,text/csv,application/zip',
    comes: ['projects', 'tasks', 'subtasks', 'dates', 'repeats', 'priority', 'notes'],
    stays: ['completed', 'reminders', 'sections', 'labels', 'assigned'],
    how: 3,
  },
  trello: {
    convert: trello.fromTrello, wanted: (name) => /\.json$/i.test(name), group: null, multiple: true,
    accept: '.json,application/json',
    comes: ['lists', 'cards', 'checklists', 'dates', 'notes', 'labels', 'links'],
    stays: ['files', 'members', 'archivedLists'],
    how: 3,
  },
  ticktick: {
    convert: ticktick.fromTickTick, wanted: ticktick.wanted, group: ticktick.GROUP_NAME, multiple: false,
    accept: '.csv,.zip,text/csv,application/zip',
    comes: ['folders', 'tasks', 'checklists', 'dates', 'repeats', 'reminders', 'priority', 'done', 'notes'],
    stays: ['files', 'habits', 'start'],
    how: 3,
  },
  // A spreadsheet's sources: read as tables, their columns given a meaning, then converted.
  anydo: {
    table: 'anydo', multiple: true, accept: TABLES,
    comes: ['lists', 'tasks', 'dates', 'notes', 'important', 'done'],
    stays: ['open', 'reminders', 'files'],
    how: 3,
  },
  csv: {
    table: 'csv', multiple: true, accept: TABLES, template: true,
    comes: ['tasks', 'lists', 'dates', 'done', 'important', 'notes'],
    stays: ['xls', 'formulas', 'repeats'],
    how: 3,
  },
  // Text pasted into the page: its own steps (paste-page.js), item by item into one list.
  paste: { paste: true },
};

const button = (text, onClick, kind = 'primary') => el('button', {
  type: 'button', class: `kit-btn${kind ? ` kit-btn--${kind}` : ''}`, text, onClick,
});
const hint = (text) => el('p', { class: 'kit-hint', text });
const here = () => `${location.pathname}${location.search}`;

/** Draws one step: the page's heading, then what the step shows. */
function show(title, ...nodes) {
  clear(page);
  page.append(
    el('header', { class: 'im-head' },
      el('p', { class: 'im-kicker', text: t('import.kicker') }),
      el('h1', { class: 'im-title', text: title })),
    ...nodes.filter(Boolean),
  );
  page.removeAttribute('aria-busy');
}

/** A step that takes a while: what it does, and how far it has gone when that is known. */
function working(title, text, done = null, total = null) {
  const bar = el('progress', { class: 'im-progress', max: total || 1, ...(total ? { value: done ?? 0 } : {}) });
  show(title, el('section', { class: 'im-card', 'aria-busy': 'true' },
    el('p', { class: 'im-working', text }),
    bar,
    total ? el('p', { class: 'im-count', text: t('import.progress', { done: done ?? 0, total }) }) : null));
}

/** The words the converters write into the notes, in the person's language. */
const words = () => Object.fromEntries(Object.keys(WORDS).map((key) => [key, key === 'join' ? WORDS.join : t(`import.file.words.${key}`)]));

/* -------------------------------- 1. start -------------------------------- */

/** The template's day: `days` from today, in the person's zone. */
const dayFromToday = (days) => new Date(Date.now() + days * 86400000).toLocaleDateString('sv-SE', { timeZone: ZONE });

/**
 * The template a spreadsheet can start from: an Excel workbook with the columns the importer knows
 * by name, in the person's language, and two rows to show how they are filled in.
 */
function templateLink() {
  const col = (k) => t(`import.csv.template.columns.${k}`);
  const row = (n, due, doneMark, important) => [
    t(`import.csv.template.rows.${n}.title`), t(`import.csv.template.rows.${n}.list`), due,
    t(`import.csv.template.rows.${n}.notes`), doneMark, important,
  ];
  const link = el('a', { class: 'kit-btn', text: t('import.csv.template.button'), href: '#' });
  link.addEventListener('click', (event) => {
    if (link.download) return;
    event.preventDefault();
    const bytes = writeXlsx([
      ['title', 'list', 'due', 'notes', 'done', 'important'].map(col),
      row(1, dayFromToday(3), '', 'x'),
      row(2, dayFromToday(10), 'x', ''),
    ], t('import.csv.template.sheet'));
    link.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    link.download = `${t('import.csv.template.file')}.xlsx`;
    link.click();
  });
  return link;
}

/** No source asked for, or one this page doesn't know: all of them, to choose from. */
function chooser() {
  show(t('import.file.title'), el('section', { class: 'im-card' },
    el('ul', { class: 'im-list' }, Object.keys(SOURCES).map((key) => el('li', {},
      el('a', { href: `?from=${key}`, text: t(`import.${key}.title`) }))))));
}

function intro(key) {
  const source = SOURCES[key];
  const title = t(`import.${key}.title`);
  const input = el('input', {
    type: 'file', id: 'im-file', class: 'im-file', accept: source.accept, multiple: source.multiple,
    onChange: () => {
      if (input.files?.length) read(key, [...input.files]);
    },
  });
  show(title,
    el('section', { class: 'im-card' },
      el('p', { class: 'im-lead', text: t(`import.${key}.lead`) }),
      el('h2', { class: 'im-sub', text: t('import.comes') }),
      el('ul', { class: 'im-list im-list--yes' }, source.comes.map((k) => el('li', { text: t(`import.${key}.comes.${k}`) }))),
      el('h2', { class: 'im-sub', text: t('import.stays') }),
      el('ul', { class: 'im-list im-list--no' }, source.stays.map((k) => el('li', { text: t(`import.${key}.stays.${k}`) }))),
      el('h2', { class: 'im-sub', text: t('import.file.how') }),
      el('ol', { class: 'im-list im-steps' }, Array.from({ length: source.how }, (_, i) => el('li', { text: t(`import.${key}.how.${i + 1}`) }))),
      el('div', { class: 'im-actions' },
        input,
        el('label', { class: 'kit-btn kit-btn--primary', for: 'im-file', text: t(source.multiple ? 'import.file.chooseMany' : 'import.file.choose') }),
        source.template ? templateLink() : null),
      hint(t('import.file.privacy'))));
}

/* --------------------------------- 2. read -------------------------------- */

async function read(key, files) {
  const source = SOURCES[key];
  const title = t(`import.${key}.title`);
  working(title, t('import.file.reading'));
  if (source.table) {
    readSheet(key, files);
    return;
  }
  let converted;
  try {
    const texts = await readChosen(files, source.wanted);
    converted = await source.convert(texts, {
      timeZone: ZONE, now: Date.now(), labels: words(), ...(source.group ? { groupName: source.group } : {}),
    });
  } catch (err) {
    failure(title, err instanceof ImportFileError && err.code === 'encrypted' ? 'import.file.error.encrypted' : 'import.file.error.unreadable');
    return;
  }
  if (!converted.bundles.length) {
    failure(title, converted.unread?.length ? `import.${key}.notThis` : 'import.file.empty');
    return;
  }
  preview(key, converted);
}

/** A spreadsheet: its tables read, then the step that says what each column holds, then converted. */
async function readSheet(key, files) {
  const source = SOURCES[key];
  const title = t(`import.${key}.title`);
  let read;
  try {
    read = await readTables(files);
  } catch (err) {
    failure(title, err instanceof ImportFileError && err.code === 'encrypted' ? 'import.file.error.encrypted' : 'import.file.error.unreadable');
    return;
  }
  const tables = read.tables.filter((table) => table.rows.some((row) => row.some((cell) => String(cell ?? '').trim())));
  if (!tables.length) {
    failure(title, read.unread.some((name) => /\.xls$/i.test(name)) ? 'import.sheet.xls' : `import.${key}.notThis`);
    return;
  }
  mappingStep({
    ui: { show, button }, title, tables, preset: source.table, locale: LOCALE, zone: ZONE, now: Date.now(), words: words(),
    another: el('a', { class: 'kit-btn', href: here(), text: t('import.file.another') }),
    done: async (mapping) => {
      working(title, t('import.file.reading'));
      const converted = await fromTables(tables, mapping, {
        timeZone: ZONE, now: Date.now(), preset: source.table, labels: words(), columnWord: t('import.sheet.column'),
      });
      if (!converted.bundles.length) failure(title, 'import.file.empty');
      else preview(key, converted);
    },
  });
}

/* -------------------------------- 3. preview ------------------------------ */

/** What can't come over as it is, as lines: only the ones there is something to say about. */
const lostLines = (report) => Object.entries(report.lost || {})
  .filter(([, n]) => n > 0)
  .map(([k, n]) => t(`import.file.lost.${k}`, { n }));

/**
 * Where the new lists arrive, in words (or, once `done`, where they are): the group made for them, or
 * for each board or folder (its name); nothing when none is made, as when an earlier import's group
 * takes them or nothing is new.
 */
function whereTo(names, { done = false } = {}) {
  if (!names.length) return '';
  if (done) return names.length > 1 ? t('import.file.whereDoneMany', { groups: names.join(', ') }) : t('import.file.whereDone', { group: names[0] });
  return names.length > 1 ? t('import.file.whereToMany', { groups: names.join(', ') }) : t('import.file.whereTo', { group: names[0] });
}

function preview(key, { bundles, report }) {
  const title = t(`import.${key}.title`);
  const chosen = new Set(bundles.map((_, i) => i));
  const counts = el('div', { class: 'im-summary' });
  const limitNote = el('p', { class: 'im-warn', hidden: true });
  const where = el('p', { class: 'kit-hint', hidden: true });
  const go = button(t('import.file.import'), () => run(title, bundles.filter((_, i) => chosen.has(i))));
  let asked = 0;

  async function ask() {
    const mine = ++asked;
    go.disabled = true;
    counts.replaceChildren(el('p', { class: 'im-working', text: t('import.checking') }));
    try {
      const sum = await dryRun(bundles.filter((_, i) => chosen.has(i)), (body) => api.post('/api/import', body));
      if (mine !== asked) return;
      // The kit's append and not the node's own: replaceChildren writes a gap as the text «null».
      append(clear(counts),
        el('p', { class: 'im-big', text: t('import.willAdd', { lists: t('import.n.lists', { n: sum.lists }), tasks: t('import.n.tasks', { n: sum.tasks }) }) }),
        sum.steps ? hint(t('import.withSteps', { n: sum.steps })) : null,
        sum.skipped ? hint(t('import.alreadyHere', { n: sum.skipped })) : null,
        sum.trashed ? hint(t('import.inTrash', { n: sum.trashed })) : null);
      limitNote.hidden = !sum.limits;
      if (sum.limits) {
        limitNote.textContent = t('import.planLimit', { limit: sum.limits.limit, current: sum.limits.current, needed: sum.limits.needed });
      }
      where.textContent = whereTo(sum.newGroups);
      where.hidden = !sum.newGroups.length;
      go.disabled = Boolean(sum.limits) || !chosen.size || (!sum.tasks && !sum.lists);
    } catch (err) {
      if (mine !== asked) return;
      where.hidden = true;
      counts.replaceChildren(el('p', { class: 'im-warn', text: t('import.failed', { code: err.code || err.message }) }));
    }
  }

  const several = new Set(bundles.map((b) => b.group.name)).size > 1;
  const rows = bundles.map((bundle, i) => {
    const list = bundle.lists[0];
    const box = el('input', {
      type: 'checkbox', checked: true, id: `im-list-${i}`,
      onChange: () => { if (box.checked) chosen.add(i); else chosen.delete(i); ask(); },
    });
    const name = `${several ? `${bundle.group.name} › ` : ''}${list.icon ? `${list.icon} ` : ''}${list.name}`;
    return el('li', { class: 'im-choice' },
      box,
      el('label', { for: `im-list-${i}` },
        el('span', { class: 'im-choice__name', text: name }),
        el('span', { class: 'im-choice__n', text: t('import.n.tasks', { n: list.tasks.length }) })));
  });

  const lost = lostLines(report);
  show(title,
    el('section', { class: 'im-card' },
      el('p', { class: 'im-lead', text: t('import.file.found', { lists: t('import.n.lists', { n: bundles.length }), tasks: t('import.n.tasks', { n: report.tasks || 0 }) }) }),
      el('ul', { class: 'im-choices' }, rows),
      counts,
      limitNote,
      lost.length ? el('details', { class: 'im-lost' },
        el('summary', { text: t('import.file.asNotes') }),
        el('ul', { class: 'im-list im-list--no' }, lost.map((line) => el('li', { text: line })))) : null,
      el('div', { class: 'im-actions' }, go, el('a', { class: 'kit-btn', href: here(), text: t('import.file.another') })),
      where),
  );
  ask();
}

/* --------------------------------- 4. import ------------------------------ */

async function run(title, bundles) {
  const totalPieces = bundles.reduce((n, b) => n + pieces(b).length, 0);
  const done = { lists: 0, tasks: 0, skipped: 0, trashed: 0 };
  const groups = new Set();         // the groups made now, by name
  let sent = 0;
  try {
    for (const bundle of bundles) {
      for (const piece of pieces(bundle)) {
        working(title, t('import.file.importing', { name: piece.lists[0].name }), sent, totalPieces);
        const answer = await api.post('/api/import', { ...piece, dry_run: false });
        done.lists += (answer.lists || []).filter((l) => l.created).length;
        done.tasks += answer.counts?.tasks || 0;
        done.skipped += answer.skipped?.tasks || 0;
        done.trashed += answer.skipped?.trashed || 0;
        if (answer.group?.created) groups.add(answer.group.name);
        sent += 1;
      }
    }
  } catch (err) {
    const code = err?.code === 'plan_limit' ? 'import.error.plan'
      : err?.code === 'offline' || err instanceof Offline ? 'import.error.offline' : 'import.error.other';
    failure(title, code, { partly: sent > 0, code: code === 'import.error.other' ? err?.code : null });
    return;
  }
  finished(title, done, whereTo([...groups], { done: true }));
}

/* --------------------------------- 5. done -------------------------------- */

function finished(title, done, where) {
  show(title, el('section', { class: 'im-card im-card--done' },
    el('p', { class: 'im-big', text: t('import.done', { lists: t('import.n.lists', { n: done.lists }), tasks: t('import.n.tasks', { n: done.tasks }) }) }),
    done.skipped ? hint(t('import.alreadyHere', { n: done.skipped })) : null,
    done.trashed ? hint(t('import.inTrash', { n: done.trashed })) : null,
    where ? hint(where) : null,
    hint(t('import.file.again')),
    el('div', { class: 'im-actions' }, el('a', { class: 'kit-btn kit-btn--primary', href: at('/'), text: t('import.open') }))));
}

/** Something went wrong: said in words, with the way to try again. */
function failure(title, key, { partly = false, code = null } = {}) {
  show(title, el('section', { class: 'im-card' },
    el('p', { class: 'im-warn', text: t(key) }),
    partly ? hint(t('import.partly')) : null,
    code ? el('p', { class: 'im-code', text: String(code) }) : null,
    el('div', { class: 'im-actions' },
      el('a', { class: 'kit-btn kit-btn--primary', href: here(), text: t('import.retry') }),
      el('a', { class: 'kit-btn', href: at('/'), text: t('import.back') }))));
}

/* --------------------------------- start --------------------------------- */

async function start() {
  let user = null;
  try {
    user = (await api.get('/api/me')).user ?? null;
  } catch { user = null; }
  await loadLanguage(user?.prefs?.lang ?? savedLanguage(), { remember: false }).catch(() => {});
  const key = new URLSearchParams(location.search).get('from');
  const known = Object.hasOwn(SOURCES, key ?? '');
  document.title = t(known ? `import.${key}.title` : 'import.file.title');
  if (!user) {
    show(t('import.file.title'), el('section', { class: 'im-card' },
      el('p', { text: t('import.file.signIn') }),
      el('div', { class: 'im-actions' }, el('a', { class: 'kit-btn kit-btn--primary', href: at('/'), text: t('import.open') }))));
    return;
  }
  if (!known) chooser();
  else if (SOURCES[key].paste) pastePage({ ui: { show, button, hint, working }, user, title: t('import.paste.title') });
  else intro(key);
}

start();
