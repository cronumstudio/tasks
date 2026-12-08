/**
 * What every file in test/ shares: where the app is, and a test made of the suite kit's checks.
 *
 *   test('Accounts with WorkOS', (t) => checks(t, async ({ check }) => { … }));
 *
 * The checks keep the names and conditions they had in scripts/smoke-test.js. An error the body
 * didn't expect is one more failure, with its stack, and the test fails with every ✗ at once.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHarness } from '../server/suite/tools/test-kit.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SERVER = path.join(ROOT, 'server', 'index.js');
/** Tasks' session cookie (server/auth.js), which can't be imported without opening a database. */
export const COOKIE_NAME = 'tasks_sid';

export async function checks(t, body) {
  const harness = createHarness();
  try {
    await body(harness);
  } catch (err) {
    harness.fail(err);
  }
  t.diagnostic(`${harness.passed} checks passed, ${harness.failed} failed`);
  harness.assertPassed();
}
