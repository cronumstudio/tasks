/**
 * Reordering the sidebar by dragging.
 *
 * Two things can be moved, picked up where they are —held with a finger, or
 * just dragged with a mouse—, with no grip to look for:
 *  · The groups among themselves (Home, Work…), by their heading (the kit's
 *    navGroup, its chevron aside).
 *  · The lists within their group, and also from one group to another: among
 *    its lists, or on its heading (which is how one gets into an empty or a
 *    folded group). Among the loose ones, or on their section's label, a list
 *    leaves its group. A list held and let go without moving opens its menu,
 *    as a long press always did.
 *
 * The pointer is the kit's (drag.js): between two rows a dashed gap opens
 * where it would go, and the card says it in words. On release the node is
 * put there and the resulting order is sent to the server, as the sidebar
 * shows it.
 */
import { API } from './api.js';
import { state, loadWorkspace, invalidateWorkspace, orderAfterDrop } from './store.js';
import { $, $$, toast } from './util.js';
import { t } from '../suite/i18n.js';
import { makeDraggable } from '../suite/drag.js';

/**
 * Notes where each shared list has ended up: in which group and in what
 * position within it, as they look now in the sidebar.
 *
 * It is saved whole and not just what was moved because dragging one list
 * shifts the others: noting only the one that was touched would leave the
 * others pointing at positions that no longer exist.
 */
async function saveSharedPlacement() {
  if (!state.shared.length) return;
  const groups = {};
  const positions = {};
  for (const container of $$('[data-lists-of]')) {
    const target = container.dataset.listsOf;
    [...container.querySelectorAll('.nav-item')].forEach((node, i) => {
      const id = Number(node.dataset.listId);
      if (!state.shared.some((l) => l.id === id)) return;
      positions[id] = i;
      if (target && target !== 'shared') groups[id] = Number(target);
    });
  }
  await API.updateMe({ prefs: { shared_lists_group: groups, shared_lists_order: positions } });
}

/** Whatever went wrong, the sidebar is drawn again as the server has it. */
async function reload(err = null) {
  if (err) toast(err.message, { error: true });
  invalidateWorkspace();
  await loadWorkspace().catch(() => {});
}

/** A box of lists (`data-lists-of`): in a group, the kit's body of it; else loose, after its section's label. */
const groupOfBox = (box) => box.closest('.kit-nav-group');
const nameOfBox = (box) => (groupOfBox(box)?.querySelector('.kit-nav-group__label')
  || box.parentElement?.querySelector(`.kit-nav__section[data-group-drop="${box.dataset.listsOf}"]`))?.textContent || '';
const listName = (node) => node.querySelector('.kit-nav__label')?.textContent || '';
const idsIn = (container, selector, key) => [...container.children]
  .filter((node) => node.matches(selector)).map((node) => Number(node.dataset[key]));

/** A list, picked up where it is: in order among the lists of a group, or into another group, or out of them. */
function dragLists(sidebar) {
  const isShared = (node) => state.shared.some((l) => l.id === Number(node.dataset.listId));

  function plan(node, place, zone) {
    // On a group's heading or a section's label: into the box it names.
    const onHead = place.dataset.groupDrop !== undefined;
    const box = onHead ? sidebar.querySelector(`[data-lists-of="${place.dataset.groupDrop}"]`) : place.parentElement;
    if (!box?.matches('[data-lists-of]')) return null;
    // One of the person's own lists is not drawn in the shared section.
    if (box.dataset.listsOf === 'shared' && !isShared(node)) {
      return { verdict: { ok: false, text: t('app.list.dropOwnInShared') } };
    }
    const moves = box !== node.parentElement;
    const name = nameOfBox(box);
    const into = t(groupOfBox(box) ? 'app.list.toGroup' : 'app.list.toSection', { name });
    if (zone === 'whole') {
      return moves
        ? { verdict: { ok: true, text: into }, box }
        : { verdict: { ok: false, text: t('app.list.groupHere', { name }) } };
    }
    const id = Number(node.dataset.listId);
    const order = orderAfterDrop(idsIn(box, '.nav-item', 'listId'), id, Number(place.dataset.listId), zone);
    if (!moves && !order) return { verdict: { ok: false, text: t('app.task.dropUnchanged') } };
    const where = t(zone === 'before' ? 'app.task.dropBefore' : 'app.task.dropAfter', { title: listName(place) });
    return { verdict: { ok: true, text: where, detail: moves ? into : '' }, box };
  }

  return makeDraggable(sidebar, {
    items: '.nav-item[data-list-id]',
    targets: '[data-lists-of] > .nav-item, [data-group-drop]',
    // Sorted by name, the place in a group means nothing: its lists only say "this group".
    zones: (place) => (place.matches('.nav-item') && place.parentElement?.dataset.ordered === 'true' ? 'between' : 'whole'),
    // Held and let go where it was: the long press it always was, the list's menu (the kit's entry
    // is told, `kit:hold`, and opens it: views.js listNavItem).
    label: listName,
    check: (node, place, { zone }) => plan(node, place, zone)?.verdict || null,
    onDrop: (node, place, { zone }) => {
      const move = plan(node, place, zone);
      if (!move?.verdict.ok) return;
      const from = node.parentElement;
      if (zone === 'before') place.before(node);
      else if (zone === 'after') place.after(node);
      else move.box.append(node);
      move.box.querySelector('.kit-nav-group__empty')?.remove();
      saveLists(node, from);
    },
  });
}

/** The lists as they are now in the sidebar, to the server (or, shared ones, to the person's preferences). */
async function saveLists(node, from) {
  try {
    const container = node.parentElement;
    const targetGroup = container?.dataset.listsOf;
    const listId = Number(node.dataset.listId);
    if (state.shared.some((l) => l.id === listId)) {
      // The group and position of a shared list belong to whoever looks at
      // it: they go to their preferences. Touching the list would move it
      // for the owner too, who has it arranged their own way.
      await saveSharedPlacement();
    } else {
      if (container !== from && targetGroup !== undefined) {
        await API.updateList(listId, { group_id: targetGroup && targetGroup !== 'shared' ? Number(targetGroup) : null });
      }
      const ids = $$('[data-lists-of] .nav-item')
        .map((n) => Number(n.dataset.listId))
        .filter((id) => state.lists.some((l) => l.id === id));
      await API.reorderLists(ids);
      // Moving one of the person's own changes the positions of the group,
      // so the shared ones inside it have to be noted again.
      if (state.shared.length) await saveSharedPlacement();
    }
    await reload();
  } catch (err) {
    await reload(err);
  }
}

/** A group, by its heading, among the others: the loose lists stay over them, the shared ones under them. */
function dragGroups(sidebar) {
  const nameOf = (node) => node.querySelector('.kit-nav-group__label')?.textContent || '';
  function plan(node, place, zone) {
    const order = orderAfterDrop(idsIn(sidebar, '.kit-nav-group[data-group-id]', 'groupId'),
      Number(node.dataset.groupId), Number(place.dataset.groupId), zone);
    if (!order) return { verdict: { ok: false, text: t('app.task.dropUnchanged') } };
    const where = t(zone === 'before' ? 'app.task.dropBefore' : 'app.task.dropAfter', { title: nameOf(place) });
    return { verdict: { ok: true, text: where }, order };
  }
  return makeDraggable(sidebar, {
    items: '.kit-nav-group[data-group-id]',
    // By its heading: its lists are picked up on their own.
    skip: '.kit-nav-group__body',
    targets: '.kit-nav-group[data-group-id]',
    zones: 'between',
    label: nameOf,
    check: (node, place, { zone }) => plan(node, place, zone)?.verdict || null,
    onDrop: async (node, place, { zone }) => {
      const move = plan(node, place, zone);
      if (!move?.verdict.ok) return;
      if (zone === 'before') place.before(node);
      else place.after(node);
      try {
        await API.reorderGroups(move.order);
        await reload();
      } catch (err) {
        await reload(err);
      }
    },
  });
}

/** Both drags on the sidebar's lists; `destroy` lets go of them, when the frame is built again. */
export function initSidebarDrag() {
  const sidebar = $('#sidebar-lists');
  const drags = [dragLists(sidebar), dragGroups(sidebar)];
  return { destroy: () => drags.forEach((drag) => drag.destroy()) };
}
