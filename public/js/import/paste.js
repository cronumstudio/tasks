/**
 * "Paste your list" (paste-page.js): the text someone pastes, read into the items of one list. Each
 * line with something in it is an item:
 *
 * - what lists are written with goes: bullets ("- ", "• ", "* "), numbers ("1. ", "2) ") and boxes
 *   ("[ ]", "☐"); a ticked box ("[x]", "☑", "✓") or a line crossed out ("~~milk~~") makes it done;
 * - a heading ("# Groceries", "Groceries:") is kept apart: the page leaves it unticked and offers
 *   the first one as a new list's name;
 * - in a list that keeps amounts (its `show_quantities`), the amount is read off as the add field
 *   does (store.js parseQuantity) and more: "2 kg tomatoes", "tomatoes 2kg", "Milk x3", "3 × eggs",
 *   "½ l cream", "1,5 kg de patatas". A unit only counts when it is one of the list's, written as the
 *   list writes it or in another of the five languages ("kgs", "latas", "Dosen" → the list's "kg",
 *   "lata", "Dose"); any other word stays in the title, as in the add field. Elsewhere the line is
 *   the title as it is, amount and all;
 * - one line alone with three or more short parts between commas ("milk, bread, eggs") is a list
 *   written in a message, and each part is an item.
 *
 * The section of each item is the server's to choose, as for anything typed in the list: it goes
 * where that product went last time, or where the shopping catalog puts it (store.js createTask).
 * Like the converters, it imports nothing of the page: the tests run it in Node.
 */
import { LIMITS, cut, clean } from './common.js';

/** The most items one paste brings: each is a request of its own. */
export const MAX_ITEMS = 500;

/** Lowercase, without accents: how words and titles are compared. */
const fold = (text) => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** A title as the list compares them: folded, its spaces and punctuation reduced to one space. */
export const itemKey = (title) => fold(title).replace(/[^\p{L}\p{N}\p{Extended_Pictographic}]+/gu, ' ').trim();

/**
 * The units people write, by what they measure, in the five languages, folded. The first eight are
 * what a new list starts with in each language (`seed.units`: piece, g, kg, ml, l, pack, can, jar);
 * the rest, units a person may have added. A word means nothing here unless the list has a unit
 * for the same thing.
 */
const UNIT_WORDS = {
  piece: ['pc', 'pcs', 'pce', 'pces', 'piece', 'pieces', 'ud', 'uds', 'unidad', 'unidades', 'unit', 'units', 'unite', 'unites', 'unita', 'stk', 'stuck', 'pz', 'pezzo', 'pezzi'],
  g: ['g', 'gr', 'grs', 'gram', 'grams', 'gramme', 'grammes', 'gramo', 'gramos', 'gramm', 'grammo', 'grammi'],
  kg: ['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms', 'kilogramme', 'kilogrammes', 'kilogramo', 'kilogramos', 'kilogramm', 'chilo', 'chilogrammo', 'chilogrammi'],
  ml: ['ml', 'millilitre', 'millilitres', 'milliliter', 'milliliters', 'mililitro', 'mililitros', 'millilitro', 'millilitri'],
  l: ['l', 'lt', 'lts', 'ltr', 'litre', 'litres', 'liter', 'liters', 'litro', 'litros', 'litri'],
  pack: ['pack', 'packs', 'packet', 'packets', 'package', 'packages', 'pk', 'pkg', 'paq', 'paquete', 'paquetes', 'paquet', 'paquets', 'packung', 'packungen', 'pck', 'conf', 'confezione', 'confezioni'],
  can: ['can', 'cans', 'tin', 'tins', 'lata', 'latas', 'boite', 'boites', 'dose', 'dosen', 'lattina', 'lattine'],
  jar: ['jar', 'jars', 'bote', 'botes', 'tarro', 'tarros', 'pot', 'pots', 'bocal', 'bocaux', 'glas', 'glaser', 'vasetto', 'vasetti', 'barattolo', 'barattoli'],
  cl: ['cl'],
  dl: ['dl'],
  oz: ['oz'],
  lb: ['lb', 'lbs'],
  bottle: ['bottle', 'bottles', 'botella', 'botellas', 'bouteille', 'bouteilles', 'flasche', 'flaschen', 'bottiglia', 'bottiglie'],
  box: ['box', 'boxes', 'caja', 'cajas', 'karton', 'kartons', 'scatola', 'scatole'],
  bag: ['bag', 'bags', 'bolsa', 'bolsas', 'sachet', 'sachets', 'beutel', 'tute', 'tuten', 'sacchetto', 'sacchetti', 'busta', 'buste'],
  dozen: ['dozen', 'docena', 'docenas', 'douzaine', 'douzaines', 'dutzend', 'dozzina', 'dozzine'],
  bunch: ['bunch', 'bunches', 'manojo', 'manojos', 'botte', 'bottes', 'bund', 'mazzo', 'mazzi'],
};
const MEANING = new Map(Object.entries(UNIT_WORDS).flatMap(([meaning, words]) => words.map((word) => [word, meaning])));

/** The ways a unit is written in the plural: "lata" → "latas", "Dose" → "Dosen", "lattina" → "lattine". */
function pluralOf(word, unit) {
  if ([`${unit}s`, `${unit}es`, `${unit}n`, `${unit}en`].includes(word)) return true;
  return (unit.endsWith('a') && word === `${unit.slice(0, -1)}e`) || (unit.endsWith('o') && word === `${unit.slice(0, -1)}i`);
}

/**
 * The list's unit a typed word stands for, as the list writes it ("KG", "kgs" → "kg"), or null when
 * the word is not a unit of this list.
 */
export function unitFor(word, units = []) {
  const typed = fold(word).replace(/\.$/, '');
  if (!typed) return null;
  const own = units.map((unit) => ({ unit, key: fold(unit) }));
  const same = own.find(({ key }) => key === typed || pluralOf(typed, key));
  if (same) return same.unit;
  const meaning = MEANING.get(typed);
  return meaning ? own.find(({ key }) => MEANING.get(key) === meaning)?.unit ?? null : null;
}

/* --------------------------------- amounts -------------------------------- */

const FRACTIONS = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3 };
/** An amount as people write it: 2, 1.5, 1,5, ½, 1½, 1/2. */
const NUMBER = String.raw`(?:\d+[½¼¾⅓⅔]|[½¼¾⅓⅔]|\d+\/[1-9]\d*|\d+(?:[.,]\d+)?)`;
const TIMES = '[x×]';

/** The number an amount stands for, to three decimals as the server keeps it; null when it isn't one. */
function amountOf(text) {
  let value;
  const fraction = /[½¼¾⅓⅔]$/u.exec(text);
  if (fraction) value = Number(text.slice(0, -1) || 0) + FRACTIONS[fraction[0]];
  else if (text.includes('/')) {
    const [top, bottom] = text.split('/').map(Number);
    value = top / bottom;
  } else value = Number(text.replace(',', '.'));
  return Number.isFinite(value) && value >= 0 && value <= 1e6 ? Math.round(value * 1000) / 1000 : null;
}

/** "of", "de", "di", "d'": what may stand between a unit and what it measures. */
const LINK = /^(?:(?:of|de|di)\s+|d['’]\s*)/i;

/** An amount alone, as it may close a line: "x3", "× 3", "3x", "3", "2 kg", "2kg". */
function amountAlone(text, units) {
  const times = text.match(new RegExp(`^(?:${TIMES}\\s*(${NUMBER})|(${NUMBER})\\s*${TIMES}?)$`, 'iu'));
  if (times) {
    const quantity = amountOf(times[1] ?? times[2]);
    return quantity == null ? null : { quantity, unit: null };
  }
  const measured = text.match(new RegExp(`^(${NUMBER})\\s*(\\p{L}+\\.?)$`, 'u'));
  const unit = measured && unitFor(measured[2], units);
  const quantity = unit ? amountOf(measured[1]) : null;
  return quantity == null ? null : { quantity, unit };
}

/**
 * The amount of an item, from the start of its line or from its end; `{ title }` alone when it has
 * none. A word right after the number that is no unit of the list stays in the title, unless it is
 * stuck to it ("4K TV" is a title, not four of something).
 */
export function amountIn(text, units = []) {
  // "3 × eggs", "3x eggs"
  const times = text.match(new RegExp(`^(${NUMBER})\\s*${TIMES}\\s+(.+)$`, 'iu'));
  if (times && amountOf(times[1]) != null) return { title: times[2].trim(), quantity: amountOf(times[1]), unit: null };
  // "2 kg tomatoes", "2kg tomatoes", "1 l d'eau", "3 eggs"
  const leading = text.match(new RegExp(`^(${NUMBER})(\\s*)(\\p{L}+\\.?)?(\\s+|$)(.*)$`, 'u'));
  if (leading && amountOf(leading[1]) != null) {
    const [, number, gap, word = '', , rest] = leading;
    const unit = word ? unitFor(word, units) : null;
    if (unit && rest.trim()) return { title: rest.replace(LINK, '').trim() || rest.trim(), quantity: amountOf(number), unit };
    const title = `${word}${word && rest ? ' ' : ''}${rest}`.trim();
    if (title && (gap || !word)) return { title, quantity: amountOf(number), unit: null };
  }
  // "Milk x3", "tomatoes 2 kg", "eggs (6)", "flour - 1 kg"
  const closing = text.match(/^(.+?)\s*\(([^()]+)\)$/u);
  const ends = closing ? [[closing[1], closing[2].trim()]] : [];
  const words = text.split(/\s+/);
  // The last two words first: "Milk x 3" is three of "Milk", not three of "Milk x".
  for (const n of [2, 1]) {
    if (words.length > n) ends.push([words.slice(0, -n).join(' '), words.slice(-n).join(' ')]);
  }
  for (const [head, tail] of ends) {
    const amount = amountAlone(tail, units);
    const title = head.replace(/[\s,:;–—-]+$/u, '').trim();
    if (amount && /[\p{L}\p{Extended_Pictographic}]/u.test(title)) return { title, ...amount };
  }
  return { title: text };
}

/* ---------------------------------- lines --------------------------------- */

const BULLET = /^(?:[-*+>]\s+|[•·◦▪▫‣⁃●○■□–—]\s*)/u;
const NUMBERED = /^(?:\(?\d{1,3}[.)]|\d{1,3}\s*[.)])\s+/u;
const OPEN_BOX = /^(?:\[\s?\]|[☐⬜◻▢🔲]\u{FE0F}?)\s*/u;
const DONE_BOX = /^(?:\[[xX✓✔]\]|[☑☒✅✓✔]\u{FE0F}?)\s*/u;
const HEADING = /^#{1,6}\s+/u;

/**
 * One line, without what lists are written with: its text, whether it was ticked, and whether it
 * is a heading. The marks may come in any order and together ("- [x] 1. Milk").
 */
export function lineOf(line) {
  let text = clean(line.replace(/[\u{200B}\u{FEFF}]/gu, ''));
  let done = false;
  let heading = false;
  for (let changed = true; changed;) {
    changed = false;
    for (const mark of [HEADING, BULLET, NUMBERED, OPEN_BOX, DONE_BOX]) {
      const found = text.match(mark);
      if (!found) continue;
      if (mark === DONE_BOX) done = true;
      if (mark === HEADING) heading = true;
      text = text.slice(found[0].length).trim();
      changed = true;
    }
  }
  // Crossed out (Markdown's ~~…~~, a message's ~…~) is done; bold or italic around all of it goes.
  const crossed = text.match(/^~~?(.+?)~~?$/u);
  if (crossed) { text = crossed[1].trim(); done = true; }
  // A heading's colon may be inside the bold or after it: "**Fruit:**", "**Fruit**:".
  for (let pass = 0; pass < 2; pass += 1) {
    const marked = text.match(/^(\*\*|__|\*|_)(.+)\1$/u);
    if (marked) text = marked[2].trim();
    if (/^[^:]{1,60}:$/u.test(text)) { text = text.slice(0, -1).trim(); heading = true; }
  }
  return { text, done, heading };
}

/** A line written as a list in a message: three or more parts between commas, none longer than four words. */
function partsOf(line) {
  const after = line.replace(/^[^:,;]{1,40}:\s+/u, '');
  const parts = after.split(/\s*;\s*|,\s+/u).map((part) => part.replace(/[.!]+$/u, '').trim()).filter(Boolean);
  if (parts.length < 3 || parts.some((part) => part.split(/\s+/).length > 4)) return null;
  const heading = after === line ? null : line.slice(0, line.length - after.length).replace(/:\s*$/u, '').trim();
  return { heading, parts };
}

/**
 * The items of what was pasted, for a list with these `settings` (`show_quantities`, `units`):
 * `items`, each `{ title, quantity, unit, done, heading }` in the order they were written, and
 * `more`, how many lines beyond MAX_ITEMS stay out. The same text gives the same items in the same
 * order whatever the list: only their amounts depend on it.
 */
export function readPasted(text, settings = {}) {
  const amounts = Boolean(settings.show_quantities);
  const units = Array.isArray(settings.units) ? settings.units : [];
  let lines = String(text ?? '').split(/\r\n|[\r\n\u{2028}\u{2029}]/u).filter((line) => line.trim());
  const split = lines.length === 1 ? partsOf(lines[0].trim()) : null;
  if (split) lines = [...(split.heading ? [`${split.heading}:`] : []), ...split.parts];

  const items = [];
  for (const line of lines) {
    const { text: clean, done, heading } = lineOf(line);
    if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(clean)) continue;
    const read = amounts && !heading ? amountIn(clean, units) : { title: clean };
    const title = cut(read.title, LIMITS.title);
    if (!title) continue;
    const quantity = read.quantity ?? null;
    // An amount without a unit takes the list's first one, as the add field and the server do.
    const unit = quantity == null ? null : (read.unit ?? units[0] ?? null);
    items.push({ title, quantity, unit, done, heading });
  }
  return { items: items.slice(0, MAX_ITEMS), more: Math.max(0, items.length - MAX_ITEMS) };
}

/** One unit for each thing UNIT_WORDS measures: with them, any unit it knows is read as one. */
const ANY_UNIT = Object.values(UNIT_WORDS).map((words) => words[0]);

/**
 * Whether what was pasted looks like the shopping: at least half of its items carry an amount, in
 * any unit the reader knows. The page ticks "shopping list" for a new list by it.
 */
export function looksLikeShopping(text) {
  const { items } = readPasted(text, { show_quantities: true, units: ANY_UNIT });
  const real = items.filter((item) => !item.heading);
  return real.length >= 2 && real.filter((item) => item.quantity != null).length * 2 >= real.length;
}

/* --------------------------------- adding --------------------------------- */

/**
 * What adding `picked` (indexes into `items`, read for `list`) takes: the order to send them in
 * and how far it has gone. A list that puts new tasks on top gets them last first, so they read as
 * they were pasted. `ref` names this paste: each item's `client_ref` is it and the item's index, so
 * the same item sent again is the task it already made.
 */
export function planFor(list, items, picked, ref) {
  const queue = [...picked].sort((a, b) => a - b);
  if (list.settings?.new_task_position === 'top') queue.reverse();
  return { list, items, queue, ref, next: 0, sorted: 0 };
}

/**
 * Adds what `plan` still has to add, one item at a time, as the list's add field does:
 * POST /api/lists/:id/tasks with its title, amount and unit, then, for a ticked one, the task marked
 * done. `call(method, path, body)` makes each request and answers its JSON, throwing when it fails;
 * `plan` then says where it stopped, and calling again goes on from there. `progress(done, total)`
 * is told before each item. `plan.sorted` counts the items the server put in a section.
 */
export async function addPlanned(plan, call, progress = () => {}) {
  while (plan.next < plan.queue.length) {
    const i = plan.queue[plan.next];
    const item = plan.items[i];
    progress(plan.next, plan.queue.length);
    const task = await call('POST', `/api/lists/${plan.list.id}/tasks`, {
      title: item.title, quantity: item.quantity, unit: item.unit, client_ref: `${plan.ref}-${i}`,
    });
    if (item.done && !task.done) await call('PATCH', `/api/tasks/${task.id}`, { done: true });
    if (task.item_category_id != null) plan.sorted += 1;
    plan.next += 1;
  }
  return plan;
}
