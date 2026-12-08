/**
 * What a person deletes from the web goes in the audit log, as what an assistant
 * does goes there as mcp.tool: who, which list or group and from where, never its name.
 *
 *   node --test test/audit-trail.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, client } from '../server/suite/tools/test-kit.mjs';
import { SERVER, COOKIE_NAME } from './checks.js';

test('deleting a list or a group from the web, and purging them, leave an audit entry', async (t) => {
  const app = await startApp(SERVER, { env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', PLANS: '' } });
  t.after(() => app.stop());
  assert.equal(app.down, '', app.log);
  const admin = client(app.base, { cookieName: COOKIE_NAME });
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  await admin('POST', '/api/admin/users', { username: 'ana', password: 'ana-secret-1', display_name: 'Ana' });
  const ana = client(app.base, { cookieName: COOKIE_NAME });
  await ana('POST', '/api/auth/login', { username: 'ana', password: 'ana-secret-1' });
  const anaId = (await ana('GET', '/api/me')).data.user.id;

  const group = (await ana('POST', '/api/groups', { name: 'Casa secreta' })).data;
  const list = (await ana('POST', '/api/lists', { name: 'Regalos secretos', group_id: group.id })).data;
  assert.equal((await ana('DELETE', `/api/lists/${list.id}`)).status, 200);
  assert.equal((await ana('DELETE', `/api/groups/${group.id}`)).status, 200);
  assert.equal((await ana('DELETE', `/api/trash/lists/${list.id}`)).status, 200);
  assert.equal((await ana('DELETE', `/api/trash/groups/${group.id}`)).status, 200);
  assert.equal((await ana('DELETE', '/api/trash')).status, 200);

  const log = (await admin('GET', `/api/admin/audit?actor=${anaId}`)).data.entries;
  const seen = log.map((e) => [e.action, e.target_type, e.target_id == null ? null : Number(e.target_id)]).reverse();
  assert.deepEqual(seen.filter(([action]) => /^(list|group|trash)\./.test(action)), [
    ['list.delete', 'list', list.id],
    ['group.delete', 'group', group.id],
    ['list.purge', 'list', list.id],
    ['group.purge', 'group', group.id],
    ['trash.empty', null, null],
  ]);
  for (const entry of log.filter((e) => /^(list|group|trash)\./.test(e.action))) {
    assert.equal(entry.meta.module, 'tasks', entry.action);
    assert.doesNotMatch(JSON.stringify(entry), /secret/i, 'no name of what was deleted');
  }
  // Someone else's list can't be deleted, and a refusal records nothing.
  const kept = (await admin('POST', '/api/lists', { name: 'De admin' })).data;
  assert.equal((await ana('DELETE', `/api/lists/${kept.id}`)).status >= 400, true);
  const after = (await admin('GET', `/api/admin/audit?actor=${anaId}&action=list.`)).data.entries;
  assert.equal(after.filter((e) => Number(e.target_id) === kept.id).length, 0);
});
