/**
 * Tasks turns notices on the kit's one way (suite push.js
 * ensureSubscription, as Settings does), and knows it is installed by the kit's `installed`
 * (base.js). Its own copy named the device «iPhone (app)» where Settings gave the browser's words,
 * and after the install's keys changed it sent the server the old subscription, which reached nobody.
 *
 *   npm test (node --test test/push-kit.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../public/js/${file}`, import.meta.url), 'utf8');

test('turning notices on is the kit’s, with nothing of Tasks’ own left', () => {
  const push = read('push.js');
  assert.match(push, /import \{ markNoticesOn, markNoticesOff, pushSupport, ensureSubscription \} from '\.\.\/suite\/push\.js';/);
  assert.match(push, /await ensureSubscription\(\{\s*key: config\.public_key,\s*post: \(body\) => API\.subscribePush\(body\),/);
  // What the kit does once: the permission, the key as bytes, the subscription, the device's name, «installed?».
  for (const own of [/requestPermission\(/, /pushManager\.subscribe\(/, /atob\(/, /deviceLabel/, /display-mode: standalone/, /isInstalled/, /iPad\|iPhone/]) {
    assert.doesNotMatch(push, own, String(own));
  }
  assert.match(push, /const support = pushSupport\(\);/, 'what the browser can do, as the kit says it');
});

test('«installed?» is the kit’s in Settings and on the iPhone’s canvas', () => {
  const settings = read('settings.js');
  assert.match(settings, /import \{ installed \} from '\.\.\/suite\/base\.js';/);
  assert.match(settings, /mode: installed\(\) \?/);
  // The canvas is the kit's check (app-start.js markCroppedCanvas), which asks it the same way.
  const boot = read('boot.js');
  assert.match(boot, /import \{ markCroppedCanvas \} from '\.\.\/suite\/app-start\.js';/);
  assert.match(boot, /window\.addEventListener\('resize', markCroppedCanvas\);/);
  assert.doesNotMatch(boot, /display-mode: standalone|function markCroppedCanvas/);
  const kit = fs.readFileSync(new URL('../server/suite/web/app-start.js', import.meta.url), 'utf8');
  assert.match(kit, /import \{ installed \} from '\.\/base\.js';/);
  assert.match(kit, /const onHomeScreen = installed\(\);/);
  assert.doesNotMatch(kit, /display-mode: standalone/);
});

test('the kit Tasks runs with has the one way (server/suite at a suite-core with ensureSubscription)', () => {
  const kit = fs.readFileSync(new URL('../server/suite/web/push.js', import.meta.url), 'utf8');
  assert.match(kit, /export async function ensureSubscription\(/);
});
