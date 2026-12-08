/**
 * The frame Tasks is drawn in: the suite's (web kit, /suite/shell.js), with
 * the sidebar for the views and the lists, the open list beside it and the
 * task open from it. What goes inside is Tasks' own, from parts.js
 * (the `nav-parts` and `content` parts) and views.js.
 *
 * On a phone the sidebar is a drawer and the list and the task are two
 * screens, with the bar's back button between them; from 960 px the task
 * opens as a column on the right of the list, and the list takes the whole
 * width while none is open.
 *
 * The search is the kit's, the sidebar's first line, as in every module.
 *
 * The frame is built again when the language changes, so its own labels
 * follow: Tasks' parts move into the new one, the search keeps what was
 * typed in it, and the banners shown are shown again in the new language
 * (they are kept as functions that write them).
 */
import { createShell } from '../suite/shell.js';
import { icon } from '../suite/icons.js';
import { el } from './util.js';
import { place } from './place.js';

/**
 * The app as the kit names it: its icon is a path of the app's, which the kit puts at its base
 * (`/tasks/icons/…` as a module of a host).
 */
export const APP = { id: 'tasks', name: 'Tasks', icon: '/icons/favicon.svg?v=2' };

let shell = null;
/** id → () => a banner's options, asked for while there is no frame: shown in the next one. */
const waiting = new Map();

export const frame = () => shell;

/** The kit's icons where the markup names one (`data-icon`), drawn once. */
export function drawIcons(root = place.root) {
  for (const node of root.querySelectorAll('[data-icon]')) {
    if (node.querySelector(':scope > .kit-icon')) continue;
    node.prepend(icon(node.dataset.icon));
  }
}

/**
 * Builds the frame (or builds it again) and moves Tasks' parts into it.
 * @param {object} options
 * @param {Function} options.onSettings
 * @param {Function} options.onBack     what closes the task: the head's ← and ×, and Escape
 * @param {object}   options.search     { label, onInput(text) }: the kit's search, at the top of the sidebar
 * @param {object}   options.foot       { create, trash }: the kit's foot of the sidebar, a list or a group and the trash
 * @param {Element}  options.root       what Tasks is drawn in (place.js), with its parts (parts.js)
 */
export function buildFrame({ onSettings, onBack, search, foot, root, onNew = null }) {
  const previous = shell;
  const screen = previous?.screen || 'list';
  const live = previous?.element.querySelector('.kit-live')?.dataset.state || 'closed';
  const taskOpen = previous?.element.hasAttribute('data-task') || false;
  const searched = previous?.search?.value || '';
  // The banners on screen, written again in the new frame: the old one's, or those that waited for one.
  const kept = previous?.keptBanners?.() ?? new Map(waiting);
  waiting.clear();

  shell = createShell({
    panes: 'split',
    // From 960 px the task is a column on the list's right, only while one is open (kit.css).
    detail: 'column',
    app: APP,
    // No `create`, the kit's floating +: a task is added from the add bar under the list. A list
    // or a group comes from the sidebar's foot, the trash beside it, the same in every module.
    foot,
    onSettings,
    onBack,
    search,
    onNew,
    // Carrying a task on a phone: the lists at the start edge, back to the tasks at the end one.
    dragTabs: { open: 'menu', back: 'check' },
    root,
    // In a window of Cronum Work: no rail of the modules, account or version notice of its own,
    // the shell has them once for all (a kit that doesn't know the option draws them as before).
    embedded: place.embedded,
    // Escape closes the task open, as its ← and × do (`onBack`): with the focus on nothing, only
    // while Tasks' window is the one in front in Cronum Work, always on its own page.
    active: () => place.active,
  });
  shell.element.classList.add('tasks-frame');
  shell.nav.classList.add('tasks-side');
  shell.list.classList.add('tasks-pane');
  shell.detail.classList.add('tasks-pane');

  const parts = root.querySelector('[data-part="nav-parts"]');
  const content = root.querySelector('[data-part="content"]');
  const detail = root.querySelector('[data-part="detail"]')
    || el('div', { class: 'detail', 'aria-hidden': 'true', dataset: { part: 'detail' } });
  drawIcons(parts);
  drawIcons(content);
  shell.nav.append(parts);
  shell.list.append(content);
  shell.detail.append(detail);

  // The old frame goes with what it listens to, as dropFrame does: removed only, each change of
  // language left one more listening on the document.
  if (previous?.destroy) previous.destroy();
  else previous?.element.remove();
  shell.setLive(live);
  shell.element.toggleAttribute('data-task', taskOpen);
  shell.setDetailOpen?.(taskOpen);
  if (shell.search) shell.search.value = searched;
  if (screen === 'detail') shell.showDetail();

  for (const [id, options] of kept) shell.showBanner(id, options);
  return shell;
}

/**
 * The frame taken away with everything it listens to (unmount): its parts go with it, and the
 * banners it showed are forgotten, so a frame built again later starts without them.
 */
export function dropFrame() {
  shell?.destroy?.();
  shell?.element.remove();
  shell = null;
  waiting.clear();
}

export const closeSidebar = () => shell?.closeDrawer();

/* --------------------------------- screens -------------------------------- */

/**
 * The task open, or none: on a phone its screen or the list's, from 960 px
 * the column on the right.
 */
export function showTaskScreen(open) {
  if (!shell) return;
  shell.element.toggleAttribute('data-task', open);
  shell.setDetailOpen?.(open);
  if (open && shell.screen !== 'detail') shell.showDetail();
  if (!open && shell.screen === 'detail') shell.showList();
}

/* --------------------------------- banners -------------------------------- */

/**
 * A banner under the header (offline, a new version, the offer of notices),
 * one per id: `options` is a function that returns the kit's banner options,
 * called again when the language changes (the kit's frame keeps it, shell.js
 * keptBanners). Showing the same text again leaves the one on screen alone.
 * Before there is a frame, it waits for one.
 */
export function showBanner(id, options) {
  if (shell) shell.showBanner(id, options);
  else waiting.set(id, options);
}

export function hideBanner(id) {
  waiting.delete(id);
  shell?.hideBanner(id);
}
