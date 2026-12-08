/**
 * The start's prefetch of every list for the device's copy (public/js/store.js prefetchAll), run in
 * Node over the kit's fake DOM with the network answered here: of the
 * completed tasks only what the copy keeps, two lists at a time, at most PREFETCH_LISTS per start
 * (those the copy lacks first, then the others in turns), and a list gone meanwhile doesn't stop it.
 *
 *   node --test test/prefetch.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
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
const store = await import('../public/js/store.js');
const { memoryLocal } = await import('../server/suite/web/local.js');
await offline.startOffline({ local: memoryLocal() });

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const lists = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `L${i + 1}` }));

test('the prefetch asks only the completed ones the copy keeps, two lists at a time', async () => {
  store.state.lists = lists(6);
  store.state.shared = [{ id: 40, name: 'Shared' }];
  const asked = [];
  let atOnce = 0;
  let most = 0;
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    atOnce += 1;
    most = Math.max(most, atOnce);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    atOnce -= 1;
    const id = Number(/\/api\/lists\/(\d+)\//.exec(String(url))?.[1]);
    // One list gone since the workspace was read: the others still come.
    return id === 3 ? json({ error: 'list_not_found' }, 404) : json([{ id: id * 100, list_id: id, done: false }]);
  };
  await store.prefetchAll();
  assert.equal(asked.length, 7);
  assert.ok(asked.every((url) => url.endsWith(`?include_done=true&done_days=${offline.COPY_DONE_DAYS}`)), asked.join('\n'));
  assert.equal(offline.COPY_DONE_DAYS, 31);
  assert.equal(most, 2, 'two at a time');
  const mirror = offline.readMirror();
  assert.deepEqual(Object.keys(mirror).map(Number).sort((a, b) => a - b), [1, 2, 4, 5, 6, 40]);
});

test('with more lists than one prefetch asks, those the copy lacks go first, then the rest in turns', () => {
  const ids = Array.from({ length: 40 }, (_, i) => i + 1);
  const kept = Object.fromEntries(ids.slice(0, 30).map((id) => [id, []]));
  const first = store.prefetchOrder(ids, kept);
  assert.equal(first.length, store.PREFETCH_LISTS);
  assert.deepEqual(first.slice(0, 10), ids.slice(30), 'the ten it lacks, first');
  const second = store.prefetchOrder(ids, kept);
  // The kept ones go on where the last prefetch stopped: every one gets its turn.
  const seen = new Set([...first, ...second].filter((id) => id <= 30));
  assert.equal(seen.size, 30);
  assert.deepEqual(store.prefetchOrder([1, 2, 3], { 2: [] }), [1, 3, 2]);
});
