/**
 * The amount's bubble (public/js/modals.js openQuantityEditor): what is typed is saved when the
 * bubble closes by a touch outside or Enter, not only on the field's change, which Firefox and
 * Safari don't fire for a field removed with the focus; Escape leaves
 * it as it was, and nothing is saved twice. The browser's code run in Node over the kit's fake DOM,
 * which fires no change on its own: what Safari does.
 *
 *   node --test test/quantity-bubble.test.js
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
globalThis.innerWidth ??= 400;
globalThis.innerHeight ??= 800;
const proto = Object.getPrototypeOf(document.createElement('div'));
proto.getBoundingClientRect ??= () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 });
proto.select ??= () => {};
proto.focus ??= () => {};
// Where Tasks hangs its sheets and menus (index.html's #modal-root), which the fake DOM finds by id here.
const modalRoot = document.createElement('div');
document.body.append(modalRoot);
const query = document.body.querySelector.bind(document.body);
document.body.querySelector = (selector) => (selector === '#modal-root' ? modalRoot : query(selector));
const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));
/** The amounts the bubble sent, in order. */
const sent = [];
globalThis.fetch = async (url, options = {}) => {
  const lang = /\/i18n\/(\w+)\.json/.exec(String(url))?.[1];
  if (lang) {
    return catalogs[lang]
      ? new Response(JSON.stringify(catalogs[lang]), { headers: { 'content-type': 'application/json' } })
      : new Response('{}', { status: 404 });
  }
  const body = options.body ? JSON.parse(options.body) : null;
  if ((options.method || 'GET') === 'PATCH' && body && 'quantity' in body) sent.push(body.quantity);
  return new Response(JSON.stringify({ ...task, ...body }), { headers: { 'content-type': 'application/json' } });
};

const { openQuantityEditor } = await import('../public/js/modals.js');
const { state } = await import('../public/js/store.js');
const { loadLanguage } = await import('../server/suite/web/i18n.js');

const task = { id: 9, list_id: 1, title: 'Leche', done: false, quantity: 2, unit: 'ud' };
const settings = { show_quantities: true, units: ['ud', 'kg'] };
const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });
const open = async () => {
  state.tasks = [{ ...task }];
  openQuantityEditor(task, { currentTarget: null, clientX: 0, clientY: 0 }, settings);
  await settle();
  return modalRoot.querySelector('.qty-amount');
};

test('typed and touched outside: the amount is saved, once', async () => {
  await loadLanguage('es', { remember: false });
  sent.length = 0;
  const amount = await open();
  amount.value = '12';
  document.dispatch('pointerdown', { target: document.body });
  await settle();
  assert.deepEqual(sent, [12]);
  assert.equal(modalRoot.querySelector('.qty-pop'), null, 'and the bubble is gone');
  // Chrome fires the field's change as it goes: that is no second save.
  amount.dispatch('change');
  await settle();
  assert.deepEqual(sent, [12]);
});

test('Enter saves it too; Escape leaves it as it was', async () => {
  sent.length = 0;
  let amount = await open();
  amount.value = '3';
  document.dispatch('keydown', { key: 'Enter', preventDefault() {} });
  await settle();
  assert.deepEqual(sent, [3]);
  sent.length = 0;
  amount = await open();
  amount.value = '7';
  document.dispatch('keydown', { key: 'Escape', preventDefault() {} });
  await settle();
  assert.deepEqual(sent, []);
});

test('the − and + buttons save as before, and closing after them saves nothing more', async () => {
  sent.length = 0;
  await open();
  const [less, more] = modalRoot.querySelectorAll('.qty-step');
  more.dispatch('click');
  await settle();
  less.dispatch('click');
  await settle();
  document.dispatch('pointerdown', { target: document.body });
  await settle();
  assert.deepEqual(sent, [3, 2]);
});
