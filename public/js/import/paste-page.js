/**
 * "Paste your list" (import.html?from=paste; Settings › Bring from other apps opens it): a list
 * pasted from a note, a message, an email or a document, read into the items of one list (paste.js),
 * shown before anything is added, then added one by one.
 *
 * 1. The text, and where it goes: one of the person's lists they may edit, or a new one, named, and
 *    a shopping list or not (ticked by itself when most lines carry an amount, until it is touched).
 * 2. What was read, item by item, each with its box: a heading and what the list already has
 *    pending are left unticked.
 * 3. The items added, and 4. what arrived.
 *
 * It doesn't go through POST /api/import, which brings whole lists from another app: each item is a
 * POST /api/lists/:id/tasks with its title, amount and unit, as the list's own add field sends it.
 * So the server does for it what it does for anything typed in the list: in a shopping list it goes
 * to the section that product went to last time, or the shopping catalog's, and its amount takes the
 * list's units (store.js createTask). A ticked one is then marked done. Each carries a `client_ref`
 * of this paste, and the new list an Idempotency-Key, so trying again after a lost connection adds
 * nothing twice.
 */
import { el } from '../../suite/dom.js';
import { t, numberFormat } from '../../suite/i18n.js';
import { api, errorMessage } from '../../suite/api.js';
import { at } from '../../suite/base.js';
import { readPasted, looksLikeShopping, itemKey, planFor, addPlanned } from './paste.js';

/** This paste's own name, for the refs of what it creates: the same on every try. */
function pasteRef() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `paste-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** An amount as the person reads numbers: "1,5 kg" in Spanish, "1.5 kg" in English. */
function amountText(item) {
  if (item.quantity == null) return null;
  const number = numberFormat({ maximumFractionDigits: 3 }).format(item.quantity);
  return item.unit ? `${number} ${item.unit}` : number;
}

/**
 * The page, drawn with the file import page's pieces (`ui`: show, button, hint, working), for
 * `user` (/api/me's), under `title`.
 */
export async function pastePage({ ui, user, title }) {
  const { show, button, hint, working } = ui;
  working(title, t('import.checking'));
  let lists = [];
  try {
    const answer = await api.get('/api/lists');
    lists = [...(answer.lists || []), ...(answer.shared_lists || [])].filter((list) => list.can_edit);
  } catch (err) {
    show(title, el('section', { class: 'im-card' },
      el('p', { class: 'im-warn', text: errorMessage(err) }),
      el('div', { class: 'im-actions' }, el('a', { class: 'kit-btn kit-btn--primary', href: location.href, text: t('import.retry') }))));
    return;
  }

  const asked = new URLSearchParams(location.search).get('list');
  const state = {
    text: '',
    to: lists.some((list) => String(list.id) === asked) ? asked : 'new',
    name: '',
    named: false,          // the name typed by the person: no heading takes its place
    shopping: false,
    shopTouched: false,    // the box touched by the person: what is pasted no longer ticks it
  };

  /** A new list's units, until it exists: the person's own defaults, else those of their language. */
  const defaults = user?.prefs?.list_defaults || {};
  const newUnits = () => (Array.isArray(defaults.units) && defaults.units.length
    ? defaults.units : t('seed.units').split(',').map((unit) => unit.trim()).filter(Boolean));
  /** The settings the items are read with: the list's own, or what a new list will have. */
  const settingsFor = (list) => list?.settings
    || { show_quantities: state.shopping || Boolean(defaults.show_quantities), units: newUnits() };
  const listOf = (to) => lists.find((list) => String(list.id) === to) || null;
  const nameOf = (list) => `${list.icon ? `${list.icon} ` : ''}${list.name}`;

  /* ------------------------------ 1. compose ------------------------------ */

  function compose() {
    const area = el('textarea', {
      id: 'im-paste', class: 'im-paste', rows: 10, value: state.text, spellcheck: 'false',
      placeholder: t('import.paste.placeholder'),
      onInput: () => { state.text = area.value; update(); },
    });
    const to = el('select', {
      id: 'im-paste-to',
      onChange: () => { state.to = to.value; update(); },
    },
    el('option', { value: 'new', text: t('import.paste.newList') }),
    lists.map((list) => el('option', { value: String(list.id), text: nameOf(list) })));
    to.value = state.to;
    const name = el('input', {
      id: 'im-paste-name', type: 'text', maxlength: 80, autocomplete: 'off', value: state.name,
      placeholder: t('import.paste.defaultName'),
      onInput: () => { state.name = name.value; state.named = true; update(); },
    });
    const shopping = el('input', {
      type: 'checkbox', id: 'im-paste-shop', checked: state.shopping,
      onChange: () => { state.shopping = shopping.checked; state.shopTouched = true; },
    });
    const fresh = el('div', { class: 'im-paste-new' },
      el('div', { class: 'kit-field' }, el('label', { for: 'im-paste-name', text: t('import.paste.name') }), name),
      el('label', { class: 'kit-check', for: 'im-paste-shop' }, shopping, el('span', { text: t('import.paste.shopping') })));
    const go = button(t('import.paste.next'), () => preview());

    function update() {
      const { items } = readPasted(state.text);
      fresh.hidden = state.to !== 'new';
      if (!state.shopTouched) {
        state.shopping = looksLikeShopping(state.text);
        shopping.checked = state.shopping;
      }
      // A heading on the first line names the new list, until the person names it.
      if (!state.named) {
        state.name = items[0]?.heading ? items[0].title : '';
        name.value = state.name;
      }
      go.disabled = !items.length;
    }

    show(title, el('section', { class: 'im-card' },
      el('p', { class: 'im-lead', text: t('import.paste.lead') }),
      el('h2', { class: 'im-sub', text: t('import.paste.understood') }),
      el('ul', { class: 'im-list im-list--yes' }, ['lines', 'done', 'amounts', 'sections'].map((k) => el('li', { text: t(`import.paste.comes.${k}`) }))),
      el('div', { class: 'kit-field' }, el('label', { for: 'im-paste', text: t('import.paste.text') }), area),
      el('div', { class: 'kit-field' }, el('label', { for: 'im-paste-to', text: t('import.paste.to') }), to),
      fresh,
      el('div', { class: 'im-actions' }, go),
      hint(t('import.paste.nothingYet'))));
    update();
    area.focus();
  }

  /* ------------------------------ 2. preview ------------------------------ */

  async function preview() {
    const list = listOf(state.to);
    const name = list ? nameOf(list) : (state.name.trim() || t('import.paste.defaultName'));
    // What the list already has pending, by title, so pasting it again doesn't add it twice.
    let pending = new Set();
    if (list) {
      working(title, t('import.checking'));
      try {
        const answer = await api.get(`/api/lists/${list.id}/tasks?include_done=false`);
        pending = new Set((answer.tasks || answer).map((task) => itemKey(task.title)));
      } catch { /* not known: nothing is marked as already there */ }
    }
    const settings = settingsFor(list);
    const { items, more } = readPasted(state.text, settings);
    const already = items.map((item) => !item.heading && pending.has(itemKey(item.title)));
    const chosen = new Set(items.map((_, i) => i).filter((i) => !items[i].heading && !already[i]));

    const count = el('p', { class: 'im-big' });
    const add = button(t('import.paste.add'), () => run({
      list, name: state.name.trim() || t('import.paste.defaultName'), shopping: state.shopping,
      picked: [...chosen].sort((a, b) => a - b), ref: pasteRef(),
    }));
    const recount = () => {
      count.textContent = t('import.paste.chosen', { tasks: t('import.n.tasks', { n: chosen.size }) });
      add.disabled = !chosen.size;
    };

    const rows = items.map((item, i) => {
      const box = el('input', {
        type: 'checkbox', id: `im-item-${i}`, checked: chosen.has(i),
        onChange: () => { if (box.checked) chosen.add(i); else chosen.delete(i); recount(); },
      });
      const marks = [
        settings.show_quantities ? amountText(item) : null,
        item.done ? t('import.paste.mark.done') : null,
        item.heading ? t('import.paste.mark.heading') : null,
        already[i] ? t('import.paste.mark.already') : null,
      ].filter(Boolean);
      return el('li', { class: 'im-choice' },
        box,
        el('label', { for: `im-item-${i}` },
          el('span', { class: `im-choice__name${item.done ? ' im-choice__name--done' : ''}`, text: item.title }),
          marks.length ? el('span', { class: 'im-choice__n', text: marks.join(' · ') }) : null));
    });

    const sorted = settings.show_quantities || settings.group_by_item_category || list?.item_categories?.length;
    show(title, el('section', { class: 'im-card' },
      el('p', { class: 'im-lead', text: t('import.paste.found', { tasks: t('import.n.tasks', { n: items.length }), list: name }) }),
      el('ul', { class: 'im-choices' }, rows),
      count,
      more ? el('p', { class: 'im-warn', text: t('import.paste.more', { n: more }) }) : null,
      sorted ? hint(t('import.paste.sections')) : null,
      el('div', { class: 'im-actions' }, add, button(t('import.paste.edit'), compose, null))));
    recount();
  }

  /* -------------------------------- 3. add -------------------------------- */

  /**
   * Adds what was ticked; `job` remembers how far it got, so trying again goes on from there. A
   * new list is created first, and the text read again with its settings: its units are the ones
   * the server gave it.
   */
  async function run(job) {
    try {
      if (!job.list) {
        working(title, t('import.paste.adding', { name: job.name }));
        job.list = await api.write('POST', '/api/lists', { name: job.name, preset: job.shopping ? 'shopping' : 'tasks' }, { key: `${job.ref}-list` });
      }
      job.plan ??= planFor(job.list, readPasted(state.text, job.list.settings).items, job.picked, job.ref);
      await addPlanned(job.plan, (method, path, body) => api.request(method, path, body),
        (done, total) => working(title, t('import.paste.adding', { name: nameOf(job.list) }), done, total));
    } catch (err) {
      failed(job, err);
      return;
    }
    finished(job);
  }

  /* -------------------------------- 4. done ------------------------------- */

  function finished({ list, plan }) {
    show(title, el('section', { class: 'im-card im-card--done' },
      el('p', { class: 'im-big', text: t('import.paste.finished', { n: plan.queue.length, list: nameOf(list) }) }),
      plan.sorted ? hint(t('import.paste.sorted', { n: plan.sorted })) : null,
      el('div', { class: 'im-actions' },
        el('a', { class: 'kit-btn kit-btn--primary', href: at(`/?list=${list.id}`), text: t('import.paste.open') }),
        button(t('import.paste.another'), () => {
          // The list just made is one the next paste may go to, as it would be after a reload.
          if (!lists.some((one) => String(one.id) === String(list.id))) lists.push(list);
          Object.assign(state, { text: '', named: false, shopTouched: false });
          compose();
        }, null))));
  }

  /** Something went wrong: said in words; trying again goes on from where it stopped. */
  function failed(job, err) {
    const sent = job.plan?.next ?? 0;
    show(title, el('section', { class: 'im-card' },
      el('p', { class: 'im-warn', text: errorMessage(err) }),
      sent ? hint(t('import.paste.partly', { tasks: t('import.n.tasks', { n: sent }), list: nameOf(job.list) })) : null,
      el('div', { class: 'im-actions' },
        button(t('import.retry'), () => run(job)),
        el('a', { class: 'kit-btn', href: at('/'), text: t('import.back') }))));
  }

  compose();
}
