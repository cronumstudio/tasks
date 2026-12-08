/**
 * What "replace" says it will pass on: what is really shared, by the
 * name its people know it by, and nothing of what would go with its owner anyway.
 *
 *   npm test (node --test test/passing-on.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-passing-on-'));
Object.assign(process.env, { BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { suite } = await import('../server/platform.js');
const { accounts } = suite;
const { get, run } = suite.database;
const store = await import('../server/store.js');
const { TASKS_DATA } = await import('../server/portable.js');

const person = (name) => accounts.create({ username: name, password: `${name}-secret-1`, email: `${name}@example.com`, displayName: name });

test('it names what is shared and accepted, the same set the hand-over takes', () => {
  const ana = person('ana');
  const ben = person('ben');
  const row = (name) => Number(run("INSERT INTO lists (owner_id, name, sort_order) VALUES (?, ?, 0)", ana.id, name).lastInsertRowid);
  const shared = row('Shared');
  const offered = row('Only offered');
  row('Mine');
  run("INSERT INTO list_shares (list_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'edit', 1, datetime('now'))", shared, ben.id);
  run("INSERT INTO list_shares (list_id, user_id, permission, accepted, created_at) VALUES (?, ?, 'edit', 0, datetime('now'))", offered, ben.id);
  assert.deepEqual(store.passingOn(ana.id), ['Shared']);
  assert.equal(TASKS_DATA.shared, store.passingOn, 'the declaration says it');
  assert.deepEqual(store.handOverSharedLists(ana.id).length, 1, 'what it named is what passes on');
  assert.deepEqual(store.passingOn(ana.id), [], 'and then nothing is left to pass on');
});
