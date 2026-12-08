/**
 * Emptying the trash asks with the numbers its dialog shows (public/js/modals.js emptyTrashDetail).
 * It listed "Files (1)" and asked about "3 tasks and 2 files": the photo of a task in the trash,
 * which goes with its task and shows as the 📎 of its row, was counted as one more file of the
 * trash. Now the entries are counted as the headings count them, and
 * what goes with them is said apart, as their rows say it. The browser's code run in Node over the
 * kit's fake DOM, with the catalogs the server hands out.
 *
 *   node --test test/trash-question.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';
import { catalogsOf } from '../server/suite/tools/i18n.mjs';
import { ROOT } from './checks.js';

installFakeDom();
globalThis.window = globalThis;
// What the server hands out at /i18n/<lang>.json: the suite's texts with Tasks' over them.
const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));
globalThis.fetch = async (url) => {
  const lang = /\/i18n\/(\w+)\.json/.exec(String(url))?.[1];
  return catalogs[lang]
    ? new Response(JSON.stringify(catalogs[lang]), { headers: { 'content-type': 'application/json' } })
    : new Response('{}', { status: 404 });
};

const { emptyTrashDetail } = await import('../public/js/modals.js');
const { loadLanguage, t } = await import('../server/suite/web/i18n.js');
const plain = (text) => text.replace(/[  ]/g, ' ');

/** The seeded trash: three tasks, one with its photo, and a photo taken off a task that stays. */
const seeded = { groups: [], lists: [], tasks: [{ file_count: 1 }, { file_count: 0 }, {}], files: [{ id: 9 }] };
/** A group thrown away with two lists, five tasks and three files in them. */
const group = { list_count: 2, task_count: 5, file_count: 3 };

test('the seeded trash asks about its 3 tasks and 1 file, and the photo that goes with its task', async () => {
  await loadLanguage('es', { remember: false });
  // What the dialog's headings say of the same trash.
  assert.equal(t('modals.trash.tasksHeading', { n: seeded.tasks.length }), 'Tareas (3)');
  assert.equal(t('modals.trash.filesHeading', { n: seeded.files.length }), 'Archivos (1)');
  assert.equal(plain(emptyTrashDetail(seeded)), 'Se borrarán 3 tareas y 1 archivo para siempre, con lo que tienen dentro: 1 archivo.');
  await loadLanguage('en', { remember: false });
  assert.equal(plain(emptyTrashDetail(seeded)), '3 tasks and 1 file will be deleted for good, with what’s inside them: 1 file.');
});

test('one entry is said in the singular, and with nothing inside nothing more is said', async () => {
  await loadLanguage('es', { remember: false });
  const one = { groups: [], lists: [], tasks: [{ file_count: 0 }], files: [] };
  assert.equal(emptyTrashDetail(one), 'Se borrará 1 tarea para siempre.');
  assert.equal(emptyTrashDetail({ ...one, tasks: [], files: [{}, {}] }), 'Se borrarán 2 archivos para siempre.');
  assert.equal(emptyTrashDetail({ ...one, tasks: [{ file_count: 2 }] }), 'Se borrará 1 tarea para siempre, con lo que tiene dentro: 2 archivos.');
  await loadLanguage('it', { remember: false });
  assert.equal(emptyTrashDetail(one), 'Eliminazione definitiva: 1 attività.');
  assert.equal(emptyTrashDetail({ ...one, tasks: [{}, {}] }), 'Verranno eliminati definitivamente: 2 attività.');
});

test('a group or a list counts as one entry, as under its heading, with what it took said apart', async () => {
  await loadLanguage('es', { remember: false });
  const trash = { groups: [group], lists: [{ task_count: 1, file_count: 0 }], tasks: [{ file_count: 1 }], files: [] };
  assert.equal(plain(emptyTrashDetail({ ...trash, lists: [], tasks: [] })),
    'Se borrará 1 grupo para siempre, con lo que tiene dentro: 2 listas, 5 tareas y 3 archivos.');
  // The group's lists and tasks, the list's task and the task's file: none of them an entry.
  assert.equal(plain(emptyTrashDetail(trash)),
    'Se borrarán 1 grupo, 1 lista y 1 tarea para siempre, con lo que tienen dentro: 2 listas, 6 tareas y 4 archivos.');
  await loadLanguage('de', { remember: false });
  assert.equal(plain(emptyTrashDetail(trash)),
    'Das wird endgültig gelöscht: 1 Gruppe, 1 Liste und 1 Aufgabe. Der Inhalt wird mitgelöscht: 2 Listen, 6 Aufgaben und 4 Dateien.');
});

test('what is in lists shared with the person stays, and the question says so', async () => {
  await loadLanguage('es', { remember: false });
  const own = { groups: [], lists: [], tasks: [{}], files: [] };
  assert.equal(emptyTrashDetail({ ...own, kept: 2 }),
    'Se borrará 1 tarea para siempre. Lo de las listas compartidas contigo se queda: lo vacía su propietario.');
  assert.equal(emptyTrashDetail({ ...own, kept: 0 }), 'Se borrará 1 tarea para siempre.');
});

test('every language fills the question with no key or placeholder left', async () => {
  const trash = { groups: [group], lists: [], tasks: [{ file_count: 1 }, {}], files: [{}], kept: 1 };
  for (const lang of Object.keys(catalogs)) {
    await loadLanguage(lang, { remember: false });
    for (const variant of [trash, { ...trash, groups: [], tasks: [{}], files: [], kept: 0 }]) {
      const said = emptyTrashDetail(variant);
      assert.doesNotMatch(said, /\{\w+\}|modals\.trash\.|kit\.usage\./, `${lang}: ${said}`);
    }
  }
});
