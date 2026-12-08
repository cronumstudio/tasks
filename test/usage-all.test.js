/**
 * Usage of every account at once (from scripts/smoke-test.js, 1.120.0).
 *
 * Cronum Work's /admin › Users asks each module what each person has (suite-core usage.js
 * peaksOf): createModule().usageAll / storageAll answer for all of them at once, the same as
 * usage(id) / storage(id) one by one, in a fixed number of statements (scripts/usage-all.js).
 *
 *   node --test test/usage-all.test.js
 */
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { checks, ROOT } from './checks.js';

test('Usage of every account at once', (t) => checks(t, async ({ check }) => {
  const { DATA_DIR: _theirs, ...envWithoutData } = process.env;
  const measure = (accounts) => {
    const out = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'usage-all.js'),
      '--accounts', String(accounts), '--runs', '0', '--json'],
    { cwd: ROOT, env: { ...envWithoutData, PORT: '0' }, encoding: 'utf8', timeout: 120000 });
    const found = JSON.parse(out.stdout.split('RESULT')[1] || 'null');
    if (!found) check(`usage-all.js ran with ${accounts} accounts`, false, `${out.stdout}\n${out.stderr}`.slice(-2000));
    return found;
  };
  const few = measure(40);
  const lots = measure(400);
  if (few && lots) {
    check('usageAll / storageAll answer each id as usage(id) / storage(id) do (lists owned and shared, trash, steps, files, templates, nobody, unknown ids)',
      few.wrong.length === 0 && lots.wrong.length === 0, JSON.stringify([...few.wrong, ...lots.wrong]).slice(0, 2000));
    check('usageAll costs 4 statements and storageAll 1, for 11 people as for 40 or 400',
      [few.small.usageAll, few.results.usageAll.queries, lots.results.usageAll.queries].every((n) => n === 4)
      && [few.small.storageAll, few.results.storageAll.queries, lots.results.storageAll.queries].every((n) => n === 1)
      && lots.results.usageOneByOne.queries === 4 * 400,
      JSON.stringify([few.small, few.results, lots.results]));
    check('with { activity: false } (suite-core 0.275.0): the same counts, active_at null, 3 statements instead of 4; { activity: true } as before',
      few.quiet.wrong.length === 0 && few.quiet.usageAll === 3 && few.quiet.usage === 3,
      JSON.stringify(few.quiet).slice(0, 2000));
  }
}));
