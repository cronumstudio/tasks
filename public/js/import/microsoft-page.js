/**
 * The page that brings someone's Microsoft To Do into Tasks (server/import-page.js serves it, at
 * /api/import/microsoft). Microsoft retires the To Do apps on 30 June 2027 and tells people with a
 * personal account to choose another app: this is the way in for them.
 *
 * In five steps, each drawn whole in the page's column:
 *
 * 1. What comes and what doesn't, and the button that goes to Microsoft (microsoft-auth.js).
 * 2. Back from Microsoft: the code traded for a token, and To Do read by this browser
 *    (microsoft-todo.js readTodo). The token never leaves the page.
 * 3. What was found, list by list, each with its box (all ticked), what can't come over, and what
 *    the server says it would do (POST /api/import with `dry_run`): how much is new, what an
 *    earlier import already brought, and whether the plan has room.
 * 4. The import: the lists in pieces small enough for one request each (the server reads a body of
 *    at most 1 MB), then the photos and PDFs, one by one, through the task's own upload.
 *    When Graph wouldn't let the attachments be read (a personal account with Tasks.Read), the
 *    preview offers to bring them too: Microsoft again, with Tasks.ReadWrite, the only permission
 *    it reads them with, and the preview again, now with them. Only who wants them sees that
 *    wider permission's screen.
 * 5. What arrived, and the way back to Tasks. Importing again later brings only what is new: the
 *    server knows what each import brought (import.js, tasks_import_refs).
 */
import { el, clear, append } from '../../suite/dom.js';
import { t, loadLanguage, savedLanguage } from '../../suite/i18n.js';
import { api, Offline } from '../../suite/api.js';
import { at } from '../../suite/base.js';
import { startSignIn, returned, finishSignIn, SignInError, WRITE_SCOPES } from './microsoft-auth.js';
import { readTodo, readAttachment, toBundle } from './microsoft-todo.js';
// The pieces each request carries and the dry run, the same for every source.
import { pieces, dryRun as askServer } from './flow.js';

const page = document.getElementById('page');

/** Where Microsoft sends the person back: this very page, as registered at Microsoft. */
const redirectUri = () => `${location.origin}${location.pathname}`;

/** The person's time zone: the one To Do's dates are asked in, and read in. */
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const button = (text, onClick, kind = 'primary') => el('button', {
  type: 'button', class: `kit-btn${kind ? ` kit-btn--${kind}` : ''}`, text, onClick,
});
const hint = (text) => el('p', { class: 'kit-hint', text });

/** Draws one step: the page's heading, then what the step shows. */
function show(...nodes) {
  clear(page);
  page.append(
    el('header', { class: 'im-head' },
      el('p', { class: 'im-kicker', text: t('import.kicker') }),
      el('h1', { class: 'im-title', text: t('import.microsoft.title') })),
    ...nodes.filter(Boolean),
  );
  page.removeAttribute('aria-busy');
}

/** A step that takes a while: what it does, and how far it has gone when that is known. */
function working(text, done = null, total = null) {
  const bar = el('progress', { class: 'im-progress', max: total || 1, ...(total ? { value: done ?? 0 } : {}) });
  show(el('section', { class: 'im-card', 'aria-busy': 'true' },
    el('p', { class: 'im-working', text }),
    bar,
    total ? el('p', { class: 'im-count', text: t('import.progress', { done: done ?? 0, total }) }) : null));
}

/* -------------------------------- 1. start -------------------------------- */

function intro(clientId) {
  const comes = ['lists', 'tasks', 'steps', 'repeats', 'reminders', 'notes', 'important', 'files'];
  const stays = ['groups', 'myDay', 'shared', 'flagged'];
  show(
    el('section', { class: 'im-card' },
      el('p', { class: 'im-lead', text: t('import.microsoft.lead') }),
      el('h2', { class: 'im-sub', text: t('import.comes') }),
      el('ul', { class: 'im-list im-list--yes' }, comes.map((k) => el('li', { text: t(`import.microsoft.comes.${k}`) }))),
      el('h2', { class: 'im-sub', text: t('import.stays') }),
      el('ul', { class: 'im-list im-list--no' }, stays.map((k) => el('li', { text: t(`import.microsoft.stays.${k}`) }))),
      el('div', { class: 'im-actions' },
        button(t('import.microsoft.connect'), async (event) => {
          event.currentTarget.disabled = true;
          await startSignIn({ clientId, redirectUri: redirectUri() });
        })),
      hint(t('import.microsoft.privacy')),
      hint(t('import.microsoft.workAccounts'))),
  );
}

/* --------------------------------- 2. read -------------------------------- */

/**
 * The words microsoft-todo.js writes into a task's notes (its LABELS), in the person's language:
 * from the catalog, and the days and months from Intl, which knows them in every language.
 */
function words() {
  const w = (key) => t(`import.microsoft.words.${key}`);
  const units = ['day', 'week', 'month', 'year'];
  const lang = document.documentElement.lang || 'en';
  const weekday = new Intl.DateTimeFormat(lang, { weekday: 'long', timeZone: 'UTC' });
  const month = new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' });
  return {
    untitled: w('untitled'),
    status: w('status'),
    statuses: Object.fromEntries(['inProgress', 'waitingOnOthers', 'deferred'].map((k) => [k, w(`statuses.${k}`)])),
    categories: w('categories'),
    link: w('link'),
    repeated: w('repeated'),
    every: Object.fromEntries(units.map((u) => [u, w(`every.${u}`)])),
    everyN: Object.fromEntries(units.map((u) => [u, w(`everyN.${u}`)])),
    onWeekday: w('onWeekday'),
    onWeekdayOf: w('onWeekdayOf'),
    onDays: w('onDays'),
    onDay: w('onDay'),
    onDayOf: w('onDayOf'),
    until: w('until'),
    times: w('times'),
    index: Object.fromEntries(['first', 'second', 'third', 'fourth', 'last'].map((k) => [k, w(`index.${k}`)])),
    // 1 January 2024 was a Monday: seven days from it are Monday to Sunday.
    weekdays: Array.from({ length: 7 }, (_, i) => weekday.format(Date.UTC(2024, 0, 1 + i, 12))),
    months: Array.from({ length: 12 }, (_, i) => month.format(Date.UTC(2024, i, 1, 12))),
    join: ', ',
  };
}

async function read(token) {
  working(t('import.microsoft.reading'));
  const phases = { lists: 'import.microsoft.readingLists', tasks: 'import.microsoft.readingTasks', steps: 'import.microsoft.readingSteps', attachments: 'import.microsoft.readingFiles' };
  return readTodo({
    token,
    timeZone: ZONE,
    fetch: (...args) => globalThis.fetch(...args),
    onProgress: ({ phase, done, total }) => working(t(phases[phase] || 'import.microsoft.reading'), done, total),
  });
}

/* -------------------------------- 3. preview ------------------------------ */

/** What can't come over, as lines, only the ones there is something to say about. */
function lostLines(report) {
  const lost = report.lost || {};
  const lines = [];
  if (lost.groups) lines.push(t('import.microsoft.lost.groups'));
  for (const key of ['myDay', 'shared', 'flaggedEmails', 'unsupportedRepeat', 'startDates', 'categories', 'statusNoted']) {
    if (lost[key]) lines.push(t(`import.microsoft.lost.${key}`, { n: lost[key] }));
  }
  const other = report.attachments?.other || [];
  if (other.length) lines.push(t('import.microsoft.lost.files', { n: other.length }));
  // Graph won't let a personal account's attachments be read with Tasks.Read (microsoft-todo.js).
  if (report.attachments?.denied) lines.push(t('import.microsoft.lost.filesDenied', { n: report.attachments.denied }));
  return lines;
}

/**
 * The attachments Microsoft wouldn't let be read, and the way to bring them: a sign-in with the wider
 * permission, back to a new preview. Before anything is imported only: a second pass skips the
 * tasks the first one brought, and so their files.
 */
function attachmentsOffer(report, clientId) {
  const denied = report.attachments?.denied || 0;
  if (!denied || !clientId) return null;
  return el('div', { class: 'im-offer' },
    el('p', { text: t('import.microsoft.filesOffer.text', { n: denied }) }),
    el('div', { class: 'im-actions' },
      button(t('import.microsoft.filesOffer.button'), async (event) => {
        event.currentTarget.disabled = true;
        await startSignIn({ clientId, redirectUri: redirectUri(), scopes: WRITE_SCOPES });
      }, '')),
    hint(t('import.microsoft.filesOffer.why')));
}

async function preview(raw, token, clientId = null) {
  working(t('import.microsoft.preparing'));
  const { bundles, report, uploads } = await toBundle({
    ...raw,
    timeZone: ZONE,
    now: Date.now(),
    groupName: t('import.microsoft.group'),
    labels: words(),
  });
  if (!bundles.length) {
    show(el('section', { class: 'im-card' }, el('p', { text: t('import.microsoft.empty') }),
      el('div', { class: 'im-actions' }, el('a', { class: 'kit-btn', href: at('/'), text: t('import.back') }))));
    return;
  }

  const chosen = new Set(bundles.map((_, i) => i));
  const counts = el('div', { class: 'im-summary' });
  const limitNote = el('p', { class: 'im-warn', hidden: true });
  // Where the new lists arrive: said only when a group is made for them.
  const where = el('p', { class: 'kit-hint', hidden: true });
  const go = button(t('import.microsoft.import'), () => run(bundles.filter((_, i) => chosen.has(i)), uploads, token));
  let asked = 0;

  async function ask() {
    const mine = ++asked;
    go.disabled = true;
    counts.replaceChildren(el('p', { class: 'im-working', text: t('import.checking') }));
    try {
      const sum = await askServer(bundles.filter((_, i) => chosen.has(i)), (body) => api.post('/api/import', body));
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
      where.textContent = sum.newGroups.length ? t('import.microsoft.whereTo', { group: sum.newGroups[0] }) : '';
      where.hidden = !sum.newGroups.length;
      go.disabled = Boolean(sum.limits) || !chosen.size || (!sum.tasks && !sum.lists);
    } catch (err) {
      if (mine !== asked) return;
      where.hidden = true;
      counts.replaceChildren(el('p', { class: 'im-warn', text: t('import.failed', { code: err.code || err.message }) }));
    }
  }

  const rows = bundles.map((bundle, i) => {
    const list = bundle.lists[0];
    const box = el('input', {
      type: 'checkbox', checked: true, id: `im-list-${i}`,
      onChange: () => { if (box.checked) chosen.add(i); else chosen.delete(i); ask(); },
    });
    return el('li', { class: 'im-choice' },
      box,
      el('label', { for: `im-list-${i}` },
        el('span', { class: 'im-choice__name', text: `${list.icon ? `${list.icon} ` : ''}${list.name}` }),
        el('span', { class: 'im-choice__n', text: t('import.n.tasks', { n: list.tasks.length }) })));
  });

  const lost = lostLines(report);
  show(
    el('section', { class: 'im-card' },
      el('p', { class: 'im-lead', text: t('import.microsoft.found', { lists: t('import.n.lists', { n: bundles.length }), tasks: t('import.n.tasks', { n: report.tasks || 0 }) }) }),
      el('ul', { class: 'im-choices' }, rows),
      counts,
      limitNote,
      lost.length ? el('details', { class: 'im-lost' },
        el('summary', { text: t('import.stays') }),
        el('ul', { class: 'im-list im-list--no' }, lost.map((line) => el('li', { text: line })))) : null,
      attachmentsOffer(report, clientId),
      el('div', { class: 'im-actions' }, go),
      where),
  );
  ask();
}

/* --------------------------------- 4. import ------------------------------ */

/**
 * The import itself. `bundles`: the chosen lists, one bundle each (microsoft-todo.js toBundle).
 * `uploads`: the photos and PDFs toBundle picked ({ task: its ref, listId, taskId, attachmentId,
 * name, contentType }), sent once their tasks are here.
 */
async function run(bundles, uploads, token) {
  const totalPieces = bundles.reduce((n, b) => n + pieces(b).length, 0);
  const created = new Map();        // task ref → the task's id here
  const done = { lists: 0, tasks: 0, steps: 0, files: 0, filesFailed: 0, skipped: 0, trashed: 0, group: null };
  let sent = 0;
  try {
    for (const bundle of bundles) {
      for (const piece of pieces(bundle)) {
        working(t('import.microsoft.importing', { name: piece.lists[0].name }), sent, totalPieces);
        const answer = await api.post('/api/import', { ...piece, dry_run: false });
        for (const task of answer.tasks || []) created.set(task.ref, task.id);
        done.lists += (answer.lists || []).filter((l) => l.created).length;
        done.tasks += answer.counts?.tasks || 0;
        done.steps += answer.counts?.steps || 0;
        done.skipped += answer.skipped?.tasks || 0;
        done.trashed += answer.skipped?.trashed || 0;
        if (answer.group?.created) done.group = answer.group.name;
        sent += 1;
      }
    }
  } catch (err) {
    failure(err, { partly: sent > 0 });
    return;
  }

  // The files, once their tasks are here: one by one, read from Microsoft and sent up as the
  // task's own attachment (the list's rules and the plan's room are checked there). One that
  // fails is counted; the rest go on.
  // Only those of tasks made now: one an earlier import brought already has its files.
  const wanted = (uploads || []).filter((file) => created.has(file.task));
  let up = 0;
  for (const file of wanted) {
    working(t('import.microsoft.files'), up, wanted.length);
    try {
      const { name, contentType, bytes } = await readAttachment({
        token, fetch: (...args) => globalThis.fetch(...args),
        listId: file.listId, taskId: file.taskId, attachmentId: file.attachmentId,
      });
      const type = contentType || file.contentType;
      await api.upload(`/api/tasks/${created.get(file.task)}/files?name=${encodeURIComponent(name || file.name || 'file')}`,
        new Blob([bytes], { type }), { type });
      done.files += 1;
    } catch {
      done.filesFailed += 1;
    }
    up += 1;
  }
  finished(done);
}

/* --------------------------------- 5. done -------------------------------- */

function finished(done) {
  show(el('section', { class: 'im-card im-card--done' },
    el('p', { class: 'im-big', text: t('import.done', { lists: t('import.n.lists', { n: done.lists }), tasks: t('import.n.tasks', { n: done.tasks }) }) }),
    done.files ? hint(t('import.doneFiles', { n: done.files })) : null,
    done.filesFailed ? el('p', { class: 'im-warn', text: t('import.filesFailed', { n: done.filesFailed }) }) : null,
    done.skipped ? hint(t('import.alreadyHere', { n: done.skipped })) : null,
    done.trashed ? hint(t('import.inTrash', { n: done.trashed })) : null,
    done.group ? hint(t('import.microsoft.whereDone', { group: done.group })) : null,
    hint(t('import.again')),
    el('div', { class: 'im-actions' }, el('a', { class: 'kit-btn kit-btn--primary', href: at('/'), text: t('import.open') }))));
}

/** Something went wrong: said in words, with the way to try again. */
function failure(err, { partly = false } = {}) {
  const code = err instanceof SignInError ? `signin.${err.code}`
    : err?.code === 'auth' ? 'signin.expired'
      : err?.code === 'plan_limit' ? 'plan'
        : err?.code === 'offline' || err instanceof Offline ? 'offline' : 'other';
  show(el('section', { class: 'im-card' },
    el('p', { class: 'im-warn', text: t(`import.error.${code}`) }),
    partly ? hint(t('import.partly')) : null,
    code === 'other' && err?.code ? el('p', { class: 'im-code', text: String(err.code) }) : null,
    el('div', { class: 'im-actions' },
      el('a', { class: 'kit-btn kit-btn--primary', href: redirectUri(), text: t('import.retry') }),
      el('a', { class: 'kit-btn', href: at('/'), text: t('import.back') }))));
}

/* --------------------------------- start --------------------------------- */

async function start() {
  let user = null;
  try {
    user = (await api.get('/api/me')).user ?? null;
  } catch { user = null; }
  await loadLanguage(user?.prefs?.lang ?? savedLanguage(), { remember: false }).catch(() => {});
  document.title = t('import.microsoft.title');
  if (!user) {
    show(el('section', { class: 'im-card' },
      el('p', { text: t('import.signIn') }),
      el('div', { class: 'im-actions' }, el('a', { class: 'kit-btn kit-btn--primary', href: at('/'), text: t('import.open') }))));
    return;
  }
  let clientId = null;
  try {
    clientId = (await api.get('/api/import/sources')).microsoft?.client_id ?? null;
  } catch { clientId = null; }
  if (!clientId) {
    show(el('section', { class: 'im-card' }, el('p', { text: t('import.microsoft.off') })));
    return;
  }

  const answer = returned();
  if (!answer) {
    intro(clientId);
    return;
  }
  // The code is in the address: out of it at once (and out of the history), used or not.
  history.replaceState(null, '', location.pathname);
  try {
    const { token } = await finishSignIn({ clientId, redirectUri: redirectUri(), answer });
    const raw = await read(token);
    await preview(raw, token, clientId);
  } catch (err) {
    failure(err);
  }
}

start();
