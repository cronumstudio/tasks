/**
 * Inside the phone's app (Cronum Work for iPhone and Android) there is no Web Push: the app
 * notifies itself, and the kit's pushSupport() says 'unsupported' there. That is no browser without
 * notices (`push.remindWarn.unsupported`), nor a tab to install (`push.remindWarn.needsInstall`):
 * in the app the state is the phone's permission, as the app says it.
 *
 *   npm test (node --test test/app-notices.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import '../server/suite/tools/web-resolve.mjs';

const sent = [];
const win = new EventTarget();
win.navigator = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CronumWorkApp/1.4.0' };
win.CronumNative = { v: 1, platform: 'ios', version: '1.4.0', capabilities: ['push', 'reminders'] };
win.ReactNativeWebView = { postMessage: (text) => sent.push(JSON.parse(text)) };
globalThis.window = win;
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

const { pushStatus, enablePush } = await import('../public/js/push.js');
const { state } = await import('../public/js/store.js');

const say = (detail) => win.dispatchEvent(new CustomEvent('cronum-native', { detail: { v: 1, ...detail } }));

test.after(() => { delete globalThis.window; });

test('in the app the phone’s permission decides, never "this browser can’t"', async () => {
  // Even with the install's Web Push off: the app's notices don't use its keys.
  state.push = { enabled: false };
  assert.deepEqual(await pushStatus(), { status: 'active' }, 'not told yet: no warning');
  say({ type: 'push-state', state: 'granted' });
  assert.deepEqual(await pushStatus(), { status: 'active' });
  say({ type: 'push-state', state: 'denied' });
  assert.deepEqual(await pushStatus(), { status: 'denied' });
  say({ type: 'push-state', state: 'undetermined' });
  assert.deepEqual(await pushStatus(), { status: 'inactive' });
});

test('turning them on in the app is the app’s: its prompt or its settings, no Web Push', async () => {
  sent.length = 0;
  assert.equal(await enablePush(), true);
  assert.deepEqual(sent.map((m) => m.type), ['open-app-settings']);
});

test('a build from before "push" (local reminders only) is not warned about', async () => {
  win.CronumNative = { ...win.CronumNative, capabilities: ['reminders'] };
  say({ type: 'push-state', state: 'denied' });
  assert.deepEqual(await pushStatus(), { status: 'active' });
});
