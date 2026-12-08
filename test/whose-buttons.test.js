/**
 * Whose it is, as the page says it:
 * the delete buttons stay for everyone who edits a list, and pressed by someone who may not they
 * say whom to ask; a refusal to change or share a list names its owner; the copy offered says it
 * goes without its files. The browser's code run in Node over the kit's fake DOM, with the
 * catalogs the server hands out.
 *
 *   node --test test/whose-buttons.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
// The browser's modules import the web kit from ../suite/: found on disk here.
import '../server/suite/tools/web-resolve.mjs';
import { installFakeDom } from '../server/suite/test/fake-dom.js';
import { catalogsOf } from '../server/suite/tools/i18n.mjs';
import { ROOT } from './checks.js';

installFakeDom();
globalThis.window = globalThis;
const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));
/** What the server answers each request (the catalogs aside): set by each test. */
let answer = () => new Response('{}', { headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, options = {}) => {
  const lang = /\/i18n\/(\w+)\.json/.exec(String(url))?.[1];
  if (lang) {
    return catalogs[lang]
      ? new Response(JSON.stringify(catalogs[lang]), { headers: { 'content-type': 'application/json' } })
      : new Response('{}', { status: 404 });
  }
  return answer(String(url), options);
};

const { state, tellWhose, moveTaskToList } = await import('../public/js/store.js');
const { API } = await import('../public/js/api.js');
const { loadLanguage } = await import('../server/suite/web/i18n.js');
await loadLanguage('es', { remember: false });

const toasts = () => document.body.querySelectorAll('.kit-toast').map((node) => node.textContent);
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });

test('pressing delete on what isn’t yours says whom to ask, the list’s owner', () => {
  state.lists = [{ id: 7, name: 'Casa', permission: 'edit', owner_id: 1, owner: { id: 1, display_name: 'Ana', username: 'ana' } }];
  tellWhose(7);
  assert.ok(toasts().includes('Esto no es tuyo: pide a Ana que lo quite o lo borre.'), JSON.stringify(toasts()));
});

test('the step ✕, the swipe, "Delete" and the file ✕ are no longer hidden from whoever edits', () => {
  const views = fs.readFileSync(path.join(ROOT, 'public', 'js', 'views.js'), 'utf8');
  assert.doesNotMatch(views, /mayDeleteTask\(task\) && el\(/, 'the step ✕');
  assert.doesNotMatch(views, /left: mayDeleteTask\(task\) \?/, 'the swipe');
  assert.doesNotMatch(views, /editable && mayDeleteTask\(task\)/, '«Borrar» in the detail');
  assert.doesNotMatch(views, /editable && mayRemoveFile\(task, file\) && el\(/, 'the file ✕');
  assert.equal((views.match(/tellWhose\(task\.list_id\)/g) || []).length, 4, 'each says whom to ask');
});

test('a refusal to change or share a list names its owner, in every language', async () => {
  answer = () => json(403, { error: 'not_yours', owner: 'Ana', owner_id: 1, action: 'edit' });
  const edit = await API.updateList(7, { name: 'Mía' }).catch((err) => err);
  assert.equal(edit.message, 'Solo su propietario, Ana, puede modificar la lista.');
  answer = () => json(403, { error: 'not_yours', owner: 'Ana', owner_id: 1, action: 'share' });
  const share = await API.shareList(7, { email: 'x@example.com' }).catch((err) => err);
  assert.equal(share.message, 'Solo su propietario, Ana, puede compartir la lista.');
  answer = () => json(403, { error: 'not_yours', owner: 'Ana', owner_id: 1 });
  const remove = await API.deleteList(7).catch((err) => err);
  assert.equal(remove.message, 'Esto no es tuyo: pide a Ana que lo quite o lo borre.');
  for (const [lang, catalog] of Object.entries(catalogs)) {
    for (const key of ['errors.not_yours_edit', 'errors.not_yours_share']) {
      assert.match(catalog[key] ?? '', /\{owner\}/, `${lang} ${key}`);
    }
  }
});

test('the copy offered of a task with files says it goes without them', async () => {
  state.user = { id: 2, display_name: 'Bob' };
  state.lists = [
    { id: 7, name: 'Casa', permission: 'edit', owner_id: 1, owner: { id: 1, display_name: 'Ana' } },
    { id: 8, name: 'Lo mío', permission: 'owner', owner_id: 2, owner: { id: 2, display_name: 'Bob' } },
  ];
  state.tasks = [{ id: 30, list_id: 7, title: 'Con foto', files: [{ id: 1, name: 'foto.png' }] }];
  answer = () => json(403, { error: 'not_yours', owner: 'Ana', owner_id: 1, copy: true, hint: 'copy' });
  const moved = moveTaskToList(30, 8);
  await settle();
  const dialog = document.body.querySelector('.kit-dialog') ?? document.body;
  assert.match(dialog.textContent, /sin sus archivos/, dialog.textContent.slice(0, 300));
  // Said no to: nothing moves.
  const cancel = document.body.querySelectorAll('button').find((b) => /Cancelar/.test(b.textContent));
  cancel?.dispatch('click');
  assert.equal(await moved, false);
});
