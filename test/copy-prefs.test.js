/**
 * A copy of Tasks' data brings in only Tasks' own preferences (TASKS_PREFS), the ids among them
 * translated. In Cronum Work users.prefs is one row for every module and the host, and each
 * module's copy carries all of it: imported into an account here, it wrote the other modules' keys
 * back as the copy had them. Now they, and the account's language and zone, stay as they are.
 *
 *   npm test (node --test test/copy-prefs.test.js for this alone)
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-copy-prefs-'));
Object.assign(process.env, { DATA_DIR, BASE_URL: 'http://127.0.0.1:1', SECURE_COOKIES: 'false', HOT_RELOAD: 'false' });
const { suite } = await import('../server/platform.js');
const { get, run } = suite.database;
const { TASKS_DATA } = await import('../server/portable.js');

after(() => {
  suite.database.close();
  rmSync(DATA_DIR, { recursive: true, force: true });
});

const portability = suite.portabilityFor(TASKS_DATA, { version: '1.0.0' });
const person = (name, prefs) => {
  const user = suite.accounts.create({ username: name, password: `${name}-secret-1`, email: `${name}@example.com`, displayName: name });
  run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify(prefs), user.id);
  return get('SELECT * FROM users WHERE id = ?', user.id);
};
const prefsOf = (user) => JSON.parse(get('SELECT prefs FROM users WHERE id = ?', user.id).prefs);

test('a copy changes only Tasks’ own preferences of the one row, its ids translated; the rest stays', async () => {
  const ana = person('ana', {});
  const garden = Number(run("INSERT INTO lists (owner_id, name) VALUES (?, 'Garden')", ana.id).lastInsertRowid);
  // Ana's row, as Cronum Work keeps it: Tasks' default list and views, Notes' order, Projects' zoom.
  run('UPDATE users SET prefs = ? WHERE id = ?', JSON.stringify({
    default_list_id: garden, show_agenda_view: false, sort: 'title', gantt_zoom: 'month', lang: 'es', tz: 'Europe/Madrid',
  }), ana.id);
  const file = path.join(DATA_DIR, 'ana.zip');
  await portability.prepareExport({ scope: 'account', userId: ana.id }).write(fs.createWriteStream(file));

  const here = { sort: 'updated', gantt_zoom: 'week', day: { morning: { on: true } }, lang: 'it', tz: 'Europe/Rome' };
  const bea = person('bea', here);
  await portability.applyFile(file, { mode: 'account', user: bea });
  const gardenHere = get("SELECT id FROM lists WHERE owner_id = ? AND name = 'Garden'", bea.id).id;
  const prefs = prefsOf(bea);
  assert.equal(prefs.default_list_id, gardenHere, 'the default list, translated to the one the copy made here');
  assert.equal(prefs.show_agenda_view, false, 'Tasks’ keys, as the copy had them');
  assert.deepEqual([prefs.sort, prefs.gantt_zoom, prefs.day, prefs.lang, prefs.tz], [here.sort, here.gantt_zoom, here.day, 'it', 'Europe/Rome'],
    'the other modules’ keys, the host’s and the account’s language and zone, as they were here');
});
