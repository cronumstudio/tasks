/**
 * "Where does it go?". In a list that groups by category and has
 * "Ask for the category" on, what is added and lands without one —nothing
 * pinned, never added before, not among the everyday products— raises a strip
 * over the add field with the list's categories. One tap puts it there and the
 * server remembers it, so each thing is asked about once.
 *
 * It never stops anyone: the task is already in the list, the strip does not
 * take the focus (the keyboard stays up on the iPhone) and several added in a
 * row wait their turn. The ✕ or Escape leave them in "No category".
 *
 * Without signal too: the answer waits in the queue like any change of a task,
 * and a category made on the spot is drawn at once and made on the server when
 * the change that puts the task in it goes up (store.js, provisionalCategory).
 */
import {
  state, currentList, taskById, patchTask, provisionalCategory, uploadPending,
} from './store.js';
import { $, el, clear } from './util.js';
import { t } from '../suite/i18n.js';
import { icon as kitIcon } from '../suite/icons.js';

const box = () => $('#ask-category');
const addInput = () => $('#add-task-input');

let queue = [];       // what waits for an answer, oldest first: { id, title }
let listId = null;    // the list it was added to
let naming = false;   // the field for a new category is open
let drawn = '';       // what is on screen, so as to redraw only when it changes

/** Does this list ask, and does it have categories to ask with? */
function asks(list) {
  return !!list && list.can_edit && list.settings.group_by_item_category === true
    && list.settings.ask_item_category === true && (list.item_categories?.length || 0) > 0;
}

/** Without a category of its list: none, or one that was deleted. */
const uncategorized = (task, list) => !list.item_categories.some((c) => c.id === task.item_category_id);

const sameName = (a, b) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

export const isOpen = () => box()?.hidden === false;

/** With what was just added: asks where it goes if it landed without a category. */
export function ask(task) {
  const list = currentList();
  if (!task || !asks(list) || task.list_id !== list.id || !uncategorized(task, list)) return;
  // Without signal the server can't say whether it remembers where this goes,
  // and asking about the bread every week would be noise: a task of the list
  // with the same name and a category says it here. When nothing here knows
  // and the server does, it puts it there when the task goes up, unless the
  // person answered first.
  if (state.offline && state.tasks.some((other) => other.id !== task.id && other.list_id === list.id
    && sameName(other.title, task.title) && !uncategorized(other, list))) return;
  if (listId !== list.id) { queue = []; naming = false; }
  listId = list.id;
  if (!queue.some((entry) => entry.id === task.id)) queue.push({ id: task.id, title: task.title });
  sync();
}

/** Leaves everything that was waiting without a category, and the strip goes. */
export function close() {
  queue = [];
  naming = false;
  sync();
}

/**
 * The task an entry is about. One made without signal has a provisional id
 * until it goes up; then it is the server's copy, found by its name, and the
 * entry keeps its real id from there on.
 */
function taskOf(entry, list) {
  const task = taskById(entry.id);
  if (task || entry.id > 0) return task;
  const taken = new Set(queue.map((other) => other.id));
  const uploaded = state.tasks.find((other) => other.id > 0 && !taken.has(other.id)
    && other.list_id === list.id && !other.done && other.title === entry.title);
  if (uploaded) entry.id = uploaded.id;
  return uploaded || null;
}

/**
 * Keeps the strip in step with what is on screen: what got a category some
 * other way (dragged to a section, from the detail, by someone else, or by
 * the server when it went up), was ticked off or deleted no longer waits, and
 * in another list nothing does.
 */
export function sync() {
  const list = currentList();
  if (!asks(list) || list.id !== listId) queue = [];
  else {
    queue = queue.filter((entry) => {
      const task = taskOf(entry, list);
      return task && !task.done && task.list_id === list.id && uncategorized(task, list);
    });
  }
  if (!queue.length) naming = false;
  const entry = queue[0] || null;
  const task = entry ? taskById(entry.id) : null;
  const shown = task
    ? JSON.stringify([task.id, task.title, queue.length, naming, list.item_categories.map((c) => [c.id, c.name, c.icon, c.color])])
    : '';
  if (shown === drawn) return;
  drawn = shown;
  draw(list, entry, task);
}

/** Puts the task in that category and goes on to the next one waiting. */
async function choose(entry, categoryId) {
  queue = queue.filter((other) => other !== entry);
  naming = false;
  sync();
  // Made without signal, and the signal is back: up first, so that the change
  // goes to the task the server has and not to the provisional id.
  if (entry.id < 0 && !state.offline) {
    await uploadPending().catch(() => {});
    const list = currentList();
    if (list) taskOf(entry, list);
  }
  // A refusal is said and undone by patchTask itself.
  patchTask(entry.id, { item_category_id: categoryId });
}

/** A category made on the spot, the list's own if it has one by that name, and the task in it. */
function create(entry, name) {
  const list = currentList();
  const category = list && provisionalCategory(list.id, name);
  if (category) choose(entry, category.id);
}

function draw(list, entry, task) {
  const node = clear(box());
  node.hidden = !task;
  if (!task) return;
  const more = queue.length - 1;

  node.append(el('div', { class: 'ask-cat-head' }, [
    el('span', { class: 'ask-cat-q', text: t('app.askCategory.question', { title: task.title }) }),
    more > 0 && el('span', {
      class: 'ask-cat-more',
      text: `+${more}`,
      title: t('app.askCategory.more', { count: more }),
    }),
    el('button', {
      class: 'kit-icon-btn kit-icon-btn--small',
      type: 'button',
      title: t('app.askCategory.skip'),
      'aria-label': t('app.askCategory.skip'),
      onclick: close,
    }, [kitIcon('x')]),
  ]));

  if (naming) {
    const name = el('input', {
      class: 'kit-input ask-cat-name',
      placeholder: t('modals.categories.newPlaceholder'),
      maxlength: 60,
      'aria-label': t('app.askCategory.new'),
    });
    const back = () => { naming = false; sync(); addInput().focus(); };
    name.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      back();
    });
    node.append(el('form', {
      class: 'ask-cat-new',
      onsubmit: (e) => {
        e.preventDefault();
        const value = name.value.trim();
        if (!value) return;
        // Inside the gesture that sends it, as when adding: on the iPhone a
        // focus after waiting for the server would not bring the keyboard back.
        addInput().focus();
        create(entry, value);
      },
    }, [
      name,
      el('button', { class: 'kit-btn kit-btn--primary kit-btn--small', type: 'submit', text: t('common.add') }),
      el('button', { class: 'kit-btn kit-btn--small', type: 'button', text: t('kit.cancel'), onclick: back }),
    ]));
    name.focus();
    return;
  }

  node.append(el('div', { class: 'ask-cat-chips', role: 'group', 'aria-label': t('app.askCategory.question', { title: task.title }) }, [
    ...list.item_categories.map((category) => el('button', {
      class: 'ask-cat-chip',
      type: 'button',
      style: { '--cat-color': category.color },
      onclick: () => choose(entry, category.id),
    }, [
      el('span', { 'aria-hidden': 'true', text: category.icon || '🏷️' }),
      el('span', { class: 'ask-cat-label', text: category.name }),
    ])),
    el('button', {
      class: 'ask-cat-chip new',
      type: 'button',
      onclick: () => { naming = true; sync(); },
    }, [
      el('span', { 'aria-hidden': 'true', text: '+' }),
      el('span', { text: t('app.askCategory.new') }),
    ]),
  ]));
}

/*
 * On a touch screen a button of the strip is pressed on lifting the finger, not
 * on the click behind it: with the keyboard up the iPhone lost that click on the
 * first tap (the same as the suggestions). A finger that moves is
 * scrolling the categories, and is left alone.
 */
const TAP_SLOP = 10;
let touch = null;

/**
 * The strip's listeners, once its box is drawn (main.js mount): the page's goes
 * with `signal`, the box's with the box.
 */
export function wire({ signal } = {}) {
  // Tapping a category leaves the focus in the add field, so the keyboard stays
  // up for the next thing. Not in the new category's own field, which needs it.
  document.addEventListener('mousedown', (e) => {
    if (e.target.closest('#ask-category') && !e.target.closest('input')) e.preventDefault();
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
    const control = touch?.target?.closest?.('button');
    touch = null;
    if (!control) return;
    e.preventDefault();     // no click behind: this is the one
    control.click();
  }, { passive: false });

  box().addEventListener('touchcancel', () => { touch = null; });
}
