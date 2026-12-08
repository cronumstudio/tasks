/**
 * Tasks' forms are the kit's (formDialog), as every module's: a list, a group and a template's
 * name. Their Save runs once however often it is pressed (two Enters, or a second tap while the
 * first waited on a slow network, made two lists), each opening sends its creation under one
 * Idempotency-Key, so one sent again after a lost answer is made once, a refusal is said inside
 * the dialog, which stays open, and Ctrl/Cmd+Enter sends it. A plan's limit goes on being the
 * kit's notice, which leads to the plans. A group's form has no Delete: that is its menu's, last
 * and in red. The browser's code run in Node over the kit's fake DOM, with the catalogs the server
 * hands out.
 *
 *   node --test test/form-dialogs.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';
import { catalogsOf } from '../server/suite/tools/i18n.mjs';
import { ROOT } from './checks.js';

installFakeDom();
globalThis.window = globalThis;
const proto = Object.getPrototypeOf(document.createElement('div'));
proto.getBoundingClientRect ??= () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 });
proto.select ??= () => {};
// Tasks' notices count theirs by the box's id (util.js), which the fake DOM doesn't keep.
document.getElementById = () => null;
// What the forms' pickers and choices use: a style that takes custom properties, a select's options.
Object.defineProperty(proto, 'style', {
  configurable: true,
  get() { return (this.ownStyle ||= { setProperty(name, value) { this[name] = value; }, removeProperty(name) { delete this[name]; } }); },
  set(value) { this.ownStyle = value; },
});
Object.defineProperty(proto, 'options', { configurable: true, get() { return this.all().filter((node) => node.tagName === 'OPTION'); } });
Object.defineProperty(proto, 'classList', {
  configurable: true,
  get() {
    const names = () => (this.getAttribute('class') || '').split(/\s+/).filter(Boolean);
    const put = (list) => this.setAttribute('class', list.join(' '));
    return {
      contains: (name) => names().includes(name),
      add: (...more) => put([...new Set([...names(), ...more])]),
      remove: (...less) => put(names().filter((name) => !less.includes(name))),
      toggle: (name, force) => {
        const on = force === undefined ? !names().includes(name) : Boolean(force);
        put(on ? [...new Set([...names(), name])] : names().filter((each) => each !== name));
        return on;
      },
    };
  },
});
// Where the app opens its dialogs (index.html): the fake DOM knows no ids, so it is handed over.
const modalRoot = document.createElement('div');
document.body.append(modalRoot);
const query = document.body.querySelector.bind(document.body);
document.body.querySelector = (selector) => (selector === '#modal-root' ? modalRoot : query(selector));
const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** The changes sent: `METHOD /path`, the body and the Idempotency-Key. */
const sent = [];
/** What the server answers a change (`METHOD /path` → its answer); anything else answers {}. */
const answers = new Map();
/** A change held on its way while the test looks (a slow network), let go with `release()`. */
let held = null;
const WORKSPACE = { user: { id: 1, prefs: {} }, groups: [], lists: [], shared_lists: [], pending_shares: [], users: [] };
globalThis.fetch = async (url, options = {}) => {
  const lang = /\/i18n\/(\w+)\.json/.exec(String(url))?.[1];
  if (lang) return catalogs[lang] ? json(catalogs[lang]) : new Response('{}', { status: 404 });
  const method = options.method || 'GET';
  const where = new URL(String(url), 'http://tasks.test').pathname;
  if (method === 'GET') {
    if (where === '/api/bootstrap') return json(WORKSPACE);
    if (/^\/api\/lists\/\d+\/item-categories$/.test(where)) return json([{ id: 1, name: 'Fruta', color: '#3aab5c', icon: '🍎' }]);
    return json({});
  }
  const line = `${method} ${where}`;
  sent.push({ line, body: options.body ? JSON.parse(options.body) : null, key: options.headers?.['Idempotency-Key'] ?? null });
  if (held) await held.promise;
  const answer = answers.get(line);
  return answer ? answer() : json({});
};

const { openListEditor, openGroupEditor, openItemCategories } = await import('../public/js/modals.js');
const { state } = await import('../public/js/store.js');
const { loadLanguage } = await import('../server/suite/web/i18n.js');

const later = () => {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release };
};
const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });
const event = (props = {}) => {
  const ev = { defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; }, ...props };
  return ev;
};

/** A tap on a button, as a browser does it: nothing while it is disabled, and a submit one sends its form. */
function tap(button) {
  if (button.disabled) return;
  button.dispatch('click', event());
  if (button.getAttribute('type') === 'submit') button.closest('form')?.dispatch('submit', event());
}

/**
 * Enter in a field, as a browser does it: the field's own keys first, then its form's (where the key
 * goes on to), and a plain Enter not stopped on the way sends the form through its Save, if that can
 * be pressed.
 */
function enter(field, { ctrl = false } = {}) {
  const ev = event({ key: 'Enter', ctrlKey: ctrl, target: field });
  field.onkeydown?.(ev);
  field.dispatch('keydown', ev);
  const form = field.closest('form');
  if (!form) return;
  form.dispatch('keydown', ev);
  const save = form.querySelector('button[type="submit"]');
  if (!ctrl && !ev.defaultPrevented && save && !save.disabled) form.dispatch('submit', event());
}

/** The dialog open on top, its fields, its buttons and what it says inside. */
function topDialog() {
  const dialogs = modalRoot.querySelectorAll('dialog').filter((d) => d.open);
  const dialog = dialogs.at(-1);
  const footer = dialog.querySelector('.kit-dialog__footer');
  return {
    dialog,
    name: dialog.querySelector('input'),
    buttons: footer.children.filter((b) => b.tagName === 'BUTTON'),
    save: footer.querySelector('.kit-btn--primary'),
    error: () => {
      const node = dialog.querySelector('.kit-dialog__error');
      return node && !node.hasAttribute('hidden') ? node.textContent : '';
    },
  };
}
const toasts = () => document.body.querySelectorAll('.kit-toast').map((n) => n.textContent);
const posts = (line) => sent.filter((s) => s.line === line);

function fresh() {
  sent.length = 0;
  answers.clear();
  held = null;
  for (const node of [...modalRoot.childNodes]) node.close?.();
  modalRoot.textContent = '';
  for (const node of document.body.querySelectorAll('.kit-toast')) node.remove();
  Object.assign(state, { user: { id: 1, prefs: {} }, groups: [], lists: [], shared: [] });
}

test('a new list is made once: two Enters and a tap on Create while the first waits send one', async () => {
  await loadLanguage('es', { remember: false });
  fresh();
  answers.set('POST /api/lists', () => json({ id: 7, name: 'Casa', settings: {} }));
  held = later();
  openListEditor();
  const { dialog, name, save } = topDialog();
  name.value = 'Casa';
  enter(name);
  enter(name);
  tap(save);
  await settle();
  assert.equal(posts('POST /api/lists').length, 1, sent.map((s) => s.line).join(', '));
  held.release();
  await settle();
  assert.equal(dialog.open, false, 'it closes on the answer');
  assert.equal(posts('POST /api/lists').length, 1);
});

test('each opening sends its new list under one Idempotency-Key, the same when its Save is tried again', async () => {
  await loadLanguage('es', { remember: false });
  fresh();
  let tries = 0;
  answers.set('POST /api/lists', () => (++tries === 1 ? json({ error: 'internal' }, 500) : json({ id: 8, name: 'Viaje', settings: {} })));
  openListEditor();
  const first = topDialog();
  first.name.value = 'Viaje';
  enter(first.name);
  await settle();
  assert.equal(first.dialog.open, true, 'a refusal keeps it open');
  tap(first.save);
  await settle();
  const keys = posts('POST /api/lists').map((s) => s.key);
  assert.equal(keys.length, 2);
  assert.match(keys[0], /^[\w.:-]{8,128}$/, 'a key the server takes');
  assert.equal(keys[1], keys[0], 'tried again, the same key: the server makes it once');
  assert.equal(first.dialog.open, false);

  openListEditor();
  const second = topDialog();
  second.name.value = 'Otra';
  enter(second.name);
  await settle();
  assert.notEqual(posts('POST /api/lists')[2].key, keys[0], 'another opening, another key');
});

test('a refusal is said inside the form, which stays open to be corrected; no notice under it', async () => {
  await loadLanguage('es', { remember: false });
  fresh();
  answers.set('POST /api/lists', () => json({ error: 'name_taken' }, 409));
  openListEditor();
  const { dialog, name, error } = topDialog();
  enter(name);
  await settle();
  assert.equal(error(), catalogs.es['modals.list.nameRequired'], 'a name is asked for inside');
  assert.equal(posts('POST /api/lists').length, 0);
  name.value = 'Casa';
  enter(name);
  await settle();
  assert.equal(posts('POST /api/lists').length, 1);
  assert.ok(error(), 'the server\'s refusal inside too');
  assert.equal(dialog.open, true);
  assert.deepEqual(toasts(), []);
});

test('a plan\'s limit stays the kit\'s notice, which leads to the plans; the form waits behind it', async () => {
  await loadLanguage('es', { remember: false });
  fresh();
  answers.set('POST /api/lists', () => json({ error: 'plan_limit', feature: 'lists.max' }, 402));
  openListEditor();
  const { dialog, name, error } = topDialog();
  name.value = 'Casa';
  enter(name);
  await settle();
  assert.equal(toasts().length, 1);
  assert.equal(error(), '');
  assert.equal(dialog.open, true);
});

test('Ctrl+Enter sends the form from any field of it', async () => {
  await loadLanguage('es', { remember: false });
  fresh();
  openGroupEditor();
  const { dialog, name } = topDialog();
  name.value = 'Casa';
  enter(name, { ctrl: true });
  await settle();
  assert.equal(posts('POST /api/groups').length, 1);
  assert.equal(dialog.open, false);
});

test('a new group is made once, under its opening\'s key; editing one has no Delete in its form', async () => {
  await loadLanguage('es', { remember: false });
  fresh();
  held = later();
  openGroupEditor();
  const made = topDialog();
  made.name.value = 'Casa';
  enter(made.name);
  enter(made.name);
  tap(made.save);
  await settle();
  assert.equal(posts('POST /api/groups').length, 1);
  assert.ok(posts('POST /api/groups')[0].key);
  held.release();
  await settle();

  openGroupEditor({ id: 3, name: 'Casa', color: '#3aab5c', icon: '🏠', sort_mode: 'manual' });
  const { buttons } = topDialog();
  assert.deepEqual(buttons.map((b) => b.textContent), [catalogs.es['kit.cancel'], catalogs.es['kit.save']]);
});

test('a template is saved once; the question about one of the same name goes over the form, and the replace with the same key', async () => {
  await loadLanguage('es', { remember: false });
  fresh();
  const list = { id: 5, name: 'Compra', owner_id: 1, settings: {} };
  state.lists = [list];
  openItemCategories(list);
  await settle();
  const button = modalRoot.querySelectorAll('button').find((b) => b.textContent === catalogs.es['modals.categories.saveTemplate']);
  assert.ok(button, 'the categories window offers to save them as a template');
  let tries = 0;
  answers.set('POST /api/category-templates', () => (++tries === 1
    ? json({ error: 'template_exists', name: 'Compra' }, 409) : json({ id: 2, name: 'Compra', replaced: true })));
  held = later();
  tap(button);
  const form = topDialog();
  enter(form.name);
  enter(form.name);
  await settle();
  assert.equal(posts('POST /api/category-templates').length, 1, 'two Enters, one save');
  held.release();
  held = null;
  await settle();
  const ask = topDialog();
  assert.notEqual(ask.dialog, form.dialog, 'it asks whether to replace the one it has');
  tap(ask.buttons.at(-1));
  await settle();
  const saves = posts('POST /api/category-templates');
  assert.equal(saves.length, 2);
  assert.equal(saves[1].body.replace, true);
  assert.equal(saves[1].key, saves[0].key);
  assert.equal(form.dialog.open, false);
});
