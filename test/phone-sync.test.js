/**
 * What Cronum Work's app on a phone is given while Tasks is not on screen (public/js/fresh.js
 * `refreshDevice`, which the shell calls for a module it doesn't show, and phone.js): the reminders
 * the phone rings and the number on its icon, whichever module the app opened on.
 * The browser's code run in Node, with the app's bridge on the page (`CronumNative`, the
 * web view's `postMessage`) and the server answered here.
 *
 *   node --test test/phone-sync.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { ROOT } from './checks.js';

/* ----------------------------- the app's page ----------------------------- */

const posted = [];
const app = {
  v: 1, platform: 'ios', version: '0.6.1', capabilities: Object.freeze(['push', 'reminders', 'badge']),
};
globalThis.window = {
  location: { href: 'https://work.example.com/', origin: 'https://work.example.com' },
  navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 CronumWorkApp/0.6.1' },
  CronumNative: app,
  ReactNativeWebView: { postMessage: (data) => posted.push(JSON.parse(data)) },
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent() { return true; },
};
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
};

/* ------------------------------- the server -------------------------------- */

let server = {};
const asked = [];
globalThis.fetch = async (url) => {
  const where = String(url);
  asked.push(where);
  if (server.offline) throw new TypeError('Failed to fetch');
  const data = server[where];
  return data === undefined
    ? new Response('{"error":"not_found"}', { status: 404, headers: { 'content-type': 'application/json' } })
    : new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
};

const { refreshDevice, toPhone } = await import('../public/js/fresh.js');
const { syncPhone } = await import('../public/js/phone.js');
const { memoryLocal } = await import('../server/suite/web/local.js');

const REMINDERS = '/api/reminders?days=7';
const HOUR = 3600e3;
const inHours = (h) => new Date(Date.now() + h * HOUR).toISOString();
const reminder = (id, title, hours, listId = 2) => ({ id, list_id: listId, title, remind_at: inHours(hours) });

/** Until `done()` holds, or a second has gone by: what the page does after the call isn't awaited by it. */
async function until(done) {
  for (let waited = 0; !done() && waited < 1000; waited += 10) await new Promise((resolve) => { setTimeout(resolve, 10); });
}
/** A moment for the page to do whatever it would (the bridge's import, the request, the messages). */
const settle = () => new Promise((resolve) => { setTimeout(resolve, 60); });
const sentOf = (type) => posted.filter((m) => m.type === type);

/* --------------------------------- tests ---------------------------------- */

test('the shell\'s call gives the app the reminders it rings and its icon\'s number, with Tasks never opened on this phone', async () => {
  posted.length = 0;
  asked.length = 0;
  const callBank = reminder(5, '  Call   the bank ', 2);
  server = { [REMINDERS]: { reminders: [callBank, reminder(6, 'Too far ahead', 24 * 9)], due_count: 3 } };
  // The device keeps no copy of Tasks (another module opened, Tasks never): it asks nothing for it,
  // and the phone gets its reminders all the same.
  assert.deepEqual(await refreshDevice({ user: { id: 1 }, local: memoryLocal() }), []);
  await until(() => posted.length >= 2);
  assert.deepEqual(asked, [REMINDERS]);
  assert.deepEqual(posted, [
    {
      v: 1, type: 'reminders',
      items: [{ id: '5', module: 'tasks', title: 'Call the bank', at: callBank.remind_at, url: '/?list=2&task=5' }],
    },
    { v: 1, type: 'badge', count: 3 },
  ]);
});

test('with notices, those that may change a reminder renew them; a link\'s asks nothing, and the same set goes once', async () => {
  const change = { event: 'change', id: 41, data: { type: 'task', list_id: 2 } };
  // Done on the computer: the set without it, and the icon's number one less.
  posted.length = 0;
  asked.length = 0;
  server = { [REMINDERS]: { reminders: [], due_count: 2 } };
  await refreshDevice({ user: { id: 1 }, events: [change], local: memoryLocal() });
  await until(() => posted.length >= 2);
  assert.deepEqual(asked, [REMINDERS]);
  assert.deepEqual(posted, [{ v: 1, type: 'reminders', items: [] }, { v: 1, type: 'badge', count: 2 }]);
  // Moved on the computer: the new minute replaces the old one.
  posted.length = 0;
  const moved = reminder(7, 'Dentist', 30);
  server = { [REMINDERS]: { reminders: [moved], due_count: 2 } };
  await refreshDevice({ user: { id: 1 }, events: [change], local: memoryLocal() });
  await until(() => posted.length >= 2);
  assert.deepEqual(sentOf('reminders').map((m) => m.items.map((item) => item.at)), [[moved.remind_at]]);
  // Nothing new: asked, but the app isn't told the same again.
  posted.length = 0;
  asked.length = 0;
  await refreshDevice({ user: { id: 1 }, events: [change], local: memoryLocal() });
  await until(() => asked.length >= 1);
  await settle();
  assert.deepEqual(asked, [REMINDERS]);
  assert.deepEqual(posted, []);
  // A link's notice changes no reminder: nothing asked.
  asked.length = 0;
  await refreshDevice({ user: { id: 1 }, events: [{ event: 'links', id: 42, data: { task_id: 7 } }], local: memoryLocal() });
  await settle();
  assert.deepEqual(asked, []);
});

test('nobody signed in, outside the app, or without a signal: nothing given', async () => {
  posted.length = 0;
  asked.length = 0;
  server = { [REMINDERS]: { reminders: [reminder(8, 'New', 5)], due_count: 9 } };
  await toPhone({ user: null });
  await toPhone({ user: {} });
  assert.deepEqual(asked, []);
  // A browser, not the app: phone.js asks nothing at all.
  const inside = { agent: window.navigator.userAgent, native: window.CronumNative };
  window.navigator.userAgent = 'Mozilla/5.0 (iPhone) Safari/605.1.15';
  delete window.CronumNative;
  try {
    await refreshDevice({ user: { id: 1 }, local: memoryLocal() });
    await settle();
  } finally {
    window.navigator.userAgent = inside.agent;
    window.CronumNative = inside.native;
  }
  assert.deepEqual(asked, []);
  // No signal: the app keeps what it had.
  server = { ...server, offline: true };
  await toPhone({ user: { id: 1 } });
  assert.deepEqual(posted, []);
  // An app that announces neither: nothing asked.
  asked.length = 0;
  server = { [REMINDERS]: { reminders: [], due_count: 0 } };
  window.CronumNative = { ...app, capabilities: ['push'] };
  try {
    await toPhone({ user: { id: 1 } });
  } finally {
    window.CronumNative = app;
  }
  assert.deepEqual(asked, []);
});

test('one set at a time: an answer that comes late never replaces a newer one', async () => {
  posted.length = 0;
  const older = { reminders: [reminder(9, 'Before', 3)], due_count: 1 };
  const newer = { reminders: [reminder(9, 'After', 4)], due_count: 0 };
  const late = syncPhone({ get: () => new Promise((resolve) => { setTimeout(() => resolve(older), 40); }) });
  const soon = syncPhone({ get: async () => newer });
  await Promise.all([late, soon]);
  assert.deepEqual(sentOf('reminders').map((m) => m.items[0].title), ['Before', 'After']);
  assert.deepEqual(sentOf('badge').map((m) => m.count), [1, 0]);
});

test('fresh.js brings phone.js with it, and the service worker keeps both for Work offline', () => {
  const fresh = fs.readFileSync(path.join(ROOT, 'public', 'js', 'fresh.js'), 'utf8');
  const worker = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  assert.match(fresh, /^import \{ syncPhone \} from '\.\/phone\.js';$/m);
  assert.match(worker, /'js\/fresh\.js'/);
  assert.match(worker, /'js\/phone\.js'/);
});
