/**
 * Fixes in the store and the assistant's tools: each fix as the store and the
 * assistant's tools run it, against a temporary database of this process, deleted at the end.
 *
 *   npm test (node --test test/store-and-tools.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-store-tools-'));
Object.assign(process.env, {
  DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false',
});

const { suite } = await import('../server/platform.js');
const { get, run, all } = suite.database;
const store = await import('../server/store.js');
const { SHOPPING_SETTINGS, normalizeSettings } = await import('../server/db.js');
const { TOOLS: tools } = await import('../server/mcp-tools.js');
const { openPublic, publicView, readPublic } = await import('../server/public-page.js');
const { sendDueReminders } = await import('../server/reminders.js');
const { TASKS_DATA } = await import('../server/portable.js');
const { norm, itemKey } = await import('../server/text-utils.js');
const { dateOrNull } = await import('../server/http-utils.js');
const { parseDueDate } = await import('../server/resolve.js');
const { inZoneOf, todayIn } = await import('../server/suite/time.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

let people = 0;
const person = (name, prefs = null) => {
  people += 1;
  const user = suite.accounts.create({ username: `${name}${people}`, password: `${name}-secret-1`, email: `${name}${people}@example.com`, displayName: name });
  if (prefs) run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify(prefs), user.id);
  return get('SELECT * FROM users WHERE id = ?', user.id);
};
const newList = (owner, name, settings = {}) => Number(run(
  'INSERT INTO lists (owner_id, name, sort_order, settings) VALUES (?, ?, 0, ?)', owner.id, name, JSON.stringify(settings),
).lastInsertRowid);
const share = (listId, user, permission = 'edit', since = "datetime('now')") => run(
  `INSERT INTO list_shares (list_id, user_id, permission, accepted, created_at) VALUES (?, ?, ?, 1, ${since})`, listId, user.id, permission,
);
const row = (id) => get('SELECT * FROM tasks_tasks WHERE id = ?', id);
const say = (user, name, args) => tools.find((t) => t.name === name).handler({ ...user, via: null }, args)
  .content.map((c) => c.text).join('\n');
const refused = (fn) => {
  try { fn(); } catch (err) { return err; }
  return null;
};

test('a list handed over leaves its public page off, to an editor before a viewer', () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const cid = person('Cid');
  const list = newList(ana, 'Family');
  share(list, cid, 'view', "datetime('now', '-2 days')");
  share(list, bob, 'edit');
  const { url } = openPublic(ana.id, list);
  const token = new URL(url).searchParams.get('p');
  assert.equal(publicView(token).list.owner, 'Ana');
  assert.deepEqual(store.handOverSharedLists(ana.id), [list]);
  const after = get('SELECT owner_id, public_token, public_since FROM lists WHERE id = ?', list);
  assert.equal(after.owner_id, bob.id, 'the editor, though the viewer had it longer');
  assert.equal(after.public_token, null);
  assert.equal(after.public_since, null);
  assert.equal(refused(() => publicView(token))?.status, 404, 'the old link opens nothing');
});

test('an owner without a name shown is no name on the page, never their username', () => {
  const ana = person('Ana');
  run("UPDATE users SET display_name = '' WHERE id = ?", ana.id);
  const list = newList(ana, 'Garden');
  const { url } = openPublic(ana.id, list);
  assert.equal(publicView(new URL(url).searchParams.get('p')).list.owner, null);
});

test('the dialog reads the page without turning it on', () => {
  const ana = person('Ana');
  const list = newList(ana, 'Off');
  assert.equal(readPublic(ana.id, list).url, null);
  assert.equal(get('SELECT public_token FROM lists WHERE id = ?', list).public_token, null);
  const { url } = openPublic(ana.id, list);
  assert.equal(readPublic(ana.id, list).url, url);
  const bob = person('Bob');
  share(list, bob);
  assert.equal(refused(() => readPublic(bob.id, list))?.status, 403, 'only its owner reads it');
});

test('the suite’s page rules, in Tasks too: a name that is the username, a switched-off owner', () => {
  const ana = person('Ana');
  // The name an account gets when it gives none: its username. Not one of theirs to show.
  run('UPDATE users SET display_name = username WHERE id = ?', ana.id);
  const list = newList(ana, 'Shelf');
  const token = new URL(openPublic(ana.id, list).url).searchParams.get('p');
  assert.equal(publicView(token).list.owner, null);
  run("UPDATE users SET disabled_at = '2026-11-13T10:00:00Z' WHERE id = ?", ana.id);
  assert.equal(refused(() => publicView(token))?.status, 404, 'switched off: as if it were off');
  run('UPDATE users SET disabled_at = NULL WHERE id = ?', ana.id);
  assert.equal(publicView(token).list.name, 'Shelf', 'switched on again: the same link');
});

test('the agenda ranks priority high, medium, low, none', () => {
  const ana = person('Ana');
  const list = newList(ana, 'Work');
  const day = store.todayStr(1);
  for (const priority of ['low', 'none', 'high', 'medium']) store.createTask(list, ana.id, { title: priority, priority, due_date: day });
  const { upcoming } = store.getAgenda(ana.id, 7);
  assert.deepEqual(upcoming.map((t) => t.title), ['high', 'medium', 'low', 'none']);
});

test('opening My Day a day ahead moves no one else’s marks', () => {
  const ana = person('Ana', { tz: 'Pacific/Pago_Pago' });   // UTC−11
  const ken = person('Ken', { tz: 'Pacific/Kiritimati' });  // UTC+14
  const list = newList(ana, 'Home');
  share(list, ken);
  const anaToday = todayIn('Pacific/Pago_Pago');
  const kenToday = todayIn('Pacific/Kiritimati');
  assert.ok(anaToday < kenToday);
  const today = store.createTask(list, ana.id, { title: 'Water the plants' });
  run('UPDATE tasks_tasks SET my_day_date = ? WHERE id = ?', anaToday, today.id);
  const old = store.createTask(list, ana.id, { title: 'From before' });
  run("UPDATE tasks_tasks SET my_day_date = '2020-01-01' WHERE id = ?", old.id);
  const kens = inZoneOf(ken, () => store.getMyDay(ken.id));
  assert.equal(row(today.id).my_day_date, anaToday, 'Ana’s mark keeps Ana’s today');
  assert.equal(row(old.id).my_day_date, anaToday, 'an old one moves to the owner’s today, not to Ken’s');
  assert.deepEqual(kens.my_day.map((t) => [t.title, t.my_day]).sort(), [['From before', true], ['Water the plants', true]],
    'and for Ken they are in My Day, as his sidebar counts them');
  const anas = inZoneOf(ana, () => store.getMyDay(ana.id));
  assert.equal(anas.my_day.length, 2);
  // Where the list doesn't carry over, an old mark goes, by the owner's day too.
  run('UPDATE lists SET settings = ? WHERE id = ?', JSON.stringify({ carry_over: false }), list);
  run("UPDATE tasks_tasks SET my_day_date = '2020-01-01' WHERE id = ?", old.id);
  const again = inZoneOf(ken, () => store.getMyDay(ken.id));
  assert.equal(row(old.id).my_day_date, null);
  assert.equal(row(today.id).my_day_date, anaToday, 'the owner’s today stays');
  assert.deepEqual(again.my_day.map((t) => t.title), [], 'and is not Ken’s today where the list doesn’t carry over');
});

test('update_task with a category moves or copies into the destination, and «moving» where it is changes nothing', () => {
  const ana = person('Ana');
  const from = newList(ana, 'Origen', { group_by_item_category: true });
  const to = newList(ana, 'Destino', { group_by_item_category: true });
  const bread = store.createTask(from, ana.id, { title: 'Pan' });
  store.createTask(from, ana.id, { title: 'Leche' });
  const moved = say(ana, 'update_task', { task_ref: String(bread.id), move_to_list: 'Destino', category: 'Panadería' });
  assert.match(moved, /^Updated:/);
  const section = get('SELECT * FROM item_categories WHERE id = ?', row(bread.id).item_category_id);
  assert.equal(row(bread.id).list_id, to);
  assert.equal(section.list_id, to);
  assert.equal(section.name, 'Panadería');
  const milk = all('SELECT id FROM tasks_tasks WHERE list_id = ? AND title = ?', from, 'Leche')[0].id;
  say(ana, 'update_task', { task_ref: String(milk), move_to_list: 'Destino', copy: true, category: 'Lácteos' });
  const copy = get("SELECT * FROM tasks_tasks WHERE list_id = ? AND title = 'Leche'", to);
  assert.ok(copy, 'the copy is there');
  assert.equal(get('SELECT list_id FROM item_categories WHERE id = ?', copy.item_category_id).list_id, to);

  const first = store.createTask(to, ana.id, { title: 'Huevos' });
  store.createTask(to, ana.id, { title: 'Azúcar' });
  const before = row(first.id);
  say(ana, 'update_task', { task_ref: String(first.id), move_to_list: 'Destino' });
  const now = row(first.id);
  assert.equal(now.list_number, before.list_number, 'its #N stays');
  assert.equal(now.sort_order, before.sort_order, 'and its place');
});

test('titles, list and group names and section names have their ceilings everywhere', () => {
  const ana = person('Ana');
  const list = newList(ana, 'Long');
  const task = store.createTask(list, ana.id, { title: 'Short' });
  assert.equal(refused(() => store.updateTask(task.id, ana.id, { title: 'x'.repeat(501) }))?.code, 'field_too_long');
  assert.equal(row(task.id).title, 'Short');
  assert.match(refused(() => say(ana, 'create_list', { name: 'x'.repeat(81) }))?.message ?? '', /80/);
  assert.match(refused(() => say(ana, 'create_list', { name: 'Fine', group: 'g'.repeat(81) }))?.message ?? '', /80/);
  store.createItemCategory(list, { name: 'Fruit' });
  assert.match(refused(() => say(ana, 'manage_item_category', { list: 'Long', action: 'rename', name: 'Fruit', new_name: '   ' }))?.message ?? '', /1 and 60/);
  assert.equal(get("SELECT COUNT(*) AS n FROM item_categories WHERE list_id = ? AND name = 'Fruit'", list).n, 1);
});

test('create_list with a template that doesn’t exist leaves no group behind', () => {
  const ana = person('Ana');
  const before = get('SELECT COUNT(*) AS n FROM list_groups WHERE user_id = ?', ana.id).n;
  assert.ok(refused(() => say(ana, 'create_list', { name: 'X', group: 'Grupo nuevo', template: 'no existe' })));
  assert.equal(get('SELECT COUNT(*) AS n FROM list_groups WHERE user_id = ?', ana.id).n, before);
  assert.equal(get("SELECT COUNT(*) AS n FROM lists WHERE owner_id = ? AND name = 'X'", ana.id).n, 0);
  assert.match(say(ana, 'create_list', { name: 'Y', group: 'Grupo nuevo' }), /in Grupo nuevo/);
});

test('a reminder too late for anyone, in a list with reminders off, is not read again', async () => {
  const ana = person('Ana');
  const list = newList(ana, 'Silent', { show_reminders: false });
  const old = store.createTask(list, ana.id, { title: 'January' });
  const soon = store.createTask(list, ana.id, { title: 'Just now' });
  const now = new Date();
  run('UPDATE tasks_tasks SET remind_at = ? WHERE id = ?', new Date(now - 30 * 24 * 3600e3).toISOString(), old.id);
  run('UPDATE tasks_tasks SET remind_at = ? WHERE id = ?', new Date(now - 60e3).toISOString(), soon.id);
  await sendDueReminders(now);
  assert.ok(row(old.id).reminded_at, 'the old one is marked gone');
  assert.equal(row(soon.id).reminded_at, null, 'the recent one waits, in case its list turns reminders on');
});

test('names in any alphabet have a key, and a section of that name is one', () => {
  assert.equal(norm('Молоко'), 'молоко');
  assert.equal(itemKey('牛乳'), '牛乳');
  assert.ok(norm('🍞'));
  assert.equal(norm('Café  Molido!'), 'cafe molido', 'Latin keys as before');
  const ana = person('Ana');
  const list = newList(ana, 'Покупки');
  const first = store.createItemCategory(list, { name: 'Молочные' });
  const second = store.createItemCategory(list, { name: 'Молочные' });
  assert.equal(first.id, second.id);
  assert.equal(store.findItemCategory(list, 'молочные', { exact: true })?.id, first.id);
});

test('the API takes only days the calendar has, the same ones an assistant can give', () => {
  const code = (fn) => refused(fn)?.code ?? null;
  // In the years the suite takes (isoDate): the API and an assistant's dates alike.
  for (const day of ['2026-02-28', '2028-02-29', '1900-01-01', '2200-12-31']) {
    assert.equal(dateOrNull(day), day);
    assert.equal(parseDueDate(day), day);
  }
  assert.equal(dateOrNull('2026-02-28T10:00:00Z'), '2026-02-28', 'a timestamp is cut to its day');
  // Refused by both, never rolled over to another day: `field_invalid` from the API, as before.
  for (const day of ['2026-02-31', '2027-02-29', '2026-13-01', '2026-00-10', '1899-12-31', '2201-01-01']) {
    assert.equal(code(() => dateOrNull(day)), 'field_invalid', day);
    assert.match(refused(() => parseDueDate(day))?.message ?? '', /doesn't exist/, day);
  }
  // Not shaped like a date: `date_format`, the code the web has always had a sentence for.
  for (const value of ['2026-2-3', 'tomorrow', 20260203]) assert.equal(code(() => dateOrNull(value)), 'date_format', String(value));
  // Through the assistant's tools nothing is written with one.
  const ana = person('Ana');
  const list = newList(ana, 'Fechas');
  const due = store.createTask(list, ana.id, { title: 'Con fecha', due_date: '2026-03-01' });
  assert.match(refused(() => say(ana, 'add_task', { list: 'Fechas', title: 'Nunca', due_date: '2026-02-31' }))?.message ?? '', /doesn't exist/);
  assert.match(refused(() => say(ana, 'update_task', { task_ref: String(due.id), due_date: '2026-02-31' }))?.message ?? '', /doesn't exist/);
  assert.equal(row(due.id).due_date, '2026-03-01');
  assert.equal(get('SELECT COUNT(*) AS n FROM tasks_tasks WHERE list_id = ?', list).n, 1);
});

test('a list saved with the old single switch for My Day and Important still reads it, and is answered with the two', () => {
  const off = normalizeSettings('{"in_smart_views":false}');
  assert.equal(off.in_my_day, false);
  assert.equal(off.in_important, false);
  const touched = normalizeSettings('{"in_smart_views":false,"in_important":true}');
  assert.equal(touched.in_my_day, false);
  assert.equal(touched.in_important, true, 'a new switch, once touched, rules');
  assert.equal(normalizeSettings('{"in_smart_views":true,"in_my_day":false}').in_important, true);
  for (const read of [off, touched, normalizeSettings('{}'), normalizeSettings(null)]) assert.ok(!('in_smart_views' in read));
});

test('someone’s own copy brings no offers by email; the whole install’s keeps them', () => {
  const ana = person('Ana');
  const list = newList(ana, 'Offered');
  const offer = (email) => Number(run("INSERT INTO tasks_address_offers (list_id, email, permission, created_at) VALUES (?, ?, 'edit', '2026-11-01T00:00:00Z')",
    list, email).lastInsertRowid);
  const mine = [offer('a@example.com'), offer('b@example.com')];
  TASKS_DATA.after({ rows: (table) => (table === 'tasks_address_offers' ? mine : []), mode: 'account', user: ana });
  assert.equal(get('SELECT COUNT(*) AS n FROM tasks_address_offers WHERE list_id = ?', list).n, 0);
  const theirs = [offer('c@example.com')];
  TASKS_DATA.after({ rows: (table) => (table === 'tasks_address_offers' ? theirs : []), mode: 'install', user: null });
  assert.equal(get('SELECT COUNT(*) AS n FROM tasks_address_offers WHERE list_id = ?', list).n, 1);
});

test('the workspace costs the same few statements however many lists', () => {
  const ana = person('Ana');
  const bob = person('Bob');
  const count = () => {
    let n = 0;
    const real = suite.database.db.prepare;
    suite.database.db.prepare = function counted(...args) { n += 1; return real.apply(this, args); };
    try { store.getWorkspace(ana.id); } finally { suite.database.db.prepare = real; }
    return n;
  };
  for (let i = 0; i < 3; i += 1) share(newList(bob, `Theirs ${i}`), ana);
  for (let i = 0; i < 3; i += 1) store.createTask(newList(ana, `Mine ${i}`), ana.id, { title: 'one' });
  const few = count();
  const seeded = store.getSummary(ana.id);
  for (let i = 0; i < 20; i += 1) share(newList(bob, `More ${i}`), ana);
  for (let i = 0; i < 20; i += 1) store.createTask(newList(ana, `More mine ${i}`), ana.id, { title: 'one' });
  assert.equal(count(), few, `${few} statements with 6 lists, the same with 46`);
  assert.ok(few > 0 && few < 30, `${few} statements`);
  const summary = store.getSummary(ana.id);
  assert.equal(summary.lists.length, seeded.lists.length + 40);
  assert.equal(summary.total_pending, seeded.total_pending + 20);
  assert.equal(summary.lists.find((l) => l.name === 'More mine 3')?.pending, 1);
});

test('a shopping list keeps amounts, and the assistant hears when a list doesn’t', () => {
  assert.equal(SHOPPING_SETTINGS.show_quantities, true);
  const ana = person('Ana');
  const shopping = all("SELECT settings FROM lists WHERE owner_id = ? AND icon = '🛒'", ana.id)[0];
  if (shopping) assert.equal(JSON.parse(shopping.settings).show_quantities, true, 'the one a new account gets');
  newList(ana, 'Plain');
  const lost = say(ana, 'add_tasks', { list: 'Plain', items: [{ title: 'Prawns', quantity: 500, unit: 'g' }, { title: 'Mussels' }] });
  assert.match(lost, /doesn't keep quantities/);
  const one = say(ana, 'add_task', { list: 'Plain', title: 'Stock', quantity: 1, unit: 'l' });
  assert.match(one, /doesn't keep quantities/);
  newList(ana, 'Groceries', { show_quantities: true });
  const kept = say(ana, 'add_tasks', { list: 'Groceries', items: [{ title: 'Ham', quantity: 200, unit: 'g' }] });
  assert.doesNotMatch(kept, /doesn't keep quantities/);
  assert.match(kept, /Ham \(200/);
  assert.doesNotMatch(say(ana, 'add_tasks', { list: 'Plain', titles: ['Bread'] }), /quantities/, 'nothing said when nothing was lost');
});
