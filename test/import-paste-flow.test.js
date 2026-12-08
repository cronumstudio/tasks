/**
 * "Paste your list" into a real Tasks, as the page does it (public/js/import/paste-page.js): the
 * text read for the list it goes to (paste.js readPasted), then each item sent as the list's add
 * field sends it (planFor, addPlanned: POST /api/lists/:id/tasks, then the ticked ones marked done).
 * In a shopping list the server puts each product in its section and keeps its amount in the list's
 * units, in English and in Spanish; in a list of tasks each line arrives whole; sent again, nothing
 * comes twice; and a list that fills from the top keeps the pasted order. The reader alone is
 * test/import-paste.test.js.
 *
 *   node --test test/import-paste-flow.test.js
 */
import test from 'node:test';
import { startApp, client } from '../server/suite/tools/test-kit.mjs';
import { checks, SERVER, COOKIE_NAME } from './checks.js';
import { readPasted, planFor, addPlanned, itemKey } from '../public/js/import/paste.js';

const lines = (...parts) => parts.join(String.fromCharCode(10));

test('a pasted list into Tasks: sections, amounts, done, nothing twice, the pasted order', (t) => checks(t, async ({ check, started }) => {
  const app = await startApp(SERVER, { prefix: 'tasks-paste-flow-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' } });
  t.after(() => app.stop());
  started('It starts', app.down, app.log);
  const admin = client(app.base, { cookieName: COOKIE_NAME });
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  await admin('POST', '/api/admin/users', { username: 'noa', password: 'noa-secret-1', display_name: 'Noa' });
  const noa = client(app.base, { cookieName: COOKIE_NAME });
  await noa('POST', '/api/auth/login', { username: 'noa', password: 'noa-secret-1' });

  /** The page's requests: the answer's JSON, or an error when the server refuses. */
  const callAs = (lang) => async (method, route, body) => {
    const answer = await noa(method, route, body, { 'Accept-Language': lang });
    if (answer.status >= 300) throw new Error(`${method} ${route}: ${answer.status} ${JSON.stringify(answer.data)}`);
    return answer.data;
  };
  /** What the page does once the person has looked: read for the list, every item but the headings, sent. */
  const paste = async (list, text, { ref, lang = 'en', picked = null } = {}) => {
    const { items } = readPasted(text, list.settings);
    const chosen = picked ?? items.map((_, i) => i).filter((i) => !items[i].heading);
    return addPlanned(planFor(list, items, chosen, ref), callAs(lang));
  };
  const tasksOf = async (list) => {
    const data = (await noa('GET', `/api/lists/${list.id}/tasks`)).data;
    return data.tasks || data;
  };
  const byTitle = (tasks, title) => tasks.find((task) => itemKey(task.title) === itemKey(title));
  const sectionOf = (list, task) => list.item_categories.find((c) => c.id === task?.item_category_id)?.name ?? null;

  // The page and its scripts are there for anyone to load (it asks who is signed in itself).
  const anyone = client(app.base);
  check('The paste page is the import page, with its scripts',
    (await anyone('GET', '/import.html?from=paste')).status === 200
    && (await anyone('GET', '/js/import/paste-page.js')).status === 200
    && (await anyone('GET', '/js/import/paste.js')).status === 200);

  // A shopping list, in English: the supermarket's sections and the catalog's products.
  const made = await noa('POST', '/api/lists', { name: 'Groceries', preset: 'shopping' }, { 'Accept-Language': 'en' });
  check('A shopping list is made, keeping amounts', made.status === 201 && made.data.settings.show_quantities === true, JSON.stringify(made.data.settings));
  const groceries = (await noa('GET', `/api/lists/${made.data.id}`, undefined, { 'Accept-Language': 'en' })).data;
  const shopping = lines(
    'Groceries for Saturday:',
    '- 2 kg tomatoes',
    '- Eggs x12',
    '- [x] Butter',
    '- 250 g grated cheese',
    '- Something for Noa',
  );
  const first = await paste(groceries, shopping, { ref: 'paste-0000000000000001' });
  const tasks = await tasksOf(groceries);
  check('Five items arrived, the heading left out', tasks.length === 5 && !byTitle(tasks, 'Groceries for Saturday'), tasks.map((x) => x.title).join(' | '));
  const tomatoes = byTitle(tasks, 'tomatoes');
  check('"2 kg tomatoes": tomatoes, 2 kg, in Produce',
    tomatoes?.quantity === 2 && tomatoes.unit === 'kg' && sectionOf(groceries, tomatoes) === 'Produce',
    JSON.stringify({ q: tomatoes?.quantity, u: tomatoes?.unit, s: sectionOf(groceries, tomatoes) }));
  const eggs = byTitle(tasks, 'Eggs');
  check('"Eggs x12": twelve, in the list’s first unit, in Dairy & eggs',
    eggs?.quantity === 12 && eggs.unit === groceries.settings.units[0] && sectionOf(groceries, eggs) === 'Dairy & eggs',
    JSON.stringify({ q: eggs?.quantity, u: eggs?.unit, s: sectionOf(groceries, eggs) }));
  const butter = byTitle(tasks, 'Butter');
  check('"[x] Butter": done, in Dairy & eggs', butter?.done === true && sectionOf(groceries, butter) === 'Dairy & eggs',
    JSON.stringify({ done: butter?.done, s: sectionOf(groceries, butter) }));
  const cheese = byTitle(tasks, 'grated cheese');
  check('"250 g grated cheese": 250 g, in Dairy & eggs',
    cheese?.quantity === 250 && cheese.unit === 'g' && sectionOf(groceries, cheese) === 'Dairy & eggs',
    JSON.stringify({ q: cheese?.quantity, u: cheese?.unit, s: sectionOf(groceries, cheese) }));
  const other = byTitle(tasks, 'Something for Noa');
  check('What the catalog doesn’t know arrives without a section', other && other.item_category_id == null && other.quantity == null);
  check('The page is told how many went into a section', first.sorted === 4, String(first.sorted));

  // The same paste sent again (the connection was lost after the server had them): nothing twice.
  await paste(groceries, shopping, { ref: 'paste-0000000000000001' });
  check('Sent again under the same paste, nothing comes twice', (await tasksOf(groceries)).length === 5);

  // In Spanish, a list in Spanish: its units and its sections.
  const hecha = await noa('POST', '/api/lists', { name: 'Compra', preset: 'shopping' }, { 'Accept-Language': 'es' });
  const compra = (await noa('GET', `/api/lists/${hecha.data.id}`, undefined, { 'Accept-Language': 'es' })).data;
  await paste(compra, lines('• 2 latas de sardinas', '• 1,5 kg de patatas', '• Huevos (6)', '☑ Pan'), { ref: 'paste-0000000000000002', lang: 'es' });
  const compras = await tasksOf(compra);
  const sardinas = byTitle(compras, 'sardinas');
  const patatas = byTitle(compras, 'patatas');
  const huevos = byTitle(compras, 'Huevos');
  check('In Spanish: "2 latas de sardinas" is 2 of the list’s "lata"', sardinas?.quantity === 2 && sardinas.unit === 'lata', JSON.stringify({ q: sardinas?.quantity, u: sardinas?.unit }));
  check('…"1,5 kg de patatas" is 1.5 kg, in the list’s produce section',
    patatas?.quantity === 1.5 && patatas.unit === 'kg' && sectionOf(compra, patatas) === 'Frutería',
    JSON.stringify({ q: patatas?.quantity, u: patatas?.unit, s: sectionOf(compra, patatas) }));
  check('…"Huevos (6)" is six, in its dairy section', huevos?.quantity === 6 && sectionOf(compra, huevos) === 'Lácteos y huevos',
    JSON.stringify({ q: huevos?.quantity, s: sectionOf(compra, huevos) }));
  check('…and "☑ Pan" comes done', byTitle(compras, 'Pan')?.done === true);

  // A list of tasks keeps no amounts: each line arrives as it was written, without its marks.
  const chores = (await noa('POST', '/api/lists', { name: 'Chores' })).data;
  await paste(chores, lines('1. Call the plumber', '2. Buy 2 bulbs for the hall', '- [x] Pay the rent'), { ref: 'paste-0000000000000003' });
  const done = await tasksOf(chores);
  check('A list of tasks gets each line whole, its number taken off',
    ['Call the plumber', 'Buy 2 bulbs for the hall', 'Pay the rent'].every((title) => done.some((x) => x.title === title))
    && done.every((x) => x.quantity == null),
    done.map((x) => x.title).join(' | '));
  check('…and the ticked one done', done.find((x) => x.title === 'Pay the rent')?.done === true
    && done.find((x) => x.title === 'Call the plumber')?.done === false);

  // Only what was ticked in the preview: the second item left out.
  const picky = (await noa('POST', '/api/lists', { name: 'Picked' })).data;
  await paste(picky, lines('First', 'Second', 'Third'), { ref: 'paste-0000000000000004', picked: [0, 2] });
  check('Only the items left ticked arrive', (await tasksOf(picky)).map((x) => x.title).sort().join(',') === 'First,Third');

  // A list that puts new tasks on top still reads as pasted.
  const topList = (await noa('POST', '/api/lists', { name: 'On top', settings: { new_task_position: 'top' } })).data;
  check('A list made to fill from the top', topList.settings?.new_task_position === 'top', JSON.stringify(topList.settings));
  await paste(topList, lines('One', 'Two', 'Three'), { ref: 'paste-0000000000000005' });
  const order = (await tasksOf(topList)).sort((a, b) => a.sort_order - b.sort_order).map((x) => x.title);
  check('…keeps the pasted order', order.join(',') === 'One,Two,Three', order.join(','));
}));
