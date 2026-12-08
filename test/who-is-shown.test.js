/**
 * Who the sharing screens and the assistant show, as decided for every module: whoever accepted a
 * list shows by their name, never by their email; and with WorkOS nobody's username is shown to
 * anyone else, in no answer, list or tool's text. In this process, with WorkOS (the kit's fake), on
 * a database of its own.
 *
 *   npm test (node --test test/who-is-shown.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeWorkos } from '../server/suite/tools/test-kit.mjs';
import { resolveErrorText } from '../server/suite/resolve.js';

const workos = await fakeWorkos({});
const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-who-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false', PLANS: '',
  AUTH_PROVIDER: 'workos', WORKOS_API_URL: workos.url, WORKOS_AUTHKIT_DOMAIN: workos.url,
  WORKOS_CLIENT_ID: workos.clientId, WORKOS_API_KEY: workos.apiKey,
});

const { suite } = await import('../server/platform.js');
const { get, run } = suite.database;
const { api } = await import('../server/api.js');
const { TOOLS } = await import('../server/mcp-tools.js');

after(() => {
  suite.database.close();
  workos.close();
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
  await found.handler({ req, res, params: found.params, user, url: new URL(url, 'http://127.0.0.1') });
  return { status, body: text ? JSON.parse(text) : null };
}

/** An account as WorkOS makes one: a name, a confirmed email, and a username nobody else should see. */
const person = (name, handle) => {
  const { id } = suite.accounts.create({ username: handle, displayName: name, email: `${handle.slice(2)}@example.com`, emailVerified: true });
  return get('SELECT * FROM users WHERE id = ?', id);
};
const newList = (owner, name) => Number(run('INSERT INTO lists (owner_id, name) VALUES (?, ?)', owner.id, name).lastInsertRowid);
/** A tool's text as the assistant reads it, a name that resolves to nothing too (with its options). */
const said = async (user, name, args) => {
  try {
    return (await TOOLS.find((t) => t.name === name).handler(user, args)).content.map((c) => c.text).join('\n');
  } catch (err) {
    return err?.name === 'ResolveError' ? resolveErrorText(err) : err.message;
  }
};

test('with WorkOS, nobody’s username in anyone else’s answers, lists or the assistant’s texts; whoever accepted, by name only', async () => {
  const ana = person('Ana García', 'u-ana-garcia');
  const bob = person('Bob López', 'u-bob-lopez');
  const carla = person('Carla Ruiz', 'u-carla-ruiz');
  const dani = person('Dani Sanz', 'u-dani-sanz');
  const handles = [ana, bob, carla, dani].map((u) => u.username);

  // Bob shares a list with Ana, who accepts; Ana shares hers with Bob, who accepts, and offers it to
  // Carla's address; Dani offers Ana a list she hasn't answered.
  const bobs = newList(bob, 'De Bob');
  await call(bob, 'POST', `/api/lists/${bobs}/share`, { email: ana.email });
  await call(ana, 'POST', `/api/lists/${bobs}/accept`, {});
  const viaje = newList(ana, 'Viaje');
  await call(ana, 'POST', `/api/lists/${viaje}/share`, { email: bob.email, permission: 'edit' });
  await call(bob, 'POST', `/api/lists/${viaje}/accept`, {});
  await call(ana, 'POST', `/api/lists/${viaje}/share`, { email: carla.email, permission: 'view' });
  const danis = newList(dani, 'De Dani');
  await call(dani, 'POST', `/api/lists/${danis}/share`, { email: ana.email });

  const shown = (value, self) => {
    const text = JSON.stringify(value);
    return handles.filter((h) => h !== self?.username && text.includes(h));
  };
  for (const who of [ana, bob, carla, dani]) {
    const { user: _own, ...boot } = (await call(who, 'GET', '/api/bootstrap')).body;
    assert.deepEqual(shown(boot, who), [], `${who.display_name}'s workspace`);
    assert.deepEqual(shown((await call(who, 'GET', '/api/sharing/people')).body), [], `${who.display_name}'s chips`);
  }
  // Whoever accepted shows by their name: no email, no username.
  const list = (await call(ana, 'GET', '/api/bootstrap')).body.lists.find((l) => l.id === viaje);
  const bobRow = list.shares.find((s) => s.user_id === bob.id);
  assert.deepEqual(bobRow, { user_id: bob.id, permission: 'edit', accepted: true, display_name: 'Bob López', avatar_color: bobRow.avatar_color, username: null });
  assert.ok(!JSON.stringify(list.members).includes(bob.email), 'nor among the members');
  assert.equal(list.shares.find((s) => s.user_id < 0).email, carla.email, 'the address Ana typed, to her');
  const pending = (await call(ana, 'GET', '/api/bootstrap')).body.pending_shares;
  assert.deepEqual(pending.map((p) => [p.name, p.owner.display_name, p.owner.username]), [['De Dani', 'Dani Sanz', null]]);

  // The assistant: by email and by name among one's people, and every list it tells, also among
  // the options of a name that matches nobody.
  assert.equal(await said(ana, 'share_list', { list: 'Viaje', username: 'Bob López' }),
    'Invitation sent to Bob López for "Viaje" (can edit). They will see it once they accept.');
  assert.equal(await said(ana, 'share_list', { list: 'Viaje', username: 'Zoe' }),
    'Can\'t find the user "Zoe". If it is someone new, ask the user for their email.\nOptions:\n- Bob López');
  run('UPDATE lists SET settings = ? WHERE id = ?', JSON.stringify({ assign_tasks: true }), viaje);
  assert.equal(await said(ana, 'add_task', { list: 'Viaje', title: 'Maleta', assign_to: 'Zoe' }),
    'Can\'t find the person "Zoe". Tasks in "Viaje" can be assigned to whoever can edit it.\nOptions:\n- Ana García\n- Bob López');
  for (const [tool, args] of [['list_lists', {}], ['summary', {}], ['list_tasks', { list: 'Viaje' }], ['list_tasks', { list: 'De Bob' }],
    ['list_tasks', { list: 'Ninguna' }], ['add_task', { list: 'Viaje', title: 'Maleta', assign_to: 'Bobby Tables' }], ['share_list', { list: 'Viaje', username: 'Zoe' }]]) {
    for (const who of [ana, bob]) {
      assert.deepEqual(shown(await said(who, tool, args), who), [], `${tool} for ${who.display_name}`);
    }
  }
  // A username nobody is shown assigns nobody (with WorkOS it is made from the email): at most the
  // names it looks like are offered.
  const byHandle = await said(ana, 'add_task', { list: 'Viaje', title: 'Maleta', assign_to: bob.username });
  assert.doesNotMatch(byHandle, /^Added/);
  assert.match(byHandle, /can be assigned to whoever can edit it/);
  assert.match(await said(ana, 'add_task', { list: 'Viaje', title: 'Maleta', assign_to: 'Bob López' }),
    /^Added to "Viaje": \[ \] Maleta — assigned to Bob López — id \d+$/);
});

test('assign_to and assignee never match an account by its email: the same answer whoever has the address', async () => {
  const eva = person('Eva Prieto', 'u-eva-prieto');
  const fede = person('Fede Gil', 'u-fede-gil');
  const gema = person('Gema Rey', 'u-gema-rey');
  const casa = newList(eva, 'Casa');
  run('UPDATE lists SET settings = ? WHERE id = ?', JSON.stringify({ assign_tasks: true }), casa);
  await call(eva, 'POST', `/api/lists/${casa}/share`, { email: fede.email, permission: 'edit' });
  await call(fede, 'POST', `/api/lists/${casa}/accept`, {});
  await call(eva, 'POST', `/api/lists/${casa}/share`, { email: gema.email, permission: 'view' });
  await call(gema, 'POST', `/api/lists/${casa}/accept`, {});
  const answer = 'Tasks are assigned by name, not by email. Tasks in "Casa" can be assigned to whoever can edit it.\nOptions:\n- Eva Prieto\n- Fede Gil';
  // A read-only member filtering by an editor's address, or by one nobody has: one answer, no name tied to it.
  for (const address of [fede.email, fede.email.toUpperCase(), 'nobody@example.com']) {
    assert.equal(await said(gema, 'list_tasks', { list: 'Casa', assignee: address }), answer, `list_tasks by ${address}`);
    assert.equal(await said(eva, 'add_task', { list: 'Casa', title: 'Plantas', assign_to: address }), answer, `add_task by ${address}`);
  }
  assert.equal(get('SELECT COUNT(*) AS n FROM tasks_tasks WHERE list_id = ?', casa).n, 0, 'nothing added by an address');
  assert.match(await said(eva, 'add_task', { list: 'Casa', title: 'Plantas', assign_to: 'Fede Gil' }),
    /^Added to "Casa": \[ \] Plantas — assigned to Fede Gil — id \d+$/);
  assert.equal(await said(eva, 'update_task', { list: 'Casa', task_ref: 'Plantas', assign_to: fede.email }), answer);
});
