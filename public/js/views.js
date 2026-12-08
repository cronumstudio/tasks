/** Interface rendering: sidebar, task list and detail panel. */
import {
  state, allLists, listById, currentList, detailTask, viewSettings, SMART_VIEWS, addTarget, loadWorkspace,
  openList, openSmart, openDetail, toggleTask, setTaskDone, patchTask as storePatch, removeTask, toggleImportant, toggleMyDay,
  setMyDay, inTomorrowView, sunIsOn, beforeLeavingView, sameTask,
  addSubtask, toggleSubtask, removeSubtask, renameSubtask, moveTaskToList,
  unsyncedChanges, uploadTaskFile, filesUploaded, fileLimit, removeFile, restoreFile, mayDeleteTask, mayRemoveFile,
  tellWhose, pinCategory, pinnedCategoryOf, isForLater, sidebarEpoch, notify, skipRepeatDay, offlineNow, dropInvitation,
  showAllDone,
} from './store.js';
import { attachments } from '../suite/files.js';
import {
  $, el, clear, avatar, formatDue, dueClass, formatStamp, today, addDays, toISO, autoGrow, toast,
  linkify, textOffsetFromPoint, icon, quantityText,
} from './util.js';
import {
  openListEditor, openGroupMenu, openListMenu, listMenuItems, kitItems, openQuantityEditor, popMenu,
  askRepeatScope, openItemCategories, openPublicDialog,
} from './modals.js';
import { API } from './api.js';
import { celebrate as celebrateDone, playStep } from '../suite/celebrate.js';
import { t, dateFormat, capitalize, relativeDay, compareText, currentLanguage, timeText } from '../suite/i18n.js';
import { showBanner, hideBanner, showTaskScreen, frame, APP } from './frame.js';
import { navItem, navSection, navGroup } from '../suite/shell.js';
import { checkSignal } from './offline.js';
import { moreButton, blank, inkOn, saveState, stamps, offlineBanner, searchTitle, searchBlank, highlight } from '../suite/ui.js';
import { invitationCards } from '../suite/invitation.js';
import { redrawInPlace } from '../suite/drag.js';
import { rowSwipe, keepSwipe, trashAction } from '../suite/swipe.js';
import { icon as kitIcon } from '../suite/icons.js';
import { linksRow } from '../suite/links.js';
import { crocRow } from './croc.js';
import { remindersWarning } from './push.js';
import { normalizeRepeat, firstOnOrAfter, nextDue, weekdayOf, WORKDAYS } from './repeat.js';
import { place } from './place.js';

/** The suite's celebration (Settings › Language and theme), its confetti in Tasks' root. */
const celebrate = (origin) => celebrateDone(origin, { root: place.root });

/*
 * Catalog keys picked from a map are written out in full (never built by
 * concatenation) so the key checker and a plain search can find every one.
 */
const PRIORITY_KEYS = {
  none: 'common.none',
  low: 'views.priority.low',
  medium: 'views.priority.medium',
  high: 'views.priority.high',
};
const priorityLabel = (priority) => (PRIORITY_KEYS[priority] ? t(PRIORITY_KEYS[priority]) : String(priority));

const SMART_LABEL_KEYS = {
  today: 'views.smart.today',
  tomorrow: 'views.smart.tomorrow',
  important: 'views.smart.important',
  agenda: 'views.smart.agenda',
};
/** Name of a smart view in the chosen language (the store's own label for one we have no key for). */
const smartLabel = (key) => (SMART_LABEL_KEYS[key] ? t(SMART_LABEL_KEYS[key]) : SMART_VIEWS[key]?.label || key);

const SMART_EMPTY_KEYS = {
  today: 'views.empty.today',
  tomorrow: 'views.empty.tomorrow',
  important: 'views.empty.important',
  agenda: 'views.empty.agenda',
};

/** "Today" / "Tomorrow" written by Intl, capitalised for a button or a heading. */
const dayWord = (offset) => capitalize(relativeDay(offset));

/** The shortcuts offered next to the due date field. */
const quickDates = () => [
  { label: dayWord(0), value: today() },
  { label: dayWord(1), value: addDays(1) },
  { label: t('views.detail.nextWeek'), value: addDays(7) },
];

/* Reminders: a moment to be told about a task, apart from its due date. */

/** "Tomorrow 9:00", "Friday 18:30", "12 Oct 9:00": a reminder as the row and the detail show it (the kit's time). */
export const reminderText = (iso) => {
  const date = new Date(iso);
  return `${formatDue(toISO(date))} ${timeText(date)}`;
};

/** The shortcuts: in a couple of hours (on the hour, while the day lasts), tomorrow at nine, next Monday at nine. */
function reminderShortcuts() {
  const now = new Date();
  const later = new Date(now);
  later.setMinutes(0, 0, 0);
  later.setHours(later.getHours() + 2);
  const atNine = (days) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(9, 0, 0, 0);
    return d;
  };
  const tomorrow = atNine(1);
  return [
    later.getDate() === now.getDate() && later.getHours() <= 22
      && { label: t('views.remind.later', { time: timeText(later) }), date: later },
    { label: t('views.remind.tomorrow', { time: timeText(tomorrow) }), date: tomorrow },
    { label: t('views.remind.nextWeek'), date: atNine(((8 - now.getDay()) % 7) || 7) },
  ].filter(Boolean);
}

/**
 * The date fields of the detail on screen, each with what saves it. They are
 * looked at once more when the detail closes or is redrawn, and when the app
 * goes to the background (see `flushDateFields`).
 */
const dateFields = new Set();

/**
 * Saves what a date field of the detail shows and has not saved yet. On the
 * iPhone the picked value reached the field without an event that told it, so
 * nothing was saved and the task opened again without its reminder: what the
 * field shows is what the person picked, and it is read before it goes.
 */
export function flushDateFields(why) {
  for (const save of dateFields) save(why);
}

/** What the views listen to on the page, once Tasks is drawn (main.js mount), until `signal` aborts. */
export function wireViews({ signal } = {}) {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushDateFields('hidden');
  }, { signal });
}

/**
 * A date (or date-and-time) field of the detail. Whoever uses it saves what is
 * picked without redrawing the detail (`patchTask(…, { redraw: false })`): a
 * redraw replaced the field and its calendar closed under the finger. Nor does it
 * wait for the picker to close: when that is told, and when the iPhone writes the
 * value (while picking, or only on accepting), changes from one browser to
 * another and was not something to build on. `onPicked(value)` gets each new
 * value once it settles, and what is picked shows at once (`.no-date` follows it).
 *
 * Without an event the value is still saved: the field is looked at again after
 * it loses focus, and when the detail closes or is redrawn (`flushDateFields`).
 */
function dateField(attributes, onPicked, { onIncomplete = null } = {}) {
  let last = attributes.value || '';
  let timer = null;
  const input = el('input', { class: 'kit-input', ...attributes, dataset: { picker: 'true' } });
  /**
   * Half picked: on a computer, Chrome and Edge let a date-and-time field take
   * the day without the time, and until both are there its value is empty —
   * nothing to save. Left like that, the empty field went back to its hint and
   * looked untouched: the reminder "was not saved" with no word of why. What
   * was picked stays in view and `onIncomplete` says what is missing.
   */
  const checkIncomplete = () => {
    const partial = input.validity?.badInput === true;
    input.closest('.date-field')?.classList.toggle('partial', partial);
    onIncomplete?.(partial);
  };
  const save = (why) => {
    clearTimeout(timer);
    input.closest('.date-field')?.classList.toggle('no-date', !input.value);
    checkIncomplete();
    // Half picked or half rubbed out, its value is empty: saving that took the
    // date or the reminder away. It waits for the rest; Remove is what removes.
    if (input.validity?.badInput) return;
    if (input.value === last) return;
    last = input.value;
    onPicked(input.value);
  };
  const picked = (e) => {
    input.closest('.date-field')?.classList.toggle('no-date', !input.value);
    clearTimeout(timer);
    timer = setTimeout(() => save(e.type), 400);
  };
  input.addEventListener('input', picked);
  input.addEventListener('change', picked);
  // The iPhone may write what was picked once the field has lost focus.
  input.addEventListener('blur', () => {
    checkIncomplete();
    setTimeout(() => save('blur'), 400);
    setTimeout(() => save('blur-late'), 1500);
  });
  dateFields.add(save);
  return input;
}

/** What a `datetime-local` field shows for an instant: its wall-clock time here. */
const localInputValue = (iso) => {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${toISO(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/**
 * "3 pc", "0,5 kg" — empty string if the entry carries no quantity. The number
 * is written like everywhere else a quantity is shown (see `quantityText`).
 */
export const quantityLabel = (task) => quantityText(task.quantity, task.unit);

/* -------------------------------- sidebar -------------------------------- */

/*
 * The sidebar is drawn again whole on every change —opening a list is one, it
 * becomes the active one—. The kit keeps it still meanwhile (redrawInPlace,
 * drag.js): the lists keep how far they were scrolled (an emptied box went
 * back to the top), and while something is carried it isn't touched, so
 * the rows and the gap under the pointer stay; it is drawn once it is let go.
 *
 * Only when what it shows changed, though: every task ticked, starred or moved
 * asked for it, and it used to be built again with the same lists, the same
 * counts and the same active view. `sidebarShows` is everything drawSidebar
 * reads; the epoch is the store's way of asking for it anyway (a list dragged
 * by hand moved its row in the page before the server said yes).
 */
let sidebarDrawn = null;

function sidebarShows() {
  const { user, view } = state;
  return JSON.stringify([
    sidebarEpoch(), currentLanguage(), view.type, view.key ?? null, view.id ?? null,
    user, state.groups, state.lists, state.shared, state.pending,
    user.prefs?.hide_empty_views ? state.smartCounts : null,
    // The invitations' buttons are greyed out without signal (invitationCard).
    state.pending?.length ? offlineNow() : null,
  ]);
}

export function renderSidebar() {
  if (!state.user) return;
  const box = $('#sidebar-lists');
  const smart = $('#smart-views');
  const shows = sidebarShows();
  if (sidebarDrawn && sidebarDrawn.box === box && sidebarDrawn.smart === smart && sidebarDrawn.shows === shows) return;
  redrawInPlace(box, () => {
    drawSidebar();
    sidebarDrawn = { box, smart, shows: sidebarShows() };
  });
}

function drawSidebar() {
  const user = state.user;
  if (!user) return;

  // Smart views ("Tomorrow" and the agenda can be hidden from Settings, and so
  // can every one with nothing in it). They are the kit's entries; "My Day" is
  // Tasks' "now", so it is yolk.
  const smart = clear($('#smart-views'));
  const counts = state.smartCounts;
  const hidden = [
    user.prefs?.show_tomorrow_view === false && 'tomorrow',
    user.prefs?.show_agenda_view === false && 'agenda',
    ...(user.prefs?.hide_empty_views && counts ? Object.keys(SMART_VIEWS).filter((key) => counts[key] === 0) : []),
  ].filter(Boolean);
  for (const [key, def] of Object.entries(SMART_VIEWS)) {
    if (hidden.includes(key) && !(state.view.type === 'smart' && state.view.key === key)) continue;
    smart.append(navItem({
      label: smartLabel(key),
      iconName: def.iconName,
      // How many are pending in it, as every module counts its views.
      count: counts?.[key] > 0 ? counts[key] : null,
      current: state.view.type === 'smart' && state.view.key === key,
      now: key === 'today',
      onClick: () => openSmart(key),
    }));
  }

  // The lists, as every module lays out its collections: under their section's label, the ones
  // with no group loose first, then the groups; the lists shared with the person that they have
  // put in no group of theirs, loose under a label of their own.
  const container = $('#sidebar-lists');
  clear(container);
  // Invitations go at the very top, before the views: they have to be answered for the list to
  // show up. On a phone the drawer is closed: its ☰ says one waits. Without signal they stay in
  // sight, their buttons greyed out under a line that says why (the kit's cards).
  const invites = $('#sidebar-invites');
  if (invites) clear(invites).append(...[invitationCards(state.pending.map(invitationOf), { offline: offlineNow() })].filter(Boolean));
  frame()?.setMark?.(state.pending.length);
  const grouped = new Map(state.groups.map((g) => [g.id, []]));
  const orphans = [];
  for (const list of state.lists) {
    if (list.group_id && grouped.has(list.group_id)) grouped.get(list.group_id).push(list);
    else orphans.push(list);
  }

  // Shared lists go where each person has put them. The group is decided by
  // whoever is looking, not by the list: its owner has it arranged their own way.
  const placement = user.prefs?.shared_lists_group || {};
  const looseShared = [];
  for (const list of state.shared) {
    const group = placement[list.id];
    if (group && grouped.has(group)) grouped.get(group).push(list);
    else looseShared.push(list);
  }

  container.append(
    sectionLabel(t('views.sidebar.lists'), ''),
    looseLists('', orphans),
    ...state.groups.map((group) => listGroup(group, sortLists(group, grouped.get(group.id) || []))),
  );
  if (looseShared.length) {
    container.append(sectionLabel(t('views.sidebar.sharedWithMe'), 'shared'), looseLists('shared', sortLists(null, looseShared)));
  }
}

/**
 * A section's label of the sidebar (the kit's), and a place to drop a list on (sidebar-drag.js):
 * dropped there, it goes loose under it, out of its group. `listsOf` names its box, as looseLists'.
 */
function sectionLabel(label, listsOf) {
  const node = navSection(label);
  node.dataset.groupDrop = listsOf;
  return node;
}

/**
 * Lists with no group, loose under their section's label: the person's own ('') or the ones shared
 * with them ('shared'), where lists can be ordered among themselves but none of one's own goes.
 * Their box is where they are dropped, as a group's body is, even empty: then its label takes them.
 */
function looseLists(listsOf, lists) {
  return el('div', { class: 'sidebar-loose', dataset: { listsOf, ordered: 'true' } }, lists.map((list) => listNavItem(list)));
}

/**
 * A list someone offers you, as the kit's card (suite invitation.js), with its two answers.
 *
 * Sharing is offering, not dropping a list into someone else's sidebar. Until
 * it is accepted its content is not visible and its notices do not arrive, so
 * all this says is what it is about and who it comes from.
 *
 * One that is gone meanwhile (taken back, or its list to the trash: a 404) leaves at once, saying
 * so, instead of staying there to be pressed again. Without signal its buttons are greyed out:
 * it is answered only with the server.
 */
function invitationOf(invitation) {
  const respond = async (action) => {
    if (offlineNow()) {
      toast(t('kit.offline.actions'), { error: true });
      notify('sidebar');
      return;
    }
    try {
      await action();
      await loadWorkspace();
    } catch (err) {
      if (err?.status === 404) {
        dropInvitation(invitation.id);
        toast(t('errors.no_pending_invitation'), { error: true });
        return;
      }
      toast(err.message, { error: true });
    }
  };
  return {
    from: invitation.owner, name: invitation.name, icon: invitation.icon || '📋', permission: invitation.permission,
    onDecline: () => respond(() => API.unshareList(invitation.id, state.user.id)),
    // The group is asked for on acceptance: that is when one knows what the list is about and
    // where they want it. Afterwards they would have to go looking for it. The drawer stays open
    // under the menu that asks.
    onAccept: (ev) => pickGroupOnAccept(invitation, ev, respond),
  };
}

/** On accepting, where to put it. "Shared with me" is a valid answer. */
function pickGroupOnAccept(invitation, event, respond) {
  const options = [
    ...state.groups.map((g) => ({
      icon: g.icon || '',
      iconName: g.icon ? null : 'folder',
      label: g.name,
      onClick: () => respond(() => API.acceptShare(invitation.id, g.id)),
    })),
  ];
  if (options.length) options.push('-');
  options.push({
    iconName: 'users',
    label: t('views.sidebar.sharedWithMe'),
    onClick: () => respond(() => API.acceptShare(invitation.id)),
  });
  popMenu(event, options);
}

/**
 * Order of the lists inside a group.
 *
 * In "alpha" the name decides, and `compareText` is what makes accents (and
 * the Ñ in Spanish) fall where the language's readers expect.
 *
 * By hand it is more tangled than it looks. Your own lists already come sorted
 * by the server; shared ones cannot, because their order belongs to the owner
 * and moving them would upset it. So each person keeps the position they want
 * for them and here they are slotted in where they belong.
 */
function sortLists(group, lists) {
  if (group?.sort_mode === 'alpha') {
    return [...lists].sort((a, b) => compareText(a.name, b.name));
  }
  const positions = state.user?.prefs?.shared_lists_order || {};
  const own = lists.filter((l) => l.owner_id === state.user?.id);
  const others = lists.filter((l) => l.owner_id !== state.user?.id);
  if (!others.length) return own;

  const result = [...own];
  others
    .sort((a, b) => (positions[a.id] ?? Infinity) - (positions[b.id] ?? Infinity))
    .forEach((list) => {
      const index = positions[list.id];
      if (Number.isInteger(index) && index <= result.length) result.splice(index, 0, list);
      else result.push(list);
    });
  return result;
}

/**
 * A group of lists, the kit's (navGroup), the same in every module: its chevron folds it (kept as
 * it always was, `grupo:<id>`), its name opens its menu (edit it, a new list in it, delete it), and
 * it stays open while the list open is in it. Folded, it says how many tasks it has left.
 */
function listGroup(group, lists) {
  // Sorted by name, a place in the group means nothing: its lists are only dropped into it.
  const manual = group.sort_mode !== 'alpha';
  const key = `grupo:${group.id}`;
  return navGroup({
    name: group.name,
    color: group.color || null,
    icon: group.icon || '📁',
    count: lists.reduce((n, l) => n + (l.pending_count || 0), 0) || null,
    open: !isCollapsed(key),
    keep: state.view.type === 'list' && lists.some((l) => l.id === state.view.id),
    onToggle: (open) => setCollapsed(key, !open),
    onName: (event, name) => openGroupMenu(group, name),
    empty: t('views.sidebar.noLists'),
    children: lists.map((list) => listNavItem(list, { manual })),
    // For dragging (sidebar-drag.js): the group is picked up by its head, a list dropped on that
    // head goes into it (the way into an empty or a folded one), and its body is where its lists
    // are ordered.
    data: { groupId: String(group.id) },
    headData: { groupDrop: String(group.id) },
    bodyData: { listsOf: String(group.id), ordered: manual ? 'true' : 'false' },
  });
}

function listNavItem(list, { manual = true } = {}) {
  const active = state.view.type === 'list' && state.view.id === list.id;
  const own = list.owner_id === state.user.id;
  // Its public page on (public-page.js): a globe on the other corner, as Next and Projects mark
  // theirs, so a list open to anyone with the link is not forgotten. Only its owner
  // is told the link, so only its owner sees the mark.
  const publicMark = own && list.public_url && el('span', {
    class: 'kit-nav__shared nav-public',
    title: t('kit.public.on'),
    'aria-label': t('kit.public.on'),
    role: 'img',
  }, [kitIcon('globe')]);
  // The kit's entry (navItem): its own emoji as wide as a view's icon, the kit's shared mark
  // (whose it is, in words), the public page's globe, and its menu, the same as its «…»,
  // with a right-click or a long press (a long press that picked it up is a drag, sidebar-drag.js,
  // and let go where it was opens the menu too).
  return navItem({
    label: list.name,
    title: list.name,
    emoji: list.icon || '📋',
    count: list.pending_count > 0 ? list.pending_count : null,
    current: active,
    className: 'nav-item',
    // Its colour, for the Clean look's dot in place of the emoji (styles.css).
    style: list.color ? { '--list-color': list.color } : null,
    shared: !own ? { owner: list.owner?.display_name || '?' } : list.shared ? true : null,
    marks: publicMark || null,
    // drop: a task dragged from the list can be dropped here (main.js). ref and title: the list as
    // Cronum Work's links name it (server/cards.js), another window drops things on it.
    data: { listId: list.id, drop: '', ...(Number(list.id) > 0 ? { ref: `tasks:list:${list.id}`, title: list.name } : {}) },
    onClick: () => openList(list.id),
    onMenu: (at) => openListMenu(list, { clientX: at.x, clientY: at.y }),
  });
}

/**
 * The group a list is under in the sidebar, or null. One's own lists carry it;
 * a shared one is wherever whoever is looking has put it.
 */
function groupOf(list) {
  const id = list.owner_id !== state.user?.id
    ? state.user?.prefs?.shared_lists_group?.[list.id]
    : list.group_id;
  return (id != null && state.groups.find((g) => g.id === id)) || null;
}

/**
 * The lists to move to, split by group, as the sidebar lays them out
 * (drawSidebar): one's own with no group under «Lists» first, then each group
 * with its lists in the sidebar's order, then the ones shared with the person
 * that they put in no group.
 *
 * In one long run you cannot tell whether "Pending" is the one at home or the
 * one at work, and with similar names a task ends up moved to the wrong list.
 * The browser draws the groups with their own heading.
 */
function destinationsByGroup(targets) {
  const loose = { name: t('views.sidebar.lists'), lists: [] };
  const groups = new Map(state.groups.map((g) => [g.id, { group: g, name: `${g.icon || '📁'} ${g.name}`, lists: [] }]));
  const shared = { group: null, name: `👥 ${t('views.sidebar.sharedWithMe')}`, lists: [] };

  for (const l of targets) {
    const placed = state.user?.prefs?.shared_lists_group?.[l.id];
    const group = l.owner_id !== state.user?.id
      ? (placed && groups.get(placed)) || shared
      : groups.get(l.group_id) || loose;
    group.lists.push(l);
  }

  const option = (l) => el('option', { value: String(l.id), text: `${l.icon || ''} ${l.name}` });
  const sorted = (g) => ({ ...g, lists: sortLists(g.group, g.lists) });
  return [loose, ...[...groups.values()].map(sorted), sorted(shared)]
    .filter((g) => g.lists.length)
    .map((g) => el('optgroup', { label: g.name }, g.lists.map(option)));
}


/* ------------------------------- attachments ------------------------------ */

/** The same as the server's MAX_PER_TASK (server/attachments.js): said before uploading. */
const FILES_PER_TASK = 10;

/**
 * The photos and documents of a task: the kit's "Files" (files.js), as in Projects. Photos as
 * thumbnails that open the kit's viewer, PDFs as a row with their name and size; added with the
 * button, or dropped on the detail or pasted into it; taken away to the trash with Undo.
 */
function attachmentsSection(task, editable, panel) {
  return attachments({
    files: task.files || [],
    editable,
    // Someone else's file in a list shared with you is theirs to remove (the server's ownership.js).
    mayRemove: (file) => mayRemoveFile(task, file),
    // Its ✕ is there all the same, and says whom to ask (store.js tellWhose).
    notYours: () => tellWhose(task.list_id),
    fileUrl: (file, { download = false } = {}) => API.fileUrl(file.id, download ? { download: true } : undefined),
    upload: (blob, name) => uploadTaskFile(task.id, blob, name),
    onUploaded: filesUploaded,
    remove: (file) => removeFile(file.id),
    restore: (file) => restoreFile(file.id),
    max: FILES_PER_TASK,
    maxBytes: fileLimit,
    dropTarget: editable ? panel : null,
    // Where Tasks hangs its dialogs (index.html's #modal-root), as openModal does.
    parent: $('#modal-root'),
  });
}

/** A subtask row. Outside the render so one can be added without repainting. */
function subtaskRow(sub, task, editable, { numbered = false } = {}) {
  const tickKey = `step:${sub.id}`;
  const done = shownDone(tickKey, sub.done);
  // Added to a task made offline, it waits behind it with no id of its own (store.js provisionalStep):
  // still until it has one, which the refresh after the queue goes up brings.
  const still = !editable || sub.id < 0;
  return el('div', { class: `sub-row${done ? ' done' : ''}`, dataset: { shown: `${sub.id}:${done ? 'done' : 'open'}` } }, [
      el('button', {
        class: `kit-round-check${done ? ' kit-round-check--done' : ''}`,
        type: 'button',
        disabled: still,
        'aria-label': t('views.subtask.complete'),
        'aria-pressed': done ? 'true' : 'false',
        onclick: (e) => {
          const tick = e.currentTarget;
          tick.classList.remove('pulse');
          void tick.offsetWidth;          // so that a second tap pulses again
          tick.classList.add('pulse');
          const ticked = !sub.done;
          if (!tickInPlace(tickKey, tick, ticked, () => toggleSubtask(sub.id, ticked, task.id)) || !ticked) return;
          // Each step, a short soft note; the last one of the task, the whole celebration.
          const rest = (task.subtasks || []).filter((other) => other.id !== sub.id);
          if (rest.every((other) => shownDone(`step:${other.id}`, other.done))) celebrate(tick);
          else playStep();
        },
      }),
      numbered && sub.task_number != null
        && el('span', { class: 'num', text: `#${sub.task_number}` }),
      // A field, not a piece of text: they used to be only tickable and
      // deletable, so a typo meant deleting the subtask and typing it all again.
      //
      // And a `textarea`, not an `input`: in an input long text is cut off and
      // only the part that fits can be read. Here it wraps onto several lines
      // and shows in full. Enter still ends the edit instead of inserting a
      // line break: a subtask is one piece of text, even if it shows on two lines.
      el('textarea', {
        class: 'sub-title',
        rows: '1',
        // The text goes in as content and not as `value`: a textarea has no
        // `value` attribute, so it would have stayed empty.
        maxlength: 300,
        readonly: still,
        'aria-label': t('views.subtask.text'),
        oninput: (e) => autoGrow(e.target),
        onchange: (e) => {
          const value = e.target.value.trim();
          if (!value || value === sub.title) { e.target.value = sub.title; return; }
          renameSubtask(sub.id, value, task.id).catch((err) => {
            e.target.value = sub.title;
            toast(err.message, { error: true });
          });
        },
        onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
      }, sub.title),
      // A step goes with its task: whoever may delete the task (the server's ownership.js); to
      // anyone else its ✕ says whom to ask.
      !still && el('button', {
        class: 'kit-icon-btn kit-icon-btn--small',
        type: 'button',
        title: t('views.subtask.remove'),
        onclick: () => (mayDeleteTask(task) ? removeSubtask(sub.id, task.id) : tellWhose(task.list_id)),
      }, [kitIcon('x')]),
    ]);
}

/**
 * Fits the height of the subtasks to the text they carry.
 *
 * It is separate and runs after painting because `scrollHeight` measures zero
 * while the element is not in the page: computing it when the row is created
 * would always give one line, and long text would stay cut off until someone
 * touched it.
 */
const fitSubtaskHeights = (root) => root.querySelectorAll('.sub-title').forEach(autoGrow);

/* -------------------------------- header -------------------------------- */

/*
 * The list is drawn again on every change (whole, or only the rows that changed:
 * renderTasks), kept still by the kit as the
 * sidebar is (redrawInPlace, drag.js): scrolled where it was, and left alone
 * while a task is carried. A task just dropped then stays where it was let go
 * (holdInSight), once the scroll is back.
 */
export function renderMain() {
  if (redrawInPlace($('#task-area'), drawMain)) holdInSight();
}

function drawMain() {
  renderHeader();
  renderOfflineBanner();
  renderTasks();
  renderAddForm();
}

/*
 * The list is drawn again whole on every change, and every row used to come in
 * again (a fade from below) each time: ticking one task made all of them
 * flicker. Now only what is new comes in —a row that wasn't there, or that
 * changed side, as a task ticked arriving among the done ones—, and a folded
 * group whose count grew gives a little nod instead.
 */
const SHOWN = '.task-row[data-shown], .sub-row[data-shown]';

function whatShows(root) {
  return {
    rows: new Set([...root.querySelectorAll(SHOWN)].map((row) => row.dataset.shown)),
    counts: new Map([...root.querySelectorAll('.kit-group-title[data-group]')].map((head) => [head.dataset.group, Number(head.dataset.count)])),
  };
}

function settleIn(root, before) {
  for (const row of root.querySelectorAll(SHOWN)) {
    if (before.rows.has(row.dataset.shown)) row.classList.add('stays');
  }
  for (const head of root.querySelectorAll('.kit-group-title[data-group]')) {
    const was = before.counts.get(head.dataset.group);
    if (was !== undefined && Number(head.dataset.count) > was && head.getAttribute('aria-expanded') === 'false') head.classList.add('bump');
  }
}

/*
 * A task just dragged somewhere stays where it was let go. The list is drawn
 * again whole after the move —and again when the server answers—, and what is
 * above it may have grown or shrunk (a section emptied, another one longer):
 * without this the page stays where it was and the task, and the place you
 * were looking at, slide away from under the finger. For a few seconds, and
 * until the person scrolls themselves.
 */
let inSight = null;
const SIGHT_MS = 3000;

export function keepInSight(taskId, top) {
  const area = $('#task-area');
  inSight = { id: Number(taskId), top, until: Date.now() + SIGHT_MS };
  const letGo = () => { inSight = null; };
  area.addEventListener('wheel', letGo, { once: true, passive: true });
  area.addEventListener('touchstart', letGo, { once: true, passive: true });
}

function holdInSight() {
  if (!inSight) return;
  if (Date.now() > inSight.until) { inSight = null; return; }
  const area = $('#task-area');
  const row = area.querySelector(`.task-row[data-task-id="${inSight.id}"]`);
  // In a folded section it has no place on the screen to keep.
  if (!row?.offsetParent) return;
  area.scrollTop += row.getBoundingClientRect().top - inSight.top;
}

/**
 * Notice that you are working on a copy.
 *
 * Without it, the app with no coverage seems to work normally and there is no
 * way to tell "this list is up to date" from "this list is two hours old". It
 * also says how many changes are still waiting to be uploaded: that is what
 * would be lost if the phone switched off now. It is the kit's banner without a
 * signal (offlineBanner, the same in every module): shown the moment the browser
 * says the signal went, not once the probe has failed, with "Try again" to ask
 * the server now; back online, how many are being sent.
 */
let offlineState = null;
function renderOfflineBanner() {
  offlineState ??= offlineBanner({
    show: (options) => showBanner('offline', options),
    hide: () => hideBanner('offline'),
    pending: unsyncedChanges,
    offline: () => state.offline,
    retry: checkSignal,
  });
  offlineState.paint();
}

/** Tasks put away (unmount): the banner stops listening to the page's offline and online. */
export function stopOfflineBanner() {
  offlineState?.stop();
  offlineState = null;
}

function renderHeader() {
  const header = clear($('#list-header'));
  const list = currentList();
  const content = $('[data-part="content"]');

  // A list sets its colour, with white on it; the views (My Day, Important…)
  // use the app's accent, the kit's coral for Tasks, with its own ink.
  paintListColour(content, list);

  let title;
  let subtitle;
  let menu = null;

  if (list) {
    const nameInput = el('input', {
      class: 'h-name',
      value: list.name,
      readonly: !list.can_edit || list.permission !== 'owner',
      'aria-label': t('views.header.listName'),
      onchange: async (e) => {
        const name = e.target.value.trim();
        if (!name || name === list.name) { e.target.value = list.name; return; }
        try {
          await API.updateList(list.id, { name });
          await loadWorkspace();
          renderMain();
        } catch (err) { toast(err.message, { error: true }); e.target.value = list.name; }
      },
    });
    // No "size" attribute: a long name gave the input an intrinsic width and
    // pushed the header past the width of the screen.
    // Its icon opens what the person may change: its owner, the whole editor; whoever edits it,
    // its categories, which they may add to and rename; whoever only looks, nothing. The editor
    // opened for anyone, and saving it was refused.
    const customize = list.permission === 'owner' ? () => openListEditor(list)
      : (list.can_edit ? () => openItemCategories(list) : null);
    title = el('h2', { class: 'header-title' }, [
      customize ? el('button', {
        class: 'kit-icon-btn kit-icon-btn--small',
        type: 'button',
        style: { fontSize: '24px' },
        title: list.permission === 'owner' ? t('views.header.customize') : t('modals.listMenu.categories'),
        text: list.icon || '📋',
        onclick: customize,
      }) : el('span', { class: 'kit-icon-btn kit-icon-btn--small h-list-icon', style: { fontSize: '24px' }, text: list.icon || '📋' }),
      nameInput,
    ]);

    const pending = state.tasks.filter((task) => !task.done).length;
    const chips = [];
    // The group it is under in the sidebar, tinted the way its heading is there.
    // A list with none (loose under Lists, or under Shared with me) gets no chip.
    const group = groupOf(list);
    if (group) {
      chips.push(el('span', {
        class: 'kit-chip group-chip',
        style: { '--group-color': group.color || 'var(--kit-faint)' },
        title: t('views.header.inGroup', { name: group.name }),
      }, [el('span', { text: group.icon || '📁' }), el('span', { class: 'group-chip-name', text: group.name })]));
    }
    chips.push(el('span', { class: 'kit-chip', text: t('views.header.pending', { n: pending }) }));
    // Its public page on: said here too, and the way to it.
    if (list.permission === 'owner' && list.public_url) {
      chips.push(el('button', {
        class: 'kit-chip toggle-chip public-chip',
        type: 'button',
        'aria-pressed': 'true',
        onclick: () => openPublicDialog(list),
      }, [kitIcon('globe'), el('span', { text: t('kit.public.on') })]));
    }
    if (list.owner_id !== state.user.id) {
      const name = list.owner.display_name;
      chips.push(el('span', { class: 'kit-chip' }, [
        avatar(list.owner, 'xs'),
        list.permission === 'view'
          ? t('views.header.ownedByReadOnly', { name })
          : t('views.header.ownedBy', { name }),
      ]));
    } else if (list.shares?.length) {
      chips.push(el('span', { class: 'kit-chip' }, [
        ...list.shares.map((s) => avatar(s, 'xs')),
        t('views.header.sharedWith', { names: list.shares.map((s) => s.display_name).join(', ') }),
      ]));
    }
    // All of them, those older than the list brought too (store.js RECENT_DONE_DAYS).
    const doneCount = state.tasks.filter((task) => task.done).length + state.olderDone;
    if (doneCount) {
      const showing = showsCompleted(list);
      chips.push(el('button', {
        class: 'kit-chip toggle-chip',
        type: 'button',
        title: showing ? t('views.header.hideCompleted') : t('views.header.showCompleted'),
        'aria-pressed': showing ? 'true' : 'false',
        text: t('views.header.completed', { n: doneCount }),
        onclick: () => { setShowsCompleted(list.id, !showing); renderMain(); },
      }));
    }
    subtitle = el('div', { class: 'header-sub' }, chips);
    // Its «…», the kit's and the head's one button: everything that can be done with the list,
    // asked for as it opens, in a menu under it (and one it opens, choosing a group, there too).
    menu = moreButton(() => kitItems(listMenuItems(list, menu)));
  } else if (state.view.type === 'search') {
    // "Results", as every module's search says it; how many, over the rows (tasksPlan).
    title = el('h2', { class: 'header-title' }, [
      el('span', { class: 'h-icon' }, [kitIcon('search')]),
      el('span', { text: searchTitle() }),
    ]);
  } else {
    const viewKey = SMART_VIEWS[state.view.key] ? state.view.key : 'today';
    const now = new Date();
    if (state.view.key === 'tomorrow') now.setDate(now.getDate() + 1);
    title = el('h2', { class: 'header-title' }, [
      el('span', { class: `h-icon${viewKey === 'today' ? ' kit-now' : ''}` }, [kitIcon(SMART_VIEWS[viewKey].iconName)]),
      el('span', { text: smartLabel(viewKey) }),
    ]);
    subtitle = el('div', { class: 'header-sub' }, [
      el('span', { text: dateFormat({ weekday: 'long', day: 'numeric', month: 'long' }).format(now) }),
    ]);
  }

  // The kit's head (shell.head), the same in every app of the suite: the list's icon and its name
  // (written in place), its chips under them and its «…», with ☰ where the sidebar isn't beside it.
  // Nothing else: the views and a search have no «…», as nothing there is done to them.
  const head = frame()?.head({ title: null, lead: title, actions: menu, below: subtitle });
  if (head) header.append(head.element);
  // The window's tab in Cronum Work says what is open, as Next's does.
  const name = viewTitle();
  if (name !== titled) {
    titled = name;
    place.retitle();
  }
}

let titled = null;

/** The view's name for the shell's window (its tab): the list open, the view, the search. */
export function viewTitle() {
  const list = currentList();
  if (list) return list.name;
  if (state.view.type === 'search') return `"${state.view.q}"`;
  if (state.view.type === 'smart') return smartLabel(SMART_VIEWS[state.view.key] ? state.view.key : 'today');
  return APP.name;
}

/**
 * A list's own colour over the app's accent, in the list and in its task: the
 * soft tint for what is selected and white on it, which the colours a list
 * can be given are chosen for. Without one, the kit's accent and its ink.
 */
function paintListColour(node, list) {
  if (list?.color) {
    node.style.setProperty('--accent', list.color);
    node.style.setProperty('--accent-soft', `${list.color}1a`);
    // The ink on the list's colour (its "Add" (`common.add`), the + that floats, a swipe's colour): white where
    // it reads, the kit's dark ink on a light colour (inkOn, WCAG's 4.5:1).
    node.style.setProperty('--on-accent', inkOn(list.color));
  } else {
    node.style.removeProperty('--accent');
    node.style.removeProperty('--accent-soft');
    node.style.removeProperty('--on-accent');
  }
}

/**
 * What a row is for Cronum Work's links (`tasks:task:389`, `tasks:list:12`, as server/cards.js
 * names them) and its title, as attributes: the shell carries a row with them to another window,
 * or drops another module's thing on it. The id is the task's own, never its number in the list;
 * one made without signal has none yet (a provisional, negative one), so it can't be linked.
 */
function linkRef(kind, id, title) {
  return Number(id) > 0 ? { 'data-ref': `tasks:${kind}:${id}`, 'data-title': title || '' } : {};
}

/* --------------------------- ticked, then moved --------------------------- */

/**
 * What is ticked in a list shows ticked where it is for a moment before it
 * moves (into Completed, or a step into its "done" block). It used to move at
 * once: under the finger nothing can be seen, and the row that took its place
 * could not be told from the one just ticked. Tapping again in that moment
 * takes it back, and nothing is sent.
 */
const SETTLE_MS = 700;
/** 'task:12' / 'step:5' → { done, commit, timer, leaving }: until it is sent, while it waits and while its row goes. */
const settling = new Map();

/** How a row is drawn: as it is about to be, while it settles (a redraw may come meanwhile). */
const shownDone = (key, done) => (settling.has(key) ? settling.get(key).done : done);

function showTicked(row, check, done) {
  row?.classList.toggle('done', done);
  check.classList.toggle('kit-round-check--done', done);
  check.setAttribute('aria-pressed', done ? 'true' : 'false');
}

/** Sends a tick once: when its row has gone, or before, when something can't wait (settleNow). */
function sendTick(key, entry) {
  if (settling.get(key) !== entry) return;
  clearTimeout(entry.timer);
  settling.delete(key);
  entry.commit();
}

/**
 * A tap on a row's circle: ticked (or unticked) at once on screen, and
 * `commit` once the moment has passed. → false when this tap took back the
 * one still settling. `commit` names what it was ticked to: it may be sent
 * with the task gone from the screen (store.js setTaskDone). A tap while the
 * row is already going is let be: it was sent.
 */
function tickInPlace(key, check, done, commit) {
  const row = check.closest('.task-row, .sub-row');
  const pending = settling.get(key);
  if (pending?.leaving) return false;
  if (pending) {
    clearTimeout(pending.timer);
    settling.delete(key);
    showTicked(row, check, !pending.done);
    return false;
  }
  showTicked(row, check, done);
  const entry = { done, commit, leaving: false, timer: null };
  entry.timer = setTimeout(() => { entry.leaving = true; leave(row, () => sendTick(key, entry)); }, SETTLE_MS);
  settling.set(key, entry);
  return true;
}

/**
 * Every tick still settling, sent now, its row's going included: Tasks is put
 * away (unmount), or another view is about to replace the tasks on screen
 * (store.js beforeLeavingView), and what was ticked stays ticked.
 */
export function settleNow() {
  for (const [key, entry] of [...settling]) sendTick(key, entry);
}
beforeLeavingView(settleNow);

/*
 * Then it goes: it fades and folds, and the rows below slide up into its place,
 * instead of vanishing and the rest jumping. Where it arrives (Completed, or the
 * done steps) it comes in, the only row that does.
 */
const LEAVE_MS = 240;

function leave(row, then) {
  if (!row?.isConnected || matchMedia('(prefers-reduced-motion: reduce)').matches) { then(); return; }
  let gone = false;
  const go = () => { if (!gone) { gone = true; then(); } };
  row.style.height = `${row.offsetHeight}px`;
  void row.offsetHeight;            // that height is where the fold starts from
  row.classList.add('leaving');
  row.addEventListener('transitionend', (e) => { if (e.propertyName === 'height') go(); });
  setTimeout(go, LEAVE_MS + 80);
}

/* -------------------------------- task list ------------------------------- */

/**
 * What the list shows, before a single row is drawn: a notice (loading, or
 * nothing in it) or its groups, each with its heading, its tasks in order and
 * how they are drawn.
 */
function tasksPlan() {
  // A list whose completed ones are all older than the read brought is not empty: it was drawn, before, with them.
  const older = state.view.type === 'list' ? state.olderDone : 0;
  if (state.loading && !state.tasks.length && !older) return { notice: 'loading', groups: [] };
  if (!state.tasks.length && !older) return { notice: 'empty', groups: [] };
  const groups = [];
  const add = (label, tasks, options = {}) => groups.push({ label, tasks, options });

  if (state.view.type === 'list') {
    const settings = viewSettings();
    const pending = state.tasks.filter((task) => !task.done);
    const showing = showsCompleted(currentList());
    const done = showing ? state.tasks.filter((task) => task.done) : [];
    // The completed ones the list didn't bring (older than store.js RECENT_DONE_DAYS): counted in
    // the heading, and «Show more» under the last one brings them.
    const more = showing ? older : 0;
    // Born folded: what is done is what you least need to read. Once
    // opened or closed by hand, each list remembers it.
    const doneGroup = () => add(t('views.group.completed', { n: done.length + more }), done, {
      collapsible: true,
      collapseKey: `done:${state.view.id}`,
      collapsedByDefault: true,
      ...(more ? { more } : {}),
    });

    // Grouped by product category (bakery, cleaning, bathroom…).
    if (settings.group_by_item_category) {
      const list = currentList();
      const categories = list?.item_categories || [];
      let painted = 0;
      for (const category of categories) {
        const items = pending.filter((task) => task.item_category_id === category.id);
        if (!items.length) continue;
        painted += items.length;
        add(`${category.icon} ${category.name}`, items, {
          sortable: settings.default_sort === 'manual',
          category: category.id,
          accent: category.color,
          // Per list and per section: folding Bakery in the shopping list must
          // not fold it in another list that has a section with the same name.
          collapseKey: `seccion:${state.view.id}:${category.id}`,
        });
      }
      const rest = pending.filter((task) => !task.item_category_id
        || !categories.some((c) => c.id === task.item_category_id));
      // Those without one are one more section, folded like the others (in grey, having no colour);
      // alone in the list, with no section around them, they go without a heading.
      if (rest.length) {
        add(painted ? t('views.category.none') : null, rest, {
          sortable: settings.default_sort === 'manual',
          category: 'none',
          ...(painted ? { accent: 'var(--kit-muted)', collapseKey: `seccion:${state.view.id}:none` } : {}),
        });
      }
      if (done.length || more) doneGroup();
      return { groups };
    }

    if (settings.completed_position === 'inline') {
      // Dragged only in a list in its own order, as the other branches: by name or by date the
      // drop was drawn, saved, and undone by the next refresh's sort.
      add(null, showing ? state.tasks : pending, { sortable: settings.default_sort === 'manual', ...(more ? { more } : {}) });
    } else {
      add(null, pending, { sortable: settings.default_sort === 'manual' });
      if (done.length || more) doneGroup();
    }
    return { groups };
  }

  // A search's results under their heading with how many, as in the other modules.
  if (state.view.type === 'search') {
    if (state.tasks.length) add(t('views.search.tasks'), state.tasks, { showList: true, counted: true });
    return { groups };
  }
  if (state.view.key === 'important') {
    add(null, state.tasks, { showList: true });
    return { groups };
  }

  if (state.view.key === 'tomorrow') {
    const tomorrowIso = addDays(1);
    [
      [`🌅 ${t('views.group.planned')}`, state.tasks.filter((x) => x.my_day_tomorrow)],
      [t('views.group.dueTomorrow'), state.tasks.filter((x) => !x.my_day_tomorrow && x.due_date === tomorrowIso)],
    ].filter(([, items]) => items.length)
      .forEach(([label, items]) => add(label, items, { showList: true }));
    return { groups };
  }

  // Smart views: grouped by due date (in local time, not UTC).
  const todayIso = today();
  const byDate = state.view.key === 'today'
    ? [
      [`☀️ ${t('views.group.forToday')}`, state.tasks.filter((x) => x.my_day)],
      [t('views.group.overdue'), state.tasks.filter((x) => !x.my_day && x.due_date && x.due_date < todayIso)],
      [t('views.group.dueToday'), state.tasks.filter((x) => !x.my_day && x.due_date === todayIso)],
    ]
    : [
      [t('views.group.overdue'), state.tasks.filter((x) => x.due_date < todayIso)],
      [dayWord(0), state.tasks.filter((x) => x.due_date === todayIso)],
      [t('views.group.upcoming'), state.tasks.filter((x) => x.due_date > todayIso)],
    ];
  byDate.filter(([, items]) => items.length)
    .forEach(([label, items]) => add(label, items, { showList: true }));
  return { groups };
}

/*
 * The list used to be built again whole on every change: starring one task
 * built every row of a list of five hundred, all of them again when the server
 * answered, and again when the counts came back. Now, while the list keeps its
 * shape —the same groups and headings, the same tasks in the same order, and
 * nothing a row reads from outside its task changed—, only the rows whose task
 * changed are drawn again, each in its place. Anything else draws it all, as
 * before.
 *
 * `rowsRead` is what a row reads besides its own task (taskRow): whoever makes
 * taskRow read something else from the state adds it there, or a change of it
 * would leave the rows as they were.
 */
let listDrawn = null;      // { area, shape, rows: Map(task id → { node, row }) }

const person = (user) => user && [user.id, user.display_name, user.username, user.avatar_color];

function rowsRead() {
  return [
    state.view.type, state.view.key ?? null, state.view.id ?? null, state.view.q ?? null, today(), currentLanguage(),
    person(state.user), (state.users || []).map(person),
    allLists().map((l) => [l.id, l.can_edit, l.shared, l.settings, l.item_categories, l.members]),
  ];
}

function shapeOf(plan) {
  return JSON.stringify([rowsRead(), plan.notice || null, plan.groups.map(({ label, tasks, options }) => [
    label, options, tasks.map((task) => task.id),
    options.collapseKey ? isCollapsed(options.collapseKey, !!options.collapsedByDefault) : null,
  ])]);
}

/** What a task's row is drawn from: the task, and whether it shows ticked while it settles. */
const rowOf = (task) => `${JSON.stringify(task)}|${shownDone(`task:${task.id}`, task.done)}`;

/**
 * Whether a group is drawn folded. Its rows are made only when it is unfolded (taskGroup): the
 * completed of a shopping list, born folded, were hundreds of rows built on every draw for nobody
 * to see. The shape (shapeOf) says whether each group is folded, so a
 * list patched in place has its groups folded as they were drawn.
 */
const foldedGroup = (options) => !!options.collapseKey && !!(options.collapsible || options.accent)
  && isCollapsed(options.collapseKey, !!options.collapsedByDefault);

/** Only the rows that changed, when the list kept its shape. → false when it has to be drawn whole. */
function patchRows(area, plan, shape) {
  if (!listDrawn || listDrawn.area !== area || listDrawn.shape !== shape) return false;
  const changed = [];
  for (const { tasks, options } of plan.groups) {
    if (foldedGroup(options)) continue;
    for (const task of tasks) {
      const drawn = listDrawn.rows.get(task.id);
      if (!drawn?.node || !area.contains(drawn.node)) return false;
      const row = rowOf(task);
      if (row !== drawn.row) changed.push({ task, options, drawn, row });
    }
  }
  for (const { task, options, drawn, row } of changed) {
    const node = taskRow(task, options);
    // The same row drawn again doesn't come in again; one that changed side (ticked inline) does.
    if (node.dataset.shown === drawn.node.dataset.shown) node.classList.add('stays');
    drawn.node.replaceWith(node);
    drawn.node = node;
    drawn.row = row;
  }
  return true;
}

/** The task list: only the rows that changed, or all of it, with only what is new coming in. */
function renderTasks() {
  const area = $('#task-area');
  const plan = tasksPlan();
  const shape = shapeOf(plan);
  if (patchRows(area, plan, shape)) return;

  const before = whatShows(area);
  clear(area);
  listDrawn = null;
  if (plan.notice === 'loading') {
    area.append(blank({ loading: true, page: true }));
  } else if (plan.notice === 'empty') {
    area.append(emptyState());
  }
  const rows = new Map();
  let count = 0;
  for (const { label, tasks, options } of plan.groups) {
    const group = taskGroup(label, tasks, options);
    // A folded group has no rows yet (foldedGroup): nothing of it to patch.
    if (!foldedGroup(options)) {
      const nodes = group.querySelectorAll('.task-row[data-task-id]');
      tasks.forEach((task, index) => rows.set(task.id, { node: nodes[index], row: rowOf(task) }));
      count += tasks.length;
    }
    area.append(group);
  }
  // A task shown twice would have one row patched and the other left as it was: such a list is always drawn whole.
  if (rows.size === count) listDrawn = { area, shape, rows };
  settleIn(area, before);
}

/**
 * Nothing to show in the view: the kit's blank (rule 14 of its web-kit.md), the same as every
 * module's. A view's icon is the one it has in the sidebar; a list's, the emoji the person chose
 * for it, or the kit's list without one.
 */
function emptyState() {
  // Nothing found: the kit's blank, as in every module.
  if (state.view.type === 'search') return searchBlank(state.view.q);
  if (state.view.type === 'smart' && state.view.key === 'today' && !allLists().some((l) => (l.total_count ?? l.pending_count) > 0)) {
    // Nothing anywhere yet (a new account): nothing to celebrate, the first task to add.
    return blank({
      page: true,
      iconName: 'sun', title: t('views.empty.firstTitle'), text: t('views.empty.firstText'),
      action: addTarget() ? {
        label: t('views.empty.firstAction'), iconName: 'plus', onClick: () => $('#add-task-input')?.focus(),
      } : null,
    });
  }
  if (state.view.type === 'smart') {
    return blank({
      page: true,
      iconName: SMART_VIEWS[state.view.key]?.iconName || 'check',
      text: t(SMART_EMPTY_KEYS[state.view.key] || 'views.empty.generic'),
    });
  }
  const list = currentList();
  return blank({
    page: true,
    ...(list?.icon ? { glyph: list.icon } : { iconName: 'list-todo' }),
    text: list?.can_edit ? t('views.empty.listFirst') : t('views.empty.listReadOnly'),
  });
}

function taskGroup(label, tasks, options = {}) {
  // Drawn folded, the rows wait until it is unfolded (foldedGroup).
  const nodes = foldedGroup(options) ? [] : tasks.map((task) => taskRow(task, options));
  const list = el('div', {
    class: 'task-list',
    dataset: {
      ...(options.sortable ? { sortable: 'true' } : {}),
      // Shown by categories, a section is one of them ('none': those without): a task
      // dropped among its rows, or on its heading, goes into it.
      ...(options.category !== undefined ? { category: String(options.category) } : {}),
    },
  }, nodes);
  const dropInto = options.category !== undefined ? { categoryDrop: String(options.category) } : {};
  // Unfolded for the first time since it was drawn folded: its rows, made now from the tasks as
  // they are now (the list may have been patched since), and still, as rows drawn again are.
  const fill = () => {
    if (list.childElementCount || !tasks.length) return;
    const now = tasksPlan().groups.find((g) => g.options.collapseKey === options.collapseKey)?.tasks ?? tasks;
    list.append(...now.map((task) => {
      const node = taskRow(task, options);
      node.classList.add('stays');
      return node;
    }));
  };

  // «Show more», under a list's completed ones when it brought only the recent ones (options.more).
  const more = options.more ? showMoreDone() : null;

  // Collapsible group (used for "Completed"): remembers its state per list.
  if (options.collapsible) {
    const collapsed = isCollapsed(options.collapseKey, !!options.collapsedByDefault);
    list.hidden = collapsed;
    if (more) more.hidden = collapsed;
    const caret = foldCaret();
    const header = el('button', {
      class: 'kit-group-title toggle',
      type: 'button',
      dataset: { group: options.collapseKey, count: String(tasks.length + (options.more || 0)) },
      'aria-expanded': collapsed ? 'false' : 'true',
      onclick: () => {
        const next = !list.hidden;
        if (!next) fill();
        list.hidden = next;
        if (more) more.hidden = next;
        header.setAttribute('aria-expanded', next ? 'false' : 'true');
        setCollapsed(options.collapseKey, next);
      },
    }, [caret, el('span', { text: label })]);
    return el('div', {}, [header, list, more]);
  }

  // Section header: a band in the category's colour, so it is clear at a
  // glance where each group starts and ends.
  //
  // And it folds. In the shopping list, with eleven sections, getting to
  // "Other" is a trip; with the ones you have already walked through folded,
  // what is left fits on one screen. The counter stays visible when folded:
  // otherwise a closed section looks empty.
  if (options.accent) {
    const foldable = !!options.collapseKey;
    const folded = foldable && isCollapsed(options.collapseKey);
    list.hidden = folded;
    const arrow = foldCaret();
    const head = el(foldable ? 'button' : 'div', {
      class: 'section-head',
      type: foldable ? 'button' : null,
      dataset: dropInto,
      'aria-expanded': foldable ? (folded ? 'false' : 'true') : null,
      onclick: foldable ? () => {
        const next = !list.hidden;
        if (!next) fill();
        list.hidden = next;
        head.setAttribute('aria-expanded', next ? 'false' : 'true');
        setCollapsed(options.collapseKey, next);
      } : null,
    }, [
      foldable && arrow,
      el('span', { class: 'section-name', text: label }),
      el('span', { class: 'section-count', text: String(tasks.length) }),
    ]);
    return el('div', { class: 'section-group', style: { '--section': options.accent } }, [
      head,
      list,
    ]);
  }

  return el('div', {}, [
    label && el('div', {
      class: 'kit-group-title',
      dataset: dropInto,
    }, [
      el('span', { text: label }),
      // A search's heading says how many, as the kit's searchSection does.
      options.counted && el('span', { class: 'kit-results__count', text: String(tasks.length) }),
    ]),
    list,
    more,
  ]);
}

/**
 * «Show more»: the list's older completed ones, asked for when pressed (store.js showAllDone), and
 * then all of them while the list stays open. Drawn again with them, the list has it no more.
 */
function showMoreDone() {
  const button = el('button', {
    class: 'kit-btn kit-btn--quiet kit-btn--small done-more',
    type: 'button',
    text: t('views.group.showMore'),
    onclick: () => {
      button.disabled = true;
      showAllDone().finally(() => { button.disabled = false; });
    },
  });
  return button;
}

/**
 * The kit's chevron, turned down by the CSS while what it folds is open: every fold of a list draws
 * this one (a category, the completed, the steps done), as the kit's group of lists draws its own.
 */
function foldCaret() {
  return el('span', { class: 'fold-caret' }, [kitIcon('chevron')]);
}

/*
 * Folded state of the groups, remembered in the browser. The keys already
 * stored ("grupo:<id>", "seccion:<list>:<category>", "pasos:<task>",
 * "done:<list>") keep their names: renaming them would unfold everything that
 * people have folded.
 */
const collapseStore = () => {
  try { return JSON.parse(localStorage.getItem('tasks.collapsed') || '{}'); } catch { return {}; }
};
/**
 * Is this folded?
 *
 * `defaultValue` exists because not everything starts the same way: a group of
 * lists is born open, and the finished steps of a task are born folded —they
 * are exactly what you do not want to read—. That is also why `setCollapsed`
 * stores the `false` too: if it deleted it, unfolding something that is born
 * folded would not be remembered.
 */
const isCollapsed = (key, defaultValue = false) => {
  const stored = collapseStore()[key];
  return stored === undefined ? defaultValue : !!stored;
};
function setCollapsed(key, value) {
  const store = collapseStore();
  store[key] = !!value;
  localStorage.setItem('tasks.collapsed', JSON.stringify(store));
}

/* "Show completed" filter per list (independent of the list's own setting). */
const showDoneStore = () => {
  try { return JSON.parse(localStorage.getItem('tasks.showDone') || '{}'); } catch { return {}; }
};
export function showsCompleted(list) {
  if (!list) return true;
  const stored = showDoneStore()[list.id];
  return stored == null ? list.settings.completed_position !== 'hidden' : stored;
}
export function setShowsCompleted(listId, value) {
  const store = showDoneStore();
  store[listId] = value;
  localStorage.setItem('tasks.showDone', JSON.stringify(store));
}

/** Whether the sun is on and what tapping it does, depending on the open view. */
function sunTexts(task) {
  const on = sunIsOn(task);
  if (inTomorrowView()) {
    return { on, text: on ? t('views.task.removeFromTomorrow') : t('views.task.planForTomorrow') };
  }
  return { on, text: on ? t('views.task.removeFromMyDay') : t('views.task.addToMyDay') };
}

/** What the star does when tapped: it flips the task's "important" mark. */
const importantLabel = (task) => (task.important ? t('views.task.removeFromImportant') : t('views.task.markImportant'));

/** Whom a task is assigned to, while its list assigns tasks and they still have it. */
function assigneeIn(list, task) {
  if (!task.assigned_to || list?.settings?.assign_tasks !== true) return null;
  return list.members?.find((m) => m.id === task.assigned_to) || null;
}

function taskRow(task, { showList = false } = {}) {
  const list = listById(task.list_id);
  const settings = list?.settings || viewSettings();
  const editable = list ? list.can_edit : true;
  const tickKey = `task:${task.id}`;
  const done = shownDone(tickKey, task.done);

  const check = el('button', {
    class: `kit-round-check${done ? ' kit-round-check--done' : ''}`,
    type: 'button',
    title: task.done ? t('views.task.markPending') : t('views.task.markDone'),
    'aria-label': task.done ? t('views.task.markPending') : t('views.task.markDone'),
    'aria-pressed': done ? 'true' : 'false',
    disabled: !editable,
    onclick: (e) => {
      e.stopPropagation();
      const tick = e.currentTarget;
      tick.classList.remove('pulse');
      void tick.offsetWidth;          // so that a second tap pulses again
      tick.classList.add('pulse');
      const ticked = !task.done;
      if (tickInPlace(tickKey, tick, ticked, () => setTaskDone(task.id, ticked)) && ticked) celebrate(tick);
    },
  });

  const meta = [];
  if (showList && task.list) {
    meta.push(el('span', { class: 'kit-chip', style: { borderColor: task.list.color } }, [
      `${task.list.icon || ''} ${task.list.name}`,
    ]));
  }
  // Product category: only when the list is not already grouped by it.
  if (task.item_category_id && (showList || !settings.group_by_item_category)) {
    const category = list?.item_categories?.find((c) => c.id === task.item_category_id);
    if (category) {
      meta.push(el('span', {
        class: 'kit-chip',
        style: { borderColor: category.color, color: category.color },
        text: `${category.icon} ${category.name}`,
      }));
    }
  }
  if (task.due_date && (settings.show_due_dates || showList)) {
    meta.push(el('span', { class: `due ${dueClass(task.due_date)}`, text: `📅 ${formatDue(task.due_date)}` }));
  }
  // It repeats: the arrows say so, and how, to whoever stops on them. Once done, its next one carries it.
  if (task.repeat && !task.done && (settings.show_due_dates || showList)) {
    const how = repeatText(task.repeat);
    meta.push(el('span', { class: 'repeat', title: t('views.repeat.chip', { rule: how }), 'aria-label': t('views.repeat.chip', { rule: how }), text: '🔁' }));
  }
  // A reminder still to go out. Once sent, the bell goes: it already did its job.
  // Nor is there one in a list with its reminders switched off: it would not go out.
  if (task.remind_at && !task.reminded_at && !task.done && settings.show_reminders !== false) {
    const when = reminderText(task.remind_at);
    meta.push(el('span', { class: 'remind', title: t('views.remind.chip', { when }), text: `🔔 ${when}` }));
  }
  if (settings.show_priority && task.priority && task.priority !== 'none') {
    meta.push(el('span', { class: `prio ${task.priority}`, text: `❗${priorityLabel(task.priority)}` }));
  }
  // Planned for tomorrow. In the "Tomorrow" view it is redundant: the sun says it.
  if (task.my_day_tomorrow && !task.done && !inTomorrowView() && settings.in_my_day !== false) {
    meta.push(el('span', { class: 'manana', title: t('views.task.plannedTomorrow'), text: `🌅 ${dayWord(1)}` }));
  }
  if (settings.show_subtasks && task.subtask_count) {
    meta.push(el('span', { text: `☑ ${task.subtask_done}/${task.subtask_count}` }));
  }
  if (task.file_count && settings.allow_files !== false) {
    meta.push(el('span', { text: `📎 ${task.file_count}` }));
  }
  if (settings.show_notes && task.notes) meta.push(el('span', { text: '📝' }));
  // Whom it is for. The arrow tells it apart from the bubble of who added
  // it, which is drawn the same way.
  const assignee = assigneeIn(list, task);
  if (assignee) {
    meta.push(el('span', { class: 'kit-chip assignee', title: t('views.assign.chip', { name: assignee.display_name }) }, [
      '→', avatar(assignee, 'xs'), assignee.display_name,
    ]));
  }
  // Who added it. In a shared list knowing whose each thing is helps; in a busy
  // one every row ends up with a name stuck on it and it gets in the way.
  // Each list decides. Your own things carry it too: with the bubble on only
  // the others' ones, it read as "not mine" rather than as who added it.
  if (task.created_by && (list?.shared || showList) && settings.show_author !== false) {
    const author = task.created_by === state.user.id
      ? state.user
      : state.users.find((u) => u.id === task.created_by);
    if (author) meta.push(el('span', { class: 'kit-chip' }, [avatar(author, 'xs'), author.display_name]));
  }

  const body = el('div', {
    class: 'task-body',
    onclick: () => openDetail(task.id),
  }, [
    el('div', { class: 'task-title' }, [
      // The number goes before the text and not on the line below: it is for
      // finding things with your finger while scrolling down the list, and for
      // that they all have to line up in the same column.
      settings.number_tasks && task.list_number != null
        && el('span', { class: 'num', text: `#${task.list_number}` }),
      // What was searched, marked in the title (the kit's highlight).
      el('span', { class: 'task-text' }, state.view.type === 'search' ? highlight(task.title, state.view.q) : [task.title]),
    ]),
    meta.length ? el('div', { class: 'task-meta' }, meta) : null,
  ]);

  /**
   * The quantity bubble, aligned to the right with the sun and the star rather
   * than stuck to the title: that way every row has it at the same height and
   * the view reads at a glance.
   *
   * And it is tapped to adjust it. It used to mean opening the detail panel,
   * which for "one more aubergine" is a long trip. When the list uses
   * quantities but the entry has none, a faint ＋ is left: without it, removing
   * the quantity would make it unreachable without going through the detail.
   */
  const withQuantities = settings.show_quantities === true;
  const openQuantity = (e) => {
    e.stopPropagation();
    openQuantityEditor(task, e, settings);
  };
  const bubble = task.quantity != null
    ? el('button', {
      class: 'qty',
      type: 'button',
      disabled: !editable,
      title: t('views.task.changeQuantity'),
      text: quantityLabel(task),
      onclick: openQuantity,
    })
    : (withQuantities && editable && !task.done && el('button', {
      class: 'qty vacio',
      type: 'button',
      title: t('views.task.setQuantity'),
      'aria-label': t('views.task.setQuantity'),
      text: '＋',
      onclick: openQuantity,
    }));

  // Each view is decided separately: some lists show up in Important and not
  // in My Day. If one is switched off, its icon does not even appear.
  const inMyDay = settings.in_my_day !== false;
  const inImportant = settings.in_important !== false;
  const sun = sunTexts(task);

  const actions = el('div', { class: 'task-actions' }, [
    bubble,
    inMyDay && !task.done && el('button', {
      class: `sun${sun.on ? ' on' : ''}`,
      type: 'button',
      disabled: !editable,
      title: sun.text,
      'aria-label': sun.text,
      'aria-pressed': sun.on ? 'true' : 'false',
      onclick: (e) => { e.stopPropagation(); toggleMyDay(task.id); },
    }, [icon('sun')]),
    inImportant && el('button', {
      class: `star${task.important ? ' on' : ''}`,
      type: 'button',
      disabled: !editable,
      title: importantLabel(task),
      'aria-label': importantLabel(task),
      'aria-pressed': task.important ? 'true' : 'false',
      onclick: (e) => { e.stopPropagation(); toggleImportant(task.id); },
    }, [icon('star')]),
  ]);

  const row = el('div', {
    // The kit's row: open in the detail, its soft background (rule 17 of its web-kit.md, markOpenRow).
    class: `task-row kit-list-row${done ? ' done' : ''}`,
    'aria-current': detailTask()?.id === task.id ? 'true' : null,
    // Which row it is and how it shows: drawn again the same, it doesn't come in again (renderMain).
    dataset: { taskId: task.id, listId: task.list_id, editable: editable ? 'true' : 'false', shown: `${task.id}:${done ? 'done' : 'open'}` },
    // The task as Cronum Work's links name it: carried to another window, or something dropped on it.
    ...linkRef('task', task.id, task.title),
  }, [
    el('div', { class: 'task-inner' }, [check, body, actions]),
  ]);
  // A finger across it acts on it, and in Cronum Work on a phone never brings the next module;
  // one only to read keeps the finger and does nothing.
  if (editable) swipeRow(row, task);
  else keepSwipe(row);
  return row;
}

/**
 * The row of the task open in the detail is marked (`aria-current`, the kit's soft background,
 * rule 17 of its web-kit.md), and only that one: none once the detail closes. A row drawn again
 * marks itself (taskRow).
 */
function markOpenRow(id) {
  for (const row of place.root.querySelectorAll('.task-row[aria-current]')) {
    if (row.dataset.taskId !== String(id)) row.removeAttribute('aria-current');
  }
  if (id != null) place.root.querySelector(`.task-row[data-task-id="${id}"]`)?.setAttribute('aria-current', 'true');
}

/**
 * A finger across a task's row, the kit's (rowSwipe, the same in every module): what the row
 * shows (`.task-inner`) slides over the colour of what letting go will do. To the left, to the
 * trash with Undo, a task one may delete (the server's ownership.js), and for anyone else it says
 * whom to ask (store.js tellWhose); to the right, a little
 * the star and further My Day (tomorrow, in the "Tomorrow" view), each only where the task's
 * list has it switched on, as its icon on the row. Asked as the swipe starts, so the words say
 * what the task is now.
 */
function swipeRow(row, task) {
  rowSwipe(row, {
    left: [trashAction(() => (mayDeleteTask(task) ? deleteAsked(task) : tellWhose(task.list_id)))],
    right: () => {
      const settings = listById(task.list_id)?.settings || {};
      const tomorrow = inTomorrowView();
      return [
        settings.in_important !== false && {
          label: task.important ? t('app.swipe.unstar') : t('views.task.swipeImportant'),
          iconName: 'star', tone: 'accent', run: () => toggleImportant(task.id),
        },
        settings.in_my_day !== false && {
          label: sunIsOn(task)
            ? (tomorrow ? t('views.task.removeFromTomorrow') : t('views.task.removeFromMyDay'))
            : (tomorrow ? t('views.smart.tomorrow') : t('views.smart.today')),
          iconName: 'sun', tone: 'sun', run: () => toggleMyDay(task.id),
        },
      ].filter(Boolean);
    },
  });
}

/* -------------------------------- add task -------------------------------- */

function renderAddForm() {
  const form = $('#add-task-form');
  const target = addTarget();
  const visible = !!target;
  form.hidden = !visible;
  if (visible) {
    // Short on purpose: the destination list's name did not fit on a phone and
    // was cut mid-word. When adding, the notice already says which one it went to.
    const inList = state.view.type === 'list';
    const input = $('#add-task-input');
    input.placeholder = t('views.add.placeholder', {
      name: inList ? target.list.name : smartLabel(state.view.key),
    });
    input.title = inList ? '' : t('views.add.savedIn', { name: target.list.name });
  }
  paintCategoryButton(visible ? target.list : null);
  // The history button and the dropdown depend on the open list.
  import('./suggestions.js').then((s) => { s.syncButton(); if (!visible) s.close(); });
  // And the question of where the last things added go: gone with what no longer waits.
  import('./ask-category.js').then((a) => a.sync());
}

/**
 * The button that pins a category, next to the add button.
 *
 * It only shows where it means something: a list with sections, and where you
 * can write. And when one is pinned, the button takes on its icon and colour:
 * invisible state is state nobody sees, and invisible state is how four things
 * end up in Bakery by accident.
 */
function paintCategoryButton(list) {
  const button = $('#pin-cat-btn');
  if (!button) return;
  // Not one made on the spot and still without signal: see pinnedCategoryOf.
  const categories = (list?.item_categories || []).filter((c) => c.id > 0);
  button.hidden = !(list && list.can_edit && categories.length);
  if (button.hidden) return;

  const pinned = pinnedCategoryOf(list.id);
  const category = categories.find((c) => c.id === pinned);
  // The pinned category shows its own emoji; with none, the kit's tag.
  button.replaceChildren(category ? category.icon : kitIcon('tag'));
  button.classList.toggle('fijada', !!category);
  button.style.color = category ? category.color : '';
  button.title = category
    ? t('views.add.pinned', { name: category.name })
    : t('views.add.pin');
  button.setAttribute('aria-label', button.title);

  button.onclick = (e) => popMenu(e, [
    ...categories.map((c) => ({
      // The one fixed is ticked by the kit (`current`), its emoji kept.
      icon: c.icon || '',
      iconName: c.icon ? null : 'tag',
      label: c.name,
      current: c.id === pinned,
      onClick: () => pinCategory(list.id, c.id),
    })),
    '-',
    {
      iconName: 'x',
      label: t('views.add.noPin'),
      current: pinned == null,
      onClick: () => pinCategory(list.id, null),
    },
  ]);
}

/* --------------------------------- notes ---------------------------------- */

/**
 * Two-faced notes field: at rest it shows the text with its links already
 * clickable; when tapped it becomes a normal text box, with the cursor placed
 * where you pressed. On leaving, it saves and goes back to the view.
 */
function notesField(task, editable) {
  const wrap = el('div', { class: 'notes-field' });
  const textarea = el('textarea', { class: 'kit-input notes-edit', placeholder: t('views.notes.add') });
  textarea.value = task.notes || '';
  textarea.hidden = true;

  const view = el('div', {
    class: `notes-view${task.notes ? '' : ' empty'}`,
    tabindex: editable ? '0' : null,
    title: editable ? t('views.notes.edit') : null,
  });

  const paint = () => {
    clear(view);
    view.classList.toggle('empty', !textarea.value.trim());
    if (textarea.value.trim()) view.append(...linkify(textarea.value));
    else view.append(el('span', { text: editable ? t('views.notes.add') : t('views.notes.none') }));
  };
  paint();

  const edit = (caretAt = null) => {
    if (!editable) return;
    view.hidden = true;
    textarea.hidden = false;
    autoGrow(textarea);
    textarea.focus();
    if (caretAt != null) textarea.setSelectionRange(caretAt, caretAt);
    else textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  };

  const done = () => {
    textarea.hidden = true;
    view.hidden = false;
    paint();
    const value = textarea.value;
    if (value !== (task.notes || '')) patchTask(task.id, { notes: value || null });
  };

  view.addEventListener('click', (e) => {
    // If a link was pressed, it opens: we do not go into editing.
    if (e.target.closest('a')) return;
    edit(textOffsetFromPoint(view, e.clientX, e.clientY));
  });
  view.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); edit(); }
  });
  textarea.addEventListener('blur', done);
  textarea.addEventListener('input', (e) => autoGrow(e.target));
  textarea.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // Escape discards the edit, but must not also close the whole panel: the
    // global shortcut is listening further up.
    e.preventDefault();
    e.stopPropagation();
    textarea.value = task.notes || '';
    done();
    view.focus();
  });

  wrap.append(view, textarea);
  return wrap;
}

/* ------------------------------ detail panel ------------------------------ */

/**
 * In Cronum Work, what the task in the detail is linked with in the other
 * modules (the kit's Linked row, suite-core links.js). One row for the panel,
 * kept across its redraws; on its own Tasks never shows it.
 */
let linked = null;
let linkedRef = null;
function linkedRow(task) {
  linked ??= linksRow();
  const ref = `tasks:task:${task.id}`;
  if (ref !== linkedRef) {
    linkedRef = ref;
    linked.show(ref, task.title);
  } else linked.setTitle(task.title);
  return linked.element;
}

/**
 * "Do it with Croc", the last row of an open task's details, in Cronum Work for whoever uses the
 * Croc module (croc.js). One row for the panel, kept across its redraws.
 */
let withCroc = null;

/** A link changed elsewhere (the live channel's `links`): the row reads again if it is this task's. */
export function refreshLinks(events) {
  linked?.refresh(events);
}

/**
 * How the last change made in the open task's detail went, by its list in the head (the kit's
 * saveState, as Notes' and Projects', rule 15): kept across the detail's redraws, which each change
 * brings, and started again for another task.
 */
const detailSave = { taskId: null, state: 'saved', show: null };
const paintSave = (value) => { detailSave.state = value; detailSave.show?.(value); };

/**
 * A change of a task (the store's patchTask), saying how it went in its open detail: «Guardando…»,
 * then saved, kept here without a signal, or failed. Every change the detail makes comes through here.
 */
function patchTask(taskId, patch, options) {
  const shown = sameTask(detailSave.taskId, taskId);
  if (shown) paintSave('saving');
  const job = storePatch(taskId, patch, options);
  if (shown) {
    // Without a signal the change waits in the queue and the store answers null (api.js queued),
    // as it does for a refusal: the signal tells them apart.
    Promise.resolve(job).then((answer) => paintSave(offlineNow() ? 'offline' : answer == null ? 'error' : 'saved'),
      () => paintSave('error'));
  }
  return job;
}

/** A text field someone can be typing in: not a button, a box to tick or one that is read only. */
const isTyping = (node) => (node?.tagName === 'TEXTAREA'
  || (node?.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'file', 'submit', 'reset'].includes(node.type)))
  && !node.readOnly && !node.disabled;

/* --------------------------------- repeating -------------------------------- */

const REPEAT_KEYS = { day: 'everyDay', week: 'everyWeek', month: 'everyMonth', year: 'everyYear' };
/** 1 Monday … 7 Sunday, short, in the interface language: 1 January 2024 was a Monday. */
const weekdayName = (day) => dateFormat({ weekday: 'short' }).format(new Date(2024, 0, day));
const isWorkdays = (rule) => rule.every === 'week' && (rule.interval || 1) === 1 && rule.days?.join() === WORKDAYS.join();

/** "Every 2 weeks · Mon, Thu", "Every month · on the 15th", "Weekdays · after completing it". */
function repeatText(rule) {
  const n = rule.interval || 1;
  const parts = [isWorkdays(rule) ? t('views.repeat.weekdays') : t(`views.repeat.${REPEAT_KEYS[rule.every]}`, { n })];
  if (rule.every === 'week' && !isWorkdays(rule) && rule.days?.length) parts.push(rule.days.map(weekdayName).join(', '));
  if (rule.from !== 'done' && rule.every === 'month' && rule.day) parts.push(t('views.repeat.onDay', { day: rule.day }));
  if (rule.from !== 'done' && rule.every === 'year' && rule.day && rule.month) {
    parts.push(dateFormat({ day: 'numeric', month: 'long' }).format(new Date(2024, rule.month - 1, rule.day)));
  }
  if (rule.from === 'done') parts.push(t('views.repeat.afterDone'));
  if (rule.until) {
    const [y, m, d] = rule.until.split('-').map(Number);
    parts.push(t('views.repeat.untilShort', { date: dateFormat({ day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(y, m - 1, d)) }));
  }
  return parts.join(' · ');
}

/** Which of the menu's choices a rule is: one of the plain ones, or "custom". */
function repeatChoice(rule) {
  if (!rule) return 'none';
  if ((rule.interval || 1) !== 1) return 'custom';
  if (isWorkdays(rule)) return 'weekdays';
  return rule.every;
}

/** Tasks whose editor shows every option (interval and unit) though their rule is a plain one. */
const customRepeat = new Set();

/** A task whose date belongs to a series: what changes it or deletes it asks first. */
const inSeries = (task) => Boolean(task.repeat) && !task.done && Boolean(task.due_date);

/**
 * A new due date, asking first when the task repeats: only this one keeps the rule's day (the next
 * falls where it always did); this one and the following move it. Left without choosing, nothing
 * changes and the field shows the date it had. Taking the date away asks nothing: it stops repeating.
 */
async function dueAsked(task, value, options = {}) {
  if (!inSeries(task) || !value || value === task.due_date) {
    patchTask(task.id, { due_date: value }, options);
    return;
  }
  const scope = await askRepeatScope(t('views.repeat.whichDate'));
  if (!scope) {
    notify('detail');
    return;
  }
  patchTask(task.id, scope === 'this' ? { due_date: value, repeat_scope: 'this' } : { due_date: value });
}

/**
 * Deleting a task, asking first when it repeats: only this one skips its date and it moves on to
 * the next (store.js skipRepeatDay); this one and the following send it to the trash, as any.
 */
async function deleteAsked(task) {
  if (!inSeries(task)) {
    removeTask(task.id);
    return;
  }
  const scope = await askRepeatScope(t('views.repeat.whichDelete'));
  if (scope === 'this') skipRepeatDay(task.id);
  else if (scope === 'following') removeTask(task.id);
  else notify('main');
}

/**
 * The detail's Repeat (public/js/repeat.js): a menu of the usual ones and "Custom…" (every N days,
 * weeks, months or years), the weekdays for a weekly one, whether it counts from the due date or
 * from completing it, and the date the next one would get. Each change goes up as a whole rule,
 * already normalized, so the screen shows what the server keeps; set on a task without a date,
 * the date goes with it (the rule's first day from today).
 *
 * Each change builds on the last one saved here (`now`), not on the rule the section was drawn
 * with: while the number keeps the cursor the detail isn't drawn again (renderDetail waits for
 * the field to be left), so "every 2", then a day, saved the day over "every 1" (seen in
 * production on 1.152.0). The days' chips show their new state at once for the same reason.
 */
export function repeatSection(task, editable) {
  const rule = task.repeat ? normalizeRepeat(task.repeat, task.due_date || today()) : null;
  let now = rule;
  const choice = repeatChoice(rule);
  const custom = Boolean(rule) && (choice === 'custom' || customRepeat.has(task.id));
  const anchor = task.due_date || today();
  const save = (raw) => {
    const next = raw ? normalizeRepeat({ from: now?.from, ...raw }, anchor) : null;
    now = next;
    const patch = { repeat: next };
    if (next && !task.due_date) patch.due_date = firstOnOrAfter(next, today());
    patchTask(task.id, patch);
  };
  const plain = {
    day: { every: 'day' },
    weekdays: { every: 'week', days: WORKDAYS },
    week: { every: 'week', days: [weekdayOf(anchor)] },
    month: { every: 'month' },
    year: { every: 'year' },
  };
  const menu = el('select', {
    class: 'kit-input',
    disabled: !editable,
    'aria-label': t('views.repeat.title'),
    onchange: (e) => {
      const value = e.target.value;
      if (value === 'custom') {
        customRepeat.add(task.id);
        save(now ?? { every: 'week', days: [weekdayOf(anchor)] });
        return;
      }
      customRepeat.delete(task.id);
      save(value === 'none' ? null : plain[value]);
    },
  }, [
    el('option', { value: 'none', text: t('views.repeat.none') }),
    el('option', { value: 'day', text: t('views.repeat.everyDay', { n: 1 }) }),
    el('option', { value: 'weekdays', text: t('views.repeat.weekdays') }),
    el('option', { value: 'week', text: t('views.repeat.everyWeek', { n: 1 }) }),
    el('option', { value: 'month', text: t('views.repeat.everyMonth', { n: 1 }) }),
    el('option', { value: 'year', text: t('views.repeat.everyYear', { n: 1 }) }),
    el('option', { value: 'custom', text: t('views.repeat.custom') }),
  ]);
  menu.value = custom ? 'custom' : choice;

  const parts = [el('h4', { class: 'kit-label', text: t('views.repeat.title') }), menu];
  if (rule && custom) {
    const interval = el('input', {
      class: 'kit-input', type: 'number', min: '1', max: '99', inputmode: 'numeric', value: String(rule.interval || 1),
      disabled: !editable, 'aria-label': t('views.repeat.every'),
      onchange: (e) => {
        const n = Math.round(Number(e.target.value));
        if (Number.isInteger(n) && n >= 1 && n <= 99 && n !== now.interval) save({ ...now, interval: n });
        else e.target.value = String(now.interval || 1);
      },
    });
    const unit = el('select', {
      class: 'kit-input',
      disabled: !editable,
      onchange: (e) => save({ every: e.target.value, interval: now.interval, from: now.from }),
    },['day', 'week', 'month', 'year'].map((u) => el('option', { value: u, text: t(`views.repeat.unit.${u}`, { n: rule.interval || 1 }) })));
    unit.value = rule.every;
    parts.push(el('div', { class: 'repeat-every' }, [el('span', { text: t('views.repeat.every') }), interval, unit]));
  }
  if (rule?.every === 'week' && (custom || choice === 'week')) {
    const chips = [1, 2, 3, 4, 5, 6, 7].map((day) => el('button', {
      class: 'kit-chip kit-chip--large',
      type: 'button',
      text: weekdayName(day),
      disabled: !editable,
      'aria-pressed': rule.days.includes(day) ? 'true' : 'false',
      onclick: () => {
        if (now?.every !== 'week') return;
        const days = now.days.includes(day) ? now.days.filter((d) => d !== day) : [...now.days, day];
        // At least one: a week with no day would never come round.
        if (!days.length) return;
        save({ ...now, days });
        chips.forEach((chip, at) => chip.setAttribute('aria-pressed', now.days.includes(at + 1) ? 'true' : 'false'));
      },
    }));
    parts.push(el('div', { class: 'repeat-days', role: 'group', 'aria-label': t('views.repeat.days') }, chips));
  }
  if (rule) {
    parts.push(el('span', { class: 'repeat-label', 'aria-hidden': 'true', text: t('views.repeat.from') }));
    parts.push(el('div', { class: 'kit-segmented repeat-from', role: 'group', 'aria-label': t('views.repeat.from') },
      [['due', t('views.repeat.fromDue')], ['done', t('views.repeat.fromDone')]].map(([from, text]) => el('button', {
        type: 'button',
        text,
        disabled: !editable,
        'aria-pressed': (rule.from || 'due') === from ? 'true' : 'false',
        onclick: () => { if (now && (now.from || 'due') !== from) save({ ...now, from }); },
      }))));
    // Its last day, or none: what "this one and the following" deleted from a day leaves, too.
    const until = dateField({
      type: 'date', value: rule.until || '', min: task.due_date || '', disabled: !editable, 'aria-label': t('views.repeat.until'),
    }, (value) => { if (now) save({ ...now, until: value || null }); });
    parts.push(el('span', { class: 'repeat-label', 'aria-hidden': 'true', text: t('views.repeat.until') }));
    parts.push(el('label', { class: `date-field${rule.until ? '' : ' no-date'}` }, [until]));
    const next = nextDue(rule, task.due_date, today());
    parts.push(el('p', { class: 'kit-hint', text: next ? t('views.repeat.nextHint', { date: formatDue(next) }) : t('views.repeat.last') }));
  }
  return el('div', { class: 'detail-section repeat-section' }, parts);
}

export function renderDetail() {
  const panel = $('[data-part="detail"]');
  const task = detailTask();

  if (!task) {
    flushDateFields('close');
    dateFields.clear();
    panel.classList.remove('open');
    panel.setAttribute('aria-hidden', 'true');
    place.root.classList.remove('detail-open');
    markOpenRow(null);
    // Back to the list: its screen on a phone, the whole width on a computer.
    showTaskScreen(false);
    setTimeout(() => { if (!detailTask()) clear(panel); }, 240);
    return;
  }

  // Not while one of its pickers is open, or while something is being typed
  // in it (the title, the notes, a step): replacing the field closes the
  // picker under the finger (see dateField), and takes the half-typed text
  // with it, the keyboard too on the iPhone. A change from elsewhere —another
  // device, the reminder going out, a photo finishing its upload, the live
  // channel resyncing— is drawn once the field is left. The same task when it
  // was drawn with its provisional id and has just gone up (store.js).
  const picking = document.activeElement;
  if ((picking?.dataset?.picker || isTyping(picking))
    && panel.contains(picking) && sameTask(panel.dataset.taskId, task.id)) {
    if (!picking.dataset.redrawPending) {
      picking.dataset.redrawPending = 'true';
      picking.addEventListener('blur', () => setTimeout(renderDetail, 0), { once: true });
    }
    return;
  }

  // The fields about to be replaced: what they show and was not saved, is now.
  flushDateFields('redraw');
  dateFields.clear();

  const list = listById(task.list_id);
  const settings = list?.settings || viewSettings();
  const editable = list ? list.can_edit : false;
  if (!sameTask(detailSave.taskId, task.id)) {
    detailSave.taskId = task.id;
    detailSave.state = offlineNow() ? 'offline' : 'saved';
  }
  const saving = saveState(detailSave.state);
  detailSave.show = saving.set;
  clear(panel);
  panel.dataset.taskId = String(task.id);
  paintListColour(panel, list);
  panel.classList.add('open');
  panel.setAttribute('aria-hidden', 'false');
  place.root.classList.add('detail-open');
  markOpenRow(task.id);
  // The task's screen on a phone (the bar's back button returns), its column on a computer.
  showTaskScreen(true);

  const scroll = el('div', { class: 'detail-scroll' });

  /* Title + check */
  const titleInput = el('textarea', {
    class: 'detail-title',
    rows: 1,
    readonly: !editable,
    'aria-label': t('views.detail.titleLabel'),
    onblur: (e) => {
      const value = e.target.value.trim();
      if (value && value !== task.title) patchTask(task.id, { title: value });
      else e.target.value = task.title;
    },
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } },
    oninput: (e) => autoGrow(e.target),
  });
  titleInput.value = task.title;

  const sun = sunTexts(task);
  scroll.append(el('div', { class: 'detail-title-row' }, [
    el('button', {
      class: `kit-round-check${task.done ? ' kit-round-check--done' : ''}`,
      type: 'button',
      disabled: !editable,
      'aria-label': t('views.detail.complete'),
      onclick: (e) => { if (!task.done) celebrate(e.currentTarget); toggleTask(task.id); },
    }),
    titleInput,
    settings.in_my_day !== false && el('button', {
      class: `sun big${sun.on ? ' on' : ''}`,
      type: 'button',
      disabled: !editable || task.done,
      title: sun.text,
      'aria-label': sun.text,
      'aria-pressed': sun.on ? 'true' : 'false',
      onclick: () => toggleMyDay(task.id),
    }, [icon('sun')]),
    settings.in_important !== false && el('button', {
      class: `star big${task.important ? ' on' : ''}`,
      type: 'button',
      disabled: !editable,
      title: importantLabel(task),
      'aria-label': t('views.task.markImportant'),
      'aria-pressed': task.important ? 'true' : 'false',
      onclick: () => toggleImportant(task.id),
    }, [icon('star')]),
  ]));

  /* What it is linked with in the other modules of Cronum Work */
  scroll.append(linkedRow(task));

  /* Whom it is for: someone who can edit the list, where the list assigns tasks. */
  if (list && settings.assign_tasks === true) {
    const editors = (list.members || []).filter((m) => m.can_edit);
    const select = el('select', {
      class: 'kit-input',
      disabled: !editable,
      'aria-label': t('views.assign.title'),
      onchange: (e) => patchTask(task.id, { assigned_to: e.target.value ? Number(e.target.value) : null }),
    }, [
      el('option', { value: '', text: t('views.assign.nobody') }),
      ...editors.map((m) => el('option', {
        value: String(m.id),
        text: m.id === state.user.id ? t('views.assign.you', { name: m.display_name }) : m.display_name,
      })),
    ]);
    select.value = assigneeIn(list, task) ? String(task.assigned_to) : '';
    scroll.append(el('div', { class: 'detail-section' }, [
      el('h4', { class: 'kit-label', text: t('views.assign.title') }),
      select,
    ]));
  }

  /* Product category */
  const itemCategories = list?.item_categories || [];
  if (itemCategories.length) {
    const select = el('select', {
      class: 'kit-input',
      disabled: !editable,
      'aria-label': t('views.detail.category'),
      onchange: (e) => patchTask(task.id, { item_category_id: e.target.value ? Number(e.target.value) : null }),
    }, [
      el('option', { value: '', text: t('views.category.none') }),
      ...itemCategories.map((c) => el('option', { value: String(c.id), text: `${c.icon} ${c.name}` })),
    ]);
    select.value = task.item_category_id ? String(task.item_category_id) : '';
    scroll.append(el('div', { class: 'detail-section' }, [
      el('h4', { class: 'kit-label', text: t('views.detail.category') }),
      select,
      el('p', { class: 'kit-hint', text: t('views.detail.categoryHint') }),
    ]));
  }

  /* Priority: among the first options, right under the category, not
     below the dates and the reminder where it had to be scrolled to. */
  if (settings.show_priority) {
    scroll.append(el('div', { class: 'detail-section' }, [
      el('h4', { class: 'kit-label', text: t('views.detail.priority') }),
      el('div', { class: 'kit-segmented' }, ['none', 'low', 'medium', 'high'].map((p) => el('button', {
        type: 'button',
        'aria-pressed': task.priority === p ? 'true' : 'false',
        disabled: !editable,
        text: priorityLabel(p),
        onclick: () => patchTask(task.id, { priority: p }),
      }))),
    ]));
  }

  /* Quantity and unit */
  if (settings.show_quantities) {
    const amount = el('input', {
      class: 'kit-input',
      type: 'number',
      min: '0',
      step: 'any',
      inputmode: 'decimal',
      placeholder: t('fields.quantity'),
      value: task.quantity ?? '',
      disabled: !editable,
      onchange: (e) => patchTask(task.id, {
        quantity: e.target.value === '' ? null : e.target.value,
        unit: unitSelect.value,
      }),
    });
    const unitSelect = el('select', {
      class: 'kit-input',
      disabled: !editable,
      onchange: () => {
        if (amount.value !== '') patchTask(task.id, { quantity: amount.value, unit: unitSelect.value });
      },
    }, (settings.units || []).map((u) => el('option', { value: u, text: u })));
    if (task.unit && !settings.units.includes(task.unit)) {
      // A unit that is no longer configured: it is still offered so it is not lost.
      unitSelect.append(el('option', { value: task.unit, text: t('views.detail.unitRetired', { unit: task.unit }) }));
    }
    unitSelect.value = task.unit || settings.units[0] || '';

    scroll.append(el('div', { class: 'detail-section' }, [
      el('h4', { class: 'kit-label', text: t('fields.quantity') }),
      el('div', { class: 'qty-row' }, [
        amount,
        unitSelect,
        editable && task.quantity != null && el('button', {
          class: 'kit-btn kit-btn--small kit-btn--danger-quiet',
          type: 'button',
          text: t('common.remove'),
          onclick: () => patchTask(task.id, { quantity: null, unit: null }),
        }),
      ]),
    ]));
  }

  /* Subtasks */
  if (settings.show_subtasks) {
    const pendingSubs = task.subtasks.filter((s) => !s.done);
    const doneSubs = task.subtasks.filter((s) => s.done);
    const numbered = settings.number_subtasks === true;
    const rows = pendingSubs.map((sub) => subtaskRow(sub, task, editable, { numbered }));

    const subInput = el('input', {
      placeholder: t('views.subtask.add'),
      maxlength: 300,
      disabled: !editable,
      onkeydown: async (e) => {
        if (e.key !== 'Enter') return;
        const value = e.target.value.trim();
        if (!value) return;
        e.target.value = '';
        try {
          // The row is added by hand and the panel is not repainted: that way
          // the field being typed in survives, and with it the phone's keyboard.
          const created = await addSubtask(task.id, value);
          const subList = $('[data-part="detail"] .sub-list');
          if (created && subList) {
            const row = subtaskRow(created, task, editable, { numbered });
            // Finished steps go at the end, so the new one goes right before the
            // first struck-through one; at the end it would sit behind them.
            const firstDone = subList.querySelector('.sub-row.done');
            if (firstDone) subList.insertBefore(row, firstDone);
            else subList.append(row);
            fitSubtaskHeights(row);   // it is in the page now: it can be measured
          }
        } catch (err) { toast(err.message, { error: true }); }
      },
    });

    /**
     * The finished steps, folded.
     *
     * In a task with fifteen steps, twelve of them done, what is left to do is
     * lost among the strikethroughs. They go in their own block, born closed:
     * that is what they are for, not being read. If it is unfolded, it is
     * remembered per task.
     */
    const doneBlock = () => {
      const foldKey = `pasos:${task.id}`;
      const folded = isCollapsed(foldKey, true);
      const box = el('div', { class: 'sub-list' }, doneSubs.map((s) => subtaskRow(s, task, editable, { numbered })));
      box.hidden = folded;
      const arrow = foldCaret();
      const head = el('button', {
        class: 'kit-group-title toggle sub-hechas',
        type: 'button',
        dataset: { group: foldKey, count: String(doneSubs.length) },
        'aria-expanded': folded ? 'false' : 'true',
        onclick: () => {
          const next = !box.hidden;
          box.hidden = next;
          // Drawn folded, its steps couldn't be measured: now they can.
          if (!next) fitSubtaskHeights(box);
          head.setAttribute('aria-expanded', next ? 'false' : 'true');
          setCollapsed(foldKey, next);
        },
      }, [arrow, el('span', { text: t('views.subtask.done', { n: doneSubs.length }) })]);
      return el('div', {}, [head, box]);
    };

    scroll.append(el('div', { class: 'detail-section' }, [
      el('h4', { class: 'kit-label', text: t('kit.usage.items.subtasks') }),
      el('div', { class: 'sub-list' }, rows),
      doneSubs.length ? doneBlock() : null,
      editable && el('div', { class: 'sub-add' }, [el('span', { text: '＋' }), subInput]),
    ]));
  }

  /* My Day: today, tomorrow or nothing. It is what you use when preparing the
     next day from a list, without having to go to the "Tomorrow" view. */
  if (settings.in_my_day !== false && editable && !task.done) {
    const current = task.my_day ? 'today' : (task.my_day_tomorrow ? 'tomorrow' : null);
    scroll.append(el('div', { class: 'detail-section' }, [
      el('h4', { class: 'kit-label', text: t('views.smart.today') }),
      el('div', { class: 'kit-segmented' }, [[null, t('common.no')], ['today', `☀️ ${dayWord(0)}`], ['tomorrow', `🌅 ${dayWord(1)}`]]
        .map(([day, text]) => el('button', {
          type: 'button',
          text,
          'aria-pressed': current === day ? 'true' : 'false',
          onclick: () => { if (current !== day) setMyDay(task.id, day); },
        }))),
    ]));
  }

  /* Date */
  if (settings.show_due_dates) {
    // Always there and shown or hidden in place: what the field saves does not redraw the detail.
    const removeDate = editable && el('button', {
      class: 'kit-btn kit-btn--small kit-btn--danger-quiet',
      type: 'button',
      hidden: !task.due_date,
      text: t('common.remove'),
      onclick: () => patchTask(task.id, { due_date: null }),
    });
    const dateInput = dateField({
      type: 'date',
      value: task.due_date || '',
      disabled: !editable,
      'aria-label': t('views.detail.dueDate'),
    }, (value) => {
      dueAsked(task, value || null, { redraw: false });
      if (removeDate) removeDate.hidden = !value;
    });
    // Empty, the iPhone draws a blank box that nobody takes for a date: it says
    // what it is for until it has one. The taps go through to the field below.
    const dateHint = el('span', { class: 'date-hint', 'aria-hidden': 'true', text: `📅 ${t('views.detail.pickDate')}` });
    scroll.append(el('div', { class: 'detail-section' }, [
      el('h4', { class: 'kit-label', text: t('views.detail.dueDate') }),
      editable && el('div', { class: 'quick-dates' }, [
        ...quickDates().map((q) => el('button', {
          class: 'kit-btn kit-btn--small',
          type: 'button',
          text: q.label,
          onclick: () => dueAsked(task, q.value),
        })),
        removeDate,
      ]),
      el('label', { class: `date-field${task.due_date ? '' : ' no-date'}` }, [dateInput, editable && dateHint]),
    ]));
  }

  /* Repeat: by its due date, so only where the list has dates; not on one done, whose next carries it. */
  if (settings.show_due_dates && !task.done && (editable || task.repeat)) {
    scroll.append(repeatSection(task, editable));
  }

  /* Reminder: apart from the due date, the moment to be told about it,
     with a push notice to everyone who has the list. Only in a list that
     reminds: it is one of its switches. */
  if (settings.show_reminders !== false && ((editable && !task.done) || task.remind_at)) {
    // The time picked here is turned into an instant by the browser, in its own zone.
    const reminderPatch = (date) => ({ remind_at: date ? date.toISOString() : null, reminded_at: null });
    const setReminder = (date) => patchTask(task.id, reminderPatch(date));
    const removeReminder = editable && !task.done && el('button', {
      class: 'kit-btn kit-btn--small kit-btn--danger-quiet',
      type: 'button',
      hidden: !task.remind_at,
      text: t('common.remove'),
      onclick: () => setReminder(null),
    });
    const sent = task.reminded_at && el('p', { class: 'kit-hint', text: t('views.remind.sent', { when: reminderText(task.remind_at) }) });
    // A reminder is for later. Opened empty, the iPhone fills the field with this
    // very minute, and saving that would send it at once; a time already gone is
    // no reminder either. Neither is saved, and a line under the field says so
    // until a time that is for later is picked. The field is never touched.
    // The next minute is later: at 10:37:45, 10:38 is (`isForLater`).
    const notLater = el('p', { class: 'kit-hint', hidden: true, text: t('views.remind.future') });
    // The day without the time (a computer's picker allows it) is no reminder yet.
    const needsTime = el('p', { class: 'kit-hint', hidden: true, text: t('views.remind.needTime') });
    const remindInput = dateField({
      type: 'datetime-local',
      value: task.remind_at ? localInputValue(task.remind_at) : '',
      disabled: !editable || task.done,
      'aria-label': t('views.remind.title'),
    }, (value) => {
      const date = value ? new Date(value) : null;
      const later = !date || isForLater(date);
      notLater.hidden = later;
      if (!later) return;
      patchTask(task.id, reminderPatch(date), { redraw: false });
      if (removeReminder) removeReminder.hidden = !date;
      if (sent) sent.hidden = true;
    }, { onIncomplete: (partial) => { needsTime.hidden = !partial; } });
    // Said before one is set, not after it fails to come: this device or
    // this list keeps the person from getting it. Not when it is someone else's
    // task, whose reminders go only to them.
    const forSomeoneElse = settings.assign_tasks && task.assigned_to != null && task.assigned_to !== state.user?.id;
    const warning = !task.done && !forSomeoneElse && remindersWarning({ listId: task.list_id });
    scroll.append(el('div', { class: 'detail-section' }, [
      el('h4', { class: 'kit-label', text: t('views.remind.title') }),
      editable && !task.done && el('div', { class: 'quick-dates' }, [
        ...reminderShortcuts().map((s) => el('button', {
          class: 'kit-btn kit-btn--small',
          type: 'button',
          text: s.label,
          onclick: () => setReminder(s.date),
        })),
        removeReminder,
      ]),
      el('label', { class: `date-field${task.remind_at ? '' : ' no-date'}` }, [
        remindInput,
        editable && !task.done && el('span', { class: 'date-hint', 'aria-hidden': 'true', text: `🔔 ${t('views.remind.pick')}` }),
      ]),
      needsTime,
      notLater,
      sent,
      warning,
    ]));
  }

  /* Notes */
  if (settings.show_notes) {
    scroll.append(el('div', { class: 'detail-section' }, [
      el('h4', { class: 'kit-label', text: t('views.notes.title') }),
      notesField(task, editable),
    ]));
  }

  /* Photos and files, if the list allows them. They are switched off per list
     because in a shopping list the button only gets in the way, and in a
     renovation one it is the first thing you need. Last of the task's own
     fields: most tasks carry none, and higher up the button stood between the
     steps and the dates. "Move to" comes after: it is an action, not a field. */
  if (settings.allow_files !== false) scroll.append(attachmentsSection(task, editable, panel));

  /* Move to another list */
  if (editable) {
    const targets = allLists().filter((l) => l.can_edit && l.id !== task.list_id);
    if (targets.length) {
      scroll.append(el('div', { class: 'detail-section' }, [
        el('h4', { class: 'kit-label', text: t('views.detail.moveTo') }),
        el('select', {
          class: 'kit-input',
          'aria-label': t('views.detail.moveTo'),
          // Said no to (the copy, giving it away) or refused: back to the list it is in.
          onchange: async (e) => {
            const picker = e.target;
            if (picker.value && !(await moveTaskToList(task.id, picker.value))) picker.value = '';
          },
        }, [
          el('option', {
            value: '',
            text: `${list?.icon || ''} ${list?.name || t('views.detail.currentList')}`,
            selected: true,
          }),
          ...destinationsByGroup(targets),
        ]),
      ]));
    }
  }

  /* Do it with Croc: the way into the game's level for a real task, last of the details */
  withCroc ??= crocRow();
  const crocElement = withCroc.show(task);
  if (crocElement) scroll.append(crocElement);

  /* Header and footer */
  const author = state.users.find((u) => u.id === task.created_by);
  const editor = state.users.find((u) => u.id === task.updated_by);
  // Showing the modification only makes sense if it differs from the creation.
  const modified = task.updated_at && task.updated_at !== task.created_at;
  // The kit's head over a detail, the same in every module: ← on a phone and × beside the list
  // (the kit's, which Escape does too: onBack, frame.js), the task's list, and its «…» with what
  // is done to the task, "Delete" (`kit.delete`) last, in red: to the trash without a question, back with Undo
  // (store.js), as when swiped. Its star and sun stay by its title; with nothing to do, no «…».
  // In a list shared with you only the tasks you made go (the server's ownership.js): "Delete" is
  // there for whoever edits it all the same, and to anyone else says whom to ask.
  const head = frame()?.head({
    pane: 'detail', title: null,
    lead: [el('span', { class: 'detail-list', text: list ? `${list.icon || ''} ${list.name}` : t('kit.links.kinds.task') }),
      editable ? saving.node : null],
    actions: editable ? [moreButton(() => [
      {
        label: t('kit.delete'), iconName: 'trash', danger: true,
        onClick: () => (mayDeleteTask(task) ? deleteAsked(task) : tellWhose(task.list_id)),
      },
    ])] : [],
  });
  panel.append(
    ...(head ? [head.element] : []),
    scroll,
    // Who made it and who changed it last, in the kit's words, the same as Projects' (rule 15).
    el('div', { class: 'detail-foot' }, [
      el('div', { class: 'kit-stamps' }, stamps({
        author: author?.display_name, createdVia: task.created_via, created: task.created_at,
        editor: editor?.display_name, updatedVia: task.updated_via, updated: modified ? task.updated_at : null,
        completed: task.done ? task.completed_at : null,
      }, { format: formatStamp }).map((text) => el('span', { text }))),
    ]),
  );

  // It is in the page now: it can be measured. It is done here and not inside
  // the `requestAnimationFrame` because a frame is not guaranteed —in a
  // background tab it never comes— and this is not an animation, it is a measurement.
  fitSubtaskHeights(panel);
  // The title's is also left for the next frame: if the font finishes loading
  // later, the measurement above comes up short.
  requestAnimationFrame(() => {
    autoGrow(titleInput);
    fitSubtaskHeights(panel);
  });
}

/* --------------------------------- exported -------------------------------- */

export function render(dirty) {
  if (dirty.has('sidebar')) renderSidebar();
  if (dirty.has('main')) renderMain();
  if (dirty.has('detail')) {
    // The steps too: only one that is new, or ticked into the done ones, comes in.
    const panel = $('[data-part="detail"]');
    // No panel yet: in Cronum Work, a window opened again before its frame is built, when what
    // the previous opening left loading lands. The frame draws the task once it is built.
    if (!panel) return;
    const before = whatShows(panel);
    renderDetail();
    settleIn(panel, before);
  }
}
