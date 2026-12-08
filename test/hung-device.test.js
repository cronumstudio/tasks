/**
 * An IndexedDB that never opens (an upgrade another tab blocks, a browser's bug): Tasks waited for
 * it without end, and its start (main.js awaits startOffline) drew nothing. The device's store opens
 * with the kit's patience now (local.js LOCAL_PATIENCE_MS), as Projects', Notes' and Next's: the
 * start goes on without the copy, and what is asked of the store meanwhile gives up at once. One
 * that refuses (some private windows) still gives the tab's memory, Tasks' own way: what is done
 * offline lasts as long as the tab.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
let opens = 0;
// Asked to open, it never answers: no success, no error, no `blocked`.
globalThis.indexedDB = { open: () => { opens += 1; return {}; } };

const offline = await import('../public/js/offline.js');
const { LOCAL_PATIENCE_MS } = await import('../server/suite/web/local.js');

test.after(() => { delete globalThis.indexedDB; });

/** What `promise` gives, or 'waiting' after `ms`: the test never waits for good. */
const within = (promise, ms) => {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, ms, 'waiting'); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

test('a device that never opens: the start goes on without the copy once the kit’s patience is over', async () => {
  const at = Date.now();
  const started = await within(offline.startOffline().then(() => 'started'), LOCAL_PATIENCE_MS + 4000);
  const took = Date.now() - at;
  assert.equal(started, 'started', `the start ended (${took} ms)`);
  assert.ok(took >= LOCAL_PATIENCE_MS - 100, `not before the patience (${took} ms)`);
  assert.equal(offline.readCache('workspace'), null, 'nothing of the device drawn');
  assert.equal(offline.pendingCount(), 0);
  assert.equal(opens, 1, 'one open asked, still waited for behind the page');
});

test('meanwhile what is asked of the store gives up at once: a change offline says it can\'t be kept', async () => {
  offline.rememberUser({ id: 1, username: 'ada' });
  const at = Date.now();
  const kept = await within(offline.enqueue({ method: 'PATCH', path: '/api/tasks/5', body: { done: true } }).then(() => 'kept', (err) => err), 1000);
  assert.ok(kept instanceof offline.QueueFullError, String(kept));
  assert.ok(Date.now() - at < 1000, 'said at once, not after another wait');
  assert.equal(opens, 1, 'the same open, still asked once');
});

test('a device that refuses: the tab’s memory, where a change made offline is kept', async () => {
  globalThis.indexedDB = {
    open: () => {
      const req = {};
      setTimeout(() => { req.error = new Error('refused'); req.onerror?.(); });
      return req;
    },
  };
  // A page of its own: the store is opened once per page.
  const page = await import('../public/js/offline.js?refused');
  await page.startOffline();
  page.rememberUser({ id: 1, username: 'ada' });
  await page.enqueue({ method: 'PATCH', path: '/api/tasks/5', body: { done: true } });
  assert.equal(page.pendingCount(), 1);
  assert.equal((await page.pendingChanges()).length, 1);
});
