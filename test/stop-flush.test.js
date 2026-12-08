/**
 * Stopping Tasks (a deploy restarts Work) sends the notices it was grouping for 25 s first:
 * they used to be lost. The host waits for what the stop returns (suite-core 0.220.0).
 *
 *   node --test test/stop-flush.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './checks.js';

test('stopping sends the grouped notices first, and says when they are out', () => {
  const module = fs.readFileSync(path.join(ROOT, 'server', 'module.js'), 'utf8');
  assert.match(module, /import \{ flushPending \} from '\.\/notify\.js';/);
  const at = module.indexOf('function start(');
  // `function start(` with or without the host's jobs (suite-core ≥ 0.282.0 hands it failed and safely).
  assert.ok(at >= 0, 'start is there');
  const start = module.slice(at, module.indexOf('\n}\n', at));
  assert.match(start, /return \(\) => \{[\s\S]*stopReminders\(\);\s*return flushPending\(\)\.catch\(/);
});
