/**
 * Settings: the suite's (web kit, /suite/settings.js) —profile, language and
 * theme, password and sign-in (two-step verification, sessions), your AI,
 * notifications, plan, your data, administration and about— with what is
 * Tasks' own among them:
 *
 * · Preferences: the colour of your avatar, the list things go to from the
 *   views and which views the sidebar shows. What completing a task does is
 *   the suite's, for every module (Settings › Language and theme).
 * · New lists: the switches a list is born with, and the person's own
 *   category templates (with the plan), to rename or delete them.
 * · Notices by list: which shared lists tell you what others did, and what this
 *   device can do about notices (an iPhone has to install the app first).
 * · Sharing: the kit's page of everything shared (/suite/shared.js), with
 *   Tasks' lists in it, changed there.
 * · Bring from other apps: Microsoft To Do, on a page of its own
 *   (server/import-page.js), when the install has an app registered at Microsoft.
 *
 * And under Your AI, the standing instruction and what to say to the
 * assistant (standing.js, drawn by the kit); under About, what Tasks is, a
 * few tips and, for the administrator, the screen's measurements.
 *
 * The labels are getters: when the language changes the kit opens Settings
 * again with these same options, and they are read again in the new one.
 */
import { openSettings, summaryOf } from '../suite/settings.js';
import { el, clear, append } from '../suite/dom.js';
import { icon as kitIcon } from '../suite/icons.js';
import { switchRow } from '../suite/ui.js';
import { sharedSection } from '../suite/shared.js';
import { API } from './api.js';
import {
  state, notify, loadWorkspace, refreshAll, openList, listById,
} from './store.js';
import { toast, sharedItems } from './util.js';
import { t } from '../suite/i18n.js';
import {
  colorPicker, listOptionsEditor, settingsForNewList, factorySettings, deleteDialog,
} from './modals.js';
import { pushStatus, disablePush } from './push.js';
import { installed } from '../suite/base.js';
// The import page's address at the app's base (/tasks/ in a host): only Bring from other apps uses it.
import { at } from '../suite/base.js';
import { inApp as inPhoneApp } from '../suite/native.js';
import { APP } from './frame.js';
import { place } from './place.js';
import { STANDING, standingMore, SITE } from './standing.js';

const block = (title, ...children) => el('section', { class: 'kit-settings__block' },
  title ? el('h3', { text: title }) : null, ...children);
const hint = (text) => el('p', { class: 'kit-hint', text });
const button = (text, onClick, kind = '') => el('button', {
  type: 'button', class: `kit-btn kit-btn--small${kind ? ` kit-btn--${kind}` : ''}`, text, onClick,
});
const fail = (err) => toast(err.message, { error: true });
/** Several blocks where the kit takes one node (aboutExtra). */
const blocks = (...nodes) => {
  const fragment = document.createDocumentFragment();
  fragment.append(...nodes);
  return fragment;
};

/** Saves preferences of the account and repaints what shows them. */
async function savePrefs(patch) {
  const { user } = await API.updateMe({ prefs: patch });
  state.user = user;
  notify('sidebar', 'main');
}

/* ------------------------------ preferences ------------------------------- */

function preferencesSection() {
  const user = state.user;

  // The avatar's colour: it is how others tell you apart in a shared list.
  let picked = user.avatar_color;
  const colours = colorPicker(picked, (colour) => { picked = colour; });
  const saveColour = button(t('settings.profile.save'), async () => {
    try {
      const { user: updated } = await API.updateMe({ avatar_color: picked });
      state.user = updated;
      await loadWorkspace();
      notify('sidebar', 'main');
      toast(t('settings.profile.saved'));
    } catch (err) { fail(err); }
  });

  // Where what is added from My Day or Important goes: a list one can write to.
  const editable = state.lists.filter((l) => l.can_edit);
  const defaultList = el('select', { class: 'kit-input', id: 'tasks-default-list' },
    editable.length
      ? editable.map((l) => el('option', { value: String(l.id), text: `${l.icon || ''} ${l.name}` }))
      : el('option', { value: '', text: t('settings.profile.noLists') }));
  defaultList.value = String(user.prefs?.default_list_id ?? (editable[0]?.id ?? ''));
  defaultList.addEventListener('change', () => {
    savePrefs({ default_list_id: Number(defaultList.value) }).catch(fail);
  });

  return [
    block(t('fields.avatar_color'), colours, el('div', { class: 'kit-row' }, saveColour)),
    block(null, el('div', { class: 'kit-field' },
      el('label', { for: 'tasks-default-list', text: t('settings.profile.defaultList') }),
      defaultList,
      hint(t('settings.profile.defaultListHint')))),
    // Each list can switch it off in its own settings.
    block(t('settings.profile.myDay'),
      switchRow(t('settings.profile.carryOver'), {
        hint: t('settings.profile.carryOverHint'),
        checked: user.prefs?.carry_over_my_day !== false,
        onChange: (on) => savePrefs({ carry_over_my_day: on }).catch((err) => { fail(err); throw err; }),
      })),
    block(t('settings.profile.sidebar'),
      switchRow(t('settings.profile.showTomorrow'), {
        hint: t('settings.profile.showTomorrowHint'),
        checked: user.prefs?.show_tomorrow_view !== false,
        onChange: (on) => savePrefs({ show_tomorrow_view: on }).catch((err) => { fail(err); throw err; }),
      }),
      switchRow(t('settings.profile.showAgenda'), {
        hint: t('settings.profile.showAgendaHint'),
        checked: user.prefs?.show_agenda_view !== false,
        onChange: (on) => savePrefs({ show_agenda_view: on }).catch((err) => { fail(err); throw err; }),
      }),
      switchRow(t('settings.profile.hideEmpty'), {
        hint: t('settings.profile.hideEmptyHint'),
        checked: user.prefs?.hide_empty_views === true,
        onChange: (on) => savePrefs({ hide_empty_views: on }).catch((err) => { fail(err); throw err; }),
      })),
  ];
}

/* -------------------------------- new lists ------------------------------- */

/**
 * The values a new list is born with: the very switches inside each list, so
 * whoever recognizes them here knows what they choose. Nothing existing
 * changes; only the next list, from the web or from the AI.
 */
function listDefaultsSection() {
  const box = el('div', {});
  const render = () => {
    // Own copy: the editor changes what it is given, and the state only
    // changes when the server confirms the save.
    const settings = { ...settingsForNewList() };
    const save = async (patch) => {
      try {
        const { user } = await API.updateMe({ prefs: { list_defaults: patch } });
        state.user = user;
        return true;
      } catch (err) {
        fail(err);
        return false;
      }
    };
    // One switch, one key: the units travel only when the person edited them,
    // or the language's proposal would be stored as if it had been chosen.
    // A change the server refused is not retried with the next: drawn again.
    const saveTouched = async (all, keys) => {
      if (!(await save(Object.fromEntries(keys.map((key) => [key, all[key]]))))) render();
    };
    box.replaceChildren(
      hint(t('settings.listDefaults.intro')),
      listOptionsEditor(settings, { showAuthor: true, onChange: saveTouched, carryOver: false }),
      el('div', { class: 'kit-row' }, button(t('settings.listDefaults.reset'), async () => {
        // Every switch back to its factory value, and the units to "unset": the
        // language's own proposal applies again, and follows it from then on.
        await save({ ...factorySettings(), units: null });
        render();
      })),
    );
  };
  render();
  // The account this device kept from an earlier version says it as `limites.plantillas`.
  const plan = state.user?.plan;
  const templates = (plan?.features?.templates ?? plan?.limites?.plantillas) !== false ? [ownTemplatesBlock()] : [];
  return [block(null, box), ...templates];
}

/**
 * The person's own category templates, saved from a list's Categories window
 * and offered when creating a list: here they are renamed or deleted. Only
 * with the plan that has them, as everywhere else.
 */
function ownTemplatesBlock() {
  const rows = el('div', { class: 'kit-stack' });
  const paint = async () => {
    let own = [];
    try {
      ({ own } = await API.categoryTemplates());
    } catch (err) {
      rows.replaceChildren(hint(err.message));
      return;
    }
    if (!own.length) {
      rows.replaceChildren(hint(t('settings.templates.none')));
      return;
    }
    rows.replaceChildren(...own.map((template) => {
      const name = el('input', {
        class: 'kit-input',
        value: template.name,
        maxlength: 80,
        'aria-label': t('settings.templates.nameLabel'),
      });
      name.addEventListener('change', async () => {
        const value = name.value.trim();
        if (!value || value === template.name) { name.value = template.name; return; }
        try {
          const saved = await API.updateCategoryTemplate(template.id, { name: value });
          template.name = saved.name;
          toast(t('settings.templates.renamed'));
        } catch (err) {
          name.value = template.name;
          fail(err);
        }
      });
      const remove = el('button', {
        type: 'button',
        class: 'kit-btn kit-btn--small kit-btn--danger-quiet',
        title: t('settings.templates.delete'),
        'aria-label': t('settings.templates.delete'),
        // Gone for good (no trash for templates): asked first.
        onClick: async () => {
          const ok = await deleteDialog(template.name, { detail: t('settings.templates.deleteDetail') });
          if (!ok) return;
          try {
            await API.deleteCategoryTemplate(template.id);
            toast(t('settings.templates.deleted'));
            paint();
          } catch (err) { fail(err); }
        },
      }, [kitIcon('trash')]);
      return el('div', { class: 'tasks-template-row' },
        el('div', { class: 'tasks-template-main' },
          name,
          el('span', { class: 'kit-hint', text: t('settings.templates.count', { n: template.categories.length }) })),
        remove);
    }));
  };
  paint();
  return block(t('settings.templates.title'), hint(t('settings.templates.intro')), rows);
}

/* ----------------------------- notices by list ---------------------------- */

/**
 * Which shared lists tell you what the others did, and what this device can
 * do about notices that the suite's section (Notifications) doesn't say: an
 * iPhone has to install the app first, and here they can be turned off.
 */
function listNoticesSection() {
  const device = el('div', { class: 'kit-stack' });
  const paintDevice = async () => {
    const info = await pushStatus().catch(() => ({ status: 'unsupported' }));
    const says = {
      'not-configured': t('settings.notices.unconfigured'),
      'needs-install': t('settings.notices.needsInstall'),
      unsupported: t('settings.notices.unsupported'),
      denied: t('settings.notices.denied'),
      inactive: t('settings.notices.inactive'),
      active: t('settings.notices.active'),
    }[info.status];
    const turnOff = el('div', { class: 'kit-row' }, button(t('settings.notices.disableHere'), async () => {
      await disablePush();
      paintDevice();
    }, 'danger-quiet'));
    // In the app there is no subscription of this browser to let go of: the phone's settings are where.
    device.replaceChildren(hint(says || ''), ...(info.status === 'active' && !inPhoneApp() ? [turnOff] : []));
  };
  paintDevice();

  const shared = [...state.lists.filter((l) => l.shared), ...state.shared];
  const lists = shared.length
    ? shared.map((list) => switchRow(`${list.icon || '📋'} ${list.name}`, {
      hint: list.owner_id === state.user.id
        ? t('settings.notices.sharedWith', { names: (list.shares || []).map((s) => s.display_name).join(', ') })
        : t('settings.notices.from', { name: list.owner?.display_name }),
      checked: state.notifications?.[list.id] !== false,
      onChange: async (on) => {
        try {
          await API.setListNotifications(list.id, on);
          state.notifications = { ...state.notifications, [list.id]: on };
        } catch (err) { fail(err); throw err; }
      },
    }))
    : [hint(t('settings.notices.sharedOnly'))];

  return [
    block(t('settings.notices.thisDevice'), device),
    block(t('settings.notices.listsTitle'), ...lists, hint(t('settings.notices.footer'))),
  ];
}

/* ------------------------------ from other apps ----------------------------- */

/**
 * Bringing lists from another app. Microsoft To Do, which Microsoft retires on 30 June 2027, has a
 * page of its own (server/import-page.js): it leaves for Microsoft's sign-in and comes back, and it
 * may talk to Microsoft, which the app's own pages may not. It is offered only when the install has
 * an app registered at Microsoft (GET /api/import/sources). Google Tasks, Todoist, Trello, TickTick,
 * Any.do and any spreadsheet come from their export files, read in the browser by one page of the
 * app (import.html?from=…), on every install. Each opens in a new tab; in the phone app in the same
 * view, where the session is.
 */
const FILE_SOURCES = ['google', 'todoist', 'trello', 'ticktick', 'anydo', 'csv', 'paste'];

function importSection() {
  const inApp = inPhoneApp();
  const link = (href, text) => el('div', { class: 'kit-row' }, el('a', {
    class: 'kit-btn kit-btn--small kit-btn--primary',
    href,
    ...(inApp ? {} : { target: '_blank', rel: 'noopener' }),
    text,
  }));
  const microsoft = block(t('settings.import.microsoft.title'), hint('…'));
  API.importSources().then((sources) => {
    if (!sources?.microsoft) {
      microsoft.remove();
      return;
    }
    // The kit's append: replaceChildren would write the gap left in the app as the text «null».
    append(clear(microsoft),
      el('h3', { text: t('settings.import.microsoft.title') }),
      el('p', { class: 'kit-settings__text', text: t('settings.import.microsoft.text') }),
      link(at('/api/import/microsoft'), t('settings.import.microsoft.button')),
      inApp ? null : hint(t('settings.import.microsoft.opens')));
  }, () => microsoft.remove());
  return blocks(microsoft, ...FILE_SOURCES.map((key) => block(t(`settings.import.${key}.title`),
    el('p', { class: 'kit-settings__text', text: t(`settings.import.${key}.text`) }),
    link(at(`/import.html?from=${key}`), t(`settings.import.${key}.button`)))));
}

/* ---------------------------------- sharing -------------------------------- */

/**
 * Settings › Sharing: every list one shares and every list shared with one,
 * read fresh from the server each time (never the device's copy: it is about
 * changing what others see). Each change goes through the routes the share
 * dialog and the invitations use, and the workspace is loaded again after it,
 * as they do, so the sidebar follows. Accepted here, a list goes under
 * "Shared with me"; the sidebar's menu moves it.
 */
function sharingSection() {
  const changed = async (request) => {
    await request;
    // The change is made: if the reload fails, the live channel brings it.
    await loadWorkspace().catch(() => {});
  };
  const section = sharedSection({
    load: async () => {
      return sharedItems(await API.bootstrap());
    },
    kinds: { list: { get label() { return t('kit.links.kinds.list'); }, iconName: 'list' } },
    // An offer still waiting under its address (a negative id) is offered again with the new one.
    setPermission: (item, person, permission) => changed(API.shareList(item.id, person.user.id < 0
      ? { email: person.user.email, permission } : { user_id: person.user.id, permission })),
    remove: (item, person) => changed(API.unshareList(item.id, person.user.id)),
    // Declining an invitation and leaving a list are the same route: one's own share goes.
    leave: (item) => changed(API.unshareList(item.id, state.user.id)),
    accept: (item) => changed(API.acceptShare(item.id)),
    // An invitation is not open to anyone yet: its name leads nowhere.
    open: (item, { close }) => {
      if (!listById(item.id)) return;
      close();
      openList(item.id);
    },
  });
  return { ...section, get label() { return t('kit.shared.title'); } };
}

/* ---------------------------------- your data ------------------------------ */

/**
 * How many rows of a table the counts have, by its name or by one it had: the
 * server counts by today's names (tasks_tasks, tasks_task_files), and
 * a summary that still read `tasks` said "no tasks" of a copy with seventeen.
 */
const rows = (tables, ...names) => names.reduce((n, name) => n || Number(tables[name]) || 0, 0);

/**
 * What a copy holds, or what an account has: lists and tasks always, steps and attachments when
 * there are some, joined as every module joins them (the kit's summaryOf, Intl's list of units).
 */
export function dataSummary(tables = {}) {
  const steps = rows(tables, 'subtasks');
  const files = rows(tables, 'tasks_task_files', 'task_files');
  return summaryOf([
    t('settings.data.countLists', { n: rows(tables, 'lists') }),
    t('settings.data.countTasks', { n: rows(tables, 'tasks_tasks', 'tasks') }),
    steps && t('settings.data.countSteps', { n: steps }),
    files && t('settings.data.countAttachments', { n: files }),
  ]);
}

/* ----------------------------------- about --------------------------------- */

/**
 * What Tasks is, a few tips, the data loaded again by hand and, folded and only
 * for the administrator, the screen's real measurements: the iPhone's safe
 * areas are nowhere else to be read, and without numbers its margins get fixed
 * blindly. Nobody else needs them.
 */
function aboutExtra() {
  return blocks(
    block(null,
      el('p', { text: t('settings.about.intro') }),
      el('ul', { class: 'kit-hint' },
        ['tipInstall', 'tipSwipeLeft', 'tipSwipeRight', 'tipDrag', 'tipLive'].map((k) => el('li', { text: t(`settings.about.${k}`) }))),
      el('div', { class: 'kit-row' }, button(t('settings.about.reload'),
        () => refreshAll({ silent: false }).then(() => toast(t('settings.about.reloaded')))))),
    ...(state.user?.role === 'admin' ? [block(null, screenBox())] : []),
  );
}

function screenBox() {
  // CSS variables are not resolved when read (`env(...)` comes through as is),
  // so a dummy element with that height is measured.
  const probe = (expr) => {
    const node = el('div', { class: 'tasks-probe' });
    node.style.height = expr;
    place.root.append(node);
    const px = Math.round(node.getBoundingClientRect().height);
    node.remove();
    return px;
  };
  const field = place.root.querySelector('.add-task-input')?.getBoundingClientRect();
  const frameBox = place.root.querySelector('.kit-app')?.getBoundingClientRect();
  const toBottom = (r) => Math.round(window.innerHeight - r.bottom);
  const summary = t('settings.about.screenSummary', {
    viewport: `${window.innerWidth} × ${window.innerHeight}`,
    screen: `${window.screen?.width || '?'} × ${window.screen?.height || '?'}`,
    mode: installed() ? t('settings.about.modeInstalled') : t('settings.about.modeBrowser'),
  });
  const detail = [
    t('settings.about.safeArea', {
      top: String(probe('env(safe-area-inset-top, 0px)')),
      bottom: String(probe('env(safe-area-inset-bottom, 0px)')),
    }),
    // Which of these units measures the whole canvas is the missing answer.
    `vh ${probe('100vh')} · lvh ${probe('100lvh')} · svh ${probe('100svh')} · dvh ${probe('100dvh')}`,
    frameBox && t('settings.about.appEnds', { height: String(Math.round(frameBox.height)), end: String(toBottom(frameBox)) }),
    field && t('settings.about.fieldAt', { distance: String(toBottom(field)) }),
  ].filter(Boolean).join(' · ');
  return el('details', { class: 'tasks-screen' },
    el('summary', { text: t('settings.about.screenTitle') }),
    hint(t('settings.about.screenHint')),
    el('p', { text: summary }),
    el('p', { class: 'kit-mono', text: detail }));
}

/* ----------------------------------- open ---------------------------------- */

/**
 * @param {object} options
 * @param {string} [options.start]   the section to open
 * @param {object} options.live      from connectLive(), for About
 * @param {object} options.updates   from watchUpdates(), for About
 * @param {Function} options.applyUpdate, options.applyTheme, options.setLanguage, options.onSignOut
 */
export function openTasksSettings({
  start = null, live = null, updates = null, applyUpdate, applyTheme, setLanguage, onSignOut,
}) {
  return openSettings({
    app: { ...APP, get tagline() { return t('app.tagline'); } },
    user: state.user,
    config: state.authConfig || {},
    start, live, updates, applyUpdate, applyTheme, setLanguage, onSignOut,
    onUser: (user) => {
      state.user = user;
      notify('sidebar', 'main');
    },
    // Confirmed from the mail's link in another tab: main.js says so on `tasks:user`.
    watchUser: (repaint) => window.addEventListener('tasks:user', () => repaint(state.user), { signal: place.signal }),
    push: Boolean(state.push?.enabled),
    // `hay_planes`: the account this device kept from an earlier version, until the server answers.
    plan: Boolean(state.user?.plan?.several ?? state.user?.plan?.hay_planes),
    sections: [
      {
        id: 'preferences', iconName: 'sliders', render: preferencesSection,
        get label() { return t('settings.prefs.title'); }, hint: () => t('settings.prefs.hint'),
      },
      {
        id: 'lists', iconName: 'notes', render: listDefaultsSection,
        get label() { return t('kit.usage.items.lists'); }, hint: () => t('settings.listDefaults.hint'),
      },
      {
        id: 'list-notices', iconName: 'bell', render: listNoticesSection,
        get label() { return t('settings.notices.listsTitle'); }, hint: () => t('settings.notices.listsHint'),
      },
      sharingSection(),
      {
        id: 'import', iconName: 'download', render: importSection,
        get label() { return t('settings.import.title'); }, hint: () => t('settings.import.hint'),
      },
    ],
    describeData: dataSummary,
    // Said in Your data before erasing one's data or deleting the account (server/store.js handOverSharedLists).
    get shareNote() { return t('kit.data.shareNote', { things: t('settings.data.sharedThings') }); },
    // The instruction for an assistant, folded under Tasks in Your AI with what to say to it
    // (the kit draws them), and the website About links to (standing.js).
    standing: STANDING,
    standingMore: standingMore(Boolean(state.authConfig?.app?.host)),
    site: SITE,
    aboutExtra,
  });
}
