/**
 * Tasks on the phone and inside Cronum Work: the question «is there a signal
 * again?» asked through the kit's one watcher, «Reload the app» discarding the copy
 * the page really came from in Work, and the add bar's Add, a + on a narrow bar
 * (its widths are measured in a browser).
 *
 *   node --test test/wm-mobile.test.js
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';

installFakeDom();
globalThis.window = globalThis;
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
};

const offline = await import('../public/js/offline.js');
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

test('no signal: /version asked through the kit after 3 s, with Tasks\' patience, then less often, and back once it answers', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const realFetch = globalThis.fetch;
  t.after(() => { mock.timers.reset(); globalThis.fetch = realFetch; offline.stopAsking(); });
  const asked = [];
  let up = false;
  globalThis.fetch = async (url, options) => {
    asked.push({ url: String(url), timed: options?.signal instanceof AbortSignal, cache: options?.cache });
    if (!up) throw new TypeError('fetch failed');
    return new Response('{}', { status: 503 });
  };
  const told = [];
  const stop = offline.onSignal((online) => told.push(online));
  t.after(stop);
  offline.signalLost();
  assert.equal(offline.isOffline(), true);
  mock.timers.tick(2999);
  await settle();
  assert.equal(asked.length, 0, 'not before 3 s');
  mock.timers.tick(1);
  await settle();
  assert.deepEqual(asked, [{ url: '/version', timed: true, cache: 'no-store' }]);
  mock.timers.tick(5999);
  await settle();
  assert.equal(asked.length, 1, 'then twice as long');
  up = true;
  mock.timers.tick(1);
  await settle();
  assert.equal(asked.length, 2);
  assert.equal(offline.isOffline(), false, 'any answer, a 503 too, is a server that can be reached');
  assert.deepEqual(told, [false, true]);
  mock.timers.tick(60000);
  await settle();
  assert.equal(asked.length, 2, 'nothing more asked once back');
});

test('put away (stopAsking): nothing more is asked, and a question under way tells nobody', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const realFetch = globalThis.fetch;
  t.after(() => { mock.timers.reset(); globalThis.fetch = realFetch; });
  let answer;
  let asked = 0;
  globalThis.fetch = () => { asked += 1; return new Promise((resolve, reject) => { answer = { resolve, reject }; }); };
  const told = [];
  const stop = offline.onSignal((online) => told.push(online));
  t.after(stop);
  offline.signalLost();
  offline.checkSignal();
  assert.equal(asked, 1);
  offline.stopAsking();
  answer.reject(new TypeError('fetch failed'));
  await settle();
  mock.timers.tick(60000);
  await settle();
  assert.equal(asked, 1, 'nothing scheduled after it');
  assert.equal(offline.isOffline(), false, 'what was known of the signal goes with it');
  assert.deepEqual(told, [false]);
});

/** A device with its workers and copies, as the browser keeps them, and what is discarded. */
function device(scopes, keys) {
  const gone = { workers: [], copies: [] };
  return {
    gone,
    workers: { getRegistrations: async () => scopes.map((scope) => ({ scope, unregister: async () => { gone.workers.push(scope); return true; } })) },
    store: { keys: async () => keys, delete: async (key) => { gone.copies.push(key); return true; } },
  };
}
const config = (host) => async (url) => {
  assert.equal(url, '/tasks/api/auth/config');
  return new Response(JSON.stringify({ app: { id: 'tasks', ...(host ? { host } : {}) } }), { status: 200, headers: { 'content-type': 'application/json' } });
};

test('«Reload the app» in Cronum Work: the host\'s worker at / and its work-… copy go, not the other modules\'', async () => {
  const { gone, workers, store } = device(
    ['https://work.example/', 'https://work.example/notes/'],
    ['work-1a2b3c4d5e6f', 'work-0f9e8d7c6b5a', '/notes/notes-v3', 'another-app'],
  );
  const asked = await offline.discardCopies({ base: '/tasks/', get: config({ id: 'work', name: 'Cronum Work', worker: '/sw.js' }), workers, store });
  assert.equal(asked, true);
  assert.deepEqual(gone.workers, ['https://work.example/']);
  assert.deepEqual(gone.copies, ['work-1a2b3c4d5e6f', 'work-0f9e8d7c6b5a']);
});

test('«Reload the app» in a host whose modules keep their workers: Tasks\' own, as before; on its own, everything', async () => {
  const inHost = device(['https://h.example/tasks/', 'https://h.example/notes/'], ['/tasks/tasks-v9', '/notes/notes-v3', 'h-123']);
  await offline.discardCopies({ base: '/tasks/', get: config({ id: 'h', name: 'H' }), workers: inHost.workers, store: inHost.store });
  assert.deepEqual(inHost.gone, { workers: ['https://h.example/tasks/'], copies: ['/tasks/tasks-v9'] });
  const alone = device(['https://tasks.example/'], ['tasks-v9', 'tasks-v8']);
  await offline.discardCopies({ base: '/', get: async (url) => { assert.equal(url, '/api/auth/config'); return new Response('{}', { status: 500 }); }, workers: alone.workers, store: alone.store });
  assert.deepEqual(alone.gone, { workers: ['https://tasks.example/'], copies: ['tasks-v9', 'tasks-v8'] }, 'an answer of any kind is a signal');
});

test('«Reload the app» without a signal discards nothing: the copy is all there is to open with', async () => {
  const { gone, workers, store } = device(['https://work.example/'], ['work-1a2b3c4d5e6f']);
  const asked = await offline.discardCopies({ base: '/tasks/', get: async () => { throw new TypeError('fetch failed'); }, workers, store });
  assert.equal(asked, false);
  assert.deepEqual(gone, { workers: [], copies: [] });
});

test('the add bar\'s Add keeps its word as its name, with a + for a narrow bar', () => {
  const parts = fs.readFileSync(new URL('../public/js/parts.js', import.meta.url), 'utf8');
  // The bar is the kit's (addBar, suite-core 0.304.0); Tasks gives its Add the + and the word.
  const button = /const add = bar\.querySelector\('\.kit-add-bar__add'\);[\s\S]*?bar\.hidden = true;/.exec(parts)?.[0] || '';
  assert.match(button, /add\.dataset\.icon = 'plus'/);
  assert.match(button, /el\('span', \{ class: 'add-submit__label', 'data-i18n': 'common\.add' \}\)/);
  const css = fs.readFileSync(new URL('../public/css/styles.css', import.meta.url), 'utf8');
  const narrow = /@container tasks \(max-width: 480px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] || '';
  assert.match(narrow, /\.add-task \.kit-add-bar__plus \{ display: none; \}/);
  assert.match(narrow, /\.add-submit__label \{ position: absolute;/, 'the word hidden from sight only');
  assert.match(narrow, /#suggest-btn \{ display: none; \}/);
});
