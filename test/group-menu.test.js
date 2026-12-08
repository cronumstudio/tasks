/**
 * A group's menu (public/js/modals.js openGroupMenu) as Notes' is: edit it, a new list in it, one place
 * up and down (what dragging it does, for whoever doesn't drag), and Delete apart, last, in red. No
 * Share: a group of lists isn't shared, each list is. A list's menu
 * draws the kit's icons, never an emoji of Tasks' own. The browser's code run in Node over the
 * kit's fake DOM, with the catalogs the server hands out.
 *
 *   node --test test/group-menu.test.js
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
// No layout in the fake DOM: every box at 0, which is all the menu needs to place itself.
const proto = Object.getPrototypeOf(document.createElement('div'));
proto.getBoundingClientRect ??= () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 });
// Where the app opens its dialogs and menus (index.html): the fake DOM knows no ids, so it is handed over.
const modalRoot = document.createElement('div');
document.body.append(modalRoot);
// The app's $ looks from the body (place.js).
const query = document.body.querySelector.bind(document.body);
document.body.querySelector = (selector) => (selector === '#modal-root' ? modalRoot : query(selector));
const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));
/** What the menu sent the server: each request's method, path and body. */
const sent = [];
globalThis.fetch = async (url, options = {}) => {
  const lang = /\/i18n\/(\w+)\.json/.exec(String(url))?.[1];
  if (lang) {
    return catalogs[lang]
      ? new Response(JSON.stringify(catalogs[lang]), { headers: { 'content-type': 'application/json' } })
      : new Response('{}', { status: 404 });
  }
  sent.push({ method: options.method || 'GET', path: String(url), body: options.body ? JSON.parse(options.body) : null });
  return new Response('{}', { headers: { 'content-type': 'application/json' } });
};

const { openGroupMenu, listMenuItems } = await import('../public/js/modals.js');
const { state } = await import('../public/js/store.js');
const { loadLanguage } = await import('../server/suite/web/i18n.js');

const groups = [{ id: 1, name: 'Casa' }, { id: 2, name: 'Trabajo' }, { id: 3, name: 'Viajes' }];

/** The menu of `group`: its entries in order, a separator as '—', ! the red one; and its nodes. */
function menuOf(group) {
  state.groups = groups;
  const anchor = document.createElement('button');
  document.body.append(anchor);
  openGroupMenu(group, anchor);
  const menu = document.body.querySelector('.kit-menu');
  const items = menu.children;
  const has = (node, name) => node.className.split(' ').includes(name);
  const said = items.map((node) => (has(node, 'kit-menu__sep') ? '—'
    : node.textContent + (has(node, 'kit-menu__item--danger') ? ' !' : '')));
  return { said, items, close: () => { menu.remove(); anchor.remove(); } };
}

test('in the middle it goes up and down; first, only down; last, only up; Delete apart and last', async () => {
  await loadLanguage('es', { remember: false });
  const middle = menuOf(groups[1]);
  assert.deepEqual(middle.said, ['Editar grupo', 'Nueva lista en Trabajo', 'Subir', 'Bajar', '—', 'Borrar grupo !']);
  middle.close();
  const first = menuOf(groups[0]);
  assert.deepEqual(first.said.slice(2, 4), ['Bajar', '—']);
  first.close();
  const last = menuOf(groups[2]);
  assert.deepEqual(last.said.slice(2, 4), ['Subir', '—']);
  last.close();
});

test('Bajar sends the order a drag would: the two swapped, the rest in place', async () => {
  await loadLanguage('es', { remember: false });
  const { said, items, close } = menuOf(groups[0]);
  sent.length = 0;
  items[said.indexOf('Bajar')].dispatch('click');
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  close();
  const order = sent.find((r) => r.method === 'POST' && r.path.endsWith('/api/groups/reorder'));
  assert.deepEqual(order?.body, { ids: [2, 1, 3] }, JSON.stringify(sent));
});

test('every language has its words for up and down', async () => {
  for (const lang of Object.keys(catalogs)) {
    await loadLanguage(lang, { remember: false });
    const { said, close } = menuOf(groups[1]);
    close();
    assert.equal(said.length, 6, lang);
    assert.doesNotMatch(said.join('|'), /modals\.group\./, `${lang}: ${said.join(' | ')}`);
  }
});

test('a list\'s menu draws the kit\'s icons, as every module\'s: its "Who has it" entry too, for whoever it was shared with', async () => {
  await loadLanguage('es', { remember: false });
  // As the server had them: an earlier test's answer left the workspace empty.
  Object.assign(state, { user: { id: 1 }, notifications: {}, lists: [], shared: [] });
  const owned = { id: 4, name: 'Compra', owner_id: 1, shares: [], settings: {} };
  const shared = { id: 5, name: 'Viaje', owner_id: 2, shared: true, permission: 'edit', settings: {} };
  for (const list of [owned, shared]) {
    const items = listMenuItems(list, null).filter((item) => item && item !== '-');
    assert.deepEqual(items.filter((item) => !item.iconName).map((item) => item.label), [], list.name);
    assert.ok(items.every((item) => !item.icon), `${list.name}: no emoji of Tasks' own`);
  }
  const people = listMenuItems(shared, null).find((item) => item?.label === 'Quién lo tiene');
  assert.equal(people?.iconName, 'users');
});
