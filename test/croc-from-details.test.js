/**
 * "Do it with Croc" in an open task's details (public/js/croc.js, drawn by views.js renderDetail):
 * the browser's code run in Node over the kit's fake DOM, with the host's answer of its modules
 * given here. It appears only inside Cronum Work, for whoever uses the Croc module there, at the
 * address Croc takes a task by (`/croc/?task=tasks:<id>`), and asks for nothing until then.
 *
 *   node --test test/croc-from-details.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';
import { ROOT } from './checks.js';

const document = installFakeDom();
globalThis.window = globalThis;

const { crocRow, crocAddress, canDoWithCroc, usesCroc, CROC_ICON } = await import('../public/js/croc.js');
const { placeIn, leavePlace } = await import('../public/js/place.js');

const REGISTRY = Symbol.for('cronum.work');
const task = (id, more = {}) => ({ id, list_id: 1, title: `Task ${id}`, done: false, ...more });

/** What the host answers (GET /api/modules): the modules, each on or off for this person. */
const hostWith = (state) => ({
  status: 200,
  answer: { modules: Object.entries(state).map(([mount, active]) => ({ mount, active })) },
});
/** The kit's hostModules, answered here; `calls` keeps what was asked. */
function fakeHost(first) {
  const calls = [];
  let answer = first;
  const modules = async (options = {}) => {
    calls.push(options);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { modules, calls, answer: (next) => { answer = next; } };
}
const settle = () => new Promise((resolve) => { setImmediate(resolve); });
const IN_WORK = '/tasks/';
const shown = (row) => !row.element.hasAttribute('hidden');
const catalog = (lang) => JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'i18n', `${lang}.json`), 'utf8'));

test('Croc takes a task by its own id, never the number its list shows', () => {
  assert.equal(crocAddress(389), '/croc/?task=tasks:389');
  assert.equal(CROC_ICON, '/croc/icons/favicon.svg');
});

test('only an open task the server knows: not a finished one, not one made without signal', () => {
  assert.equal(canDoWithCroc(task(12)), true);
  assert.equal(canDoWithCroc(task(12, { done: true })), false);
  assert.equal(canDoWithCroc(task(-5)), false, 'a provisional id: Croc could not find it');
  assert.equal(canDoWithCroc(null), false);
});

test('Tasks on its own never shows it and never asks the host anything', async () => {
  const asked = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => { asked.push(args[0]); throw new Error('no host here'); };
  try {
    const row = crocRow();                      // the kit's own base here is `/`: an app on its own
    assert.equal(row.show(task(12)), null);
    assert.equal(await usesCroc(), false);
    await settle();
    assert.deepEqual(asked, []);
    const host = fakeHost(hostWith({ croc: true }));
    assert.equal(crocRow({ base: '/', modules: host.modules }).show(task(12)), null);
    await settle();
    assert.deepEqual(host.calls, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('in Cronum Work, for whoever uses Croc: a link to Croc on that task, with its icon and its words', async () => {
  const host = fakeHost(hostWith({ tasks: true, croc: true }));
  const row = crocRow({ base: IN_WORK, modules: host.modules });
  const element = row.show(task(389));
  assert.ok(element, 'the panel gets its row');
  const link = element.querySelector('a');
  assert.equal(link.getAttribute('href'), '/croc/?task=tasks:389');
  assert.equal(link.getAttribute('class').includes('kit-btn--quiet'), true, 'the kit’s quiet button, as the Linked row’s “+ Link”');
  // Hidden, and Croc’s icon not asked for, until the host has said yes.
  assert.equal(shown(row), false);
  assert.equal(element.querySelector('img'), null);
  await settle();
  assert.equal(shown(row), true);
  const icon = element.querySelector('img');
  assert.equal(icon.getAttribute('src'), '/croc/icons/favicon.svg');
  assert.equal(icon.getAttribute('width'), '18');
  assert.equal(icon.getAttribute('alt'), '', 'the label beside it says it');
  assert.equal(host.calls.length, 1);

  // Drawn again for another task (the panel redraws all the time): the same row, at once, no new question.
  assert.equal(row.show(task(390)), element);
  assert.equal(shown(row), true);
  assert.equal(link.getAttribute('href'), '/croc/?task=tasks:390');
  await settle();
  assert.equal(host.calls.length, 1);
  assert.equal(element.querySelectorAll('img').length, 1);
});

test('a finished task, or one made without signal, gets no row; the open one after it does again', async () => {
  const host = fakeHost(hostWith({ croc: true }));
  const row = crocRow({ base: IN_WORK, modules: host.modules });
  assert.equal(row.show(task(12, { done: true })), null);
  assert.equal(row.show(task(-3)), null);
  await settle();
  assert.deepEqual(host.calls, [], 'nothing asked for a task that gets no row');
  assert.ok(row.show(task(12)));
});

test('Croc missing, or off for this person: nothing shows and its icon is never asked for', async () => {
  for (const state of [{ tasks: true, notes: true }, { tasks: true, croc: false }]) {
    const row = crocRow({ base: IN_WORK, modules: fakeHost(hostWith(state)).modules });
    const element = row.show(task(12));
    await settle();
    assert.equal(shown(row), false, JSON.stringify(state));
    assert.equal(element.querySelector('img'), null, 'no icon, so no request for it');
  }
  // A host that answers no (signed out, not a host): nothing either.
  const row = crocRow({ base: IN_WORK, modules: fakeHost({ status: 404, answer: null }).modules });
  row.show(task(12));
  await settle();
  assert.equal(shown(row), false);
});

test('without signal it stays hidden, and asks again the next time the panel is drawn', async () => {
  const host = fakeHost(new TypeError('Failed to fetch'));
  const row = crocRow({ base: IN_WORK, modules: host.modules });
  row.show(task(12));
  await settle();
  assert.equal(shown(row), false);
  assert.equal(host.calls.length, 1);
  host.answer(hostWith({ croc: true }));
  row.show(task(12));
  await settle();
  assert.equal(host.calls.length, 2);
  assert.equal(shown(row), true);
});

test('pressing it opens Croc in a window of Cronum Work’s shell, with Tasks as where it came from', async () => {
  const opened = [];
  document[REGISTRY] = { open: (url, options) => { opened.push([url, options]); return true; } };
  try {
    const row = crocRow({ base: IN_WORK, modules: fakeHost(hostWith({ croc: true })).modules });
    const link = row.show(task(389)).querySelector('a');
    await settle();
    let prevented = 0;
    link.dispatch('click', { button: 0, preventDefault: () => { prevented += 1; } });
    assert.deepEqual(opened, [['/croc/?task=tasks:389', { from: 'tasks' }]]);
    assert.equal(prevented, 1, 'the shell takes it: the page stays');
    // A press with a key held is the browser’s (a new tab), not the shell’s.
    link.dispatch('click', { button: 0, ctrlKey: true, preventDefault: () => { prevented += 1; } });
    assert.equal(opened.length, 1);
    assert.equal(prevented, 1);
  } finally {
    delete document[REGISTRY];
  }
});

test('outside the shell it is a plain link: nothing is prevented, the browser follows it', async () => {
  const row = crocRow({ base: IN_WORK, modules: fakeHost(hostWith({ croc: true })).modules });
  const link = row.show(task(12)).querySelector('a');
  await settle();
  let prevented = 0;
  link.dispatch('click', { button: 0, preventDefault: () => { prevented += 1; } });
  assert.equal(prevented, 0);
  assert.equal(link.getAttribute('href'), '/croc/?task=tasks:12');
});

test('someone turns Croc off, or on, in Settings › Modules: the row follows, and leaves with Tasks’ window', async () => {
  const host = fakeHost(hostWith({ croc: true }));
  const row = crocRow({ base: IN_WORK, modules: host.modules });
  const mounted = placeIn(document.body, null);
  assert.ok(mounted, 'a mounted Tasks has the signal its listeners carry');
  row.show(task(12));
  await settle();
  assert.equal(shown(row), true);
  assert.equal(document.listeners['kit-modules']?.length, 1, 'one listener, however often the panel is drawn');
  row.show(task(13));
  row.show(task(14));
  assert.equal(document.listeners['kit-modules'].length, 1);

  host.answer(hostWith({ croc: false }));
  document.dispatch('kit-modules');
  await settle();
  assert.equal(host.calls.at(-1).fresh, true, 'the host is asked again, not its answer from before');
  assert.equal(shown(row), false);
  host.answer(hostWith({ croc: true }));
  document.dispatch('kit-modules');
  await settle();
  assert.equal(shown(row), true);

  // The window goes: so does its listener. Mounted again, the same row listens again.
  leavePlace();
  assert.equal(document.listeners['kit-modules'].length, 0);
  placeIn(document.body, null);
  row.show(task(12));
  assert.equal(document.listeners['kit-modules'].length, 1);
  leavePlace();
  row.destroy();
});

test('the label is in the five languages, as the catalogs and the issue say', () => {
  const words = { en: 'Do it with Croc', es: 'Hacer con Croc', fr: 'Faire avec Croc', de: 'Mit Croc erledigen', it: 'Fallo con Croc' };
  for (const [lang, word] of Object.entries(words)) {
    assert.equal(catalog(lang)['views.detail.withCroc'], word, lang);
  }
});

test('the details draw it last, for an open task only, and the service worker keeps its file', () => {
  const views = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views.js'), 'utf8');
  const worker = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  assert.match(views, /^import \{ crocRow \} from '\.\/croc\.js';$/m);
  // After “Move to”, last of the body, before the head and the foot with the stamps (Delete is in
  // the head's «…», the same in every module); the row itself decides who gets it.
  const moveTo = views.indexOf("t('views.detail.moveTo')");
  const row = views.indexOf('withCroc.show(task)');
  const foot = views.indexOf("/* Header and footer */");
  assert.ok(moveTo > 0 && moveTo < row && row < foot, `${moveTo} < ${row} < ${foot}`);
  const ends = views.slice(foot, views.indexOf('fitSubtaskHeights(panel);', foot));
  assert.match(ends, /actions: editable \? \[moreButton\(\(\) => \[/);
  assert.doesNotMatch(ends.slice(ends.indexOf("class: 'detail-foot'")), /removeTask|trash/);
  assert.match(worker, /'js\/croc\.js'/);
});
