/**
 * Settings › Tasks › Your data › Import: what a copy holds, said before anything changes
 * (public/js/settings.js dataSummary). The server counts a copy by today's table names
 * (suite-core portability.js reads an older copy's under the names they had, `was`), and the
 * summary still read the old ones: a copy with 17 tasks said "no tasks" (seen on
 * Work 0.101.0). The counts here have the shape POST /api/me/import answers in copy.tables.
 * The browser's code run in Node over the kit's fake DOM, with the catalogs the server hands out.
 *
 *   node --test test/data-summary.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';
import { catalogsOf } from '../server/suite/tools/i18n.mjs';
import { TASKS_DATA } from '../server/portable.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
installFakeDom();
globalThis.window = globalThis;
const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));
globalThis.fetch = async (url) => {
  const lang = /\/i18n\/(\w+)\.json/.exec(String(url))?.[1];
  return catalogs[lang]
    ? new Response(JSON.stringify(catalogs[lang]), { headers: { 'content-type': 'application/json' } })
    : new Response('{}', { status: 404 });
};

const { dataSummary } = await import('../public/js/settings.js');
const { loadLanguage } = await import('../server/suite/web/i18n.js');
/** Every table the app declares, with as many rows as given: what a full copy counts. */
const every = (n) => Object.fromEntries(Object.keys(TASKS_DATA.tables).map((name) => [name, n]));

test('a copy counted by today’s names says its tasks', async () => {
  await loadLanguage('es', { remember: false });
  assert.equal(dataSummary({ lists: 5, tasks_tasks: 17, subtasks: 2 }), '5 listas, 17 tareas, 2 subtareas');
  assert.equal(dataSummary({ lists: 3, tasks_tasks: 4, tasks_task_files: 1 }), '3 listas, 4 tareas, 1 adjunto');
  // Every part a full copy has, read from a table the app still declares.
  assert.equal(dataSummary(every(7)), '7 listas, 7 tareas, 7 subtareas, 7 adjuntos');
});

test('counts by the names the tables had still read, and nothing says nothing', async () => {
  await loadLanguage('es', { remember: false });
  assert.equal(dataSummary({ lists: 5, tasks: 17, subtasks: 2, task_files: 3 }), '5 listas, 17 tareas, 2 subtareas, 3 adjuntos');
  assert.equal(dataSummary({}), 'ninguna lista y ninguna tarea');
  await loadLanguage('en', { remember: false });
  assert.match(dataSummary({ lists: 5, tasks_tasks: 17 }), /17 tasks/);
});
