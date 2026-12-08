/**
 * Who sees whom is the suite's rule (sharing.js directoryClosed), the same as Projects': the
 * directory is closed in a host, with an identity provider and with sign-up open to others, and
 * open only with local accounts the administrator makes. Here sign-up is by invitation (SIGNUP=
 * invite), with local accounts: Tasks closed its directory only with WorkOS, so it listed every
 * account to everyone and took offers by username. Now each person sees themselves and the people
 * they share a list with, the bootstrap says the directory is closed (the share dialog goes by
 * it), someone new is offered a list by email, and the assistant finds people among one's own.
 * Usernames stay shown as before: hidden only with WorkOS. In this process, on a database of its own.
 *
 *   npm test (node --test test/directory.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveErrorText } from '../server/suite/resolve.js';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-directory-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false', PLANS: '', SIGNUP: 'invite',
});
delete process.env.AUTH_PROVIDER;

const { suite } = await import('../server/platform.js');
const { get, run } = suite.database;
const { api } = await import('../server/api.js');
const { TOOLS } = await import('../server/mcp-tools.js');
const { DIRECTORY_CLOSED } = await import('../server/store.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

suite.shareMail = Object.assign(() => Promise.resolve(true), { stranger: () => Promise.resolve(true) });

async function call(user, method, url, body) {
  const found = api.match(method, url);
  assert.ok(found?.handler, `${method} ${url} is a route`);
  const raw = body === undefined ? '' : JSON.stringify(body);
  const req = Readable.from(raw ? [Buffer.from(raw)] : []);
  req.headers = { 'content-type': 'application/json', 'accept-language': 'es' };
  let status = 0;
  let text = '';
  const res = { setHeader() {}, writeHead: (s) => { status = s; }, end: (b) => { text = b ?? ''; } };
  try {
    await found.handler({ req, res, params: found.params, user, url: new URL(url, 'http://127.0.0.1') });
  } catch (err) {
    return { status: err.status ?? 500, body: { error: err.code ?? err.message } };
  }
  return { status, body: text ? JSON.parse(text) : null };
}

const person = (name, handle) => {
  const { id } = suite.accounts.create({ username: handle, displayName: name, email: `${handle}@example.com`, emailVerified: true });
  return get('SELECT * FROM users WHERE id = ?', id);
};
const newList = (owner, name) => Number(run('INSERT INTO lists (owner_id, name) VALUES (?, ?)', owner.id, name).lastInsertRowid);
const said = async (user, name, args) => {
  try {
    return (await TOOLS.find((t) => t.name === name).handler(user, args)).content.map((c) => c.text).join('\n');
  } catch (err) {
    return err?.name === 'ResolveError' ? resolveErrorText(err) : err.message;
  }
};

test('with sign-up by invitation the directory is closed: one sees one\'s own people, and offers a list by email', async () => {
  assert.equal(DIRECTORY_CLOSED, true);
  const ana = person('Ana García', 'ana');
  const bob = person('Bob López', 'bob');
  const carla = person('Carla Ruiz', 'carla');
  const viaje = newList(ana, 'Viaje');
  await call(ana, 'POST', `/api/lists/${viaje}/share`, { email: bob.email, permission: 'edit' });
  await call(bob, 'POST', `/api/lists/${viaje}/accept`, {});

  const workspace = async (who) => (await call(who, 'GET', '/api/bootstrap')).body;
  const anas = await workspace(ana);
  assert.equal(anas.directory, 'closed', 'the bootstrap says it, for the share dialog');
  assert.deepEqual(anas.users.map((u) => u.username).sort(), ['ana', 'bob'], 'herself and whoever she shares with, not every account');
  assert.deepEqual((await workspace(carla)).users.map((u) => u.username), ['carla']);
  // Usernames are hidden only with WorkOS: whoever accepted shows with theirs, as before.
  assert.equal(anas.lists.find((l) => l.id === viaje).shares.find((s) => s.user_id === bob.id).username, 'bob');

  // Someone new by email, never by a username nobody was shown.
  const byName = await call(ana, 'POST', `/api/lists/${viaje}/share`, { username: 'carla', permission: 'view' });
  assert.equal(byName.status, 400);
  assert.equal(byName.body.error, 'share_email_required');
  assert.equal(get('SELECT COUNT(*) AS n FROM list_shares WHERE user_id = ?', carla.id).n, 0);
  const byEmail = await call(ana, 'POST', `/api/lists/${viaje}/share`, { email: carla.email, permission: 'view' });
  assert.equal(byEmail.status, 200);

  // The assistant finds people among one's own, offers them by id, and asks for an email for anyone else.
  const otro = newList(ana, 'Otro');
  assert.equal(await said(ana, 'share_list', { list: 'Otro', username: 'Bob López' }),
    'Invitation sent to Bob López for "Otro" (can edit). They will see it once they accept.');
  assert.equal(get('SELECT permission, accepted FROM list_shares WHERE list_id = ? AND user_id = ?', otro, bob.id)?.accepted, 0);
  assert.match(await said(ana, 'share_list', { list: 'Otro', username: 'carla' }),
    /^Can't find the user "carla"\. If it is someone new, ask the user for their email\./);
});
