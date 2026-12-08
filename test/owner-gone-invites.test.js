/**
 * An owner's account that goes tells whoever was only invited to one of their lists (accepted = 0)
 * live, `{ type: 'share' }` to them alone, so the invitation's card leaves without a reload (as
 * Projects, 0.125.0). Told once the hand-over is done, inside the removal: their tabs ask after the
 * rows are gone. Whoever accepted hears of it as before (the hand-over), not as one only invited.
 *
 *   npm test (node --test test/owner-gone-invites.test.js for this alone)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-owner-gone-'));
Object.assign(process.env, { BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false' });
const { suite } = await import('../server/platform.js');
const { accounts } = suite;
const { get, run } = suite.database;
await import('../server/module.js');

const person = (name) => accounts.create({ username: name, password: `${name}-secret-1`, email: `${name}@example.com`, displayName: name });
const list = (owner, name) => Number(run('INSERT INTO lists (owner_id, name, sort_order) VALUES (?, ?, 0)', owner.id, name).lastInsertRowid);
const offer = (listId, to, accepted) => run(`INSERT INTO list_shares (list_id, user_id, permission, accepted, created_at)
  VALUES (?, ?, 'edit', ?, datetime('now'))`, listId, to.id, accepted ? 1 : 0);

/** The notices `fn` publishes. */
function heard(fn) {
  const published = [];
  const publish = suite.live.publish;
  suite.live.publish = (event) => {
    published.push(event);
    return publish(event);
  };
  try {
    fn();
  } finally {
    suite.live.publish = publish;
  }
  return published;
}

test('the owner goes: whoever was only invited hears it, once, alone, after the hand-over', () => {
  const ana = person('ana');
  const ben = person('ben');
  const cleo = person('cleo');
  const dan = person('dan');
  const eve = person('eve');
  const lonely = list(ana, 'Only offered');   // nobody accepted it: it goes with Ana
  const team = list(ana, 'Team');             // Cleo accepted it: it passes to her
  const other = list(eve, 'Eve’s');           // someone else's: nothing to do with it
  offer(lonely, ben, false);
  offer(team, ben, false);
  offer(team, cleo, true);
  offer(team, dan, false);
  offer(other, dan, false);

  const pendingOfBen = () => get('SELECT COUNT(*) AS n FROM list_shares WHERE user_id = ? AND list_id = ?', ben.id, lonely).n;
  const published = heard(() => accounts.remove(ana.id));
  const told = published.filter((e) => e.data?.type === 'share');
  assert.equal(told.length, 1, 'one notice');
  assert.deepEqual([...told[0].audience].sort((a, b) => a - b), [ben.id, dan.id], 'to whoever was only invited, each once');
  assert.equal(told[0].data.by, null);
  assert.equal(told[0].data.list_id, null);
  assert.ok(!told[0].audience.includes(cleo.id), 'not whoever accepted: the list is hers now');
  assert.ok(!told[0].audience.includes(eve.id));

  // When it went, the hand-over was done: the team list is Cleo's, and Ben's and Dan's invitations wait under her.
  assert.equal(get('SELECT owner_id FROM lists WHERE id = ?', team).owner_id, cleo.id);
  assert.equal(get('SELECT COUNT(*) AS n FROM list_shares WHERE list_id = ? AND accepted = 0', team).n, 2);
  // And the list nobody accepted went with Ana, with Ben's invitation to it.
  assert.equal(get('SELECT id FROM lists WHERE id = ?', lonely), undefined);
  assert.equal(pendingOfBen(), 0);
});

test('an owner with no invitation waiting tells nobody of it', () => {
  const fay = person('fay');
  const gus = person('gus');
  const accepted = list(fay, 'Accepted');
  offer(accepted, gus, true);
  const published = heard(() => accounts.remove(fay.id));
  assert.equal(published.filter((e) => e.data?.type === 'share').length, 0);
});
