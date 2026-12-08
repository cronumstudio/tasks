/** Dialogs: list and group editor, the trash, sharing and context menus. Settings are settings.js. */
import { API } from './api.js';
import {
  state, loadWorkspace, openList, openSmart, listById, refreshAll, patchTask, allLists,
} from './store.js';
import { remindersWarning } from './push.js';
import {
  $, el, clear, addChildren, avatar, toast, undoToast, formatStamp, suggestedColor,
} from './util.js';
import { t, listFormat } from '../suite/i18n.js';
import { place } from './place.js';
import { closeSidebar } from './frame.js';
import {
  openDialog, confirmDialog as kitConfirm, deleteDialog as kitDelete, menu, closeMenu, field, switchRow,
} from '../suite/ui.js';
import { QUESTION_WIDTH, placeFixed, trashKeeps, offlineNotice, formDialog } from '../suite/ui.js';
import { Offline, errorMessage } from '../suite/api.js';
import { publicDialog } from '../suite/public-page.js';
import { colorPicker as kitColorPicker, iconPicker } from '../suite/pickers.js';
import { icon as kitIcon } from '../suite/icons.js';

/* ------------------------------ infrastructure ---------------------------- */

// Tasks' dialogs and menus are the kit's (suite/ui.js), with Tasks' own signatures: the browser's
// <dialog>, so the page behind is inert, the focus stays inside and Escape closes only the dialog
// on top (a confirmation over the list's editor no longer takes the editor with it); a sheet from
// the bottom on a phone; menus with arrows. They hang from #modal-root (parts.js), inside what
// Tasks is drawn in: the page on its own, its window in Cronum Work, so main.js leaves its keys to
// them while #modal-root has anything in it. The quantity editor keeps its own popover there,
// with keys that count only while Tasks has the focus (place.active).
const modalRoot = () => $('#modal-root');

/**
 * A dialog with a body and a foot of Tasks' own drawing, which may be filled after: the kit's look,
 * as every module's (openDialog gives them its classes; web-kit.md rule 13). For one whose fields
 * save themselves (the trash, the categories); a form that waits for its Save is openForm's.
 */
export function openModal({ title, body, footer, onClose, width }) {
  const { dialog, close } = openDialog({ title, body, footer, width, onClose, parent: modalRoot() });
  return { close, modal: dialog, backdrop: dialog };
}

/**
 * A form that waits for its Save (a list, a group, a template's name): the kit's, as in every
 * module. Its Save runs once however often it is pressed, Enter in a field or Ctrl/Cmd+Enter sends
 * it, what is written isn't lost to a tap outside or Escape, and a refusal is said inside it, which
 * stays open to be corrected; `onSubmit` returns false to keep it open without a word. A plan's
 * limit is said in the kit's notice instead, whose link leads to the plans: an error inside
 * a form has no way there. `submit` is the Save button's word; `onClose` hears it close, saved or not.
 */
function openForm({ title, content, submit, onSubmit, onClose = null }) {
  return formDialog({
    title,
    content,
    actions: [{ label: t('kit.cancel') }, { label: submit, primary: true, submit: true }],
    // Tasks' errors carry their sentence (api.js); a refusal of the form's own is one too.
    errorText: (err) => err?.message || errorMessage(err),
    onSubmit: async (form) => {
      try {
        return await onSubmit(form);
      } catch (err) {
        if (err?.status !== 402) throw err;
        toast(err.message, { error: true });
        return false;
      }
    },
    onClose,
    parent: modalRoot(),
  });
}

/**
 * The kit's questions, as they are, hung in #modal-root: `confirmDialog` for one that isn't a
 * delete (the question as its `title`, what follows as its text, red unless the person alone can
 * take it back), `deleteDialog` before what can't come back ("Delete “X”?", a red Delete). Their
 * width is the kit's for every question (QUESTION_WIDTH). What goes to a trash asks nothing: it
 * gets an Undo (util.js undoToast).
 */
export function confirmDialog(text, options = {}) {
  return kitConfirm(text, { ...options, parent: modalRoot() });
}
export function deleteDialog(name, options = {}) {
  return kitDelete(name, { ...options, parent: modalRoot() });
}

/**
 * A task that repeats, changed or deleted: only this one, or this one and the following, as a
 * phone's calendar asks it. `text` says what is about to happen. Resolves 'this', 'following' or
 * null (left without choosing).
 */
export function askRepeatScope(text) {
  return new Promise((resolve) => {
    let answer = null;
    openDialog({
      title: t('views.repeat.which'),
      width: QUESTION_WIDTH,
      parent: modalRoot(),
      content: [el('p', { text })],
      actions: [
        { label: t('kit.cancel') },
        { label: t('views.repeat.thisAndFollowing'), onClick: () => { answer = 'following'; } },
        { label: t('views.repeat.onlyThis'), primary: true, onClick: () => { answer = 'this'; } },
      ],
      onClose: () => resolve(answer),
    });
  });
}

/**
 * Tasks' menu items ({ iconName, icon, label, danger, current, onClick }, or '-' between them) as the
 * kit's menu() takes them: `iconName` the kit's icon, `icon` an emoji the person chose (a group's).
 * One left out (`cond && item`) stays out, and so does the '-' it leaves alone.
 */
export const kitItems = (items) => items.map((item) => (!item ? null : item === '-' ? 'separator' : {
  iconName: item.iconName || null, glyph: item.iconName ? '' : item.icon || '', label: item.label, danger: item.danger,
  current: item.current, onClick: item.onClick,
}));

/** A menu where the pointer is (a tap, a right click); items { icon, label, danger, current, onClick } or '-'. */
export function popMenu(event, items) {
  const target = event?.currentTarget || event?.target;
  const anchor = target?.isConnected ? target : null;
  menu(anchor, kitItems(items), { at: { x: event?.clientX || 0, y: event?.clientY || 0 }, parent: modalRoot() });
  return closeMenu;
}

/** A menu under a button (`from`, a node), or where the pointer was (`from`, its event). */
function menuFrom(from, items) {
  if (from?.nodeType === 1) menu(from, kitItems(items), { parent: modalRoot() });
  else popMenu(from, items);
}

/**
 * The units a list starts with when nothing else is said, in the language of
 * the person: they become the list's own stored settings, so a Spanish speaker
 * gets "ud, paq, lata…" and an English one "pc, pack, can…". Read when needed,
 * not at load time, because the language is only known after the catalog loads.
 */
const factoryUnits = () => {
  const text = t('modals.units.factory');
  // Without any catalog loaded `t` answers with the key itself: use English units then.
  const units = (text === 'modals.units.factory' ? 'pc,g,kg,ml,l,pack,can,jar' : text);
  return units.split(',').map((unit) => unit.trim()).filter(Boolean);
};

/**
 * Quantity editor anchored to the row's bubble.
 *
 * Changing "2 kg" to "3 kg" meant opening the detail panel, finding the
 * section and going back: too much for what is repeated most in a shopping
 * list. Here the bubble is tapped and adjusted right there.
 *
 * The minus and plus buttons save at once. The field and the unit save when
 * they are let go: if they saved on every keystroke, typing "12" would pass
 * through "1".
 */
export function openQuantityEditor(task, event, settings) {
  const units = settings?.units?.length ? settings.units : [factoryUnits()[0]];
  const panel = el('div', { class: 'qty-pop' });

  const amount = el('input', {
    class: 'qty-amount',
    type: 'number',
    min: '0',
    step: 'any',
    inputmode: 'decimal',
    value: task.quantity == null ? '' : String(task.quantity),
    'aria-label': t('fields.quantity'),
  });

  const unitSelect = el('select', { 'aria-label': t('modals.quantity.unit') },
    units.map((u) => el('option', { value: u, text: u })));
  // A unit removed from the settings is still offered: otherwise editing the
  // quantity of an old entry would change it without warning.
  if (task.unit && !units.includes(task.unit)) {
    unitSelect.append(el('option', { value: task.unit, text: t('modals.quantity.retired', { unit: task.unit }) }));
  }
  unitSelect.value = task.unit || units[0];

  // What was last saved, as the field writes it: closing saves what was typed since, once.
  let saved = amount.value;
  let closed = false;
  const save = (value) => {
    const number = value === '' || value == null ? null : Number(value);
    if (number != null && (!Number.isFinite(number) || number < 0)) return;
    saved = number == null ? '' : String(value);
    patchTask(task.id, { quantity: number, unit: number == null ? null : unitSelect.value })
      .catch((err) => toast(err.message, { error: true }));
  };

  const step = (delta) => {
    const current = Number(amount.value || 0);
    const next = Math.max(0, Math.round((current + delta) * 1000) / 1000);
    amount.value = String(next);
    save(next);
  };

  // Once closed, the field's own change (Chrome fires one as it goes) is not another save.
  amount.onchange = () => { if (!closed && amount.value !== saved) save(amount.value); };
  unitSelect.onchange = () => { if (amount.value !== '') save(amount.value); };

  panel.append(
    el('div', { class: 'qty-pop-row' }, [
      el('button', { class: 'qty-step', type: 'button', text: '−', 'aria-label': t('modals.quantity.less'), onclick: () => step(-1) }),
      amount,
      el('button', { class: 'qty-step', type: 'button', text: '+', 'aria-label': t('modals.quantity.more'), onclick: () => step(1) }),
      unitSelect,
    ]),
    el('button', {
      class: 'kit-btn kit-btn--small kit-btn--quiet qty-clear',
      type: 'button',
      text: t('modals.quantity.clear'),
      onclick: () => { save(null); closePopup({ keep: false }); },
    }),
  );

  // Closed by a touch outside or Enter, what was typed is saved first: the panel goes on the
  // pointerdown, before the field loses its focus, and removing a field with the focus fires no
  // change in Firefox and Safari (all of the iPhone, whose decimal keypad has no Enter), so the
  // bubble kept its old amount. With Escape it is left as it was.
  const closePopup = ({ keep = true } = {}) => {
    if (closed) return;
    if (keep && amount.value !== saved) save(amount.value);
    closed = true;
    panel.remove();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const outside = (e) => { if (!panel.contains(e.target)) closePopup(); };
  // Its Escape is its own: answered on the way down, the kit's frame doesn't also close the task
  // open beside the list (shell.js), which it does with an Escape nobody answered.
  const onKey = (e) => {
    if ((e.key !== 'Escape' && e.key !== 'Enter') || !place.active) return;
    if (e.key === 'Escape') e.preventDefault();
    closePopup({ keep: e.key !== 'Escape' });
  };

  modalRoot().append(panel);
  // Below the bubble, or above when it doesn't fit; inside Tasks' window in Cronum Work, which keeps
  // what is fixed inside it (the kit's placeFixed: by the screen's numbers it landed off the bubble,
  // or outside the window and unseen).
  const anchor = event.currentTarget?.getBoundingClientRect ? event.currentTarget : null;
  placeFixed(panel, anchor, { at: anchor ? null : { x: event.clientX, y: event.clientY } });
  setTimeout(() => {
    document.addEventListener('pointerdown', outside, { capture: true, signal: place.signal });
    document.addEventListener('keydown', onKey, { capture: true, signal: place.signal });
    amount.focus();
    amount.select();
  }, 0);
  return closePopup;
}

/* -------------------------------- UI pickers ------------------------------ */

/**
 * The kit's palette and icons (suite/pickers.js), the same as in every module: twelve colours
 * named in words, twenty icons in view and "More…" for the rest (the 164 that were all in view).
 * A colour or an icon from before, set through MCP or no longer offered, is still shown, first and
 * chosen, so it does not change by accident.
 */
export function colorPicker(selected, onPick) {
  return kitColorPicker({ value: selected, label: t('modals.field.color'), onPick }).node;
}

function emojiPicker(selected, onPick) {
  return iconPicker({ value: selected, label: t('modals.field.icon'), onPick }).node;
}

/** A switch with its label and the line under it: the kit's (switchRow), as in every module. */
export function toggleRow(label, description, value, onChange) {
  return switchRow(label, { checked: Boolean(value), hint: description || null, onChange });
}

/** Whether the trash of a task's or file's list is the person's own to destroy: its owner's. */
const ownsTrashOf = (list) => list?.owner_id != null && list.owner_id === state.user?.id;

/** "2 lists, 5 tasks and 3 files": what a list or a group took with it. */
const contentsOf = (item) => listFormat({ style: 'long', type: 'conjunction' }).format([
  ...(item.list_count ? [t('kit.usage.counted.lists', { n: item.list_count })] : []),
  ...(item.task_count ? [t('kit.usage.counted.tasks', { n: item.task_count })] : []),
  ...(item.file_count ? [t('kit.usage.counted.files', { n: item.file_count })] : []),
]);

/**
 * What emptying the trash destroys, said the way its dialog shows it: the entries, counted as
 * its headings count them, then what goes with them as their rows say it (what a list or a
 * group took, a task's own files: its 📎), which are no entries of their own. A file set aside
 * by itself is one, under Files; the photo of a task in the trash is that task's. Emptying
 * reaches the person's own lists only: the `kept` entries, of lists shared with them, stay.
 */
export function emptyTrashDetail({ groups, lists, tasks, files, kept = 0 }) {
  const sumOf = (rows, key) => rows.reduce((sum, row) => sum + (row[key] || 0), 0);
  // "3 tasks and 1 file": joined by Intl, with the language's own "and".
  const what = listFormat({ style: 'long', type: 'conjunction' }).format([
    ...(groups.length ? [t('modals.trash.groupsCounted', { n: groups.length })] : []),
    ...(lists.length ? [t('kit.usage.counted.lists', { n: lists.length })] : []),
    ...(tasks.length ? [t('kit.usage.counted.tasks', { n: tasks.length })] : []),
    ...(files.length ? [t('kit.usage.counted.files', { n: files.length })] : []),
  ]);
  const inside = contentsOf({
    list_count: sumOf(groups, 'list_count'),
    task_count: sumOf(groups, 'task_count') + sumOf(lists, 'task_count'),
    file_count: sumOf(groups, 'file_count') + sumOf(lists, 'file_count') + sumOf(tasks, 'file_count'),
  });
  const n = groups.length + lists.length + tasks.length + files.length;
  const detail = inside
    ? t('modals.trash.emptyDetailInside', { n, what, inside })
    : t('modals.trash.emptyDetail', { n, what });
  return kept ? `${detail} ${t('modals.trash.emptyKeepsShared')}` : detail;
}

/**
 * The trash: what was deleted on purpose, with who threw it away and when.
 *
 * It belongs to the list and not to whoever deleted: in a shared one, if
 * someone throws something away by mistake either of the two can get it back.
 * Destroying it for good, or emptying it, is the list's owner's alone. A list
 * or a group thrown away is its owner's only, and comes back whole. It needs the
 * server: without a signal it says so in the kit's words, with its "Close".
 */
export function openTrash() {
  const body = el('div', {});
  const footer = el('div', {});
  const { close } = openModal({ title: t('kit.trash.title'), body, footer });

  const render = async () => {
    clear(body);
    clear(footer);
    let data;
    try {
      data = await API.trash();
    } catch (err) {
      body.append(err instanceof Offline || navigator.onLine === false
        ? offlineNotice() : el('p', { class: 'kit-hint', text: err.message }));
      footer.append(el('button', { class: 'kit-btn', type: 'button', text: t('kit.close'), onclick: close }));
      return;
    }

    const files = data.files || [];
    const lists = data.lists || [];
    const groups = data.groups || [];
    if (!data.tasks.length && !files.length && !lists.length && !groups.length) {
      body.append(el('p', { class: 'kit-hint', style: { marginTop: 0 }, text: t('kit.trash.empty') }));
      footer.append(el('button', { class: 'kit-btn', type: 'button', text: t('kit.close'), onclick: close }));
      return;
    }

    body.append(el('p', {
      class: 'kit-hint',
      style: { marginTop: 0 },
      // By the plan: some days, or until it is emptied by hand.
      text: trashKeeps(data.days),
    }));

    /** The row of a list or a group: it comes back whole, or goes for good with all it holds. */
    const containerRow = (item, { restore, purge, restored }) => el('div', { class: 'share-row' }, [
      el('span', { text: item.icon || '📋', style: { fontSize: '20px' } }),
      el('div', { class: 'grow' }, [
        el('strong', { text: item.name }),
        el('small', { text: [contentsOf(item) || null, formatStamp(item.deleted_at)].filter(Boolean).join(' · ') }),
      ]),
      el('button', {
        class: 'kit-btn kit-btn--small',
        type: 'button',
        text: t('kit.restore'),
        onclick: async () => {
          try {
            await restore();
            await refreshAll({ silent: false });
            await render();
            toast(restored);
          } catch (err) { toast(err.message, { error: true }); }
        },
      }),
      el('button', {
        class: 'kit-icon-btn kit-icon-btn--small',
        type: 'button',
        title: t('kit.deleteForever'),
        onclick: async () => {
          const what = contentsOf(item);
          const ok = await deleteDialog(item.name, {
            detail: what ? `${t('modals.trash.purgeContainerDetail', { what })} ${t('kit.cantUndo')}` : t('kit.cantUndo'),
          });
          if (!ok) return;
          try {
            await purge();
            await render();
            toast(t('kit.trash.deleted', { name: item.name }));
          } catch (err) { toast(err.message, { error: true }); }
        },
      }, [kitIcon('x')]),
    ]);

    // First, as they are the most there is to lose and what someone comes here looking for.
    const headed = [groups, lists, files, data.tasks].filter((kind) => kind.length).length > 1;
    if (groups.length) {
      if (headed) body.append(el('h4', { text: t('modals.trash.groupsHeading', { n: groups.length }), style: { margin: '14px 0 6px' } }));
      for (const group of groups) {
        body.append(containerRow(group, {
          restore: () => API.restoreGroup(group.id),
          purge: () => API.purgeGroup(group.id),
          restored: t('kit.trash.restored', { name: group.name }),
        }));
      }
    }
    if (lists.length) {
      if (headed) body.append(el('h4', { text: t('modals.trash.listsHeading', { n: lists.length }), style: { margin: '14px 0 6px' } }));
      for (const list of lists) {
        body.append(containerRow(list, {
          restore: () => API.restoreList(list.id),
          purge: () => API.purgeList(list.id),
          restored: t('kit.trash.restored', { name: list.name }),
        }));
      }
    }

    /**
     * Set-aside files, in their own block.
     *
     * They go apart from the tasks and not mixed in because they are not the
     * same thing: a task returns to its list, a file returns to its task, and
     * with a file what one wants before deciding is to see it.
     */
    if (files.length) {
      body.append(el('h4', { text: t('modals.trash.filesHeading', { n: files.length }), style: { margin: '14px 0 6px' } }));
      for (const file of files) {
        const who = state.users.find((u) => u.id === file.deleted_by);
        const isPhoto = String(file.mime || '').startsWith('image/');
        body.append(el('div', { class: 'share-row' }, [
          isPhoto
            ? el('img', {
              class: 'trash-thumb',
              src: API.fileUrl(file.id),
              alt: file.name,
              loading: 'lazy',
              title: t('modals.trash.openInTab'),
              onclick: () => window.open(API.fileUrl(file.id), '_blank', 'noopener'),
            })
            : el('span', { text: '📄', style: { fontSize: '20px' } }),
          el('div', { class: 'grow' }, [
            el('strong', { text: file.name }),
            el('small', {
              text: [
                file.task_title ? t('modals.trash.fromTask', { title: file.task_title }) : null,
                file.list ? `${file.list.icon || ''} ${file.list.name}`.trim() : null,
                who ? t('modals.trash.fileRemovedBy', { name: who.display_name }) : t('modals.trash.fileRemoved'),
                formatStamp(file.deleted_at),
              ].filter(Boolean).join(' · '),
            }),
          ]),
          el('button', {
            class: 'kit-btn kit-btn--small',
            type: 'button',
            text: t('kit.restore'),
            onclick: async () => {
              try {
                await API.restoreFile(file.id);
                await refreshAll({ silent: false });
                await render();
                toast(t('kit.trash.restored', { name: file.name }));
              } catch (err) { toast(err.message, { error: true }); }
            },
          }),
          // Only the list's owner destroys what is in its trash (the server's ownership.js).
          ownsTrashOf(file.list) && el('button', {
            class: 'kit-icon-btn kit-icon-btn--small',
            type: 'button',
            title: t('kit.deleteForever'),
            onclick: async () => {
              const ok = await deleteDialog(file.name, { detail: `${t('modals.trash.purgeFileDetail')} ${t('kit.cantUndo')}` });
              if (!ok) return;
              try {
                await API.purgeFile(file.id);
                await render();
                toast(t('kit.trash.deleted', { name: file.name }));
              } catch (err) { toast(err.message, { error: true }); }
            },
          }, [kitIcon('x')]),
        ]));
      }
    }
    if (data.tasks.length && headed) {
      body.append(el('h4', { text: t('modals.trash.tasksHeading', { n: data.tasks.length }), style: { margin: '16px 0 6px' } }));
    }

    for (const task of data.tasks) {
      const who = state.users.find((u) => u.id === task.deleted_by);
      body.append(el('div', { class: 'share-row' }, [
        el('div', { class: 'grow' }, [
          el('strong', { text: task.title }),
          el('small', {
            text: [
              task.list ? `${task.list.icon || ''} ${task.list.name}`.trim() : null,
              who ? t('modals.trash.taskRemovedBy', { name: who.display_name }) : t('modals.trash.taskRemoved'),
              formatStamp(task.deleted_at),
              task.file_count ? `📎 ${task.file_count}` : null,
            ].filter(Boolean).join(' · '),
          }),
        ]),
        el('button', {
          class: 'kit-btn kit-btn--small',
          type: 'button',
          text: t('kit.restore'),
          onclick: async () => {
            try {
              await API.restoreTask(task.id);
              await refreshAll({ silent: false });
              await render();
              toast(t('kit.trash.restored', { name: task.title }));
            } catch (err) { toast(err.message, { error: true }); }
          },
        }),
        ownsTrashOf(task.list) && el('button', {
          class: 'kit-icon-btn kit-icon-btn--small',
          type: 'button',
          title: t('kit.deleteForever'),
          onclick: async () => {
            // This is where the photos are lost, not when the task is thrown
            // into the trash. So this is where it has to be said.
            const ok = await deleteDialog(task.title, {
              detail: task.file_count
                ? `${t('modals.trash.purgeTaskDetailFiles', { n: task.file_count })} ${t('kit.cantUndo')}`
                : t('kit.cantUndo'),
            });
            if (!ok) return;
            try {
              await API.purgeTask(task.id);
              await render();
              toast(t('kit.trash.deleted', { name: task.title }));
            } catch (err) { toast(err.message, { error: true }); }
          },
        }, [kitIcon('x')]),
      ]));
    }

    // Emptying reaches only the trash of one's own lists: what it would take is counted from those.
    const ownTasks = data.tasks.filter((task) => ownsTrashOf(task.list));
    const ownFiles = files.filter((file) => ownsTrashOf(file.list));
    addChildren(footer,
      (ownTasks.length > 0 || ownFiles.length > 0 || lists.length > 0 || groups.length > 0) && el('button', {
        class: 'kit-btn kit-btn--danger-quiet',
        type: 'button',
        text: t('kit.trash.emptyAction'),
        style: { marginInlineEnd: 'auto' },
        onclick: async () => {
          // Nothing to name: the question is the title, and Vaciar the button.
          const ok = await deleteDialog(null, {
            title: t('kit.trash.emptyAsk'),
            confirm: t('kit.trash.emptyConfirm'),
            detail: `${emptyTrashDetail({
              groups, lists, tasks: ownTasks, files: ownFiles,
              kept: data.tasks.length - ownTasks.length + files.length - ownFiles.length,
            })} ${t('kit.cantUndo')}`,
          });
          if (!ok) return;
          try {
            const res = await API.emptyTrash();
            await render();
            toast(t('kit.trash.emptied', { n: res.purged }));
          } catch (err) { toast(err.message, { error: true }); }
        },
      }),
      el('button', { class: 'kit-btn', type: 'button', text: t('kit.close'), onclick: close }),
    );
  };

  render();
}

/* --------------------------- options of a list ---------------------------- */

/**
 * The settings a list is born with when there is nothing else to say.
 *
 * They are the same as `DEFAULT_SETTINGS` on the server and here they only act
 * as a net: normally the user's general settings rule, which arrive already
 * resolved in `state.user.prefs.list_defaults`. The units come from the
 * catalog, in the person's language, because they end up stored in the list.
 */
export const factorySettings = () => ({
  show_due_dates: true,
  show_reminders: true,
  show_notes: true,
  show_subtasks: true,
  show_priority: true,
  completed_position: 'bottom',
  default_sort: 'manual',
  new_task_position: 'bottom',
  group_by_item_category: false,
  ask_item_category: false,
  suggest_from_history: true,
  suggest_only_typing: false,
  in_my_day: true,
  carry_over: true,
  in_important: true,
  show_author: true,
  assign_tasks: false,
  show_quantities: false,
  allow_files: true,
  number_tasks: false,
  number_subtasks: false,
  units: factoryUnits(),
});

/** The settings a new list starts with: the ones the user has set. */
export const settingsForNewList = () => {
  const own = state.user?.prefs?.list_defaults || {};
  const factory = factorySettings();
  return {
    ...factory,
    ...own,
    units: [...(own.units?.length ? own.units : factory.units)],
  };
};

/**
 * The panel of switches and drop-downs that configures a list.
 *
 * It is drawn in two places: in the editor of a particular list and in
 * Settings → Lists, where the values the next ones will be born with are
 * chosen. It is the same panel in both, so it lives here once; having it
 * duplicated, adding a setting was enough for it to show up in one place and
 * not in the other.
 *
 * It modifies the `settings` object it is given and reports through
 * `onChange(settings, keys)` after each change, `keys` being the settings the
 * person just touched (and only those): the list editor saves when "Save" is
 * pressed and does not need to know; the general settings tab saves on the fly
 * and sends just those keys, so that touching one switch never writes the
 * others (the units above all) as if they had been chosen too.
 *
 * `listId`, in the editor of a list that exists, lets the reminders' warning
 * also say when you silenced that list's notices.
 *
 * `carryOver` offers the switch that keeps this list out of carrying My Day
 * over: not where carrying over is already off for the whole account, nor in
 * Settings → Lists, which has the general switch on another tab.
 */
export function listOptionsEditor(settings, {
  showAuthor = false, extras = null, onChange = null, listId = null, carryOver: offerCarryOver = true,
} = {}) {
  // The kit's switches one under the other, with the kit's room between them.
  const box = el('div', { class: 'kit-stack list-options' });
  const changed = (...keys) => onChange?.(settings, keys);

  // Units editor: chips with what is configured and a field to add more.
  const unitsBox = el('div', { class: 'units-editor' });
  unitsBox.hidden = settings.show_quantities !== true;
  const renderUnits = () => {
    clear(unitsBox);
    const chips = el('div', { class: 'unit-chips' }, settings.units.map((unit, i) => el('span', {
      class: 'unit-chip',
    }, [
      el('span', { text: unit }),
      el('button', {
        class: 'unit-x',
        type: 'button',
        title: t('modals.options.unitRemove', { unit }),
        onclick: () => {
          if (settings.units.length <= 1) { toast(t('modals.options.keepOneUnit'), { error: true }); return; }
          settings.units.splice(i, 1);
          renderUnits();
          changed('units');
        },
      }, [kitIcon('x')]),
    ])));
    const newUnit = el('input', { placeholder: t('modals.options.unitPlaceholder'), maxlength: 12, class: 'kit-input unit-new', 'aria-label': t('modals.options.unitsLabel') });
    const addUnit = () => {
      const value = newUnit.value.trim();
      if (!value) return;
      if (settings.units.some((u) => u.toLowerCase() === value.toLowerCase())) {
        toast(t('modals.options.unitExists'), { error: true });
        return;
      }
      settings.units.push(value);
      renderUnits();
      changed('units');
      setTimeout(() => unitsBox.querySelector('.unit-new')?.focus(), 20);
    };
    newUnit.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addUnit(); } };
    unitsBox.append(
      el('span', { class: 'units-label', text: t('modals.options.unitsLabel') }),
      chips,
      el('div', { class: 'row', style: { marginTop: '6px' } }, [
        newUnit,
        el('button', { class: 'kit-btn kit-btn--small', type: 'button', text: t('common.add'), style: { flex: '0 0 auto' }, onclick: addUnit }),
      ]),
    );
  };
  renderUnits();

  const render = () => {
    clear(box);
    // Carrying over only means something if the list shows up in My Day, so
    // the row is hidden with the switch above instead of staying without effect.
    const carryOver = toggleRow(t('modals.options.carryOver'),
      t('modals.options.carryOverHint'),
      settings.carry_over !== false, (v) => { settings.carry_over = v; changed('carry_over'); });
    carryOver.hidden = settings.in_my_day === false || !offerCarryOver;
    // Asking for a category needs categories to ask with: the same, under grouping.
    const askCategory = toggleRow(t('modals.options.askCategory'),
      t('modals.options.askCategoryHint'),
      settings.ask_item_category === true, (v) => { settings.ask_item_category = v; changed('ask_item_category'); });
    askCategory.hidden = settings.group_by_item_category !== true;
    // Suggesting can be only while typing: what matches the letters, without the usual ones
    // opening on tapping the field. It means nothing with suggestions off, so it hides with them.
    const onlyTyping = toggleRow(t('modals.options.suggestOnlyTyping'),
      t('modals.options.suggestOnlyTypingHint'),
      settings.suggest_only_typing === true, (v) => { settings.suggest_only_typing = v; changed('suggest_only_typing'); });
    onlyTyping.hidden = settings.suggest_from_history === false;
    // Reminders go out as notices: switched on where they would not reach the
    // person, it says so right under the switch, and not when off.
    const reminderWarning = remindersWarning({ listId });
    reminderWarning.classList.toggle('off', settings.show_reminders === false);
    // Dates, notes, steps and priority used to be the "list type": a simple one had them off
    // and locked. There is no lock or type any more, they are four switches
    // like the rest. For shopping they are turned off and that is it.
    // `addChildren` is used and not `append` on purpose: some rows only show
    // up in some cases, and `append` filters nothing. A `condition && row`
    // that is not met is `false`, and `append` turns it into the text "false"
    // and plants it in the dialog, between two switches. `addChildren`
    // discards it.
    addChildren(box,
      toggleRow(t('modals.options.dueDates'), t('modals.options.dueDatesHint'), settings.show_due_dates,
        (v) => { settings.show_due_dates = v; changed('show_due_dates'); }),
      toggleRow(t('modals.options.reminders'), t('modals.options.remindersHint'), settings.show_reminders !== false,
        (v) => {
          settings.show_reminders = v;
          reminderWarning.classList.toggle('off', !v);
          changed('show_reminders');
        }),
      reminderWarning,
      toggleRow(t('modals.options.notes'), t('modals.options.notesHint'), settings.show_notes,
        (v) => { settings.show_notes = v; changed('show_notes'); }),
      toggleRow(t('kit.usage.items.subtasks'), t('modals.options.subtasksHint'), settings.show_subtasks,
        (v) => { settings.show_subtasks = v; changed('show_subtasks'); }),
      toggleRow(t('modals.options.priority'), t('modals.options.priorityHint'), settings.show_priority,
        (v) => { settings.show_priority = v; changed('show_priority'); }),
      toggleRow(t('modals.options.groupByCategory'), t('modals.options.groupByCategoryHint'),
        settings.group_by_item_category, (v) => {
          settings.group_by_item_category = v;
          askCategory.hidden = !v;
          changed('group_by_item_category');
        }),
      askCategory,
      toggleRow(t('modals.options.suggest'), t('modals.options.suggestHint'),
        settings.suggest_from_history !== false, (v) => {
          settings.suggest_from_history = v;
          onlyTyping.hidden = !v;
          changed('suggest_from_history');
        }),
      onlyTyping,
      // In a list's editor it is only offered if the list is shared: in one's
      // own list one has added everything and the switch would do nothing.
      showAuthor && toggleRow(t('modals.options.showAuthor'),
        t('modals.options.showAuthorHint'),
        settings.show_author !== false, (v) => { settings.show_author = v; changed('show_author'); }),
      // The same: a task is only assigned to someone else who has the list.
      showAuthor && toggleRow(t('modals.options.assignTasks'), t('modals.options.assignTasksHint'),
        settings.assign_tasks === true, (v) => { settings.assign_tasks = v; changed('assign_tasks'); }),
      toggleRow(t('modals.options.inMyDay'),
        t('modals.options.inMyDayHint'),
        settings.in_my_day !== false, (v) => {
          settings.in_my_day = v;
          carryOver.hidden = !v || !offerCarryOver;
          changed('in_my_day');
        }),
      carryOver,
      toggleRow(t('modals.options.inImportant'),
        t('modals.options.inImportantHint'),
        settings.in_important !== false, (v) => { settings.in_important = v; changed('in_important'); }),
      toggleRow(t('modals.options.files'), t('modals.options.filesHint'),
        settings.allow_files !== false, (v) => { settings.allow_files = v; changed('allow_files'); }),
      // To be able to say "fix #7" and know which one is meant, as in an
      // issue tracker. The number never changes: it is not the position.
      toggleRow(t('modals.options.numberTasks'), t('modals.options.numberTasksHint'),
        settings.number_tasks === true, (v) => { settings.number_tasks = v; changed('number_tasks'); }),
      toggleRow(t('modals.options.numberSubtasks'), t('modals.options.numberSubtasksHint'),
        settings.number_subtasks === true, (v) => { settings.number_subtasks = v; changed('number_subtasks'); }),
      toggleRow(t('modals.options.units'), t('modals.options.unitsHint'),
        settings.show_quantities === true, (v) => {
          settings.show_quantities = v;
          unitsBox.hidden = !v;
          changed('show_quantities');
        }),
      unitsBox,
      extras,
    );

    const positionSelect = el('select', {}, [
      el('option', { value: 'bottom', text: t('modals.options.completedBottom') }),
      el('option', { value: 'inline', text: t('modals.options.completedInline') }),
      el('option', { value: 'hidden', text: t('modals.options.completedHidden') }),
    ]);
    positionSelect.value = settings.completed_position;
    positionSelect.onchange = () => { settings.completed_position = positionSelect.value; changed('completed_position'); };

    // The same orders as the list's «…» (chooseSort), its owner's for everyone.
    const sortSelect = el('select', {}, SORTS.map(([value, key]) => el('option', { value, text: t(key) })));
    sortSelect.value = settings.default_sort;
    // Changing the order makes the question below appear or disappear.
    sortSelect.onchange = () => { settings.default_sort = sortSelect.value; changed('default_sort'); render(); };

    const whereSelect = el('select', {}, [
      el('option', { value: 'bottom', text: t('modals.options.newTaskBottom') }),
      el('option', { value: 'top', text: t('modals.options.newTaskTop') }),
    ]);
    whereSelect.value = settings.new_task_position || 'bottom';
    whereSelect.onchange = () => { settings.new_task_position = whereSelect.value; changed('new_task_position'); };

    box.append(el('div', { class: 'row' }, [
      field(t('modals.options.completed'), positionSelect),
      field(t('fields.order'), sortSelect),
    ]));
    // Only meaningful with manual order: with any other, the new task is
    // placed wherever its date or name puts it, not where one says.
    if (settings.default_sort === 'manual') {
      box.append(field(t('modals.options.newTaskPosition'), whereSelect));
    }
  };
  render();
  return box;
}

/* ------------------------------- list editor ------------------------------ */

/**
 * What the Supermarket template sets in the new-list dialog: the same values
 * the server puts in (SHOPPING_SETTINGS, db.js). They are ordinary switches,
 * which change before your eyes and can still be touched before creating the list.
 */
const SHOPPING_PRESET = {
  completed_position: 'bottom',
  group_by_item_category: true,
  show_quantities: true,
  show_due_dates: false,
  show_notes: false,
  show_subtasks: false,
  show_priority: false,
};
/** The look of a shopping list, the one every new account's has (db.js, SEED). */
const SHOPPING_LOOK = { icon: '🛒', color: '#3aab5c' };

export function openListEditor(list = null, defaults = {}) {
  const isNew = !list;
  const draft = {
    name: list?.name || '',
    // A new list starts with a color that is not already in use: if all of
    // them were born blue, the sidebar could not tell any of them apart.
    color: list?.color || suggestedColor(allLists().map((l) => l.color)),
    icon: list?.icon || '📋',
    // When creating, a group is proposed; when editing, what the list has
    // rules, and "no group" is a valid answer. Chaining everything with `??`
    // made a loose list show up inside the first group without being in it:
    // the dialog said "Home" and the list kept falling in "Other lists".
    group_id: list
      ? (list.group_id ?? null)
      : (defaults.group_id ?? state.groups[0]?.id ?? null),
    // A new list is born with the user's general settings (Settings →
    // Lists); one that already exists opens with its own, which rule over all.
    settings: {
      ...settingsForNewList(),
      ...(list?.settings || {}),
    },
  };
  // Own copy: editing the units must not touch the application's state.
  draft.settings.units = [...(draft.settings.units?.length ? draft.settings.units : [factoryUnits()[0]])];

  // The cursor in the name of a new one: the dialog opens with the × in focus, and what was typed went nowhere.
  const nameInput = el('input', { value: draft.name, maxlength: 80, placeholder: t('modals.list.namePlaceholder'), autofocus: isNew });

  const groupSelect = el('select', {}, [
    el('option', { value: '', text: t('kit.group.none') }),
    ...state.groups.map((g) => el('option', { value: String(g.id), text: `${g.icon} ${g.name}` })),
  ]);
  groupSelect.value = draft.group_id ? String(draft.group_id) : '';

  // The color, the icon and the options are painted again when a template is
  // chosen: they show its values, and the switches work on the new settings.
  const colorSlot = el('div', {});
  const iconSlot = el('div', {});
  const optionsSlot = el('div', {});
  const touched = { color: false, icon: false };
  const paint = () => {
    clear(colorSlot).append(colorPicker(draft.color, (c) => { draft.color = c; touched.color = true; }));
    clear(iconSlot).append(emojiPicker(draft.icon, (e) => { draft.icon = e; touched.icon = true; }));
    clear(optionsSlot).append(listOptionsEditor(draft.settings, {
      // Only in a shared list: in one's own list one has added everything.
      showAuthor: Boolean(list?.shared || (list?.shares || []).length > 0),
      // Whether you silenced its notices, which its reminders go by.
      listId: list?.id ?? null,
      // Another person's list carries over by its owner's general switch, not yours.
      carryOver: (list && list.owner_id !== state.user?.id) || state.user?.prefs?.carry_over_my_day !== false,
      // Categories belong to a particular list, so the button makes no sense
      // in one that does not exist yet or in the general settings.
      extras: isNew ? null : el('button', {
        class: 'kit-btn kit-btn--block',
        type: 'button',
        text: t('modals.list.manageCategories'),
        style: { marginTop: '12px' },
        onclick: () => openItemCategories(listById(list.id) || list),
      }),
    }));
  };
  paint();

  // Only when creating: a list starts with no categories, or from a template
  // (the Supermarket's; with the plan, the other ready-made ones and the
  // person's own) or another list's. It is a starting point, not a type (there
  // was one, and nobody could tell what it meant): a shop's template moves the
  // switches, the Supermarket's also the icon and the color, the server adds
  // the categories and a shop's products, and afterwards it is a list like any
  // other. Its categories show as chips, and the ones not wanted are taken off
  // before creating. Back to "None", everything is as it was, except what was
  // chosen by hand.
  const plain = { color: draft.color, icon: draft.icon, settings: draft.settings };
  const start = startOptions(categorySources(), { blank: true, supermarket: true });
  const startSelect = start.select;
  startSelect.setAttribute('aria-label', t('modals.templates.label'));
  const startHint = el('p', { class: 'kit-hint', hidden: true });
  const chips = categoryChips({ emptied: t('modals.templates.noneLeft') });
  let proposedName = '';
  const choose = () => {
    const source = describeSource(startSelect.value);
    const supermarket = source?.kind === 'tpl' && source.id === 'supermarket';
    draft.settings = source
      // Categories are wanted shown: the list is grouped by them.
      ? { ...plain.settings, units: [...plain.settings.units], group_by_item_category: true, ...(source.shop ? SHOPPING_PRESET : {}) }
      : plain.settings;
    // A template has no look of its own: only the shopping list keeps its 🛒 and its green.
    if (!touched.color) draft.color = supermarket ? SHOPPING_LOOK.color : plain.color;
    if (!touched.icon) draft.icon = supermarket ? SHOPPING_LOOK.icon : plain.icon;
    // A name is proposed while there is none, and taken back if untouched.
    const name = supermarket ? t('seed.lists.shopping') : (source?.kind !== 'list' ? source?.name || '' : '');
    const typed = nameInput.value.trim();
    if (!typed || typed === proposedName) nameInput.value = name;
    proposedName = name;
    startHint.textContent = !source ? ''
      : supermarket ? t('modals.templates.supermarketHint')
        : source.kind === 'list' ? t('modals.templates.fromListHint')
          : source.shop ? t('modals.templates.shopHint') : t('modals.templates.categoriesHint');
    chips.show(source?.categories || []);
    if (chips.offered.length) startHint.textContent += ` ${t('modals.templates.chipsHint')}`;
    startHint.hidden = !source;
    paint();
  };
  startSelect.onchange = choose;
  // The ready-made templates and one's own come from the server: offered as
  // soon as they arrive, and the chips of what was chosen meanwhile drawn then.
  loadTemplates().then(() => {
    if (!startSelect.isConnected) return;
    start.fill();
    if (startSelect.value && !chips.offered.length) choose();
  });

  const body = el('div', {}, [
    field(t('fields.name'), nameInput),
    field(t('modals.field.group'), groupSelect),
    // The kit's field, with the template's hint and its chips under the select.
    isNew && addChildren(field(t('modals.templates.label'), startSelect), startHint, chips.box),
    field(t('modals.field.color'), colorSlot, null, { groupLabel: true }),
    field(t('modals.field.icon'), iconSlot, null, { groupLabel: true }),
    field(t('modals.field.options'), optionsSlot, null, { groupLabel: true }),
  ]);

  // One key for this opening: a new list whose answer was lost, sent again, is made once.
  const key = crypto.randomUUID();
  let saved = null;
  const save = async () => {
    const name = nameInput.value.trim();
    if (!name) {
      nameInput.focus();
      throw new Error(t('modals.list.nameRequired'));
    }

    // Turning photos off sends whatever there was to the trash, so it has to
    // be said first and with the number up front. The server is asked instead
    // of counting what is at hand: in the open list only its tasks are
    // there, and the files can be in any of them.
    const turnsFilesOff = !isNew
      && list.settings.allow_files !== false
      && draft.settings.allow_files === false;
    if (turnsFilesOff) {
      let fileCount = 0;
      try { fileCount = (await API.listFileCount(list.id)).count; } catch { fileCount = 0; }
      if (fileCount) {
        const ok = await confirmDialog(t('modals.list.disableFilesDetail'), {
          title: t('modals.list.disableFilesAsk', { n: fileCount }),
          confirm: t('modals.list.disableFilesConfirm'),
        });
        if (!ok) return false;
      }
    }

    // What it starts from. A template's categories and products are the
    // server's, which has them in every language; the names go only when some
    // were taken off. The Supermarket's is still `preset: "shopping"`, so a
    // tab with this code and a server without templates agree on it.
    const source = isNew ? describeSource(startSelect.value) : null;
    const names = isNew ? chips.names() : null;
    const from = source?.kind === 'tpl' && source.id === 'supermarket' ? { preset: 'shopping' }
      : source?.kind === 'tpl' ? { template: source.id }
        : source?.kind === 'own' ? { template_id: source.id }
          : {};
    const payload = {
      name,
      color: draft.color,
      icon: draft.icon,
      group_id: groupSelect.value ? Number(groupSelect.value) : null,
      settings: draft.settings,
      ...from,
      ...(names && source.kind !== 'list' ? { categories: names } : {}),
    };
    saved = isNew ? await API.createList(payload, { key }) : await API.updateList(list.id, payload);
    // Another list's categories go in once the list exists. If that fails the
    // list is still there, and the categories window offers them again.
    if (source?.kind === 'list' && (!names || names.length)) {
      try { await API.copyItemCategories(saved.id, source.id, names); } catch (err) { toast(err.message, { error: true }); }
    }
    return true;
  };

  /** Once it has closed on a save: the list drawn and opened, and said. */
  const shown = async () => {
    try {
      await loadWorkspace();
      openList(saved.id);
      if (saved.files_trashed) toast(t('modals.list.filesTrashed', { n: saved.files_trashed }));
      else toast(isNew ? t('modals.list.created', { name: saved.name }) : t('modals.list.updated'));
    } catch (err) {
      toast(err.message, { error: true });
    }
  };

  openForm({
    title: isNew ? t('modals.list.newTitle') : t('modals.list.editTitle'),
    content: body,
    submit: isNew ? t('modals.list.createButton') : t('kit.save'),
    onSubmit: save,
    onClose: () => { if (saved) shown(); },
  });
}

/* -------------------------- categories of a list --------------------------- */

/**
 * Manager of a list's categories, the sections it is shown in (Bakery and
 * Cleaning in the shopping, Design and Backend in a project…).
 * They can be created, renamed, given another color/icon, reordered and deleted.
 */
export function openItemCategories(list) {
  const body = el('div', {});
  openModal({ title: t('modals.categories.title', { name: list.name }), body });

  let categories = [];
  // The order can be the one set by hand or alphabetical. It is re-read from
  // the list on every paint: keeping it here would go stale when the
  // workspace is reloaded.
  const sortedByName = () => (listById(list.id) || list).settings?.item_category_sort === 'alpha';

  const save = async (id, patch) => {
    try {
      await API.updateItemCategory(id, patch);
      await loadWorkspace();
      await render();
    } catch (err) { toast(err.message, { error: true }); }
  };

  const move = async (index, delta) => {
    const next = [...categories];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    categories = next;
    await renderRows();
    try {
      await API.reorderItemCategories(list.id, next.map((c) => c.id));
      await loadWorkspace();
    } catch (err) { toast(err.message, { error: true }); }
  };

  const rowsWrap = el('div', {});

  async function renderRows() {
    clear(rowsWrap);
    if (!categories.length) {
      rowsWrap.append(el('p', { class: 'kit-hint', text: t('modals.categories.none') }));
      return;
    }
    categories.forEach((category, index) => {
      const name = el('input', {
        value: category.name,
        maxlength: 60,
        style: { border: 'none', background: 'transparent', padding: '4px 6px' },
        onchange: (e) => {
          const value = e.target.value.trim();
          if (value && value !== category.name) save(category.id, { name: value });
          else e.target.value = category.name;
        },
      });
      const byHand = !sortedByName();
      rowsWrap.append(el('div', { class: 'share-row' }, [
        el('button', {
          class: 'kit-icon-btn kit-icon-btn--small',
          type: 'button',
          text: category.icon,
          title: t('modals.categories.changeStyle'),
          style: { fontSize: '18px' },
          onclick: () => openItemCategoryStyle(category, save),
        }),
        el('span', { class: 'grow' }, [name]),
        // Sorted by name, moving up and down would do nothing: they are not shown.
        byHand && el('button', {
          class: 'kit-icon-btn kit-icon-btn--small', type: 'button', title: t('kit.moveUp'),
          disabled: index === 0, onclick: () => move(index, -1),
        }, [kitIcon('chevron-up')]),
        byHand && el('button', {
          class: 'kit-icon-btn kit-icon-btn--small', type: 'button', title: t('kit.moveDown'),
          disabled: index === categories.length - 1, onclick: () => move(index, 1),
        }, [kitIcon('chevron-down')]),
        // A category keeps no author: only the list's owner deletes it (the server's ownership.js).
        list.permission === 'owner' && el('button', {
          class: 'kit-icon-btn kit-icon-btn--small',
          type: 'button',
          title: t('modals.categories.deleteTitle'),
          // Gone for good (the server keeps no trash for categories): asked first.
          onclick: async () => {
            const ok = await deleteDialog(category.name, { detail: t('modals.categories.deleteDetail') });
            if (!ok) return;
            try {
              await API.deleteItemCategory(category.id);
              await loadWorkspace();
              await render();
            } catch (err) { toast(err.message, { error: true }); }
          },
        }, [kitIcon('trash')]),
      ]));
    });
  }

  // Two paints can overlap (two Enters in "Add category" each add and paint
  // again): only the last one asked for draws. Both drew, and the second took
  // the rows away to its own copy of the window, under the end of the first,
  // which was left with no categories in sight.
  let paints = 0;
  async function render() {
    const paint = ++paints;
    let fresh;
    try {
      fresh = await API.itemCategories(list.id);
    } catch (err) {
      if (paint !== paints) return;
      clear(body);
      body.append(el('p', { class: 'kit-hint', text: err.message }));
      return;
    }
    if (paint !== paints) return;
    categories = fresh;
    clear(body);

    // How they are ordered only says something once there are some to order:
    // in an empty list it is two more things to read before the ones that matter.
    const ordering = categories.length > 0;
    addChildren(body,
      ordering && el('p', {
        class: 'kit-hint',
        style: { marginTop: 0 },
        text: sortedByName()
          ? t('modals.categories.sortedByName')
          : t('modals.categories.manualHint'),
      }),
      ordering && toggleRow(t('modals.categories.sortByName'),
        t('modals.categories.sortByNameHint'),
        sortedByName(),
        async (v) => {
          try {
            await API.updateList(list.id, { settings: { item_category_sort: v ? 'alpha' : 'manual' } });
            await loadWorkspace();
            await render();
          } catch (err) { toast(err.message, { error: true }); }
        }),
      rowsWrap,
    );
    await renderRows();

    const nameInput = el('input', { placeholder: t('modals.categories.newPlaceholder'), maxlength: 60 });
    // One at a time: a second Enter while the first is on its way would ask for the same one again.
    let adding = false;
    const add = async () => {
      const value = nameInput.value.trim();
      if (!value || adding) return;
      adding = true;
      try {
        // Here too: a new section is born with a free color, which is what
        // makes a shopping list readable at a glance.
        await API.createItemCategory(list.id, {
          name: value,
          color: suggestedColor(categories.map((c) => c.color)),
        });
        nameInput.value = '';
        await loadWorkspace();
        await render();
      } catch (err) { toast(err.message, { error: true }); } finally { adding = false; }
    };
    nameInput.onkeydown = (e) => { if (e.key === 'Enter') add(); };

    addChildren(body,
      el('div', { class: 'row', style: { marginTop: '16px', alignItems: 'flex-end' } }, [
        field(t('modals.categories.add'), nameInput),
        el('button', { class: 'kit-btn kit-btn--primary', type: 'button', text: t('common.add'), style: { flex: '0 0 auto' }, onclick: add }),
      ]),
      startFromRow(list, categories, render),
      // One's own templates come with the plan: saved from here, offered when creating a list.
      categories.length > 0 && templatesAllowed() && el('div', { style: { marginTop: '18px', borderTop: '1px solid var(--kit-border)', paddingTop: '14px' } }, [
        el('button', {
          class: 'kit-btn kit-btn--block',
          type: 'button',
          text: t('modals.categories.saveTemplate'),
          onclick: () => openSaveTemplate(listById(list.id) || list, categories.length),
        }),
        el('p', { class: 'kit-hint', style: { margin: '6px 0 0' }, text: t('modals.categories.saveTemplateHint') }),
      ]),
    );
  }

  render();
}

/** Other lists with categories, to take theirs instead of typing them again. */
function categorySources(exceptId = null) {
  return [...state.lists, ...state.shared]
    .filter((l) => l.id !== exceptId && (l.item_categories?.length || 0) > 0);
}

/*
 * The templates the server offers (templates.js): `{ templates, own }`, the
 * ready-made ones in the person's language with their categories, and their
 * own. What the last answer said is kept, so a dialog shows them at once while
 * it asks again; null until the first one (or offline), when only the
 * Supermarket's is offered, as it always was.
 */
let templatesCache = null;
function loadTemplates() {
  return API.categoryTemplates()
    .then((answer) => { templatesCache = answer; return answer; })
    .catch(() => templatesCache);
}

/**
 * Whether the plan offers the templates beyond the Supermarket's, and one's own (Cronum Work Pro).
 * The account this device kept from an earlier version says it as `limites.plantillas`, until the
 * server's answer replaces it.
 */
const templatesAllowed = () => (state.user?.plan?.features?.templates ?? state.user?.plan?.limites?.plantillas) !== false;

/**
 * What a value of the selects below stands for: "tpl:<id>" a ready-made
 * template, "own:<id>" one of the person's own, "list:<id>" another list's
 * categories; "" is none. With its name and its categories, when known.
 */
function describeSource(value) {
  if (!value) return null;
  const at = value.indexOf(':');
  const kind = value.slice(0, at);
  const id = value.slice(at + 1);
  if (kind === 'tpl') {
    const template = templatesCache?.templates?.find((each) => each.id === id);
    return {
      kind, id, shop: id === 'supermarket' || Boolean(template?.shop), name: template?.name, categories: template?.categories || [],
    };
  }
  if (kind === 'own') {
    const own = templatesCache?.own?.find((each) => String(each.id) === id);
    return { kind, id: Number(id), shop: false, name: own?.name, categories: own?.categories || [] };
  }
  return { kind: 'list', id: Number(id), shop: false, categories: listById(Number(id))?.item_categories || [] };
}

/** The groups the ready-made templates come in (templates.js), in their order. */
const TEMPLATE_GROUPS = ['shops', 'life', 'work'];

/**
 * Where categories can come from: "None" (in the new-list dialog), the
 * templates by group (the Supermarket's among the shops; with the plan, the
 * other ready-made ones and the person's own) and the other lists that have
 * some. `fill()` draws the options again, keeping what is chosen, once the
 * templates arrive.
 */
function startOptions(sources, { blank = false, blankLabel = t('modals.templates.none'), supermarket = true } = {}) {
  const select = el('select', {});
  const fill = () => {
    const chosen = select.value;
    const allowed = templatesAllowed();
    const ready = allowed ? (templatesCache?.templates || []).filter((each) => each.id !== 'supermarket') : [];
    const own = allowed ? (templatesCache?.own || []) : [];
    clear(select);
    addChildren(select,
      blank && el('option', { value: '', text: blankLabel }),
      TEMPLATE_GROUPS.map((group) => {
        const options = [
          group === 'shops' && supermarket && el('option', { value: 'tpl:supermarket', text: t('modals.templates.supermarket') }),
          ...ready.filter((each) => each.group === group)
            .map((each) => el('option', { value: `tpl:${each.id}`, text: each.name })),
        ].filter(Boolean);
        return options.length > 0 && el('optgroup', { label: t(`modals.templates.groups.${group}`) }, options);
      }),
      own.length > 0 && el('optgroup', { label: t('modals.templates.own') }, own.map((each) => el('option', {
        value: `own:${each.id}`,
        text: `${each.name} (${each.categories.length})`,
      }))),
      sources.length > 0 && el('optgroup', { label: t('modals.templates.fromLists') }, sources.map((l) => el('option', {
        value: `list:${l.id}`,
        text: `${l.icon || ''} ${l.name} (${l.item_categories.length})`,
      }))),
    );
    if ([...select.options].some((option) => option.value === chosen)) select.value = chosen;
  };
  fill();
  return { select, fill };
}

/**
 * Bringing categories into a list that exists: the Supermarket template, while
 * the list has none (its sections would mix with the ones already there), the
 * other templates and another list's, adding the ones missing. As when
 * creating a list, the ones it would add show as chips, and the ones not
 * wanted are taken off before adding. Grouping is turned on too, or the
 * sections would not show in the list.
 */
function startFromRow(list, categories, refresh) {
  const sources = categorySources(list.id);
  const supermarket = !categories.length;
  const { select, fill } = startOptions(sources, { blank: true, blankLabel: t('modals.categories.chooseSource'), supermarket });
  const row = el('div', { style: { marginTop: '18px', borderTop: '1px solid var(--kit-border)', paddingTop: '14px' } });
  const hint = el('p', { class: 'kit-hint', hidden: true });
  const addButton = el('button', { class: 'kit-btn', type: 'button', text: t('common.add'), style: { flex: '0 0 auto' }, disabled: true });
  // Only what the list lacks: the ones it has are not added again.
  const has = new Set(categories.map((c) => sameName(c.name)));
  const chips = categoryChips({
    emptied: t('modals.categories.noneChosen'),
    onChange: () => { addButton.disabled = !chips.kept; },
  });
  const describe = () => {
    const source = describeSource(select.value);
    const missing = (source?.categories || []).filter((c) => !has.has(sameName(c.name)));
    chips.show(missing);
    hint.hidden = !source;
    hint.textContent = !source ? ''
      : source.categories.length && !missing.length ? t('modals.categories.allExisted')
        : [
          source.kind === 'tpl' && source.id === 'supermarket' ? t('modals.categories.shoppingHint')
            : source.kind === 'list' ? t('modals.categories.copyHint')
              : t('modals.categories.templateHint'),
          missing.length ? t('modals.templates.chipsHint') : '',
        ].filter(Boolean).join(' ');
    // Without the templates' categories (offline, or still on the way) the server still knows them.
    addButton.disabled = !source || (source.categories.length > 0 && !chips.kept);
    // Nothing to offer: neither the Supermarket's nor anything else.
    row.hidden = select.options.length <= 1;
  };
  select.onchange = describe;
  describe();
  loadTemplates().then(() => {
    if (!select.isConnected) return;
    fill();
    describe();
  });

  const apply = async (source, names) => {
    const only = names ? { categories: names } : {};
    if (source.kind === 'tpl' && source.id === 'supermarket') {
      const res = await API.applyCategoryTemplate(list.id, { template: 'supermarket', ...only });
      return t('modals.categories.shoppingDone', { categories: res.categories?.length ?? 0, products: res.products ?? 0 });
    }
    if (source.kind === 'list') {
      const res = await API.copyItemCategories(list.id, source.id, names);
      return res.copied
        ? [
          t('modals.categories.copied', { n: res.copied }),
          res.skipped ? t('modals.categories.alreadyHad', { n: res.skipped }) : null,
        ].filter(Boolean).join(', ')
        : t('modals.categories.allExisted');
    }
    const res = await API.applyCategoryTemplate(list.id,
      { ...(source.kind === 'own' ? { template_id: source.id } : { template: source.id }), ...only });
    return res.added
      ? [
        t('modals.categories.added', { n: res.added }),
        res.skipped ? t('modals.categories.alreadyHad', { n: res.skipped }) : null,
        res.products ? t('modals.categories.productsAdded', { n: res.products }) : null,
      ].filter(Boolean).join(', ')
      : t('modals.categories.allExisted');
  };

  addButton.onclick = async () => {
    const source = describeSource(select.value);
    if (!source) return;
    addButton.disabled = true;
    try {
      const message = await apply(source, chips.names());
      if (!(listById(list.id) || list).settings?.group_by_item_category) {
        await API.updateList(list.id, { settings: { group_by_item_category: true } });
      }
      await loadWorkspace();
      await refresh();
      toast(message);
    } catch (err) {
      toast(err.message, { error: true });
      addButton.disabled = false;
    }
  };

  return addChildren(row,
    el('div', { class: 'row', style: { alignItems: 'flex-end' } }, [
      field(t('modals.categories.copyFrom'), select),
      addButton,
    ]),
    hint,
    chips.box,
  );
}

/** A category's name as the server compares them: without case or accents. */
const sameName = (name) => String(name ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/**
 * The categories a template (or another list) would bring, as chips with
 * their colour, each with its ✕ to take it off before they are brought in:
 * in the new-list dialog and in a list's Categories window. `show()` draws a
 * new set, all kept; `names()` is the names left, or null while none was taken
 * off (all of them, without having to say which). `emptied` is what is said
 * when every one was taken off; `onChange` hears each one taken off.
 */
function categoryChips({ emptied, onChange = null } = {}) {
  const box = el('div', { class: 'tpl-chips', hidden: true });
  let offered = [];
  let kept = new Set();
  const paint = () => {
    clear(box);
    box.hidden = !offered.length;
    for (const category of offered.filter((c) => kept.has(c.name))) {
      box.append(el('span', { class: 'tpl-chip', style: { '--cat-color': category.color || 'var(--kit-faint)' } }, [
        el('span', { class: 'tpl-chip-label', text: `${category.icon || '🏷️'} ${category.name}` }),
        el('button', {
          class: 'tpl-chip-x',
          type: 'button',
          'aria-label': t('modals.templates.removeCategory', { name: category.name }),
          title: t('modals.templates.removeCategory', { name: category.name }),
          onclick: () => { kept.delete(category.name); paint(); onChange?.(); },
        }, [kitIcon('x')]),
      ]));
    }
    if (offered.length && !kept.size) box.append(el('p', { class: 'kit-hint', style: { margin: 0 }, text: emptied }));
  };
  return {
    box,
    show(categories) {
      offered = categories || [];
      kept = new Set(offered.map((c) => c.name));
      paint();
    },
    get offered() { return offered; },
    get kept() { return kept.size; },
    names: () => (kept.size < offered.length ? offered.filter((c) => kept.has(c.name)).map((c) => c.name) : null),
  };
}

/**
 * Saves a list's categories as one of the person's templates, named after the
 * list unless they say otherwise. A name they already have is asked about
 * first: overwriting replaces that template's categories.
 */
function openSaveTemplate(list, count) {
  const nameInput = el('input', { value: list.name, maxlength: 80, autofocus: true });
  const body = el('div', {}, [
    field(t('modals.saveTemplate.name'), nameInput),
    el('p', { class: 'kit-hint', style: { margin: 0 }, text: t('modals.saveTemplate.hint', { n: count }) }),
  ]);
  // One key for this opening: a template whose answer was lost, sent again, is saved once.
  const key = crypto.randomUUID();
  let saved = null;
  const save = async () => {
    const name = nameInput.value.trim();
    if (!name) {
      nameInput.focus();
      return false;
    }
    const send = (replace) => API.saveCategoryTemplate({ name, list_id: list.id, ...(replace ? { replace: true } : {}) }, { key });
    try {
      saved = await send(false);
    } catch (err) {
      if (err.code !== 'template_exists') throw err;
      // Red: the categories it had can't be got back.
      const ok = await confirmDialog(t('modals.saveTemplate.replaceDetail'), {
        title: t('modals.saveTemplate.replaceAsk', { name: err.data?.name || name }),
        confirm: t('modals.saveTemplate.replace'),
      });
      if (!ok) {
        nameInput.focus();
        return false;
      }
      saved = await send(true);
    }
    templatesCache = null;
    return true;
  };
  openForm({
    title: t('modals.saveTemplate.title'),
    content: body,
    submit: t('kit.save'),
    onSubmit: save,
    onClose: () => {
      if (saved) toast(t(saved.replaced ? 'modals.saveTemplate.updated' : 'modals.saveTemplate.saved', { name: saved.name }));
    },
  });
  setTimeout(() => nameInput.select(), 80);
}

function openItemCategoryStyle(category, save) {
  const draft = { color: category.color, icon: category.icon };
  const body = el('div', {}, [
    field(t('modals.field.color'), colorPicker(draft.color, (c) => { draft.color = c; }), null, { groupLabel: true }),
    field(t('modals.field.icon'), emojiPicker(draft.icon, (e) => { draft.icon = e; }), null, { groupLabel: true }),
  ]);
  const footer = el('div', {});
  const { close } = openModal({ title: category.name, body, footer });
  footer.append(
    el('button', { class: 'kit-btn kit-btn--quiet', type: 'button', text: t('kit.cancel'), onclick: close }),
    el('button', {
      class: 'kit-btn kit-btn--primary',
      type: 'button',
      text: t('kit.save'),
      onclick: () => { close(); save(category.id, { color: draft.color, icon: draft.icon }); },
    }),
  );
}

/* ------------------------------- list group editor ------------------------- */

export function openGroupEditor(group = null) {
  const isNew = !group;
  const draft = {
    color: group?.color || suggestedColor(state.groups.map((g) => g.color)),
    icon: group?.icon || '📁',
    sort_mode: group?.sort_mode || 'manual',
  };
  const nameInput = el('input', { value: group?.name || '', maxlength: 80, placeholder: t('modals.group.namePlaceholder'), autofocus: isNew });

  const body = el('div', {}, [
    field(t('fields.name'), nameInput),
    field(t('modals.field.color'), colorPicker(draft.color, (c) => { draft.color = c; }), null, { groupLabel: true }),
    field(t('modals.field.icon'), emojiPicker(draft.icon, (e) => { draft.icon = e; }), null, { groupLabel: true }),
    toggleRow(t('modals.group.sortByName'),
      t('modals.group.sortByNameHint'),
      draft.sort_mode === 'alpha', (v) => { draft.sort_mode = v ? 'alpha' : 'manual'; }),
  ]);

  // One key for this opening: a new group whose answer was lost, sent again, is made once.
  const key = crypto.randomUUID();
  let saved = false;
  const save = async () => {
    const name = nameInput.value.trim();
    if (!name) {
      nameInput.focus();
      throw new Error(t('modals.group.nameRequired'));
    }
    const payload = { name, color: draft.color, icon: draft.icon, sort_mode: draft.sort_mode };
    if (isNew) await API.createGroup(payload, { key });
    else await API.updateGroup(group.id, payload);
    saved = true;
    return true;
  };

  // Deleting it isn't in its form: it is the last item of its menu, in red (openGroupMenu).
  openForm({
    title: isNew ? t('kit.group.new') : t('kit.group.edit'),
    content: body,
    submit: isNew ? t('common.create') : t('kit.save'),
    onSubmit: save,
    onClose: async () => {
      if (!saved) return;
      try {
        await loadWorkspace();
        toast(isNew ? t('modals.group.created') : t('modals.group.updated'));
      } catch (err) { toast(err.message, { error: true }); }
    },
  });
}

/** The group at `place` one place up (-1) or down (1) among the person's, as a drag would leave it (sidebar-drag.js). */
async function moveGroup(place, step) {
  const ids = state.groups.map((g) => g.id);
  [ids[place], ids[place + step]] = [ids[place + step], ids[place]];
  try {
    await API.reorderGroups(ids);
  } catch (err) { toast(err.message, { error: true }); }
  // The sidebar as the server has it, also when it said no.
  await loadWorkspace().catch(() => {});
}

/** A group to the trash with its lists, from its menu in the sidebar, and back with Undo: nothing to ask. */
async function trashGroup(group) {
  try {
    await API.deleteGroup(group.id, true);
    await loadWorkspace();
    openSmart('today');
    undoToast(t('modals.group.trashed', { name: group.name }), async () => {
      try {
        await API.restoreGroup(group.id);
        await refreshAll({ silent: false });
      } catch (err) { toast(err.message, { error: true }); }
    });
  } catch (err) { toast(err.message, { error: true }); }
}

/**
 * A group's menu, opened by its name in the sidebar (the kit's navGroup), the same in every module:
 * editing it first, a new list in it, its place among the others (what dragging it does, for a
 * finger or a key that doesn't drag), and last, apart and in red, deleting it. No Share: a group of
 * lists isn't shared, each of its lists is. Pressed again while it is open, it closes. A choice
 * closes the drawer, as an entry of the sidebar does.
 */
export function openGroupMenu(group, anchor) {
  if (anchor.getAttribute('aria-expanded') === 'true') { closeMenu(); return; }
  const then = (act) => () => { closeSidebar(); act(); };
  const place = state.groups.findIndex((g) => g.id === group.id);
  menu(anchor, [
    { iconName: 'edit', label: t('kit.group.edit'), onClick: then(() => openGroupEditor(group)) },
    { iconName: 'list', label: t('views.sidebar.newListIn', { name: group.name }), onClick: then(() => openListEditor(null, { group_id: group.id })) },
    place > 0 ? { iconName: 'chevron-up', label: t('kit.moveUp'), onClick: then(() => moveGroup(place, -1)) } : null,
    place >= 0 && place < state.groups.length - 1
      ? { iconName: 'chevron-down', label: t('kit.moveDown'), onClick: then(() => moveGroup(place, 1)) } : null,
    'separator',
    { iconName: 'trash', label: t('kit.group.delete'), danger: true, onClick: then(() => trashGroup(group)) },
  ], { parent: modalRoot() });
}

/* -------------------------------- list menu ------------------------------- */

/** The orders a list can have, as its settings name them. */
const SORTS = [
  ['manual', 'modals.options.sortManual'],
  ['due_date', 'modals.options.sortDueDate'],
  ['priority', 'modals.options.sortPriority'],
  ['alphabetical', 'modals.options.sortAlphabetical'],
  // "Creation date" did not say in which direction, which is the only thing one wants to know.
  ['created', 'modals.options.sortCreated'],
  ['created_asc', 'modals.options.sortCreatedAsc'],
  // As in an issue tracker: #1, #2, #3… It resembles creation order, but the number never ties.
  ['number', 'modals.options.sortNumber'],
];

/**
 * A list's order, from its «…» (its owner's, for everyone who sees it): the one in use ticked
 * (`current`). Saved at once, and the list drawn again in it. `from` as menuFrom's.
 */
function chooseSort(list, from) {
  const now = (listById(list.id) || list).settings?.default_sort || 'manual';
  menuFrom(from, SORTS.map(([value, key]) => ({
    label: t(key),
    current: value === now,
    onClick: async () => {
      if (value === now) return;
      try {
        await API.updateList(list.id, { settings: { default_sort: value } });
        await loadWorkspace();
        if (state.view.type === 'list' && state.view.id === list.id) openList(list.id);
      } catch (err) { toast(err.message, { error: true }); }
    },
  })));
}

/** Chooses in which of one's own groups a list that was shared with you shows up; `from` as menuFrom's. */
function chooseGroupForShared(list, from) {
  const current = state.user?.prefs?.shared_lists_group?.[list.id] ?? null;
  const save = async (groupId) => {
    const placement = { ...(state.user.prefs?.shared_lists_group || {}) };
    if (groupId == null) delete placement[list.id];
    else placement[list.id] = groupId;
    try {
      await API.updateMe({ prefs: { shared_lists_group: placement } });
      await loadWorkspace();
      toast(groupId == null
        ? t('modals.listMenu.backToShared', { name: list.name })
        : t('modals.listMenu.movedTo', { name: list.name, group: state.groups.find((g) => g.id === groupId)?.name }));
    } catch (err) { toast(err.message, { error: true }); }
  };

  menuFrom(from, [
    // The one it is in is ticked by the kit's `current`, its emoji kept.
    ...state.groups.map((g) => ({
      icon: g.icon || '',
      iconName: g.icon ? null : 'folder',
      label: g.name,
      current: g.id === current,
      onClick: () => save(g.id),
    })),
    '-',
    {
      iconName: 'users',
      label: t('modals.listMenu.sharedWithMe'),
      current: current == null,
      onClick: () => save(null),
    },
  ]);
}

/**
 * What can be done with a list, the same in its head's «…» and in its row's long press or right
 * click, in the order of every module: its settings first, Tasks' own, sharing, its public page
 * (ticked while it is on), and last, apart and in red, deleting it or leaving it. Whose it is says
 * which, as before. `from` is where a menu one of them opens goes, as menuFrom's: the «…» it came
 * from, or the pointer's event (the menu does not pass the event to its actions).
 */
export function listMenuItems(list, from) {
  const isOwner = list.owner_id === state.user.id;

  // Notifications: it is each person's preference, so whoever receives the
  // shared list sees it too, not only the owner.
  const enabled = state.notifications?.[list.id] !== false;
  const notices = (list.shared || !isOwner) && {
    iconName: 'bell',
    label: enabled ? t('modals.listMenu.noticesOn') : t('modals.listMenu.noticesOff'),
    onClick: async () => {
      try {
        await API.setListNotifications(list.id, !enabled);
        state.notifications = { ...state.notifications, [list.id]: !enabled };
        toast(!enabled
          ? t('modals.listMenu.noticesOnToast', { name: list.name })
          : t('modals.listMenu.noticesOffToast', { name: list.name }));
      } catch (err) { toast(err.message, { error: true }); }
    },
  };

  if (isOwner) {
    return [
      { iconName: 'edit', label: t('modals.listMenu.configure'), onClick: () => openListEditor(list) },
      { iconName: 'tag', label: t('modals.listMenu.categories'), onClick: () => openItemCategories(list) },
      // Its order is its owner's, for everyone who sees it.
      { iconName: 'sort', label: t('modals.listMenu.sort'), onClick: () => chooseSort(list, from) },
      notices,
      { iconName: 'users', label: t('kit.share.action'), onClick: () => openShareDialog(list) },
      // Its public page: a link anyone may open, read only, and the code to embed it (the owner's
      // only, who is told its link while it is on).
      // Ticked and saying so while it is on, as Next's and Projects'.
      (listById(list.id) || list).public_url
        ? { iconName: 'globe', label: t('kit.public.on'), current: true, onClick: () => openPublicDialog(list) }
        : { iconName: 'globe', label: t('kit.public.action'), onClick: () => openPublicDialog(list) },
      '-',
      {
        iconName: 'trash',
        label: t('modals.listMenu.delete'),
        danger: true,
        // To the trash with its tasks and files, and back with Undo: nothing to ask.
        onClick: async () => {
          try {
            await API.deleteList(list.id);
            await loadWorkspace();
            openSmart('today');
            undoToast(t('modals.listMenu.trashed', { name: list.name }), async () => {
              try {
                await API.restoreList(list.id);
                await loadWorkspace();
                openList(list.id);
              } catch (err) { toast(err.message, { error: true }); }
            });
          } catch (err) { toast(err.message, { error: true }); }
        },
      },
    ];
  }
  const leave = async () => {
    await API.unshareList(list.id, state.user.id);
    await loadWorkspace();
    openSmart('today');
    toast(t('kit.share.left', { name: list.name }));
  };
  return [
    notices,
    // Who has it, for whoever it was shared with too: read only, with the way to leave it (rule 10).
    { iconName: 'users', label: t('kit.share.people'), onClick: () => openShareDialog(list, { leave }) },
    // The owner has it in their group; whoever receives it may want another.
    // It is kept in each person's preferences, not in the list: that way
    // ordering it your own way does not misplace it for anyone else.
    { iconName: 'folder', label: t('modals.listMenu.moveToGroup'), onClick: () => chooseGroupForShared(list, from) },
    '-',
    {
      iconName: 'logout',
      label: t('modals.listMenu.leave'),
      danger: true,
      onClick: async () => {
        // Red: only its owner can share it again.
        const ok = await confirmDialog(t('modals.listMenu.leaveDetail'), {
          title: t('kit.share.leaveAsk', { name: list.name }), confirm: t('kit.share.leave'),
        });
        if (!ok) return;
        try {
          await leave();
        } catch (err) { toast(err.message, { error: true }); }
      },
    },
  ];
}

/** The list's menu where the pointer is: its row's right click, or its long press (sidebar-drag.js). */
export function openListMenu(list, event) {
  popMenu(event, listMenuItems(list, event));
}

/* --------------------------------- sharing -------------------------------- */

/**
 * Who has a list and, for its owner, sharing it: the kit's share dialog
 * (suite/share.js, the same as Notes') over Tasks' routes, in the kit's words.
 * Where the server's directory is closed (its bootstrap's `directory`: in
 * Cronum Work, with WorkOS or another provider, with sign-up open) the other
 * users are unknown: people are invited by email, or picked among those one
 * already shares with (by id), and nobody's username is shown.
 * With the directory open (local accounts the administrator makes) they are the
 * whole household, picked by username; a copy of the workspace from before it
 * said shares by email, which works on either. Whoever it was shared with sees
 * who has it, from the list's members, and may leave it (`leave`).
 *
 * The kit's dialog (share.js and its people.js, ~19 KB) comes when it first opens, not with Tasks'
 * start: most starts never share anything.
 */
export async function openShareDialog(list, { leave = null } = {}) {
  const { shareDialog } = await import('../suite/share.js');
  const byEmail = state.directory !== 'open';
  const current = () => listById(list.id) || list;
  const isOwner = list.owner_id === state.user.id;
  // What whoever it was shared with knows of who has it: its members (the owner first, then whoever
  // accepted), each with what they may do.
  const members = () => {
    const [owner, ...rest] = current().members || [];
    return {
      owner: owner ? { ...owner, name: owner.display_name } : { ...(current().owner || {}), name: current().owner?.display_name },
      shares: rest.map((m) => ({ user: { ...m, name: m.display_name }, permission: m.can_edit ? 'edit' : 'view', accepted: true })),
    };
  };
  // A list's shares as the kit draws them: the person, what they may do, whether they accepted.
  const asShare = (s) => ({
    user: {
      id: s.user_id, name: s.display_name, username: s.username, display_name: s.display_name, avatar_color: s.avatar_color,
      email: s.email ?? null,
    },
    permission: s.permission,
    accepted: Boolean(s.accepted),
  });
  const send = (body) => API.shareList(list.id, body);
  const reload = () => loadWorkspace().catch(() => {});
  return shareDialog({
    name: list.name,
    me: state.user.id,
    email: byEmail,
    people: byEmail ? '/api/sharing/people'
      : state.users.filter((u) => u.id !== state.user.id).map((u) => ({ id: u.id, name: u.display_name })),
    empty: byEmail ? null : t('modals.share.noUsers', { path: t('kit.admin.title') }),
    avatar: (person) => avatar(person, 'sm'),
    // The username, only among local accounts (a household that knows each other by it).
    detail: byEmail ? null : (share, manages) => (manages ? (share.user.username ? `@${share.user.username}` : null)
      : t(share.permission === 'view' ? 'kit.share.view' : 'kit.share.edit')),
    load: async () => (isOwner
      ? { role: 'owner', owner: { ...state.user, name: state.user.display_name }, shares: (current().shares || []).map(asShare) }
      : { role: current().permission === 'edit' ? 'edit' : 'view', ...members() }),
    leave: leave || (async () => {}),
    // Taking it back from someone who accepted leaves their tasks of the list unassigned: said first.
    confirmRemove: (share) => (share.accepted
      ? `${t('kit.share.removeAsk', { name: share.user.name })} ${t('modals.share.unassigns')}` : null),
    offer: async (target, permission) => {
      // Already there by id, or by the address an offer of theirs still waits under: a change,
      // not a new invitation. An account's email is never known here, so that is all it can tell.
      const typed = target.email?.toLowerCase();
      const had = (current().shares || []).some((s) => (target.id != null && s.user_id === target.id)
        || (typed && s.email && s.email.toLowerCase() === typed));
      const username = state.users.find((u) => u.id === target.id)?.username;
      await send(target.email ? { email: target.email, permission }
        : byEmail || !username ? { user_id: target.id, permission } : { username, permission });
      await reload();
      // The list carries its shares: the dialog reads them again from it.
      return { share: null, invited: !had };
    },
    setPermission: async (share, permission) => {
      // An offer still waiting under its address goes by its own (negative) id: one inherited shows
      // its address masked, which can't be offered again (the server's list-sharing.js).
      await send({ user_id: share.user.id, permission });
      await reload();
      return { permission };
    },
    remove: async (share) => {
      await API.unshareList(list.id, share.user.id);
      await reload();
    },
  });
}

/* ------------------------------- public page ------------------------------ */

/**
 * A list's public page, for its owner (server/public-page.js): the kit's dialog (suite
 * public-page.js), with what a list's page shows and hides in Tasks' words. Each turn reads the
 * workspace again, so the list's head shows it on or off.
 */
export function openPublicDialog(list) {
  return publicDialog({
    name: list.name,
    url: (listById(list.id) || list).public_url || null,
    words: { what: 'public.what', shows: 'public.shows', hides: 'public.hides', onText: 'public.onText', embedText: 'public.embedText' },
    read: () => API.readPublic(list.id),
    turnOn: () => API.publishList(list.id),
    turnOff: () => API.unpublishList(list.id),
    onChange: () => { loadWorkspace().catch(() => {}); },
    parent: modalRoot(),
  });
}
