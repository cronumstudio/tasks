/**
 * A list on screen brings its pending tasks and the completed ones of the last 30 days, not years
 * of them: "Completed (N)" (`views.group.completed`) still counts them
 * all, as the server tells (`done_total`), and "Show more" (`views.group.showMore`) under the last one brings the rest, which
 * the list then keeps bringing while it stays open. The server's side against a temporary
 * database; the screen's, the browser's code run in Node over the kit's fake DOM with the
 * server answered here.
 *
 *   node --test test/recent-done.test.js
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';
import { catalogsOf } from '../server/suite/tools/i18n.mjs';
import { ROOT } from './checks.js';

/* ------------------------------- the server ------------------------------- */

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-recent-done-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false', PLANS: 'cronum-work',
});
const { suite } = await import('../server/platform.js');
const { get, run, all } = suite.database;
const serverStore = await import('../server/store.js');
after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

test('the server counts every completed task of a list, out of the trash, through the counters\' index', () => {
  const user = suite.accounts.create({ username: 'eva', password: 'eva-secret-1', email: 'eva@example.com', displayName: 'Eva' });
  const list = Number(run('INSERT INTO lists (owner_id, name, settings) VALUES (?, ?, ?)', user.id, 'Compra', '{}').lastInsertRowid);
  const daysAgo = (n) => new Date(Date.now() - n * 86400e3).toISOString();
  const add = (title, { done = false, at = null, deleted = false } = {}) => run(
    'INSERT INTO tasks_tasks (list_id, title, done, completed_at, created_by, deleted_at) VALUES (?, ?, ?, ?, ?, ?)',
    list, title, done ? 1 : 0, at, user.id, deleted ? daysAgo(1) : null,
  );
  add('pan');
  add('leche', { done: true, at: daysAgo(3) });
  add('huevos', { done: true, at: daysAgo(90) });
  add('sal', { done: true, at: daysAgo(400) });
  add('tirado', { done: true, at: daysAgo(2), deleted: true });
  const recent = serverStore.getListTasks(list, user.id, { applyHidden: false, doneDays: 30 });
  assert.deepEqual(recent.map((t) => t.title).sort(), ['leche', 'pan']);
  assert.equal(serverStore.doneCountOf(list), 3);
  const plan = all('EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM tasks_tasks WHERE list_id = ? AND deleted_at IS NULL AND done = 1', list)
    .map((r) => r.detail).join(' / ');
  assert.match(plan, /USING COVERING INDEX idx_tasks_tasks_live_counts/, plan);
  assert.ok(get('SELECT 1 FROM tasks_tasks WHERE list_id = ?', list));
});

/* ------------------------------- the screen ------------------------------- */

installFakeDom();
globalThis.window = globalThis;
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {} });
document.getElementById ??= (id) => document.body.all().find((node) => node.id === id || node.getAttribute?.('id') === id) || null;
const proto = Object.getPrototypeOf(document.createElement('div'));
proto.getBoundingClientRect ??= () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 });
// A row's classes (a row that stays, a group that nods), on its class attribute.
if (!('classList' in proto)) {
  Object.defineProperty(proto, 'classList', {
    get() {
      const names = () => (this.getAttribute('class') || '').split(/\s+/).filter(Boolean);
      const write = (list) => this.setAttribute('class', list.join(' '));
      return {
        contains: (name) => names().includes(name),
        add: (...more) => write([...new Set([...names(), ...more])]),
        remove: (...gone) => write(names().filter((name) => !gone.includes(name))),
        toggle: (name, on = !names().includes(name)) => {
          write(on ? [...new Set([...names(), name])] : names().filter((n) => n !== name));
          return on;
        },
      };
    },
  });
}
globalThis.getComputedStyle ??=() => ({ overflowY: 'visible', overflow: 'visible', getPropertyValue: () => '' });
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
};
// The page's boxes (index.html): the fake DOM knows no ids, so they are handed over.
const boxes = Object.fromEntries(['#task-area', '#list-header', '[data-part="content"]', '#add-task-form', '#add-task-input',
  '#pin-cat-btn', '#suggest-btn', '#sidebar-lists', '#smart-views', '#modal-root'].map((id) => [id, document.createElement(id === '#add-task-input' ? 'input' : 'div')]));
for (const box of Object.values(boxes)) document.body.append(box);
// A row's icons are parsed from their markup (util.js icon), which the fake DOM doesn't parse: an empty one each.
const make = document.createElement.bind(document);
document.createElement = (tag) => (tag === 'template'
  ? { set innerHTML(_) {}, content: { firstElementChild: { cloneNode: () => make('svg') } } }
  : make(tag));
// The list's colour is painted on the content's box (views.js paintListColour).
const paint = boxes['[data-part="content"]'].style;
paint.setProperty ??= (name, value) => { paint[name] = value; };
paint.removeProperty ??= (name) => { delete paint[name]; };
const query = document.body.querySelector.bind(document.body);
document.body.querySelector = (selector) => boxes[selector] ?? query(selector);

const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));
const ME = 7;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const task = (id, title, done = false) => ({
  id, list_id: 1, title, done, completed_at: done ? new Date().toISOString() : null, subtasks: [], files: [], priority: 'none',
});
const RECENT = [task(1, 'pan'), task(2, 'leche', true)];
const OLDER = [task(3, 'huevos', true), task(4, 'sal', true)];
/** The requests that reached the server. */
const asked = [];
globalThis.fetch = async (url, options = {}) => {
  const where = String(url);
  const lang = /\/i18n\/(\w+)\.json/.exec(where)?.[1];
  if (lang) return json(catalogs[lang] ?? {}, catalogs[lang] ? 200 : 404);
  asked.push(`${options.method || 'GET'} ${where}`);
  if (where === '/api/lists/1/tasks?include_done=true&done_days=30&done_total=true') return json({ tasks: RECENT, done_total: 3 });
  if (where === '/api/lists/1/tasks?include_done=true') return json([...RECENT, ...OLDER]);
  return json([]);
};

const offline = await import('../public/js/offline.js');
const store = await import('../public/js/store.js');
const { renderMain } = await import('../public/js/views.js');
const { memoryLocal } = await import('../server/suite/web/local.js');
const { loadLanguage, t } = await import('../server/suite/web/i18n.js');
await loadLanguage('es', { remember: false });
await offline.startOffline({ local: memoryLocal() });
offline.rememberUser({ id: ME, username: 'ada' });
offline.signalFound();
after(() => offline.stopAsking());
const { state } = store;
const list = {
  id: 1, name: 'Compra', icon: '🛒', owner_id: ME, owner: { id: ME, display_name: 'Ada' }, permission: 'owner', can_edit: true,
  settings: { completed_position: 'bottom', default_sort: 'manual' }, item_categories: [], members: [], shares: [],
};
store.showKeptWorkspace({ user: { id: ME, display_name: 'Ada', prefs: {} }, groups: [], users: [], lists: [list], shared_lists: [], pending_shares: [] });

const settle = () => new Promise((resolve) => { setTimeout(resolve, 30); });
const area = boxes['#task-area'];
const doneHead = () => area.querySelectorAll('.kit-group-title').find((node) => node.getAttribute('data-group') === 'done:1');
const more = () => area.querySelectorAll('button').find((node) => node.textContent === t('views.group.showMore'));
const rows = () => area.querySelectorAll('.task-row').map((node) => Number(node.getAttribute('data-task-id')));

test('a list brings the recent completed ones, counts them all, and "Show more" brings the rest while it stays open', async () => {
  asked.length = 0;
  store.openList(1);
  await settle();
  assert.deepEqual(asked, ['GET /api/lists/1/tasks?include_done=true&done_days=30&done_total=true']);
  assert.equal(state.tasks.length, 2);
  assert.equal(state.olderDone, 2, 'two completed left on the server');
  renderMain();
  // The header's chip (drawn in Work's frame, not here) counts them as the group does.
  assert.ok(fs.readFileSync(path.join(ROOT, 'public', 'js', 'views.js'), 'utf8')
    .includes('const doneCount = state.tasks.filter((task) => task.done).length + state.olderDone;'));
  assert.equal(doneHead().textContent, t('views.group.completed', { n: 3 }), 'the group counts them all');
  // Born folded: "Show more" is under its rows, folded with them.
  assert.ok(more()?.hidden, 'folded with the group');
  // Unfolded (as its heading leaves it remembered), in sight.
  localStorage.setItem('tasks.collapsed', JSON.stringify({ 'done:1': false }));
  renderMain();
  assert.equal(more().hidden, false, 'unfolded, in sight');
  assert.deepEqual(rows(), [1, 2]);

  asked.length = 0;
  more().dispatch('click');
  await settle();
  assert.deepEqual(asked, ['GET /api/lists/1/tasks?include_done=true'], 'all of them, asked when pressed');
  assert.equal(state.olderDone, 0);
  renderMain();
  assert.deepEqual(rows(), [1, 2, 3, 4]);
  assert.equal(more(), undefined, 'nothing more to bring');
  assert.equal(doneHead().textContent, t('views.group.completed', { n: 3 }));

  // A notice of the list while it is open: all of them still.
  asked.length = 0;
  await store.loadTasks({ silent: true });
  assert.deepEqual(asked, ['GET /api/lists/1/tasks?include_done=true']);

  // Another view, and back: the recent ones again.
  store.openSmart('today');
  await settle();
  asked.length = 0;
  store.openList(1);
  await settle();
  assert.deepEqual(asked, ['GET /api/lists/1/tasks?include_done=true&done_days=30&done_total=true']);
  assert.equal(state.olderDone, 2);
});

test('a list whose completed ones are all older is not drawn empty: its group, counted, with "Show more"', async () => {
  RECENT.length = 0;
  store.openList(1);
  await settle();
  assert.deepEqual(state.tasks, []);
  renderMain();
  assert.equal(area.querySelector('.kit-blank'), null, 'not the empty list');
  assert.equal(doneHead().textContent, t('views.group.completed', { n: 3 }));
  assert.ok(more(), '«Ver más» there');
});

test('"Show more" says so in every language', () => {
  for (const [lang, catalog] of Object.entries(catalogs)) assert.ok(catalog['views.group.showMore'], lang);
  assert.equal(catalogs.es['views.group.showMore'], 'Ver más');
  assert.equal(catalogs.en['views.group.showMore'], 'Show more');
});
