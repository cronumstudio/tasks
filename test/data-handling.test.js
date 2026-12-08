/**
 * Data handling (inheritance, copies, sharing): each
 * fix as the store, the sharing and the copy run it, against a temporary database of this
 * process with the suite's plans (PLANS=cronum-work: Free keeps 90 days), deleted at the end.
 *
 *   npm test (node --test test/data-handling.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-data-handling-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false', PLANS: 'cronum-work',
});

const { suite } = await import('../server/platform.js');
const { get, run, all } = suite.database;
const store = await import('../server/store.js');
const { sharing, changeAddressOffer } = await import('../server/list-sharing.js');
const { TASKS_DATA } = await import('../server/portable.js');
const { MIGRATIONS } = await import('../server/migrations.js');
const { describeError } = await import('../server/mcp.js');
const { ownership } = await import('../server/ownership.js');
const { openPublic } = await import('../server/public-page.js');
const { normalizeSettings } = await import('../server/db.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

let people = 0;
const person = (name) => {
  people += 1;
  const user = suite.accounts.create({
    username: `${name.toLowerCase()}${people}`, password: `${name}-secret-1`, email: `${name.toLowerCase()}${people}@example.com`, displayName: name,
  });
  return get('SELECT * FROM users WHERE id = ?', user.id);
};
const newList = (owner, name, more = {}) => Number(run(
  'INSERT INTO lists (owner_id, name, sort_order, group_id) VALUES (?, ?, ?, ?)', owner.id, name, more.sort ?? 0, more.group ?? null,
).lastInsertRowid);
const shareWith = (listId, user, permission = 'edit', since = "datetime('now')") => run(
  `INSERT INTO list_shares (list_id, user_id, permission, accepted, created_at) VALUES (?, ?, ?, 1, ${since})`, listId, user.id, permission,
);
const newTask = (listId, user, title) => store.createTask(listId, user.id, { title }).id;
const taskRow = (id) => get('SELECT * FROM tasks_tasks WHERE id = ?', id);
const listRow = (id) => get('SELECT * FROM lists WHERE id = ?', id);
/** A file of a task, on disk under DATA_DIR/uploads as the suite keeps them. → its row. */
function fileOn(taskId, user, name) {
  const rel = `${user.id}/${name}`;
  mkdirSync(path.join(DATA_DIR, 'uploads', String(user.id)), { recursive: true });
  writeFileSync(path.join(DATA_DIR, 'uploads', rel), 'x');
  run(`INSERT INTO tasks_task_files (task_id, user_id, path, name, mime, size)
       VALUES (?, ?, ?, ?, 'application/pdf', 1)`, taskId, user.id, rel, name);
  return get('SELECT * FROM tasks_task_files WHERE path = ?', rel);
}
const onDisk = (file) => existsSync(path.join(DATA_DIR, 'uploads', file.path));
const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
const refused = (fn) => {
  try { fn(); } catch (err) { return err; }
  return null;
};
/** What the owner sees of a list's shares, the addresses left out: a row's kind, permission and state. */
const sharesOf = (listId, viewer) => store.serializeList(listRow(listId), viewer.id).shares;
const shapeOf = (shares) => shares.map((s) => ({
  by: s.user_id < 0 ? 'address' : s.display_name, permission: s.permission, accepted: s.accepted,
}));

/* ------------------------------- emptying the trash -------------------------------- */

test('emptying the trash takes a file set aside off the disk, its task alive', () => {
  const ana = person('Ana');
  const list = newList(ana, 'Casa');
  const task = newTask(list, ana, 'Sigue viva');
  const file = fileOn(task, ana, 'foto.pdf');
  store.trashFile(file.id, ana.id);
  assert.equal(store.getTrashFiles(ana.id).some((f) => 'path' in f), false, 'GET /api/trash tells no place on the disk');
  const answer = store.emptyTrash(ana.id);
  assert.equal(answer.files, 1);
  assert.equal(get('SELECT 1 AS x FROM tasks_task_files WHERE id = ?', file.id), undefined, 'its row goes');
  assert.equal(onDisk(file), false, 'and the file with it');
  assert.equal(taskRow(task).deleted_at, null, 'the task stays');
});

/* ---------------------------------- copies in ---------------------------------- */

test('a copy brings a task only in the shapes the app makes, and settings as it reads them', () => {
  const { limits } = TASKS_DATA.tables.tasks_tasks;
  const fits = (column, value) => (limits[column] instanceof RegExp ? limits[column].test(value) : true);
  assert.equal(fits('priority', 'high'), true);
  assert.equal(fits('priority', 'urgentísimo'), false);
  assert.equal(fits('due_date', '2026-11-17'), true);
  assert.equal(fits('due_date', '0'), false, 'a due date of "0" was overdue for ever');
  assert.equal(fits('my_day_date', '2026-11-17T00:00'), false);
  assert.equal(fits('remind_at', '2026-11-17T08:00:00.000Z'), true);
  assert.equal(fits('remind_at', '2026-11-17 08:00:00'), true, 'the SQLite stamp older rows have');
  assert.equal(fits('remind_at', 'mañana'), false);
  assert.equal(fits('client_ref', 'c0ffee-1234-abcd'), true);
  assert.equal(fits('client_ref', 'x'.repeat(100)), false);
  assert.equal(limits.unit, 12, 'a unit is cut as the app cuts it');
  assert.equal(fits('owner_since', '9999'), false);

  const clean = (settings) => JSON.parse(TASKS_DATA.tables.lists.clean({ settings }).settings);
  const read = clean(JSON.stringify({ units: ['kg', 'u'.repeat(5000)], show_notes: 'yes', bogus: 'x'.repeat(1000) }));
  assert.deepEqual(read, normalizeSettings({ units: ['kg', 'u'.repeat(5000)], show_notes: 'yes' }));
  assert.equal('bogus' in read, false, 'what the app never keeps doesn’t come in');
  assert.ok(read.units.every((u) => u.length <= 12));
  assert.deepEqual(clean('not json'), normalizeSettings({}));
  assert.equal(TASKS_DATA.tables.tasks_address_offers.refs.invited_by, 'users', 'who made an offer travels as an account');
});

/* ------------------------------- the hand-over -------------------------------- */

test('the suite’s hand-over, an account in use before a disabled one, dated and out of any group', () => {
  const ana = person('Ana');
  const ben = person('Ben');
  const cora = person('Cora');
  const list = newList(ana, 'Familia', { group: Number(run('INSERT INTO list_groups (user_id, name, sort_order) VALUES (?, ?, 0)', ana.id, 'G').lastInsertRowid) });
  newList(cora, 'De Cora 1', { sort: 4 });
  shareWith(list, ben, 'edit', "datetime('now', '-9 days')");
  shareWith(list, cora, 'view');
  run("UPDATE users SET disabled_at = datetime('now') WHERE id = ?", ben.id);
  openPublic(ana.id, list);
  const startedAt = new Date().toISOString();
  assert.deepEqual(store.handOverSharedLists(ana.id), [list]);
  const row = listRow(list);
  assert.equal(row.owner_id, cora.id, 'the viewer in use, not the disabled editor');
  assert.equal(row.group_id, null);
  assert.equal(row.sort_order, 5, 'at the end of the heir’s own lists');
  assert.ok(row.owner_since >= startedAt, 'dated as theirs from now');
  assert.equal(row.public_token, null, 'its page off');
  assert.equal(get('SELECT 1 AS x FROM list_shares WHERE list_id = ? AND user_id = ?', list, cora.id), undefined, 'the heir’s share goes');
  assert.ok(get('SELECT 1 AS x FROM list_shares WHERE list_id = ? AND user_id = ?', list, ben.id), 'the others’ stay');
});

test('on its own Tasks keeps its table brake; in Cronum Work the host’s one, shared by every module', async () => {
  const { hosted } = await import('../server/platform.js');
  assert.equal(hosted, false);
  const ana = person('Ana');
  const list = newList(ana, 'Frenos');
  sharing.share('list', ana.id, list, { email: 'nadie-freno@example.com', permission: 'view' });
  assert.ok(get("SELECT 1 AS x FROM tasks_share_log WHERE kind = 'offer' AND sender_id = ?", ana.id), 'counted in the table');
});

/* ------------------------------ inherited days -------------------------------- */

test('what an heir on Free inherits counts its 90 days from then, not from when it was done', () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const list = newList(ana, 'Proyecto');
  shareWith(list, bob);
  const done = newTask(list, ana, 'Hecha hace meses');
  run("UPDATE tasks_tasks SET done = 1, completed_at = ? WHERE id = ?", daysAgo(120), done);
  const thrown = newTask(list, ana, 'Tirada hace meses');
  run("UPDATE tasks_tasks SET deleted_at = datetime('now', '-120 days') WHERE id = ?", thrown);
  const fileTask = newTask(list, ana, 'Con foto');
  const file = fileOn(fileTask, ana, 'vieja.pdf');
  run("UPDATE tasks_task_files SET deleted_at = datetime('now', '-120 days') WHERE id = ?", file.id);
  assert.ok(suite.entitlements.cutoff(bob, 'retention.days'), 'Bob’s plan keeps 90 days');

  store.handOverSharedLists(ana.id);
  store.sweep();
  assert.ok(taskRow(done), 'what was done stays: the list is Bob’s since today');
  assert.ok(taskRow(thrown), 'so does its trash');
  assert.ok(onDisk(file), 'and the files set aside');

  run('UPDATE lists SET owner_since = ? WHERE id = ?', daysAgo(91), list);
  store.sweep();
  assert.equal(taskRow(done), undefined, '90 days after it became his, it goes as his own would');
  assert.equal(taskRow(thrown), undefined);
  assert.equal(onDisk(file), false);
});

test('a task given into someone else’s list counts their plan’s days from then; moved between one’s own, nothing changes', () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const anas = newList(ana, 'De Ana');
  const anasOther = newList(ana, 'Otra de Ana');
  const bobs = newList(bob, 'De Bob');
  shareWith(bobs, ana);
  const gift = newTask(anas, ana, 'Regalo hecho');
  run('UPDATE tasks_tasks SET done = 1, completed_at = ? WHERE id = ?', daysAgo(200), gift);
  const stays = newTask(anas, ana, 'Se queda');
  store.updateTask(stays, ana.id, { list_id: anasOther });
  assert.equal(taskRow(stays).owner_since, null, 'between one’s own lists nothing changes hands');

  store.updateTask(gift, ana.id, { list_id: bobs });
  assert.ok(taskRow(gift).owner_since, 'given, it is dated');
  store.sweep();
  assert.ok(taskRow(gift), 'Bob’s 90 days start today: it isn’t swept at once');

  // A copy of something done long ago, into someone else's list, the same.
  const hers = newTask(bobs, bob, 'De Bob, hecha');
  run('UPDATE tasks_tasks SET done = 1, completed_at = ? WHERE id = ?', daysAgo(200), hers);
  const copy = store.updateTask(hers, ana.id, { list_id: anas, copy: true });
  assert.ok(taskRow(copy.id).owner_since, 'the copy is dated as Ana’s from now');
  store.sweep();
  assert.ok(taskRow(copy.id));

  run('UPDATE tasks_tasks SET owner_since = ? WHERE id = ?', daysAgo(91), gift);
  store.sweep();
  assert.equal(taskRow(gift), undefined, 'and after them, it goes');
});

/* ------------------------- Decision 1: inherited offers by address ------------------------- */

test('an heir sees the inherited offers by address masked, and they still wait', () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const cid = person('Cid');
  const list = newList(ana, 'Viaje');
  shareWith(list, bob, 'edit', "datetime('now', '-1 days')");
  shareWith(list, cid);
  sharing.share('list', ana.id, list, { email: 'xenia@example.com', permission: 'view' });
  const offer = get('SELECT * FROM tasks_address_offers WHERE list_id = ?', list);
  assert.equal(offer.invited_by, ana.id, 'who made it is kept');
  assert.equal(sharesOf(list, ana).find((s) => s.user_id < 0).email, 'xenia@example.com', 'whole to whoever typed it');

  store.handOverSharedLists(ana.id);
  const seen = sharesOf(list, bob).find((s) => s.user_id < 0);
  assert.equal(seen?.email, 'x•••@example.com', 'masked to the heir');
  assert.equal(seen.display_name, 'x•••@example.com');
  assert.equal(seen.user_id, -offer.id, 'the same offer, still waiting');
  assert.equal(store.addressOffersOf(list, bob.id)[0].email, 'x•••@example.com');

  // The heir changes what it lets them do by its row, never by an address they don't know.
  assert.deepEqual(changeAddressOffer(bob.id, list, offer.id, 'edit'), { invited: true });
  assert.equal(get('SELECT permission FROM tasks_address_offers WHERE id = ?', offer.id).permission, 'edit');
  assert.equal(refused(() => changeAddressOffer(cid.id, list, offer.id, 'view'))?.code, 'not_yours', 'only its owner');

  // Typed again by the heir, it is theirs to see whole.
  sharing.share('list', bob.id, list, { email: 'xenia@example.com', permission: 'view' });
  assert.equal(sharesOf(list, bob).find((s) => s.user_id < 0).email, 'xenia@example.com');

  const fk = all('PRAGMA foreign_key_list(tasks_address_offers)').find((r) => r.from === 'invited_by');
  assert.equal(fk?.table, 'users');
  assert.equal(fk?.on_delete, 'SET NULL', 'once that account is gone, masked to everyone');
});

/* ------------------- Offers by address beside people picked by name ------------------- */

test('typing an address and then picking a known chip looks the same whether the address is theirs', () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const known = newList(bob, 'De Bob');
  shareWith(known, ana);
  const theirs = newList(ana, 'Con su dirección');
  const other = newList(ana, 'Con otra dirección');

  sharing.share('list', ana.id, theirs, { email: bob.email, permission: 'edit' });
  sharing.share('list', ana.id, other, { email: 'nadie-a@example.com', permission: 'edit' });
  const pickTheirs = sharing.share('list', ana.id, theirs, { user_id: bob.id, permission: 'view' });
  const pickOther = sharing.share('list', ana.id, other, { user_id: bob.id, permission: 'view' });
  assert.deepEqual(pickTheirs, pickOther, 'the same answer');
  assert.deepEqual(shapeOf(sharesOf(theirs, ana)), shapeOf(sharesOf(other, ana)), 'the same rows');
  assert.deepEqual(shapeOf(sharesOf(theirs, ana)).sort((a, b) => a.by.localeCompare(b.by)), [
    { by: 'Bob', permission: 'view', accepted: false },
    { by: 'address', permission: 'edit', accepted: false },
  ].sort((a, b) => a.by.localeCompare(b.by)), 'Bob by name, the address with its own permission');
});

test('withdrawing the address row keeps whoever was picked by id', async () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const known = newList(bob, 'De Bob');
  shareWith(known, ana);
  const list = newList(ana, 'Las dos');
  sharing.share('list', ana.id, list, { email: bob.email, permission: 'edit' });
  sharing.share('list', ana.id, list, { user_id: bob.id, permission: 'edit' });
  const offer = get('SELECT id FROM tasks_address_offers WHERE list_id = ?', list);
  // The route DELETE …/share/-<offer id> (list-sharing.js shareRoutes) over a fake router.
  const routes = {};
  const api = new Proxy({}, { get: (_, method) => (pattern, handler) => { routes[`${method} ${pattern}`] = handler; } });
  const { shareRoutes } = await import('../server/list-sharing.js');
  shareRoutes(api, { user: () => ana, id: (ctx, name) => Number(ctx.params[name]) });
  const res = { writeHead() {}, setHeader() {}, end() {} };
  await routes['delete /api/lists/:id/share/:userId']({ params: { id: String(list), userId: String(-offer.id) }, res, req: { headers: {} } });
  assert.equal(get('SELECT 1 AS x FROM tasks_address_offers WHERE id = ?', offer.id), undefined, 'the address row goes');
  assert.ok(get('SELECT 1 AS x FROM list_shares WHERE list_id = ? AND user_id = ? AND accepted = 0', list, bob.id), 'Bob, picked by name, is still invited');
});

test('an email to a member answers as one to a new address, and changes nothing of theirs', () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const member = newList(ana, 'Con Bob');
  const fresh = newList(ana, 'Sin Bob');
  shareWith(member, bob, 'edit');
  shareWith(fresh, bob, 'edit');
  const toMember = sharing.share('list', ana.id, member, { email: bob.email, permission: 'view' });
  const toNew = sharing.share('list', ana.id, fresh, { email: 'nadie-b@example.com', permission: 'view' });
  assert.deepEqual(toMember, toNew, 'the same answer');
  assert.deepEqual(toMember, { invited: true });
  const bobsShare = get('SELECT permission, accepted FROM list_shares WHERE list_id = ? AND user_id = ?', member, bob.id);
  assert.deepEqual({ ...bobsShare }, { permission: 'edit', accepted: 1 }, 'Bob may do what he could');
  assert.deepEqual(shapeOf(sharesOf(member, ana)), shapeOf(sharesOf(fresh, ana)), 'the same rows: Bob, and an address waiting');

  // Taking that address back leaves the member where he was.
  const offer = get('SELECT id FROM tasks_address_offers WHERE list_id = ?', member);
  run('DELETE FROM tasks_address_offers WHERE id = ?', offer.id);
  store.claimAddressOffers(bob.id);
  assert.deepEqual({ ...get('SELECT permission, accepted FROM list_shares WHERE list_id = ? AND user_id = ?', member, bob.id) },
    { permission: 'edit', accepted: 1 });
});

test('an invitation picked by id, then accepted, still takes up and is accepted', () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const known = newList(bob, 'De Bob');
  shareWith(known, ana);
  const list = newList(ana, 'Aceptada');
  sharing.share('list', ana.id, list, { email: bob.email, permission: 'edit' });
  sharing.share('list', ana.id, list, { user_id: bob.id, permission: 'edit' });
  sharing.accept('list', bob.id, list, {});
  assert.equal(get('SELECT accepted FROM list_shares WHERE list_id = ? AND user_id = ?', list, bob.id).accepted, 1);
  // The address typed is another offer, which Bob didn't answer: it waits on, as any address would.
  assert.ok(get('SELECT 1 AS x FROM tasks_address_offers WHERE list_id = ?', list), 'the address waits on');

  // Signed up after an offer by address: the invitation is claimed and accepted as before.
  const list2 = newList(ana, 'Por dirección');
  const carla = person('Carla');
  run("UPDATE users SET email_verified_at = datetime('now') WHERE id = ?", carla.id);
  run('INSERT INTO tasks_address_offers (list_id, email, permission, created_at, invited_by) VALUES (?, ?, ?, ?, ?)',
    list2, carla.email, 'view', new Date().toISOString(), ana.id);
  store.claimAddressOffers(carla.id);
  sharing.accept('list', carla.id, list2, {});
  assert.equal(get('SELECT accepted FROM list_shares WHERE list_id = ? AND user_id = ?', list2, carla.id).accepted, 1);
});

test('migration 19: by_id for a waiting invitation with no offer under its address, invited_by from the owner', () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const cid = person('Cid');
  const list = newList(ana, 'Migrada');
  run('INSERT INTO list_shares (list_id, user_id, permission, accepted, by_id) VALUES (?, ?, ?, 0, 0), (?, ?, ?, 0, 0)',
    list, bob.id, 'edit', list, cid.id, 'edit');
  run('INSERT INTO tasks_address_offers (list_id, email, permission, created_at) VALUES (?, ?, ?, ?)',
    list, cid.email.toUpperCase(), 'edit', new Date().toISOString());
  MIGRATIONS.find((m) => m.version === 19).up(suite.database);
  const byId = (user) => get('SELECT by_id FROM list_shares WHERE list_id = ? AND user_id = ?', list, user.id).by_id;
  assert.equal(byId(bob), 1, 'no offer under his address: he was picked');
  assert.equal(byId(cid), 0, 'one under hers: typed');
  assert.equal(get('SELECT invited_by FROM tasks_address_offers WHERE list_id = ?', list).invited_by, ana.id);
});

/* ------------------------------ sharing, owner only ---------------------------- */

test('sharing a list that isn’t yours answers not_yours, naming its owner, and the assistant reads it so', () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const list = newList(ana, 'Suya');
  shareWith(list, bob);
  const err = refused(() => sharing.share('list', bob.id, list, { email: 'otra@example.com', permission: 'view' }));
  assert.equal(err?.status, 403);
  assert.equal(err.code, 'not_yours');
  assert.equal(err.extra.owner, 'Ana');
  assert.equal(err.extra.action, 'share');
  assert.equal(describeError(err), 'Only its owner, Ana, can share the list.');
  assert.equal(describeError(ownership.notYours(ana.id, { action: 'edit' })), 'Only its owner, Ana, can change the list.');
  assert.match(describeError(ownership.notYours(ana.id)), /isn’t yours: ask Ana/);
});
