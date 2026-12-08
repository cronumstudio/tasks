/**
 * "Paste your list", its reader alone (public/js/import/paste.js): the marks lists are written with
 * taken off, ticked and crossed-out lines done, headings kept apart, amounts read only in a list that
 * keeps them and only in its units, a list written on one line of a message, and the order items are
 * sent in. That the items reach a real Tasks, each in its section, is test/import-paste-flow.test.js.
 *
 *   node --test test/import-paste.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readPasted, lineOf, amountIn, unitFor, itemKey, looksLikeShopping, planFor, addPlanned, MAX_ITEMS,
} from '../public/js/import/paste.js';

const EN = { show_quantities: true, units: ['pc', 'g', 'kg', 'ml', 'l', 'pack', 'can', 'jar'] };
const ES = { show_quantities: true, units: ['ud', 'g', 'kg', 'ml', 'l', 'paq', 'lata', 'bote'] };
const DE = { show_quantities: true, units: ['Stk', 'g', 'kg', 'ml', 'l', 'Pkg', 'Dose', 'Glas'] };
const PLAIN = { show_quantities: false, units: EN.units };
const titles = (text, settings) => readPasted(text, settings).items.map((item) => item.title);
const lines = (...parts) => parts.join(String.fromCharCode(10));

test('the marks lists are written with go, and a ticked box or a crossed-out line is done', () => {
  assert.deepEqual(lineOf('- Milk'), { text: 'Milk', done: false, heading: false });
  assert.deepEqual(lineOf('• Milk'), { text: 'Milk', done: false, heading: false });
  assert.deepEqual(lineOf('* Milk'), { text: 'Milk', done: false, heading: false });
  assert.deepEqual(lineOf('1. Milk'), { text: 'Milk', done: false, heading: false });
  assert.deepEqual(lineOf('12) Milk'), { text: 'Milk', done: false, heading: false });
  assert.deepEqual(lineOf('[ ] Milk'), { text: 'Milk', done: false, heading: false });
  assert.deepEqual(lineOf('- [ ] Milk'), { text: 'Milk', done: false, heading: false });
  assert.deepEqual(lineOf('- [x] Milk'), { text: 'Milk', done: true, heading: false });
  assert.deepEqual(lineOf('[X] 2. Milk'), { text: 'Milk', done: true, heading: false });
  assert.deepEqual(lineOf('☐ Milk'), { text: 'Milk', done: false, heading: false });
  assert.deepEqual(lineOf('☑ Milk'), { text: 'Milk', done: true, heading: false });
  assert.deepEqual(lineOf('✅ Milk'), { text: 'Milk', done: true, heading: false });
  assert.deepEqual(lineOf('✓ Milk'), { text: 'Milk', done: true, heading: false });
  assert.deepEqual(lineOf('~~Milk~~'), { text: 'Milk', done: true, heading: false });
  assert.deepEqual(lineOf('- ~Milk~'), { text: 'Milk', done: true, heading: false });
  assert.deepEqual(lineOf('**Milk**'), { text: 'Milk', done: false, heading: false });
  // A decimal is not a number in a list, nor is a dash stuck to a word.
  assert.equal(lineOf('1.5 kg potatoes').text, '1.5 kg potatoes');
  assert.equal(lineOf('-5 degrees').text, '-5 degrees');
  // An emoji made of several joined keeps its joins.
  assert.equal(lineOf('- 👨\u{200D}👩\u{200D}👧 family pack').text, '👨\u{200D}👩\u{200D}👧 family pack');
});

test('a heading is kept apart: "# …", or a short line that ends in a colon', () => {
  assert.deepEqual(lineOf('# Groceries'), { text: 'Groceries', done: false, heading: true });
  assert.deepEqual(lineOf('Groceries:'), { text: 'Groceries', done: false, heading: true });
  assert.deepEqual(lineOf('**Fruit**:'), { text: 'Fruit', done: false, heading: true });
  assert.deepEqual(lineOf('**Fruit:**'), { text: 'Fruit', done: false, heading: true });
  assert.equal(lineOf('Note: ask about the tap').heading, false);
  assert.equal(lineOf('#1 priority').heading, false);
});

test('a list unit is found however it is written: case, plural, another of the five languages', () => {
  assert.equal(unitFor('KG', EN.units), 'kg');
  assert.equal(unitFor('kgs', EN.units), 'kg');
  assert.equal(unitFor('kilos', ES.units), 'kg');
  assert.equal(unitFor('gr', ES.units), 'g');
  assert.equal(unitFor('grams', ES.units), 'g');
  assert.equal(unitFor('latas', ES.units), 'lata');
  assert.equal(unitFor('cans', ES.units), 'lata');
  assert.equal(unitFor('Dosen', DE.units), 'Dose');
  assert.equal(unitFor('tins', DE.units), 'Dose');
  assert.equal(unitFor('packs', EN.units), 'pack');
  assert.equal(unitFor('paquetes', ES.units), 'paq');
  assert.equal(unitFor('uds.', ES.units), 'ud');
  assert.equal(unitFor('lattine', ['pz', 'lattina']), 'lattina');
  assert.equal(unitFor('vasetti', ['pz', 'vasetto']), 'vasetto');
  // A word no unit of the list stands for is no unit, even one that is elsewhere.
  assert.equal(unitFor('bottles', EN.units), null);
  assert.equal(unitFor('red', EN.units), null);
  assert.equal(unitFor('kg', []), null);
});

test('an amount is read from the start of a line or from its end, in the list’s units', () => {
  assert.deepEqual(amountIn('2 kg tomatoes', EN.units), { title: 'tomatoes', quantity: 2, unit: 'kg' });
  assert.deepEqual(amountIn('2kg tomatoes', EN.units), { title: 'tomatoes', quantity: 2, unit: 'kg' });
  assert.deepEqual(amountIn('500 g of ham', EN.units), { title: 'ham', quantity: 500, unit: 'g' });
  assert.deepEqual(amountIn('1,5 kg de patatas', ES.units), { title: 'patatas', quantity: 1.5, unit: 'kg' });
  assert.deepEqual(amountIn("1 l d'eau", EN.units), { title: 'eau', quantity: 1, unit: 'l' });
  assert.deepEqual(amountIn('2 latas de sardinas', ES.units), { title: 'sardinas', quantity: 2, unit: 'lata' });
  assert.deepEqual(amountIn('½ l cream', EN.units), { title: 'cream', quantity: 0.5, unit: 'l' });
  assert.deepEqual(amountIn('1/2 kg ham', EN.units), { title: 'ham', quantity: 0.5, unit: 'kg' });
  assert.deepEqual(amountIn('3 × eggs', EN.units), { title: 'eggs', quantity: 3, unit: null });
  assert.deepEqual(amountIn('3x eggs', EN.units), { title: 'eggs', quantity: 3, unit: null });
  assert.deepEqual(amountIn('3 eggs', EN.units), { title: 'eggs', quantity: 3, unit: null });
  assert.deepEqual(amountIn('Milk x3', EN.units), { title: 'Milk', quantity: 3, unit: null });
  assert.deepEqual(amountIn('Milk x 3', EN.units), { title: 'Milk', quantity: 3, unit: null });
  assert.deepEqual(amountIn('Milk ×3', EN.units), { title: 'Milk', quantity: 3, unit: null });
  assert.deepEqual(amountIn('Milk 3x', EN.units), { title: 'Milk', quantity: 3, unit: null });
  assert.deepEqual(amountIn('eggs (6)', EN.units), { title: 'eggs', quantity: 6, unit: null });
  assert.deepEqual(amountIn('tomatoes 2 kg', EN.units), { title: 'tomatoes', quantity: 2, unit: 'kg' });
  assert.deepEqual(amountIn('flour - 1 kg', EN.units), { title: 'flour', quantity: 1, unit: 'kg' });
  assert.deepEqual(amountIn('Coca-Cola 2 l', EN.units), { title: 'Coca-Cola', quantity: 2, unit: 'l' });
  // A word after the number that is no unit of the list stays in the title, as in the add field.
  assert.deepEqual(amountIn('2 bottles of wine', EN.units), { title: 'bottles of wine', quantity: 2, unit: null });
  assert.deepEqual(amountIn('3 large eggs', EN.units), { title: 'large eggs', quantity: 3, unit: null });
  // Stuck to the number and no unit, it is a name: no amount at all.
  assert.deepEqual(amountIn('4K TV', EN.units), { title: '4K TV' });
  assert.deepEqual(amountIn('Vitamin B12', EN.units), { title: 'Vitamin B12' });
  assert.deepEqual(amountIn('Bread', EN.units), { title: 'Bread' });
});

test('each line is an item, in order; amounts only where the list keeps them', () => {
  const text = lines(
    'Groceries:',
    '- 2 kg tomatoes',
    '• Milk x3',
    '',
    '   ',
    '3 × eggs',
    '- [x] Bread',
    '---',
    '1. Call the plumber',
  );
  assert.deepEqual(readPasted(text, EN), {
    items: [
      { title: 'Groceries', quantity: null, unit: null, done: false, heading: true },
      { title: 'tomatoes', quantity: 2, unit: 'kg', done: false, heading: false },
      // No unit written: the list's first, as the add field and the server give it.
      { title: 'Milk', quantity: 3, unit: 'pc', done: false, heading: false },
      { title: 'eggs', quantity: 3, unit: 'pc', done: false, heading: false },
      { title: 'Bread', quantity: null, unit: null, done: true, heading: false },
      { title: 'Call the plumber', quantity: null, unit: null, done: false, heading: false },
    ],
    more: 0,
  });
  // A list that keeps no amounts gets each line as it is: the amount stays in the title.
  assert.deepEqual(titles(text, PLAIN), ['Groceries', '2 kg tomatoes', 'Milk x3', '3 × eggs', 'Bread', 'Call the plumber']);
  // The same items in the same order whatever the list: only their amounts change.
  assert.equal(readPasted(text, PLAIN).items.length, readPasted(text, EN).items.length);
  // Windows' line ends and a long title cut to what a task takes.
  assert.deepEqual(titles('Milk\r\nBread\rEggs', PLAIN), ['Milk', 'Bread', 'Eggs']);
  const long = readPasted('x'.repeat(800), PLAIN).items[0].title;
  assert.equal(long.length, 500);
  assert.ok(long.endsWith('…'));
});

test('one line of a message with three or more short parts between commas is a list', () => {
  assert.deepEqual(titles('milk, bread, eggs', PLAIN), ['milk', 'bread', 'eggs']);
  assert.deepEqual(readPasted('Need: milk, 2 kg tomatoes, eggs.', EN).items, [
    { title: 'Need', quantity: null, unit: null, done: false, heading: true },
    { title: 'milk', quantity: null, unit: null, done: false, heading: false },
    { title: 'tomatoes', quantity: 2, unit: 'kg', done: false, heading: false },
    { title: 'eggs', quantity: null, unit: null, done: false, heading: false },
  ]);
  // Two parts, a long part, or several lines: a sentence, left whole.
  assert.deepEqual(titles('Call Ana, ask about the tap', PLAIN), ['Call Ana, ask about the tap']);
  assert.deepEqual(titles('Book the table, then call everyone who said they would come, and pay', PLAIN).length, 1);
  assert.deepEqual(titles(lines('milk, bread, eggs', 'butter'), PLAIN), ['milk, bread, eggs', 'butter']);
  // A decimal comma is not a separator.
  assert.deepEqual(titles('1,5 kg potatoes', PLAIN), ['1,5 kg potatoes']);
});

test('what can’t be an item stays out, and past the most a paste brings, it says how many', () => {
  assert.deepEqual(readPasted('', EN), { items: [], more: 0 });
  assert.deepEqual(titles(lines('---', '***', '•', '- [ ]', '☑'), PLAIN), []);
  const many = Array.from({ length: MAX_ITEMS + 7 }, (_, i) => `Item ${i + 1}`).join(String.fromCharCode(10));
  const read = readPasted(many, PLAIN);
  assert.equal(read.items.length, MAX_ITEMS);
  assert.equal(read.more, 7);
  assert.equal(read.items.at(-1).title, `Item ${MAX_ITEMS}`);
});

test('a paste looks like the shopping when half its items carry an amount', () => {
  assert.equal(looksLikeShopping(lines('2 kg tomatoes', 'Milk x3', 'Bread', '500 g ham')), true);
  assert.equal(looksLikeShopping(lines('Leche', '2 latas de sardinas', '1 docena de huevos', 'Pan')), true);
  assert.equal(looksLikeShopping(lines('Call Ana', 'Fix the roof', 'Pay the rent')), false);
  assert.equal(looksLikeShopping('3 eggs'), false);
});

test('titles are compared without case, accents or punctuation', () => {
  assert.equal(itemKey('Café  molido!'), itemKey('cafe molido'));
  assert.equal(itemKey('Tomatoes'), 'tomatoes');
  assert.notEqual(itemKey('Tomatoes'), itemKey('Potatoes'));
});

test('items are sent in the order written, last first where new tasks go on top, and again from where it stopped', async () => {
  const { items } = readPasted(lines('- 2 kg tomatoes', '- [x] Bread', 'Heading:', 'Milk x3'), EN);
  const bottom = planFor({ id: 7, settings: {} }, items, [3, 0, 1], 'paste-0123456789abcdef');
  assert.deepEqual(bottom.queue, [0, 1, 3]);
  const top = planFor({ id: 7, settings: { new_task_position: 'top' } }, items, [3, 0, 1], 'paste-0123456789abcdef');
  assert.deepEqual(top.queue, [3, 1, 0]);

  const sent = [];
  let failOnce = true;
  const call = async (method, route, body) => {
    sent.push({ method, route, body });
    if (method === 'POST' && body.title === 'Milk' && failOnce) {
      failOnce = false;
      throw new Error('offline');
    }
    return method === 'POST' ? { id: sent.length, done: false, item_category_id: body.title === 'tomatoes' ? 3 : null } : {};
  };
  const progress = [];
  await assert.rejects(addPlanned(bottom, call, (done, total) => progress.push(`${done}/${total}`)));
  assert.equal(bottom.next, 2);
  await addPlanned(bottom, call, (done, total) => progress.push(`${done}/${total}`));
  assert.equal(bottom.next, 3);
  assert.equal(bottom.sorted, 1);
  assert.deepEqual(progress, ['0/3', '1/3', '2/3', '2/3']);
  assert.deepEqual(sent.map(({ method, route }) => `${method} ${route}`), [
    'POST /api/lists/7/tasks', 'POST /api/lists/7/tasks', 'PATCH /api/tasks/2', 'POST /api/lists/7/tasks', 'POST /api/lists/7/tasks',
  ]);
  assert.deepEqual(sent[0].body, { title: 'tomatoes', quantity: 2, unit: 'kg', client_ref: 'paste-0123456789abcdef-0' });
  assert.deepEqual(sent[2].body, { done: true });
  // The item that failed goes again under the same client_ref: the server makes it once.
  assert.equal(sent[3].body.client_ref, sent[4].body.client_ref);
  assert.match(sent[4].body.client_ref, /^[\w-]{8,64}$/);
});
