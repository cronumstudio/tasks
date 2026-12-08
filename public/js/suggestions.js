/**
 * Suggestions for the add field: it proposes what you have already put in that
 * list other times, ordered by what you repeat most, so as not to type more
 * than needed.
 */
import { API } from './api.js';
import { currentList, addTask, pinnedCategoryOf } from './store.js';
import { ask as askCategory } from './ask-category.js';
import { $, el, clear, debounce, toast, quantityText } from './util.js';
import { t } from '../suite/i18n.js';
import { icon as kitIcon } from '../suite/icons.js';

const box = () => $('#suggestions');
const input = () => $('#add-task-input');

let items = [];
let highlighted = -1;
let lastQuery = null;

export const isOpen = () => box()?.hidden === false;

export function close() {
  const node = box();
  node.hidden = true;
  clear(node);
  items = [];
  highlighted = -1;
  lastQuery = null;
  input().setAttribute('aria-expanded', 'false');
}

/** Whether a list suggests at all, and whether only while typing (List settings). */
const suggests = (list) => !!list && list.can_edit && list.settings.suggest_from_history !== false;
const onlyTyping = (list) => list?.settings.suggest_only_typing === true;

/**
 * How many come back. With nothing typed, the usual ones (10); typing, what matches (8). A list
 * that suggests only while typing shows fewer, 5: a few close guesses under the field, never
 * the long list it was switched on to avoid.
 */
const howMany = (list, query) => (!query ? 10 : onlyTyping(list) ? 5 : 8);

/** Asks the server for suggestions and draws them (if the list has them turned on). */
export const refresh = debounce(async (query = '') => {
  const list = currentList();
  // «Only while typing»: tapping the empty field, or emptying it, opens nothing.
  if (!suggests(list) || (onlyTyping(list) && !query)) {
    close();
    return;
  }
  if (query === lastQuery) return;
  lastQuery = query;
  try {
    const results = await API.suggestions(list.id, query, howMany(list, query));
    // The list may have changed while the response was on its way.
    if (currentList()?.id !== list.id) return;
    render(results, query);
  } catch {
    close();
  }
}, 160);

function render(results, query) {
  items = results;
  highlighted = -1;
  const node = clear(box());

  if (!results.length) {
    close();
    return;
  }

  node.append(el('div', { class: 'suggestions-head' }, [
    el('span', { text: query ? t('app.suggestions.title') : t('app.suggestions.usual') }),
    el('button', {
      class: 'kit-icon-btn kit-icon-btn--small',
      type: 'button',
      title: t('app.suggestions.close'),
      'aria-label': t('app.suggestions.close'),
      onclick: close,
    }, [kitIcon('x')]),
  ]));

  results.forEach((item, index) => {
    node.append(el('button', {
      class: 'suggestion',
      type: 'button',
      role: 'option',
      dataset: { index: String(index) },
      onclick: () => pick(index),
    }, [
      el('span', { class: 'sug-title', text: item.title }),
      // What was bought last time, so as not to type it again.
      item.quantity != null && el('span', {
        class: 'qty',
        text: quantityText(item.quantity, item.unit),
      }),
      item.category && el('span', {
        class: 'sug-cat',
        style: { color: item.category.color },
        text: `${item.category.icon} ${item.category.name}`,
      }),
      // Those from the catalogue have never been bought yet: a "×0" only confuses.
      item.uses > 0 && el('span', { class: 'sug-uses', text: `×${item.uses}` }),
      el('span', {
        class: 'sug-forget',
        role: 'button',
        tabindex: '0',
        title: t('app.suggestions.forget'),
        onclick: (e) => { e.stopPropagation(); forget(item.title); },
      }, [kitIcon('trash')]),
    ]));
  });

  node.hidden = false;
  input().setAttribute('aria-expanded', 'true');
}

/** Adds the chosen suggestion, with its remembered category. */
async function pick(index) {
  const item = items[index];
  const list = currentList();
  if (!item || !list) return;
  input().value = '';
  // The focus goes back here, inside the tap, and not after the server answers:
  // on the iPhone a later `focus()` no longer counts as the person's and the
  // keyboard stays down (the same as when adding by hand, in main.js).
  input().focus();
  try {
    // With a pinned category it is the one that counts, not the one the product
    // had other times: it was chosen a moment ago and for this batch.
    const pinned = pinnedCategoryOf(list.id);
    const created = await addTask(list.id, {
      title: item.title,
      item_category_id: pinned ?? item.item_category_id ?? null,
      // It comes back with last time's quantity: two loaves of bread are still
      // two. If it changed, it is adjusted with a tap on the bubble.
      quantity: item.quantity ?? null,
      unit: item.unit ?? null,
    });
    // One that was never given a category is asked about like a new one.
    askCategory(created);
    lastQuery = null;
    refresh('');
  } catch (err) {
    toast(err.message, { error: true });
  }
}

async function forget(title) {
  const list = currentList();
  if (!list) return;
  try {
    await API.forgetSuggestion(list.id, title);
    lastQuery = null;
    refresh(input().value.trim());
  } catch (err) {
    toast(err.message, { error: true });
  }
}

/** Keyboard: arrows to move through, Enter to choose, Esc to close. */
export function handleKey(event) {
  if (!isOpen()) return false;
  const nodes = [...box().querySelectorAll('.suggestion')];
  if (!nodes.length) return false;

  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    highlighted = event.key === 'ArrowDown'
      ? (highlighted + 1) % nodes.length
      : (highlighted <= 0 ? nodes.length - 1 : highlighted - 1);
    nodes.forEach((n, i) => n.classList.toggle('on', i === highlighted));
    nodes[highlighted].scrollIntoView({ block: 'nearest' });
    return true;
  }
  if (event.key === 'Enter' && highlighted >= 0) {
    event.preventDefault();
    pick(highlighted);
    return true;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    close();
    return true;
  }
  return false;
}

/**
 * Shows or hides the history button depending on the open list. It opens the usual ones with
 * nothing typed, so a list that suggests only while typing does not have it.
 */
export function syncButton() {
  const list = currentList();
  const button = $('#suggest-btn');
  if (!button) return;
  button.hidden = !suggests(list) || onlyTyping(list);
  if (button.hidden) close();
}

/*
 * On a touch screen a suggestion is chosen on lifting the finger, not on the
 * click that comes behind. On the iPhone, with the keyboard up, that click was
 * lost on the first tap and a second one was needed. Cancelling the end
 * of the touch also leaves the focus, and the keyboard, where they were. A
 * finger that moves is scrolling the suggestions, and is left alone.
 */
const TAP_SLOP = 10;
let touch = null;
const touchedControl = (node) => node?.closest?.('.sug-forget, .suggestion, button');

/**
 * The suggestions' listeners, once their box is drawn (main.js mount): the
 * page's go with `signal`, the box's with the box.
 */
export function wire({ signal } = {}) {
  // Tapping a suggestion leaves the focus in the field: the keyboard stays up and
  // nothing jumps under the finger between pressing and lifting it.
  document.addEventListener('mousedown', (e) => {
    if (e.target.closest('#suggestions')) e.preventDefault();
  }, { signal });

  box().addEventListener('touchstart', (e) => {
    const point = e.touches[0];
    touch = e.touches.length === 1 ? { x: point.clientX, y: point.clientY, target: e.target } : null;
  }, { passive: true });

  box().addEventListener('touchmove', (e) => {
    const point = e.touches[0];
    if (touch && Math.hypot(point.clientX - touch.x, point.clientY - touch.y) > TAP_SLOP) touch = null;
  }, { passive: true });

  box().addEventListener('touchend', (e) => {
    const control = touchedControl(touch?.target);
    touch = null;
    if (!control) return;
    e.preventDefault();     // no click behind: this is the one
    control.click();
  }, { passive: false });

  box().addEventListener('touchcancel', () => { touch = null; });

  // Close when clicking outside.
  document.addEventListener('pointerdown', (e) => {
    if (!isOpen()) return;
    if (e.target.closest('#suggestions') || e.target.closest('#add-task-form')) return;
    close();
  }, { signal });
}
