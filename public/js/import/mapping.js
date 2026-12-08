/**
 * The step of the file import page (file-page.js) where a spreadsheet's columns are given their
 * meaning, before anything is converted: each column with a few of its values and a choice of what
 * it holds (spreadsheet.js FIELDS), whether the first row names them, how its days are written (only
 * asked when a day is written so that the order matters), and the first tasks as they will come.
 * spreadsheet.js guessMapping proposes it all; the person only corrects what it got wrong.
 *
 * One column of controls on any width, as the rest of the page: nothing scrolls sideways.
 */
import { el, clear, append } from '../../suite/dom.js';
import { t } from '../../suite/i18n.js';
import { FIELDS, guessMapping, columnsOf, tasksOf, shareTable, isSingle, needsOrder } from './spreadsheet.js';

/** A day as the person reads them, to check the order of days by eye. */
function dayText(day, locale) {
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(Date.parse(`${day}T12:00:00Z`));
  } catch {
    return day;
  }
}

/**
 * Draws the step with `ui.show` (the page's): `tables` (table.js readTables), the source's
 * `preset`, the person's `locale` and `zone`. `done(mapping)` goes on with the mapping chosen.
 */
export function mappingStep({
  ui, title, tables, preset, locale, zone, now, words, done, another,
}) {
  const columnWord = t('import.sheet.column');
  let mapping = guessMapping(tables, { preset, locale });
  // The rows of tasks: the first one of each table left out when it names the columns.
  const rows = tables.reduce((n, table) => n + (mapping.header ? table.rows.slice(1) : table.rows)
    .filter((r) => r.some((c) => String(c ?? '').trim())).length, 0);
  const files = [...new Set(tables.map((table) => table.file))].join(', ');

  const columnsBox = el('div', { class: 'im-columns' });
  const orderBox = el('div', { class: 'kit-field im-order' });
  const sample = el('div', { class: 'im-sample' });
  const noTitle = el('p', { class: 'im-warn', hidden: true, text: t('import.sheet.noTitle') });
  const go = ui.button(t('import.sheet.next'), () => done(mapping));
  const header = el('input', {
    type: 'checkbox', id: 'im-header', checked: mapping.header,
    onChange: () => {
      mapping = guessMapping(tables, { preset, locale, header: header.checked });
      draw();
    },
  });

  function refresh() {
    const fields = Object.values(mapping.fields);
    const hasTitle = fields.includes('title');
    noTitle.hidden = hasTitle;
    go.disabled = !hasTitle;
    orderBox.hidden = !needsOrder(tables, mapping);
    clear(sample);
    if (!hasTitle) return;
    const { lists } = tasksOf(tables, mapping, { zone, now, words, columnWord });
    const first = lists.flatMap(({ list, tasks }) => tasks.map((task) => ({ list, task }))).slice(0, 3);
    append(sample,
      el('h2', { class: 'im-sub', text: t('import.sheet.sample') }),
      el('ul', { class: 'im-list' }, first.map(({ list, task }) => el('li', {
        text: [task.title, task.due_date ? dayText(task.due_date, locale) : null, task.done ? '✓' : null, list].filter(Boolean).join(' · '),
      }))));
  }

  function draw() {
    const columns = columnsOf(tables, mapping.header, columnWord);
    clear(columnsBox);
    columns.forEach((column, i) => {
      const id = `im-col-${i}`;
      const select = el('select', {
        id,
        onChange: () => {
          // A field one column at most can hold leaves the column of the same table that had it.
          const field = select.value;
          if (isSingle(field)) {
            for (const [key, value] of Object.entries(mapping.fields)) {
              if (value === field && key !== column.key && shareTable(tables, mapping.header, key, column.key)) mapping.fields[key] = 'extra';
            }
          }
          mapping.fields[column.key] = field;
          draw();
        },
      }, FIELDS.map((field) => el('option', { value: field, text: t(`import.sheet.field.${field}`) })));
      select.value = mapping.fields[column.key] ?? 'extra';
      columnsBox.append(el('div', { class: 'kit-field im-column' },
        el('label', { for: id, text: column.name }),
        column.samples.length ? el('p', { class: 'im-samples', text: column.samples.join(' · ') }) : null,
        select));
    });
    const order = el('select', {
      id: 'im-order',
      onChange: () => {
        mapping.order = order.value;
        refresh();
      },
    }, ['dmy', 'mdy'].map((o) => el('option', { value: o, text: t(`import.sheet.order.${o}`) })));
    order.value = mapping.order;
    append(clear(orderBox), el('label', { for: 'im-order', text: t('import.sheet.order') }), order);
    refresh();
  }

  draw();
  ui.show(title, el('section', { class: 'im-card' },
    el('p', { class: 'im-lead', text: t('import.sheet.lead', { rows: t('import.n.rows', { n: rows }), files }) }),
    el('label', { class: 'kit-check', for: 'im-header' }, header, el('span', { text: t('import.sheet.header') })),
    columnsBox,
    orderBox,
    noTitle,
    sample,
    el('div', { class: 'im-actions' }, go, another)));
}
