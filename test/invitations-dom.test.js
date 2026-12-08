/**
 * The invitations at the top of the sidebar, as the page draws them (a card
 * of a list gone said the invitation was gone and stayed there). One that is gone meanwhile
 * (404) leaves at once, saying so; without signal they stay in sight with their buttons greyed
 * out and a line saying why, and pressed they send nothing. The browser's code run in Node over
 * the kit's fake DOM, with the catalogs the server hands out. What the live channel tells whoever
 * was only invited is in invites.test.js.
 *
 *   node --test test/invitations-dom.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';
import { catalogsOf } from '../server/suite/tools/i18n.mjs';
import { ROOT } from './checks.js';

installFakeDom();
globalThis.window = globalThis;
document.getElementById ??= (id) => document.body.all().find((node) => node.id === id || node.getAttribute?.('id') === id) || null;
// No layout in the fake DOM: every box at 0, which is all a menu needs to place itself.
const proto = Object.getPrototypeOf(document.createElement('div'));
proto.getBoundingClientRect ??= () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 });
// Nor styles: nothing scrolls (the sidebar is drawn again in place, suite drag.js redrawInPlace).
globalThis.getComputedStyle ??= () => ({ overflowY: 'visible', overflow: 'visible', getPropertyValue: () => '' });
// The sidebar's boxes and where menus open (index.html): the fake DOM knows no ids, so they are handed over.
const boxes = Object.fromEntries(['#sidebar-invites', '#sidebar-lists', '#smart-views', '#modal-root'].map((id) => [id, document.createElement('div')]));
for (const box of Object.values(boxes)) document.body.append(box);
const query = document.body.querySelector.bind(document.body);
document.body.querySelector = (selector) => boxes[selector] ?? query(selector);
const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));
/** What the server answers each request (the catalogs aside): set by each test. */
let answer = () => json(200, {});
/** The requests that reached the server: method and path. */
const sent = [];
globalThis.fetch = async (url, options = {}) => {
  const lang = /\/i18n\/(\w+)\.json/.exec(String(url))?.[1];
  if (lang) {
    return catalogs[lang]
      ? new Response(JSON.stringify(catalogs[lang]), { headers: { 'content-type': 'application/json' } })
      : new Response('{}', { status: 404 });
  }
  sent.push({ method: options.method || 'GET', path: String(url) });
  return answer(String(url), options);
};

const { state } = await import('../public/js/store.js');
const { renderSidebar } = await import('../public/js/views.js');
const { loadLanguage, t } = await import('../server/suite/web/i18n.js');
await loadLanguage('es', { remember: false });

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
const settle = () => new Promise((resolve) => { setTimeout(resolve, 30); });
const toasts = () => document.body.querySelectorAll('.kit-toast').map((node) => node.textContent);
const clearToasts = () => { for (const node of document.body.querySelectorAll('.kit-toast')) node.remove(); };

/** Bob's sidebar with Ana's invitation to «Viaje» in it, drawn. → its card and its two buttons. */
function sidebarWithInvitation() {
  state.user = { id: 2, display_name: 'Bob', username: 'bob', prefs: {} };
  state.groups = [];
  state.lists = [];
  state.shared = [];
  state.view = { type: 'smart', key: 'today' };
  state.pending = [{ id: 7, name: 'Viaje', icon: '🧳', permission: 'edit', owner_id: 1, owner: { id: 1, display_name: 'Ana' } }];
  renderSidebar();
  return drawn();
}

/** The invitation as the sidebar shows it now: the kit's card (first in the sidebar), its buttons, and the line without signal. */
function drawn() {
  const box = boxes['#sidebar-invites'];
  const card = box.querySelector('.kit-invite');
  const buttons = card ? card.querySelectorAll('button') : [];
  return {
    card,
    decline: buttons.find((b) => b.textContent === t('kit.invite.decline')),
    accept: buttons.find((b) => b.textContent === t('kit.invite.accept')),
    offline: box.querySelector('.kit-invites__offline'),
  };
}

test('Declining an invitation that is gone (404): the card leaves at once, saying so', async () => {
  state.offline = false;
  clearToasts();
  const { decline } = sidebarWithInvitation();
  assert.ok(decline, 'the card has its Decline button');
  answer = () => json(404, { error: 'list_not_found' });
  decline.dispatch('click');
  await settle();
  assert.deepEqual(state.pending, []);
  renderSidebar();
  assert.equal(drawn().card, null, 'no card left to press again');
  assert.ok(toasts().includes(t('errors.no_pending_invitation')), JSON.stringify(toasts()));
});

test('Accepting an invitation that is gone (404 no_pending_invitation): the same', async () => {
  state.offline = false;
  clearToasts();
  const { accept } = sidebarWithInvitation();
  answer = () => json(404, { error: 'no_pending_invitation' });
  accept.dispatch('click', { stopPropagation() {}, clientX: 0, clientY: 0 });
  // No groups: the menu offers "Shared with me" (`views.sidebar.sharedWithMe`) only.
  const item = document.body.querySelectorAll('.kit-menu__item').find((node) => node.textContent.includes(t('views.sidebar.sharedWithMe')));
  assert.ok(item, 'the menu asks where to put it');
  item.dispatch('click');
  await settle();
  for (const menu of document.body.querySelectorAll('.kit-menu')) menu.remove();
  assert.deepEqual(state.pending, []);
  renderSidebar();
  assert.equal(drawn().card, null);
  assert.ok(toasts().includes(t('errors.no_pending_invitation')), JSON.stringify(toasts()));
});

test('Any other refusal leaves the card where it is, with its own sentence', async () => {
  state.offline = false;
  clearToasts();
  const { decline } = sidebarWithInvitation();
  answer = () => json(409, { error: 'conflict' });
  decline.dispatch('click');
  await settle();
  assert.equal(state.pending.length, 1);
  assert.equal(toasts().includes(t('errors.no_pending_invitation')), false, JSON.stringify(toasts()));
});

test('Without signal the card stays, its buttons greyed out with a line saying why, and pressing sends nothing', async () => {
  clearToasts();
  state.offline = false;
  sidebarWithInvitation();
  state.offline = true;
  renderSidebar();
  const { card, decline, accept, offline } = drawn();
  assert.ok(card, 'the invitation stays in sight');
  assert.ok(decline.disabled && accept.disabled, 'both greyed out');
  assert.equal(offline?.textContent, t('kit.offline.actions'));
  sent.length = 0;
  decline.dispatch('click');
  await settle();
  assert.deepEqual(sent, [], JSON.stringify(sent));
  assert.equal(state.pending.length, 1);

  // The signal back: drawn again, the buttons on and the line gone.
  state.offline = false;
  renderSidebar();
  const now = drawn();
  assert.ok(now.card && !now.decline.disabled && !now.accept.disabled);
  assert.equal(now.offline, null);
});

test('The browser saying the signal went or came back draws the sidebar again', () => {
  const main = fs.readFileSync(path.join(ROOT, 'public', 'js', 'main.js'), 'utf8');
  assert.match(main, /addEventListener\('offline', \(\) => notify\('sidebar'\)/);
  assert.match(main, /addEventListener\('online', \(\) => \{\s*(?:\/\/[^\n]*\n\s*)*notify\('sidebar'\)/);
});

test('Every language has the line for the greyed-out buttons and the one for a gone invitation', () => {
  for (const [lang, catalog] of Object.entries(catalogs)) {
    for (const key of ['kit.offline.actions', 'errors.no_pending_invitation']) assert.ok(catalog[key], `${lang} ${key}`);
  }
});
