/**
 * How much of the page a change of one task draws again: the task list, its
 * rows, the sidebar and the icons parsed, for a list of hundreds of tasks.
 *
 * The browser's code (public/js: store.js, views.js, util.js) runs in Node over
 * a stand-in DOM that counts what is built, wired to the store the way
 * main.js does it, with the server answered here. The smoke test calls
 * `measure()` and checks the counts; run on its own it prints them:
 *
 *   node --import ./server/suite/tools/web-resolve.mjs scripts/list-redraw.mjs [tasks]
 *
 * The times are those of the stand-in DOM, not of a browser: they compare one
 * version with another, nothing more. The counts are what matters. In a
 * browser, `measure({ page: false, root })` runs the same over the real page
 * (parts with the ids views.js draws in, the app's styles): then only the
 * times mean something, and they include the layout each redraw forces.
 */

/* ------------------------------- the stand-in ------------------------------- */

const counted = {
  listDrawn: 0,        // #task-area emptied to be drawn again whole
  sidebarDrawn: 0,     // #sidebar-lists emptied to be drawn again whole
  rows: 0,             // task rows built
  entries: 0,          // sidebar entries built (the kit's nav items: views and lists)
  parsed: 0,           // markup parsed (template.innerHTML)
};
const seen = new WeakSet();
const WATCHED = { 'task-area': 'listDrawn', 'sidebar-lists': 'sidebarDrawn' };

function noteClass(node, value) {
  if (seen.has(node)) return;
  const classes = String(value).split(/\s+/);
  if (classes.includes('task-row')) { seen.add(node); counted.rows += 1; }
  else if (classes.includes('kit-nav__item')) { seen.add(node); counted.entries += 1; }
}

class FakeNode {
  constructor() { this.parentNode = null; this.childNodes = []; }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get isConnected() {
    let at = this;
    while (at.parentNode) at = at.parentNode;
    return at === globalThis.document?.documentElement;
  }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  get nextSibling() { const list = this.parentNode?.childNodes; return list ? list[list.indexOf(this) + 1] || null : null; }
  get previousSibling() { const list = this.parentNode?.childNodes; return list ? list[list.indexOf(this) - 1] || null : null; }
  remove() { this.parentNode?.removeChild(this); }
  before(...nodes) { for (const node of nodes) this.parentNode.insertBefore(toNode(node), this); }
  after(...nodes) {
    const next = this.nextSibling;
    for (const node of nodes) this.parentNode.insertBefore(toNode(node), next);
  }
  replaceWith(...nodes) {
    const parent = this.parentNode;
    if (!parent) return;
    for (const node of nodes) parent.insertBefore(toNode(node), this);
    parent.removeChild(this);
  }
}

class FakeText extends FakeNode {
  constructor(text) { super(); this.nodeType = 3; this.data = String(text); }
  get textContent() { return this.data; }
  set textContent(text) { this.data = String(text); }
  cloneNode() { return new FakeText(this.data); }
}

const toNode = (node) => (node instanceof FakeNode ? node : new FakeText(node));

/** A simple selector: tag, #id, .class, [attr], [attr="value"], joined; descendants with a space, children with >; lists with commas. */
function parseSelector(selector) {
  return selector.split(',').map((part) => {
    const steps = [];
    let combinator = ' ';
    for (const token of part.trim().split(/\s*(>)\s*|\s+/).filter(Boolean)) {
      if (token === '>') { combinator = '>'; continue; }
      const pieces = token.match(/#[\w-]+|\.[\w-]+|\[[^\]]+\]|^[\w-]+|^\*/g) || [];
      if (pieces.join('') !== token) throw new Error(`the stand-in DOM doesn't know the selector ${selector}`);
      steps.push({ combinator, pieces });
      combinator = ' ';
    }
    return steps;
  });
}

function matchesCompound(node, pieces) {
  return node.nodeType === 1 && pieces.every((piece) => {
    if (piece === '*') return true;
    if (piece.startsWith('#')) return node.getAttribute('id') === piece.slice(1);
    if (piece.startsWith('.')) return node.classList.contains(piece.slice(1));
    const attr = /^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/.exec(piece);
    if (attr) return node.hasAttribute(attr[1]) && (attr[2] === undefined || node.getAttribute(attr[1]) === attr[2]);
    return node.tagName === piece.toUpperCase();
  });
}

function matchesSteps(node, steps, index = steps.length - 1) {
  if (!matchesCompound(node, steps[index].pieces)) return false;
  if (index === 0) return true;
  if (steps[index].combinator === '>') return node.parentElement ? matchesSteps(node.parentElement, steps, index - 1) : false;
  for (let at = node.parentElement; at; at = at.parentElement) if (matchesSteps(at, steps, index - 1)) return true;
  return false;
}

const selectorCache = new Map();
function matches(node, selector) {
  if (!selectorCache.has(selector)) selectorCache.set(selector, parseSelector(selector));
  return selectorCache.get(selector).some((steps) => matchesSteps(node, steps));
}

function classListOf(node) {
  const read = () => (node.getAttribute('class') || '').split(/\s+/).filter(Boolean);
  const write = (list) => node.setAttribute('class', list.join(' '));
  return {
    contains: (name) => read().includes(name),
    add: (...names) => write([...new Set([...read(), ...names])]),
    remove: (...names) => write(read().filter((name) => !names.includes(name))),
    toggle(name, force) {
      const on = force === undefined ? !read().includes(name) : Boolean(force);
      if (on) this.add(name); else this.remove(name);
      return on;
    },
  };
}

const camelToData = (key) => `data-${String(key).replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
const dataToCamel = (name) => name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());

/** A few nodes out of SVG markup: enough for the icons Tasks draws. */
function parseMarkup(html, ns = null) {
  const fragment = new FakeElement('#fragment');
  const stack = [fragment];
  for (const [, closing, tag, attrs, selfClosing] of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g)) {
    if (closing) { stack.pop(); continue; }
    const node = new FakeElement(tag, tag === 'svg' ? 'http://www.w3.org/2000/svg' : ns);
    for (const [, name, value] of attrs.matchAll(/([\w:-]+)="([^"]*)"/g)) node.setAttribute(name, value);
    stack[stack.length - 1].appendChild(node);
    if (!selfClosing) stack.push(node);
  }
  return fragment;
}

class FakeElement extends FakeNode {
  constructor(tag, ns = null) {
    super();
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.namespaceURI = ns;
    this.attrs = new Map();
    this.listeners = {};
    this.scrollTop = 0;
    this.classList = classListOf(this);
    const node = this;
    this.dataset = new Proxy({}, {
      get: (_, key) => (typeof key === 'string' ? node.getAttribute(camelToData(key)) ?? undefined : undefined),
      set: (_, key, value) => { node.setAttribute(camelToData(key), value); return true; },
      deleteProperty: (_, key) => { node.removeAttribute(camelToData(key)); return true; },
      has: (_, key) => node.hasAttribute(camelToData(key)),
      ownKeys: () => [...node.attrs.keys()].filter((name) => name.startsWith('data-')).map(dataToCamel),
      getOwnPropertyDescriptor: (_, key) => (node.hasAttribute(camelToData(key))
        ? { value: node.getAttribute(camelToData(key)), enumerable: true, configurable: true } : undefined),
    });
    const style = {};
    Object.defineProperty(style, 'setProperty', { value: (prop, value) => { style[prop] = String(value); } });
    Object.defineProperty(style, 'removeProperty', { value: (prop) => { delete style[prop]; } });
    Object.defineProperty(style, 'getPropertyValue', { value: (prop) => style[prop] ?? '' });
    this.style = style;
    if (this.tagName === 'TEMPLATE') this.content = new FakeElement('#fragment');
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(this.tagName)) { this.value = ''; this.checked = false; }
  }

  setAttribute(name, value) {
    if (name === 'class') noteClass(this, value);
    this.attrs.set(name, String(value));
  }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  hasAttribute(name) { return this.attrs.has(name); }
  removeAttribute(name) { this.attrs.delete(name); }
  toggleAttribute(name, force) {
    const on = force === undefined ? !this.hasAttribute(name) : Boolean(force);
    if (on) this.setAttribute(name, ''); else this.removeAttribute(name);
    return on;
  }
  get attributes() { return [...this.attrs].map(([name, value]) => ({ name, value })); }
  get className() { return this.getAttribute('class') || ''; }
  set className(value) { this.setAttribute('class', value); }
  get id() { return this.getAttribute('id') || ''; }
  set id(value) { this.setAttribute('id', value); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(value) { this.toggleAttribute('hidden', Boolean(value)); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(value) { this.toggleAttribute('disabled', Boolean(value)); }
  get title() { return this.getAttribute('title') || ''; }
  set title(value) { this.setAttribute('title', value); }
  get placeholder() { return this.getAttribute('placeholder') || ''; }
  set placeholder(value) { this.setAttribute('placeholder', value); }

  get children() { return this.childNodes.filter((node) => node.nodeType === 1); }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { const list = this.children; return list[list.length - 1] || null; }
  get childElementCount() { return this.children.length; }

  insertBefore(node, reference) {
    const child = toNode(node);
    if (child.tagName === '#FRAGMENT') {
      for (const inner of [...child.childNodes]) this.insertBefore(inner, reference);
      return node;
    }
    child.parentNode?.removeChild(child);
    const at = reference ? this.childNodes.indexOf(reference) : -1;
    if (at < 0) this.childNodes.push(child); else this.childNodes.splice(at, 0, child);
    child.parentNode = this;
    return node;
  }
  appendChild(node) { return this.insertBefore(node, null); }
  append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
  prepend(...nodes) { const first = this.firstChild; for (const node of nodes) this.insertBefore(node, first); }
  removeChild(node) {
    const at = this.childNodes.indexOf(node);
    if (at < 0) throw new Error('not a child');
    this.childNodes.splice(at, 1);
    node.parentNode = null;
    if (!this.childNodes.length) this.emptied();
    return node;
  }
  replaceChildren(...nodes) {
    const had = this.childNodes.length;
    for (const child of [...this.childNodes]) child.parentNode = null;
    this.childNodes = [];
    if (had) this.emptied();
    this.append(...nodes);
  }
  /** Emptied, a box goes back to the top, as a browser's does; and the boxes watched count it. */
  emptied() {
    this.scrollTop = 0;
    const which = WATCHED[this.getAttribute('id')];
    if (which) counted[which] += 1;
  }

  get textContent() { return this.childNodes.map((node) => node.textContent).join(''); }
  set textContent(text) {
    this.replaceChildren();
    if (text !== '' && text != null) this.append(String(text));
  }
  set innerHTML(html) {
    counted.parsed += 1;
    const fragment = parseMarkup(String(html), this.namespaceURI);
    const into = this.tagName === 'TEMPLATE' ? this.content : this;
    into.replaceChildren(...fragment.childNodes);
  }

  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue;
        if (matches(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue;
        if (matches(child, selector)) return child;
        const found = walk(child);
        if (found) return found;
      }
      return null;
    };
    return walk(this);
  }
  matches(selector) { return matches(this, selector); }
  closest(selector) {
    for (let at = this; at?.nodeType === 1; at = at.parentNode) if (matches(at, selector)) return at;
    return null;
  }
  contains(node) {
    for (let at = node; at; at = at.parentNode) if (at === this) return true;
    return false;
  }
  cloneNode(deep = false) {
    const copy = new FakeElement(this.tagName.toLowerCase(), this.namespaceURI);
    for (const [name, value] of this.attrs) copy.setAttribute(name, value);
    if (deep) for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
    return copy;
  }

  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
  dispatchEvent(event) { for (const fn of [...(this.listeners[event.type] || [])]) fn.call(this, event); return true; }
  focus() {}
  blur() {}
  click() { this.dispatchEvent({ type: 'click', target: this, currentTarget: this, stopPropagation() {}, preventDefault() {} }); }
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }; }
  get offsetHeight() { return 0; }
  get offsetWidth() { return 0; }
  get offsetParent() { return null; }
  get clientHeight() { return WATCHED[this.getAttribute('id')] ? 600 : 0; }
  get scrollHeight() { return WATCHED[this.getAttribute('id')] ? 20000 : 0; }
}

function installPage() {
  const listeners = {};
  const target = {
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    removeEventListener: (type, fn) => { listeners[type] = (listeners[type] || []).filter((f) => f !== fn); },
    dispatchEvent: (event) => { for (const fn of [...(listeners[event.type] || [])]) fn(event); return true; },
  };
  const html = new FakeElement('html');
  const body = new FakeElement('body');
  html.appendChild(body);
  const storage = new Map();
  Object.assign(globalThis, {
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => { storage.set(key, String(value)); },
      removeItem: (key) => { storage.delete(key); },
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    getComputedStyle: (node) => ({ overflowY: WATCHED[node.getAttribute?.('id')] ? 'auto' : 'visible', getPropertyValue: () => '' }),
    location: { pathname: '/', search: '', hash: '', href: 'http://tasks.test/', origin: 'http://tasks.test', reload() {} },
    history: { replaceState() {}, pushState() {} },
    innerWidth: 1280,
    innerHeight: 900,
    ...target,
  });
  globalThis.window = globalThis;
  Object.defineProperty(globalThis, 'navigator', {
    value: { language: 'en', languages: ['en'], onLine: true, userAgent: 'node', vibrate() {} }, configurable: true,
  });
  globalThis.document = {
    documentElement: html,
    body,
    visibilityState: 'visible',
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (ns, tag) => new FakeElement(tag, ns),
    createTextNode: (text) => new FakeText(text),
    createDocumentFragment: () => new FakeElement('#fragment'),
    querySelector: (selector) => html.querySelector(selector),
    querySelectorAll: (selector) => html.querySelectorAll(selector),
    getElementById: (id) => html.querySelector(`#${id}`),
    activeElement: null,
    ...target,
  };
  // The parts views.js draws in (parts.js builds them, from markup, in the app).
  const part = (tag, attrs = {}, children = []) => {
    const node = new FakeElement(tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    for (const child of children) node.appendChild(child);
    return node;
  };
  body.append(
    part('nav', { 'data-part': 'nav-parts' }, [part('div', { id: 'smart-views' }), part('div', { id: 'sidebar-lists' })]),
    part('main', { 'data-part': 'content' }, [
      part('header', { id: 'list-header' }),
      part('div', { id: 'task-area' }),
      part('form', { id: 'add-task-form', hidden: '' }, [part('input', { id: 'add-task-input' }), part('button', { id: 'pin-cat-btn' })]),
    ]),
  );
  return { html, body };
}

/* ----------------------------- the measurement ------------------------------ */

// Everything a change set going has landed: the answers here are immediate. Not with timers in a browser:
// in a tab out of sight they wait a second or more.
const hop = () => new Promise((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
  channel.port2.postMessage(null);
});
let settle = () => new Promise((resolve) => { setTimeout(resolve, 5); });
const settleInPage = async () => { for (let i = 0; i < 20; i += 1) await hop(); };

/**
 * A workspace of `lists` lists, the first one with `tasks` tasks, open; then,
 * one after the other, the changes counted: what each drew.
 */
export async function measure({
  tasks: howMany = 500, lists: listCount = 20, root = new URL('../', import.meta.url), page = true,
} = {}) {
  if (page) installPage();
  else settle = settleInPage;
  const at = (file) => new URL(file, root).href;
  const store = await import(at('public/js/store.js'));
  const views = await import(at('public/js/views.js'));
  const util = await import(at('public/js/util.js'));
  const { API } = await import(at('public/js/api.js'));
  const { state } = store;

  const now = '2026-10-20 09:00:00';
  const user = { id: 1, username: 'ana', display_name: 'Ana', avatar_color: '#3a7bd5', prefs: {} };
  const settings = {
    show_due_dates: true, show_notes: true, show_subtasks: true, show_priority: true,
    completed_position: 'bottom', default_sort: 'manual', in_my_day: true, in_important: true,
  };
  const groups = [1, 2, 3].map((id) => ({ id, name: `Group ${id}`, color: '#888888', sort_mode: 'manual' }));
  const listOf = (id) => ({
    id, name: `List ${id}`, icon: '📋', color: '#5a6270', owner_id: 1, group_id: groups[id % 3].id, shared: false,
    can_edit: true, permission: 'owner', settings: { ...settings }, item_categories: [], members: [], pending_count: 0,
  });
  const lists = Array.from({ length: listCount }, (_, i) => listOf(i + 1));
  const tasks = Array.from({ length: howMany }, (_, i) => ({
    id: i + 1, list_id: 1, title: `Task ${i + 1}`, notes: i % 7 ? null : 'a note', done: false, important: i % 5 === 0,
    my_day: i % 9 === 0, my_day_tomorrow: false, my_day_date: null, due_date: null, priority: 'none',
    quantity: null, unit: null, item_category_id: null, sort_order: i, list_number: i + 1,
    created_by: 1, updated_by: 1, created_at: now, updated_at: now, completed_at: null,
    subtask_count: 0, subtask_done: 0, file_count: 0, remind_at: null, reminded_at: null,
  }));
  // The server: what it keeps, and what it answers.
  const server = new Map(tasks.map((task) => [task.id, { ...task }]));
  let tick = 0;
  const workspace = () => ({
    user, groups, users: [user], pending_shares: [], shared_lists: [],
    lists: lists.map((list) => ({
      ...list, pending_count: [...server.values()].filter((task) => task.list_id === list.id && !task.done).length,
    })),
    smart_counts: { today: 0, tomorrow: 0, important: 0, agenda: 0 },
  });
  API.bootstrap = async () => workspace();
  API.listTasks = async (id) => [...server.values()].filter((task) => task.list_id === Number(id)).map((task) => ({ ...task }));
  API.updateTask = async (id, data) => {
    const task = server.get(Number(id));
    const stamp = `2026-10-20 10:${String(++tick).padStart(2, '0')}:00`;
    Object.assign(task, data, { updated_at: stamp });
    if ('done' in data) task.completed_at = data.done ? stamp : null;
    return { ...task };
  };

  // Wired as main.js wires it: through drawChanges when there is one, straight to render when not.
  let drawMs = 0;
  const timed = (dirty) => {
    const started = performance.now();
    views.render(dirty);
    void document.querySelector('#task-area').offsetHeight;   // the layout it leaves, in a browser
    drawMs += performance.now() - started;
  };
  let held = false;
  const drawing = util.drawChanges
    ? util.drawChanges(store.subscribe, timed, { held: () => held })
    : { stop: store.subscribe((dirty) => { if (!held) timed(dirty); }), flush() {} };

  await store.loadWorkspace();
  store.openList(1);
  await settle();

  const step = async (name, run) => {
    for (const key of Object.keys(counted)) counted[key] = 0;
    drawMs = 0;
    await run();
    await settle();
    return [name, { ...counted, ms: Math.round(drawMs * 10) / 10 }];
  };
  const area = document.querySelector('#task-area');
  const results = Object.fromEntries([
    await step('toggleComplete', () => store.toggleTask(2)),
    await step('star', () => store.toggleImportant(3)),
    await step('myDay', () => store.toggleMyDay(4)),
    await step('quantity', () => store.patchTask(5, { quantity: 2, unit: 'pc' })),
    await step('openList', async () => { store.openList(2); await settle(); store.openList(1); }),
    await step('noChange', () => { store.notify('main', 'sidebar'); }),
    await step('forcedSidebar', async () => { store.invalidateWorkspace(); await store.loadWorkspace(); }),
  ]);

  // A task carried: a change that comes meanwhile (another device, the live channel) is not drawn under the
  // pointer; let go, it is, and the list stays where it was scrolled.
  results.dragging = await (async () => {
    for (const key of Object.keys(counted)) counted[key] = 0;
    area.scrollTop = 4321;
    document.documentElement.setAttribute('data-kit-dragging', '');
    await store.toggleImportant(7);
    await settle();
    const during = { ...counted };
    document.documentElement.removeAttribute('data-kit-dragging');
    document.dispatchEvent(new CustomEvent('kit-dragend'));
    await settle();
    const row = area.querySelector('.task-row[data-task-id="7"]');
    return { during, after: { ...counted }, scrollTop: area.scrollTop, starred: Boolean(row?.querySelector('.star.on')) };
  })();

  // What is shown is what the state says, row by row: the patched rows too.
  const shown = [...area.querySelectorAll('.task-row[data-task-id]')];
  const byId = new Map(shown.map((row) => [Number(row.dataset.taskId), row]));
  results.faithful = {
    rows: shown.length,
    pending: shown.filter((row) => !row.classList.contains('done')).length,
    starred: state.tasks.filter((task) => task.important).every((task) => byId.get(task.id)?.querySelector('.star.on')),
    unstarred: state.tasks.filter((task) => !task.important).every((task) => !byId.get(task.id)?.querySelector('.star.on')),
    quantity: byId.get(5)?.querySelector('.qty')?.textContent || null,
    // Each row is the kit's swipe row (views.js swipeRow, keepSwipe), its colour not drawn until a finger swipes it.
    swipeRows: shown.filter((row) => row.classList.contains('kit-swipe') && row.hasAttribute('data-own-swipe')).length,
    swipeColours: area.querySelectorAll('.kit-swipe__bg').length,
  };
  // The completed, born folded: their heading says how many, their rows are made only when it is
  // unfolded, from the tasks as they are then, and they don't come in again (`stays`).
  const head = area.querySelector('.kit-group-title[data-group]');
  results.folded = { count: Number(head?.dataset.count ?? -1), expanded: head?.getAttribute('aria-expanded') ?? null };
  for (const key of Object.keys(counted)) counted[key] = 0;
  head?.click();
  const doneRows = [...area.querySelectorAll('.task-row[data-task-id]')].filter((row) => row.classList.contains('done'));
  results.unfolded = {
    rows: area.querySelectorAll('.task-row[data-task-id]').length, made: counted.rows,
    done: doneRows.map((row) => Number(row.dataset.taskId)), still: doneRows.every((row) => row.classList.contains('stays')),
  };
  head?.click();
  drawing.stop();
  return results;
}

if (globalThis.process?.argv?.[1]
  && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  const results = await measure({ tasks: Number(process.argv[2]) || 500 });
  console.log(JSON.stringify(results, null, 2));
  process.exit(0);
}
