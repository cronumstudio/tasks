/**
 * A list's public page (public/js/shared-page.js) as a visitor sees it, in every state, run in the
 * kit's fake DOM with no catalog (each text shows its key): the bar over it with the way to start
 * one's own, the foot with Cronum's brand, the page that isn't there, the card of a frame its
 * owner's plan doesn't allow, and the page embedded, without the bar and the foot, its links
 * opening outside the frame. What it asks the server, and what each answer draws.
 *
 *   node --test test/shared-page-frame.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installPublicPage } from '../server/suite/test/public-page-dom.js';

const SCRIPT = new URL('../public/js/shared-page.js', import.meta.url);
const page = installPublicPage({ path: '/tasks/shared.html', title: 'Tasks' });
const open = (options) => page.open(SCRIPT, options);

const WORK = 'https://cronumstudio.com/work';
const BAR = '<header class="sp-bar">'
  + `<a aria-label="shared.bar.brand" class="sp-bar__brand" href="${WORK}" rel="noopener">`
  + '<img alt="" height="22" src="icons/favicon.svg?v=2" width="22"></img><span class="sp-bar__name">shared.bar.brand</span></a>'
  + '<span class="sp-bar__pitch">shared.bar.pitch</span>'
  + `<a class="sp-bar__cta" href="${WORK}" rel="noopener">kit.public.startFree</a></header>`;
const FOOT = '<footer class="sp-foot">'
  + '<span class="sp-foot__made"><img alt="" height="18" src="icons/favicon.svg?v=2" width="18"></img>shared.made</span>'
  + `<a class="sp-foot__link" href="${WORK}" rel="noopener">shared.makeYours</a></footer>`;
const GONE = '<div class="sp-gone"><span aria-hidden="true" class="sp-hero__dot"></span>'
  + '<h1>kit.public.goneTitle</h1><p>errors.public_not_found</p></div>';
const REFUSED = '<div class="sp-refused"><img alt="" height="28" src="icons/favicon.svg?v=2" width="28"></img>'
  + '<p>kit.public.cantEmbed</p>'
  + '<a class="sp-foot__link" href="https://work.example/tasks/shared.html?p=a-page-link" rel="noopener" target="_blank">kit.public.openPage</a></div>';

const LIST = {
  list: { name: 'Garden', icon: '🌱', color: '#3aab5c', owner: 'Ana', open_count: 2, done_count: 1 },
  sections: [],
  tasks: [
    { title: 'Plant the beans', important: true, due_date: null, quantity: null, unit: null, section: null, subtasks: [] },
    { title: 'Water the roses', important: false, due_date: null, quantity: null, unit: null, section: null, subtasks: [] },
  ],
  done: [{ title: 'Mow the lawn', completed_at: '2026-11-01T10:00:00.000Z' }],
};
const ok = (body) => ({ status: 200, body });
const opensOutside = (shown) => shown.htmlClass === 'sp-embedded' && shown.head === '<head><base target="_blank"></base></head>';

test('it asks the list by the token of its address, without cookies or a cache', async () => {
  const shown = await open({ answer: ok(LIST), token: 'the token' });
  assert.deepEqual(shown.asked.map((a) => [a.url, a.options]), [
    ['https://work.example/tasks/api/public/the%20token', { credentials: 'omit', cache: 'no-store' }],
  ]);
  assert.equal(shown.busy, false, 'no longer loading');
});

test('there: the bar, the list, the foot; the tab says the list, in its colour', async () => {
  const shown = await open({ answer: ok(LIST) });
  assert.equal(shown.parts.length, 5);
  assert.equal(shown.parts[0], BAR);
  assert.match(shown.parts[1], /^<header class="sp-hero">/);
  assert.match(shown.parts[2], /^<section aria-labelledby="sp-todo" class="sp-section">/);
  assert.match(shown.parts[3], /^<details class="sp-section sp-done">/);
  assert.equal(shown.parts[4], FOOT);
  assert.equal(shown.title, '🌱 Garden');
  assert.equal(shown.page.style.getPropertyValue('--list'), '#3aab5c');
  assert.equal(shown.htmlClass, '');
  assert.equal(shown.head, '<head></head>');
});

test('a list without an icon or a colour: its name alone, the page’s own colour', async () => {
  const shown = await open({ answer: ok({ ...LIST, list: { ...LIST.list, icon: null, color: null }, done: [] }) });
  assert.equal(shown.title, 'Garden');
  assert.equal(shown.page.style.getPropertyValue('--list'), '');
  assert.equal(shown.parts.length, 4, 'nothing done: no fold');
});

test('embedded (`embed=1`, or framed without it): the list alone, asked with embed=1, its links outside the frame', async () => {
  for (const how of [{ embed: true }, { framed: true }]) {
    const shown = await open({ answer: ok(LIST), ...how });
    assert.equal(shown.asked[0].url, 'https://work.example/tasks/api/public/a-page-link?embed=1');
    assert.equal(shown.parts.length, 3);
    assert.match(shown.parts[0], /^<header class="sp-hero">/);
    assert.ok(!shown.html.includes('sp-bar') && !shown.html.includes('sp-foot'), 'no bar, no foot');
    assert.ok(opensOutside(shown));
  }
});

test('not there (404, another 403, no network, a 5xx, an answer that isn’t the list): said as a page that isn’t there', async () => {
  const answers = [
    { status: 404, body: { error: 'public_not_found' } },
    { status: 403, body: { error: 'forbidden' } },
    'offline',
    { status: 503, body: { error: 'unavailable' } },
    { status: 429, body: { error: 'rate_limited' } },
    { status: 200, text: 'not json' },
    ok({ nothing: true }),
  ];
  for (const answer of answers) {
    const shown = await open({ answer });
    assert.deepEqual(shown.parts, [BAR, GONE, FOOT], JSON.stringify(answer));
    assert.equal(shown.title, 'kit.public.goneTitle');
    assert.equal(shown.busy, false);
  }
  const framed = await open({ embed: true });
  assert.deepEqual(framed.parts, [GONE], 'embedded: no bar, no foot');
});

test('framed where the owner’s plan doesn’t embed: the card with the way to the page itself, and the foot', async () => {
  const shown = await open({ embed: true, answer: { status: 403, body: { error: 'embed_not_allowed' } } });
  assert.deepEqual(shown.parts, [REFUSED, FOOT]);
  assert.equal(shown.title, 'Tasks', 'the tab keeps its title');
  assert.ok(opensOutside(shown));
});
