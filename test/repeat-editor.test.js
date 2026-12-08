/**
 * The detail's Repeat (public/js/views.js repeatSection): each change builds on the last one, not on
 * the rule it was drawn with. While the number of "every 2 weeks" keeps the cursor, the detail isn't
 * drawn again (renderDetail waits for the field to be left), and ticking a day then saved it over
 * "every 1" (seen on 1.152.0). Here the section is never drawn again either: each
 * change is read from what it sends the server. The browser's code run in Node over the kit's fake
 * DOM, with the catalogs the server hands out.
 *
 *   node --test test/repeat-editor.test.js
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
const proto = Object.getPrototypeOf(document.createElement('div'));
proto.getBoundingClientRect ??= () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 });
const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));
/** The rules the editor sent, in order. */
const sent = [];
globalThis.fetch = async (url, options = {}) => {
  const lang = /\/i18n\/(\w+)\.json/.exec(String(url))?.[1];
  if (lang) {
    return catalogs[lang]
      ? new Response(JSON.stringify(catalogs[lang]), { headers: { 'content-type': 'application/json' } })
      : new Response('{}', { status: 404 });
  }
  const body = options.body ? JSON.parse(options.body) : null;
  if ((options.method || 'GET') === 'PATCH' && body && 'repeat' in body) sent.push(body.repeat);
  // The server's answer: the task as it was, so nothing drawn changes under the section.
  return new Response(JSON.stringify(task), { headers: { 'content-type': 'application/json' } });
};

const { repeatSection } = await import('../public/js/views.js');
const { state } = await import('../public/js/store.js');
const { loadLanguage } = await import('../server/suite/web/i18n.js');

// A Thursday, so a weekly rule starts on Thursday.
const task = { id: 7, list_id: 1, title: 'Pagar alquiler', done: false, due_date: '2026-11-12', repeat: null };
const settle = () => new Promise((resolve) => { setTimeout(resolve, 20); });
const one = (root, cls) => root.querySelector(`.${cls}`);
const change = (node, value) => { node.value = value; node.dispatch('change'); };

test('every 2 weeks, then a day, then from completion: each change keeps the ones before', async () => {
  await loadLanguage('es', { remember: false });
  state.tasks = [{ ...task }];
  // Drawn once as every 3 weeks (so with its number, as Custom… shows it), and never again.
  const section = repeatSection({ ...task, repeat: { every: 'week', interval: 3, days: [4], from: 'due' } }, true);
  const number = one(section, 'repeat-every').querySelector('input');
  sent.length = 0;

  change(number, '2');
  await settle();
  one(section, 'repeat-days').children[5].dispatch('click');
  await settle();
  one(section, 'repeat-from').children[1].dispatch('click');
  await settle();

  assert.deepEqual(sent.map((r) => [r.interval, r.days, r.from]), [
    [2, [4], 'due'],
    [2, [4, 6], 'due'],
    [2, [4, 6], 'done'],
  ]);
  assert.deepEqual(one(section, 'repeat-days').children.map((chip) => chip.getAttribute('aria-pressed')),
    ['false', 'false', 'false', 'true', 'false', 'true', 'false'], 'the chips show the day ticked without a redraw');
});

test('the last day ticked off stays: a week with no day would never come round', async () => {
  await loadLanguage('es', { remember: false });
  state.tasks = [{ ...task }];
  const section = repeatSection({ ...task, repeat: { every: 'week', interval: 1, days: [4], from: 'due' } }, true);
  sent.length = 0;
  one(section, 'repeat-days').children[3].dispatch('click');
  await settle();
  assert.deepEqual(sent, []);
});
