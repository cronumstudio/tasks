/**
 * A list's public page (shared.html): what its owner's link shows to anyone, without an account
 * and read only (server/public-page.js says what the server gives it, and what never).
 *
 * For someone looking from outside: the list (its name, its emoji and colour, whose it is, how
 * much is left), then what is still to do in the list's own order, in its sections when it has
 * them, each task with its star, its date, its amount and its steps where the list shows them;
 * and, folded under it, the last tasks done. Nothing can be ticked: the circles only show.
 *
 * It needs nothing of the app: no session, no service worker, no device copy. Its texts are
 * Tasks' (public/i18n, `shared.*`), in the visitor's language.
 *
 * The page around the list is the kit's (suite/public-frame.js): reading it by its token, the bar
 * over it and the foot under it, a page that isn't there, and embedded in another site (`&embed=1`,
 * the code its owner copies from modals.js, or any frame around it) the list without the bar and
 * the foot when its owner's plan embeds (Pro's `embed`), a small card with the way to the page
 * itself when it doesn't.
 */
import { el } from '../suite/dom.js';
import { t, shortDate } from '../suite/i18n.js';
import { icon as kitIcon } from '../suite/icons.js';
import { startPublicPage } from '../suite/public-frame.js';
import { formatDue, dueClass, quantityText, icon } from './util.js';

/** A number and what it counts, big and small: "12 to do". */
const stat = (n, key) => el('li', { class: 'sp-stat' },
  el('strong', { class: 'sp-stat__n', text: String(n) }),
  el('span', { class: 'sp-stat__label', text: t(key, { n }) }));

/* --------------------------------- parts --------------------------------- */

function hero(data) {
  const { list } = data;
  return el('header', { class: 'sp-hero' },
    el('div', { class: 'sp-hero__mark', 'aria-hidden': 'true' },
      list.icon ? el('span', { class: 'sp-hero__icon', text: list.icon }) : el('span', { class: 'sp-hero__dot' })),
    el('h1', { class: 'sp-hero__name', text: list.name }),
    list.owner ? el('p', { class: 'sp-hero__by', text: t('shared.by', { name: list.owner }) }) : null,
    el('ul', { class: 'sp-stats' },
      stat(list.open_count, 'shared.open'),
      list.done_count ? stat(list.done_count, 'shared.doneCount') : null));
}

/** A task as the list shows it: the circle, its title and star, its date and amount, its steps. */
function taskRow(task) {
  const due = task.due_date
    ? el('span', { class: `sp-task__due ${dueClass(task.due_date)}`.trim() }, kitIcon('calendar'), formatDue(task.due_date))
    : null;
  const amount = quantityText(task.quantity, task.unit);
  const steps = task.subtasks.length
    ? el('span', { class: 'sp-task__count', text: t('shared.steps', { done: task.subtasks.filter((s) => s.done).length, n: task.subtasks.length }) })
    : null;
  const meta = [due, amount ? el('span', { class: 'sp-task__qty', text: amount }) : null, steps].filter(Boolean);
  return el('li', { class: 'sp-task' },
    el('span', { class: 'sp-check', 'aria-hidden': 'true' }),
    el('div', { class: 'sp-task__body' },
      el('div', { class: 'sp-task__head' },
        el('span', { class: 'sp-task__title', text: task.title }),
        task.important ? el('span', { class: 'sp-task__star', title: t('shared.important'), 'aria-label': t('shared.important') }, icon('star')) : null),
      meta.length ? el('div', { class: 'sp-task__meta' }, meta) : null,
      task.subtasks.length ? el('ul', { class: 'sp-steps' }, task.subtasks.map((s) => el('li', {
        class: `sp-step${s.done ? ' is-done' : ''}`,
      }, el('span', { class: 'sp-step__check', 'aria-hidden': 'true' }), el('span', { text: s.title })))) : null));
}

/** What is still to do: in the list's sections when it has them, else one column. */
function toDo(data) {
  const { tasks, sections } = data;
  const title = el('h2', { class: 'sp-section__title', id: 'sp-todo', text: t('shared.todo') });
  if (!tasks.length) {
    return el('section', { class: 'sp-section', 'aria-labelledby': 'sp-todo' },
      title, el('p', { class: 'sp-empty', text: t('shared.allDone') }));
  }
  const groups = sections.map((section) => ({ section, tasks: tasks.filter((task) => task.section === section.id) }));
  const rest = tasks.filter((task) => task.section == null);
  if (rest.length) groups.push({ section: null, tasks: rest });
  const several = groups.length > 1 || groups[0]?.section;
  return el('section', { class: 'sp-section', 'aria-labelledby': 'sp-todo' },
    title,
    ...groups.map(({ section, tasks: items }) => el('div', { class: 'sp-group', style: { '--group': section?.color || 'var(--list)' } },
      several ? el('h3', { class: 'sp-group__name' },
        section ? `${section.icon ? `${section.icon} ` : ''}${section.name}` : t('views.category.none')) : null,
      el('ul', { class: 'sp-tasks' }, items.map(taskRow)))),
    data.list.open_count > tasks.length ? el('p', { class: 'sp-more', text: t('shared.more', { n: data.list.open_count - tasks.length }) }) : null);
}

/** The last tasks done, folded: what is done is what a reader needs least. */
function doneOnes(data) {
  if (!data.done.length) return null;
  const more = data.list.done_count - data.done.length;
  return el('details', { class: 'sp-section sp-done' },
    el('summary', { class: 'sp-section__title' }, t('shared.recent', { n: data.list.done_count })),
    el('ul', { class: 'sp-tasks' }, data.done.map((task) => el('li', { class: 'sp-task is-done' },
      el('span', { class: 'sp-check', 'aria-hidden': 'true' }, kitIcon('check')),
      el('div', { class: 'sp-task__body' },
        el('div', { class: 'sp-task__head' }, el('span', { class: 'sp-task__title', text: task.title })),
        task.completed_at ? el('div', { class: 'sp-task__meta' }, el('time', { datetime: task.completed_at, text: shortDate(task.completed_at) })) : null)))),
    more > 0 ? el('p', { class: 'sp-more', text: t('shared.moreDone', { n: more }) }) : null);
}

/* --------------------------------- start --------------------------------- */

startPublicPage({
  key: 'list',
  icon: 'icons/favicon.svg?v=2',
  words: { brand: 'shared.bar.brand', pitch: 'shared.bar.pitch', made: 'shared.made', makeYours: 'shared.makeYours' },
  draw(data, { page }) {
    if (data.list.color) page.style.setProperty('--list', data.list.color);
    return [hero(data), toDo(data), doneOnes(data)];
  },
});
