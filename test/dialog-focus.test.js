/**
 * A dialog for something new opens with the cursor in its name. A kit dialog opens with the focus on
 * the first thing that takes it, its ×: what was typed went nowhere, and Enter closed the dialog.
 * showModal honours `autofocus`; checked on the code, as no browser
 * runs here. A list that already exists opens as before: on a phone it would bring up the keyboard.
 * And what is typed in one isn't thrown away by a tap outside or Escape.
 *
 *   npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const modals = readFileSync(new URL('../public/js/modals.js', import.meta.url), 'utf8');

test('deleting a list or a group no longer warns it can\'t be undone: they go to the Trash, with Undo', () => {
  for (const lang of ['en', 'es', 'de', 'fr', 'it']) {
    const texts = JSON.parse(readFileSync(new URL(`../public/i18n/${lang}.json`, import.meta.url), 'utf8'));
    assert.ok(texts['modals.listMenu.trashed'], lang);
    assert.ok(texts['modals.group.trashed'], lang);
    assert.equal(texts['modals.listMenu.deleteDetail'], undefined, lang);
    assert.equal(texts['modals.group.deleteDetail'], undefined, lang);
  }
  // The Undo is the kit's (undoToast): its word and its time, the same in every module.
  assert.match(modals, /undoToast\(t\('modals\.listMenu\.trashed', \{ name: list\.name \}\), async \(\) => \{/);
  assert.match(modals, /undoToast\(t\('modals\.group\.trashed', \{ name: group\.name \}\), async \(\) => \{/);
  assert.doesNotMatch(modals, /common\.undo/);
});

test('New list, new group and Save as template open with the cursor in the name', () => {
  assert.match(modals, /placeholder: t\('modals\.list\.namePlaceholder'\), autofocus: isNew \}/);
  assert.match(modals, /placeholder: t\('modals\.group\.namePlaceholder'\), autofocus: isNew \}/);
  assert.match(modals, /el\('input', \{ value: list\.name, maxlength: 80, autofocus: true \}\)/);
});

test('what is written in a form that waits for its Save isn’t lost to a tap outside or Escape; one that saves itself closes as before', () => {
  // The kit's form dialog keeps what is typed (its keepTyped, on for every form): Tasks' forms are its.
  assert.match(modals, /function openForm\(\{ title, content, submit, onSubmit, onClose = null \}\) \{\n\s+return formDialog\(\{/);
  assert.match(modals, /openForm\(\{\n\s+title: isNew \? t\('modals\.list\.newTitle'\) : t\('modals\.list\.editTitle'\),/);
  assert.match(modals, /openForm\(\{\n\s+title: isNew \? t\('kit\.group\.new'\) : t\('kit\.group\.edit'\),/);
  assert.match(modals, /openForm\(\{\n\s+title: t\('modals\.saveTemplate\.title'\),/);
  // The categories save each change as it is made: a tap outside closes them, as always.
  assert.match(modals, /export function openModal\(\{ title, body, footer, onClose, width \}\) \{\n\s+const \{ dialog, close \} = openDialog\(\{ title, body, footer, width, onClose, parent: modalRoot\(\) \}\);/);
  assert.match(modals, /openModal\(\{ title: t\('modals\.categories\.title', \{ name: list\.name \}\), body \}\)/);
  assert.doesNotMatch(modals, /keepTyped/);
});
