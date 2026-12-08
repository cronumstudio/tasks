/** Shared utilities: DOM, dates, colours, toasts and what is shared. */
import { t, dateFormat, numberFormat, relativeDay, capitalize, shortDate, timeText, instant } from '../suite/i18n.js';
import { dayKey, addDays as moveDay } from '../suite/days.js';
import { $ as kit$, $$ as kit$$, el as kitEl, append, clear } from '../suite/dom.js';
import { avatar as kitAvatar } from '../suite/ui.js';
import { place } from './place.js';
import { icon as kitIcon } from '../suite/icons.js';

// Looked for inside what Tasks is drawn in (place.js): the page's body on its own, its window in
// Cronum Work, where another module's parts are in the same document.
export const $ = (sel, root = place.root) => kit$(sel, root);
export const $$ = (sel, root = place.root) => kit$$(sel, root);

/**
 * Creates an element with the kit's el() (class, text, dataset, style, on* and attributes, never
 * markup). Tasks passes the children in one array, which the kit flattens like any others.
 */
export const el = (tag, props = {}, children = []) => kitEl(tag, props, children);

export { clear };

/**
 * Appends children ignoring null/false, just like `el` does (the kit's append).
 * The browser's own `append` turns those values into the text "null" or
 * "false", which ends up loose on the screen. Use this whenever a child is
 * conditional.
 */
export const addChildren = append;

/* --------------------------------- dates --------------------------------- */

// A moment's day and a day moved are the kit's (suite/days.js), as every module counts them.
export const toISO = (date) => dayKey(date);
export const today = () => dayKey(new Date());
export function addDays(days, from = new Date()) {
  return moveDay(dayKey(from), days);
}

/**
 * "Today", "Tomorrow", "Yesterday", a weekday ("Monday"), or a date ("12 Mar",
 * "12 Mar 2027"), all written by Intl in the interface language.
 */
export function formatDue(iso) {
  if (!iso) return '';
  const now = today();
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const [ny, nm, nd] = now.split('-').map(Number);
  const diff = Math.round((date - new Date(ny, nm - 1, nd)) / 86400000);
  const relative = relativeDay(diff);
  if (relative) return capitalize(relative);
  if (diff > 1 && diff < 7) return dateFormat({ weekday: 'long' }).format(date);
  // The kit's short date, as every module writes it.
  return shortDate(iso);
}

/**
 * "today at 3:52 PM", "yesterday at 9:10 AM", "12 Mar at 2:00 PM" (in the interface language). The
 * server's stamp is read by the kit's instant: SQLite gives "2026-07-29 15:52:00" in UTC without
 * saying so, which the browser would otherwise take as local time.
 */
export function formatStamp(value) {
  const date = instant(value);
  if (!date) return '';
  const day = toISO(date);
  // The kit's time and short date, the one way each language writes them.
  const time = timeText(date);
  if (day === today()) return t('dates.at', { day: relativeDay(0), time });
  if (day === addDays(-1)) return t('dates.at', { day: relativeDay(-1), time });
  return t('dates.at', { day: shortDate(date), time });
}

/** A number written the way the interface language writes it ("1,5" or "1.5"). */
export const formatNumber = (value, options = { maximumFractionDigits: 3 }) =>
  numberFormat(options).format(value);

/**
 * A quantity the way it is typed and has always been shown: the language's
 * decimal mark but no thousands separators ("1500", not "1,500" or "1.500"), and
 * enough decimals that a typed 0.125 does not come back rounded.
 */
export const formatQuantity = (value) =>
  numberFormat({ useGrouping: false, maximumFractionDigits: 10 }).format(Number(value));

/**
 * "3 pc", "0,5 kg": a quantity with its unit, or '' if there is no quantity.
 * Every place that shows one (task rows, suggestion chips) goes through here so
 * they always read the same.
 */
export const quantityText = (quantity, unit) => (quantity == null
  ? ''
  : `${formatQuantity(quantity)} ${unit || ''}`.trim());

export const dueClass = (iso) => {
  if (!iso) return '';
  if (iso < today()) return 'overdue';
  if (iso === today()) return 'today';
  return '';
};

/* --------------------------------- icons --------------------------------- */

/**
 * The sun, the star and the trash of a row are the kit's icons (icons.js), the same drawings as
 * every module's: Tasks had its own. They measure 1em here (`.ico`), so the size
 * is still set with `font-size`; the fill is the CSS's, by the state.
 */
const KIT_NAMES = { people: 'users' };

export const icon = (name) => kitIcon(KIT_NAMES[name] || name, { className: 'ico' });

/* --------------------------------- misc ---------------------------------- */

// The colours lists, groups, categories and avatars are offered, and the free one proposed:
// in their own file, since the server proposes it too when a list arrives without one (MCP).
export { PALETTE, suggestedColor } from './palette.js';

export const initials = (name = '') => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('') || '?';

// The kit's avatar sizes for Tasks' names of them: a chip's, a row's, a header's.
const AVATAR_SIZES = { xs: 'tiny', sm: 'small', lg: 'large' };

/** The kit's avatar (its initials, the colour the person chose, else the kit's neutral), in Tasks' sizes. */
export function avatar(user, size = 'sm') {
  return kitAvatar(user || '', { size: AVATAR_SIZES[size] || 'small', title: user?.display_name || null });
}

/**
 * What Settings › Sharing shows (the kit's shared.js), from the workspace as
 * /api/bootstrap gives it: one's own lists shared with someone, each person
 * with what they may do and whether they accepted yet (`shares`, which only the
 * owner is told), and the lists shared with one, the invitations still to
 * answer among them. Groups of lists are each person's own and never shared,
 * so only lists are. `path` is the group the list is under for whoever looks.
 * The emails stay out: the server tells no one else's, but the address an offer still waits
 * under, which its owner typed.
 */
export function sharedItems({ user, groups = [], lists = [], shared_lists: shared = [], pending_shares: pending = [] }) {
  const groupName = (id) => (id != null && groups.find((g) => g.id === id)?.name) || null;
  const nameOf = (person) => person?.display_name || person?.username || null;
  const placement = user?.prefs?.shared_lists_group || {};
  const item = (list, path) => ({
    kind: 'list', id: list.id, name: list.name, color: list.color || null, icon: list.icon || null, path,
  });
  const fromOwner = (list, accepted) => ({
    ...item(list, accepted ? groupName(placement[list.id]) : null),
    owner: { id: list.owner?.id ?? list.owner_id, name: nameOf(list.owner) },
    permission: list.permission === 'edit' ? 'edit' : 'view',
    accepted,
  });
  return {
    mine: lists.filter((list) => list.shares?.length).map((list) => ({
      ...item(list, groupName(list.group_id)),
      people: list.shares.map((share) => ({
        // Only an offer waiting under its address carries one: the address its owner typed.
        user: { id: share.user_id, name: nameOf(share), email: share.email ?? null, avatar_color: share.avatar_color ?? null },
        permission: share.permission === 'edit' ? 'edit' : 'view',
        accepted: Boolean(share.accepted),
      })),
    })),
    withMe: [...pending.map((list) => fromOwner(list, false)), ...shared.map((list) => fromOwner(list, true))],
  };
}

/* ---------------------------- links in the text --------------------------- */

// Web addresses and emails. The match is conservative: only http(s)://, www.
// and something@domain, so that anything with dots does not become a link.
const LINK_RE = /((?:https?:\/\/|www\.)[^\s<>"']+)|([\w.+-]+@[\w-]+\.[\w.-]{2,})/gi;

/**
 * Turns plain text into DOM nodes with the links already clickable.
 * It returns nodes, not HTML: the user's text is never interpreted as markup,
 * so there is no way to slip in tags or scripts.
 */
export function linkify(text) {
  const source = String(text ?? '');
  const nodes = [];
  let last = 0;

  for (const match of source.matchAll(LINK_RE)) {
    // Trailing punctuation usually belongs to the sentence, not to the link.
    const found = match[0].replace(/[.,;:!?)\]}'"]+$/, '');
    if (!found) continue;
    const start = match.index;
    if (start > last) nodes.push(document.createTextNode(source.slice(last, start)));

    const isEmail = !!match[2];
    const href = isEmail
      ? `mailto:${found}`
      : (found.toLowerCase().startsWith('www.') ? `https://${found}` : found);
    nodes.push(el('a', {
      href,
      target: isEmail ? null : '_blank',
      rel: 'noopener noreferrer',
      title: href,
      text: found,
    }));
    last = start + found.length;
  }
  if (last < source.length) nodes.push(document.createTextNode(source.slice(last)));
  return nodes;
}

/** Position within the text of `root` that corresponds to a point on the screen. */
export function textOffsetFromPoint(root, x, y) {
  let node = null;
  let offset = 0;
  if (document.caretPositionFromPoint) {
    const pos = document.caretPositionFromPoint(x, y);
    if (pos) { node = pos.offsetNode; offset = pos.offset; }
  } else if (document.caretRangeFromPoint) {
    const range = document.caretRangeFromPoint(x, y);
    if (range) { node = range.startContainer; offset = range.startOffset; }
  }
  if (!node) return null;

  let total = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let current;
  while ((current = walker.nextNode())) {
    if (current === node) return total + offset;
    total += current.textContent.length;
  }
  return null;
}

/**
 * A notice for a few seconds, the suite's own (web kit): with an action such
 * as Undo, errors kept longer. The kit is imported when this module loads, not
 * with a static import: the tests read this module under Node, where /suite/
 * isn't. At most three at once, as before.
 */
let kitUi = null;
const kitReady = import('../suite/ui.js').then((ui) => { kitUi = ui; }, () => {});
function notice(open) {
  const show = () => {
    const close = open(kitUi);
    const box = document.getElementById('kit-toasts');
    while (box && box.children.length > 3) box.firstChild.remove();
    return close;
  };
  if (kitUi) return show();
  kitReady.then(() => kitUi && show());
  return null;
}
export function toast(message, { error = false, action = null, duration = null } = {}) {
  return notice((ui) => ui.toast(message, { error, action, duration }));
}

/**
 * Something just went to a trash, or went for good and can be made again: the kit's notice with
 * its Undo (undoToast), the same word and time in every module. `onUndo` puts it back.
 */
export function undoToast(message, onUndo) {
  return notice((ui) => ui.undoToast(message, onUndo));
}

export const debounce = (fn, ms = 250) => {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
};

/**
 * The store's changes (`subscribe`, store.js) drawn once per turn: opening a
 * list said "draw it" twice in a row (the view, then "loading"), and a change
 * made offline once more for the queue. What each call asked to draw is joined
 * and `draw` gets it all in one go, right after the code that asked has run
 * —a microtask: a frame never comes in a background tab—. While `held()` it
 * keeps it, and `flush()` draws it when it lets go. `stop()` forgets it.
 */
export function drawChanges(subscribe, draw, { held = () => false } = {}) {
  let dirty = null;
  let queued = false;
  let stopped = false;
  const flush = () => {
    queued = false;
    if (stopped || !dirty || held()) return;
    const regions = dirty;
    dirty = null;
    draw(regions);
  };
  const unsubscribe = subscribe((regions) => {
    dirty = dirty ? new Set([...dirty, ...regions]) : new Set(regions);
    if (!queued) { queued = true; queueMicrotask(flush); }
  });
  return { flush, stop: () => { stopped = true; dirty = null; unsubscribe(); } };
}

/**
 * Fits the height of a textarea to its content. A hidden one (a step in the
 * folded "done" block) measures zero: it is left at its natural height instead,
 * or its text stayed invisible once the block was unfolded.
 */
export function autoGrow(textarea) {
  textarea.style.height = 'auto';
  if (!textarea.scrollHeight) return;
  textarea.style.height = `${textarea.scrollHeight}px`;
}
