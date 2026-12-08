/**
 * "Do it with Croc": the way from an open task's details into Croc, the games of Cronum Work (the
 * module at /croc/), whose "A task of yours" level helps finish a real task with a timer.
 *
 * One quiet row at the end of the details, never on the task's row in a list. It exists only in
 * Cronum Work, for whoever uses the Croc module there: on Tasks' own page, or with the module
 * missing or turned off, there is no row and nothing is asked, not even Croc's icon. Who uses
 * what is the host's answer (`GET /api/modules`, suite-core web/base.js `hostModules`), the one
 * the page asks once for the rail and the Linked row too, so this adds no request of its own.
 *
 * Pressing it opens Croc on that task as the kit opens another module's thing (links.js): in a
 * window of Cronum Work's shell, in the section that shows the module in the split view, or as a
 * plain link when neither is there.
 */
import { BASE, hostModules } from '../suite/base.js';
import { mountOf, openInWork, openBeside } from '../suite/links.js';
import { t } from '../suite/i18n.js';
import { place } from './place.js';
import { el } from './util.js';

/** Croc's path in the host (Cronum Work's server/modules.js). */
export const CROC_MOUNT = 'croc';
/** Its icon: a file of another module, at the host's root (Tasks' own addresses are relative). */
export const CROC_ICON = `/${CROC_MOUNT}/icons/favicon.svg`;
/** The icon's size on the screen, in px: about a line of text. */
const ICON_SIZE = 18;

/**
 * Where Croc takes up a task: by the task's own id, which is what the server and the Linked row
 * know it by, never the number its list shows.
 */
export const crocAddress = (taskId) => `/${CROC_MOUNT}/?task=tasks:${taskId}`;

/**
 * Whether Croc is offered for this task: an open one, and one the server knows. A task made
 * without signal has no id yet (a provisional, negative one, as in views.js linkRef): Croc
 * could not find it.
 */
export const canDoWithCroc = (task) => Boolean(task) && !task.done && Number(task.id) > 0;

/**
 * Whether this person uses the Croc module in the host Tasks is a module of. `null` when that
 * can't be told (no signal), `false` on Tasks' own page, which asks nothing.
 * @param {object} [options]
 * @param {boolean} [options.fresh]  ask the host again (a module was turned on or off)
 * @param {string} [options.base]    for tests: the page's base
 * @param {Function} [options.modules]  for tests: base.js `hostModules`
 */
export async function usesCroc({ fresh = false, base = BASE, modules = hostModules } = {}) {
  if (!mountOf(base)) return false;
  try {
    const { answer } = await modules({ fresh });
    return Boolean(answer?.modules?.some((m) => m.mount === CROC_MOUNT && m.active));
  } catch {
    return null;
  }
}

/**
 * The row of the details panel. One for the panel, kept across its redraws like the Linked row:
 * `show(task)` gives its element to put in the panel, or null where Croc isn't offered.
 *
 * @param {object} [options]  for tests: `base`, and `modules` (base.js `hostModules`)
 */
export function crocRow({ base = BASE, modules = hostModules } = {}) {
  const mount = mountOf(base);
  const label = el('span', { class: 'croc-row__label' });
  const link = el('a', {
    class: 'kit-btn kit-btn--quiet croc-row__link',
    onClick: (ev) => { if (!openInWork(ev, { from: mount })) openBeside(ev); },
  }, [label]);
  const element = el('div', { class: 'detail-section croc-row', hidden: true }, [link]);

  let uses = null;         // whether this person uses Croc; null until the host has answered
  let requested = false;   // the host was asked and hasn't failed since
  let asking = 0;
  let icon = null;
  let watching = null;     // the mount whose end takes the listener below away
  let destroyed = false;

  /** Shown only once the host has said yes; the icon is asked for then, not before. */
  function paint() {
    element.toggleAttribute('hidden', uses !== true);
    if (uses === true && !icon) {
      icon = el('img', {
        class: 'croc-row__icon', src: CROC_ICON, alt: '', width: ICON_SIZE, height: ICON_SIZE, 'aria-hidden': 'true',
      });
      link.prepend(icon);
    }
  }

  async function ask({ fresh = false } = {}) {
    const turn = ++asking;
    requested = true;
    const answer = await usesCroc({ fresh, base, modules });
    if (turn !== asking || destroyed) return;
    // No signal: unknown, and the next time the panel is drawn asks again.
    if (answer === null) requested = false;
    else uses = answer;
    paint();
  }

  // Someone turned a module on or off (Settings › Modules, the kit's settings.js): this one too.
  const onModules = () => ask({ fresh: true });
  function watch() {
    const signal = place.signal;
    if (!mount || !signal || signal === watching) return;
    watching = signal;
    document.addEventListener('kit-modules', onModules, { signal });
  }

  return {
    element,
    /** The panel draws `task`: its row, or null where Croc isn't offered (and nothing is asked). */
    show(task) {
      if (!mount || !canDoWithCroc(task)) return null;
      label.textContent = t('views.detail.withCroc');
      link.setAttribute('href', crocAddress(task.id));
      watch();
      if (!requested) ask();
      paint();
      return element;
    },
    /** A row that goes with its page: it stops listening, and an answer still on its way is dropped. */
    destroy() {
      destroyed = true;
      asking += 1;
      document.removeEventListener('kit-modules', onModules);
    },
  };
}
