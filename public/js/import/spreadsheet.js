/**
 * Any list kept in a spreadsheet, from its CSV or its Excel workbook (table.js reads them), as
 * bundles for POST /api/import (server/import.js), after the person says which column is which
 * (the page's mapping step; guessMapping proposes it).
 *
 * - The columns are named in the first row, or not (then "Column A", "Column B"…). A name is
 *   matched to a field without case or accents, in English, Spanish, French, German and Italian:
 *   "Task", "Fait", "Erledigt", "Fällig am". What matches nothing goes into the notes as
 *   "Name: value", or is left out.
 * - Fields: title, list, due (a day, maybe with a time), time (of day, or a day and a time: the
 *   reminder), notes, steps (one a line, or separated by ";" or "|"), done (yes, x, ✓, "oui",
 *   "Completed"…), completed (the day it was done: done too), important, priority (high, alta, 1,
 *   !!!…), tags (a line in the notes).
 * - Days: ISO (2026-12-31), day first (31/12/2026, 31.12.26) or month first (12/31/2026), as the
 *   data shows (a first number over 12 is a day) or as the person says when it doesn't; month names
 *   in English and Spanish ("31 Dec 2026", "31 de diciembre"). A day not understood is a line in
 *   the notes.
 * - The list is the list column's, else the sheet's name (a workbook of several), else the file's.
 *   A row with no title is left out and counted.
 *
 * Presets: `csv` (any spreadsheet, the group "Excel / CSV") and `anydo` (Any.do's CSV export, the
 * group "Any.do", where "High" priority is Important as Any.do shows it). A row has no id: a task's
 * ref is its list, its title and how many of that title came before it there, so bringing a newer
 * file again brings only the rows that are new.
 */
import {
  LIMITS, WORDS, cut, clean, nameAndIcon, notesOf, fill, newImportId, refFor, zoneOr, todayIn,
  stepOf, fitSteps, counts, deviceZone, momentAt, instant,
} from './common.js';
import { dayIn } from './microsoft-todo.js';
import { readDay } from './todoist.js';
import { stem } from './table.js';

export const PRESETS = {
  csv: { source: 'csv', group: 'Excel / CSV' }, // i18n-exempt: the names of the file formats, the same in every language
  anydo: { source: 'anydo', group: 'Any.do', priorityIsImportant: true }, // i18n-exempt: Any.do's name for its app
};

/** What a column can be, in the order the mapping step offers them. */
export const FIELDS = ['title', 'list', 'due', 'time', 'notes', 'steps', 'done', 'completed', 'important', 'priority', 'tags', 'extra', 'skip'];
/** The fields one column at most can be; the others may be several (their values are joined). */
const SINGLE = new Set(['title', 'list', 'due', 'time', 'done', 'completed', 'important', 'priority']);

/** Lower case, accents and punctuation out, single spaces: "Fällig am:" → "fallig am". */
export const normHeader = (text) => String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/ß/g, 'ss').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The names each field's column goes by: English, Spanish, French, German, Italian (normHeader'd). */
const SYNONYMS = {
  title: ['title', 'task', 'tasks', 'task name', 'name', 'item', 'items', 'to do', 'todo', 'subject', 'summary', 'what',
    'tarea', 'tareas', 'titulo', 'nombre', 'asunto', 'pendiente', 'pendientes', 'articulo', 'producto', 'elemento', 'que', 'concepto',
    'tache', 'taches', 'titre', 'nom', 'article', 'element', 'sujet',
    'aufgabe', 'aufgaben', 'titel', 'artikel', 'betreff', 'eintrag',
    'attivita', 'compito', 'titolo', 'nome', 'articolo', 'oggetto', 'cosa'],
  list: ['list', 'list name', 'lists', 'project', 'project name', 'folder', 'category', 'board', 'area',
    'lista', 'nombre de la lista', 'proyecto', 'carpeta', 'categoria', 'tablero',
    'liste', 'projet', 'dossier', 'categorie', 'projekt', 'ordner', 'kategorie', 'progetto', 'cartella'],
  due: ['due', 'due date', 'deadline', 'date', 'due on', 'due by', 'when', 'day', 'end date',
    'fecha', 'vencimiento', 'fecha de vencimiento', 'fecha limite', 'fecha de entrega', 'entrega', 'plazo', 'cuando', 'dia',
    'echeance', 'date limite', 'date d echeance', 'pour le',
    'fallig', 'faellig', 'fallig am', 'faellig am', 'falligkeit', 'datum', 'termin', 'frist',
    'scadenza', 'data', 'data di scadenza', 'entro'],
  time: ['time', 'due time', 'hour', 'reminder', 'remind me', 'alarm',
    'hora', 'recordatorio', 'aviso', 'heure', 'rappel', 'uhrzeit', 'zeit', 'erinnerung', 'ora', 'orario', 'promemoria'],
  notes: ['notes', 'note', 'description', 'details', 'comments', 'comment', 'memo', 'info', 'remarks',
    'notas', 'nota', 'descripcion', 'detalles', 'comentarios', 'comentario', 'observaciones', 'informacion',
    'commentaires', 'remarques', 'notizen', 'notiz', 'beschreibung', 'kommentar', 'anmerkungen', 'bemerkungen',
    'descrizione', 'dettagli', 'commenti'],
  steps: ['subtasks', 'sub tasks', 'checklist', 'steps', 'subtareas', 'pasos', 'sous taches', 'etapes',
    'unteraufgaben', 'schritte', 'checkliste', 'sottoattivita', 'passaggi'],
  done: ['done', 'completed', 'complete', 'status', 'state', 'finished', 'checked', 'is completed', 'is done',
    'hecho', 'hecha', 'completada', 'completado', 'terminada', 'terminado', 'estado', 'realizada', 'realizado',
    'fait', 'faite', 'termine', 'terminee', 'statut', 'etat', 'erledigt', 'fertig', 'abgeschlossen',
    'fatto', 'fatta', 'completato', 'completata', 'stato'],
  completed: ['completed date', 'completed on', 'completed at', 'completion date', 'date completed', 'done date', 'done on', 'finished on',
    'fecha completada', 'completada el', 'fecha de finalizacion', 'terminada el', 'hecha el',
    'terminee le', 'faite le', 'erledigt am', 'completata il', 'fatta il'],
  important: ['important', 'starred', 'star', 'flag', 'flagged', 'favorite', 'favourite', 'pinned', 'urgent',
    'importante', 'destacada', 'destacado', 'estrella', 'marcada', 'urgente', 'favorita',
    'etoile', 'favori', 'wichtig', 'markiert', 'favorit', 'dringend', 'stern', 'stella', 'preferito'],
  priority: ['priority', 'prio', 'importance', 'prioridad', 'priorite', 'prioritat', 'prioritaet', 'priorita'],
  tags: ['tags', 'tag', 'labels', 'label', 'etiquetas', 'etiqueta', 'etiquettes', 'schlagworter', 'etichette'],
};
const BY_NAME = new Map(Object.entries(SYNONYMS).flatMap(([field, names]) => names.map((n) => [n, field])));

/** The field a column's name says, or null. */
export const fieldOfHeader = (name) => BY_NAME.get(normHeader(name)) ?? null;

/* -------------------------------- values ---------------------------------- */

const YES = /^(1|true|yes|y|x|done|completed|complete|checked|finished|closed|si|s|verdadero|hecho|hecha|completada|completado|terminada|terminado|realizada|cerrada|wahr|ja|erledigt|vrai|oui|fait|faite|termine|terminee|vero|fatto|fatta|completato|completata)$/;
const MARKS = /^[✓✔☑✅xX√]$/u;
/** Whether a cell says yes: "x", "TRUE", "Oui", "✓", "Completed". */
export function truthy(text) {
  const s = String(text ?? '').trim();
  return Boolean(s) && (MARKS.test(s) || YES.test(normHeader(s)));
}

const PRIORITIES = [
  ['high', /^(high|highest|alta|alto|maxima|hoch|haute|elevee|elevata|urgent|urgente|dringend|1|p1|!!!|★★★)$/],
  ['medium', /^(medium|med|media|medio|mittel|moyenne|2|p2|!!|★★)$/],
  ['low', /^(low|lowest|baja|bajo|minima|niedrig|basse|faible|bassa|3|p3|!|★)$/],
];
/** A priority in words or marks, as ours: "Hoch" → high, "!!" → medium; anything else none. */
export function priorityOf(text) {
  const s = normHeader(text) || String(text ?? '').trim();
  return PRIORITIES.find(([, re]) => re.test(s))?.[0] ?? 'none';
}

/** Whether a cell marks a task important: yes, or a high priority. */
export const importantOf = (text) => truthy(text) || priorityOf(text) === 'high' || /^[★⭐!]+$/u.test(String(text ?? '').trim());

const TIME = /(?:^|[\sT])(\d{1,2})[:.h](\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(am|pm|a\.?\s?m\.?|p\.?\s?m\.?)?\s*(z|[+-]\d{2}:?\d{2})?$/i;
/** "HH:MM" from a time of day at a text's end ("10:30", "9.15", "7:00 PM", "…T18:00:00"), and the text before it. */
export function splitTime(text) {
  const s = String(text ?? '').trim();
  const m = TIME.exec(s);
  if (!m) return { date: s, time: null, zone: null };
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const half = (m[4] || '').toLowerCase().replace(/[.\s]/g, '');
  if (half === 'pm' && hour < 12) hour += 12;
  if (half === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return { date: s, time: null, zone: null };
  const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return { date: s.slice(0, m.index).trim(), time, zone: m[5] ? m[5].toUpperCase() : null };
}

const SLASHED = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/;

/**
 * The order days are written in, from the values themselves: `dmy` when a first number is over 12,
 * `mdy` when a second one is, null when nothing says it (or both do).
 */
export function guessOrder(values) {
  let dmy = false;
  let mdy = false;
  for (const value of values) {
    const m = SLASHED.exec(splitTime(value).date);
    if (!m) continue;
    if (Number(m[1]) > 12) dmy = true;
    if (Number(m[2]) > 12) mdy = true;
  }
  return dmy === mdy ? null : dmy ? 'dmy' : 'mdy';
}

/**
 * A cell as a day and maybe a time: { day, time } or null. `order` is `dmy` or `mdy`; a moment
 * with its zone ("…T09:00:00Z") is read as the moment it is, in `zone`.
 */
export function readWhen(text, { order = 'dmy', today, zone = 'UTC' }) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const { date, time, zone: offset } = splitTime(raw);
  if (offset && /^\d{4}-\d{2}-\d{2}$/.test(date) && time) {
    const ms = Date.parse(`${date}T${time}:00${offset === 'Z' ? 'Z' : offset.replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')}`);
    if (Number.isFinite(ms)) {
      const day = dayIn(ms, zone);
      const minutes = Math.min(1439, Math.max(0, Math.round((ms - momentAt(day, '00:00', zone)) / 60000)));
      return { day, time: `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}` };
    }
  }
  if (!date && time) return { day: null, time };
  const ymd = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/.exec(date);
  const day = ymd ? readDay(`${ymd[1]}-${ymd[2]}-${ymd[3]}`, { today, lang: 'en' })
    : readDay(date, { today, lang: order === 'mdy' ? 'en' : 'es' });
  return day ? { day, time } : null;
}

/* ------------------------------- the mapping ------------------------------ */

/** A column's name: its header, or "Column B" when the first row isn't one (`columnWord` in the person's language). */
const letter = (i) => (i < 26 ? String.fromCharCode(65 + i) : letter(Math.floor(i / 26) - 1) + String.fromCharCode(65 + (i % 26)));
export const columnLetter = letter;

const looksDate = (text) => /^\d{4}-\d{2}-\d{2}/.test(text) || SLASHED.test(splitTime(text).date);
const looksNumber = (text) => /^[-+]?\d+([.,]\d+)?$/.test(String(text).trim());

/** Whether a table's first row names its columns: one name we know, or only distinct words over values that aren't. */
export function hasHeader(rows) {
  const first = (rows[0] || []).map((c) => String(c ?? '').trim());
  if (first.some((cell) => fieldOfHeader(cell))) return true;
  const filled = first.filter(Boolean);
  if (rows.length < 2 || filled.length < 2) return false;
  return filled.every((cell) => !looksDate(cell) && !looksNumber(cell) && !truthy(cell)) && new Set(filled).size === filled.length;
}

/**
 * The columns of all the tables, each once: [{ key, name, samples }]. With a header a column is
 * its name (the same name in two sheets is one column); without, its letter.
 */
export function columnsOf(tables, header, columnWord = 'Column {letter}') {
  const out = new Map();
  for (const table of tables) {
    const rows = header ? table.rows.slice(1) : table.rows;
    const names = header ? (table.rows[0] || []) : [];
    const width = Math.max(names.length, ...rows.map((r) => r.length), 0);
    for (let i = 0; i < width; i += 1) {
      const name = header ? clean(names[i]) : '';
      const key = header && name ? `h:${normHeader(name) || name}` : `c:${i}`;
      if (!out.has(key)) out.set(key, { key, name: name || fill(columnWord, { letter: letter(i) }), samples: [] });
      const column = out.get(key);
      for (const row of rows) {
        if (column.samples.length >= 3) break;
        const value = clean(row[i]);
        if (value && !column.samples.includes(value)) column.samples.push(value);
      }
    }
  }
  return [...out.values()];
}

/** A column's values in every table, as text. */
function valuesOf(tables, header, key) {
  const out = [];
  for (const table of tables) {
    const index = indexOf(table, header, key);
    if (index < 0) continue;
    for (const row of header ? table.rows.slice(1) : table.rows) out.push(String(row[index] ?? '').trim());
  }
  return out;
}

/**
 * Whether the order of days matters for these tables as `mapping` reads them: only when a column of
 * days holds one written as numbers between slashes (or dots, or dashes), "03/04/2026". A workbook's
 * date cells come as the days they are ("2026-04-03"), and a day with its year first or its month
 * in words says it itself: for those the question would only be in the way.
 */
export function needsOrder(tables, mapping) {
  return Object.entries(mapping.fields)
    .filter(([, field]) => ['due', 'time', 'completed'].includes(field))
    .some(([key]) => valuesOf(tables, mapping.header, key).some((value) => SLASHED.test(splitTime(value).date)));
}

/** Where a column is in a table, or -1. */
function indexOf(table, header, key) {
  if (key.startsWith('c:')) return Number(key.slice(2));
  const names = (table.rows[0] || []).map((n) => `h:${normHeader(n) || clean(n)}`);
  return header ? names.indexOf(key) : -1;
}

/** The tables a column is in, by their index. */
const tablesWith = (tables, header, key) => tables.flatMap((table, i) => (indexOf(table, header, key) >= 0 ? [i] : []));

/**
 * Whether two columns are in one table: then they can't both be a field one column at most can be
 * (SINGLE). Two files with differently named columns may each have their own title.
 */
export function shareTable(tables, header, a, b) {
  const one = tablesWith(tables, header, a);
  return tablesWith(tables, header, b).some((i) => one.includes(i));
}

/** Whether a field can't be a column's because another column of its tables already is it. */
export const isSingle = (field) => SINGLE.has(field);

/**
 * The mapping proposed for the tables: { header, order, fields: { key: field } }. The names say
 * most; without them, the first column of words is the title, one of days the due date and one of
 * yeses and noes the done mark. Columns with nothing in them are left out; any other is added to
 * the notes. `locale` decides the order of days when the data doesn't ("en-US" month first).
 * `header` says whether the first row names the columns, when the person has said it.
 */
export function guessMapping(tables, { preset = 'csv', locale = 'en', header: said = null } = {}) {
  const header = said ?? tables.some((t) => hasHeader(t.rows));
  const columns = columnsOf(tables, header);
  const where = new Map(columns.map((c) => [c.key, tablesWith(tables, header, c.key)]));
  const fields = {};
  // The fields one column at most can be, by table: a field taken in one file is free in another.
  const takenIn = new Map();
  const taken = (field, key) => where.get(key).some((i) => takenIn.get(field)?.has(i));
  const take = (field, key) => {
    if (!takenIn.has(field)) takenIn.set(field, new Set());
    where.get(key).forEach((i) => takenIn.get(field).add(i));
  };
  for (const column of columns) {
    let field = header ? fieldOfHeader(column.name) : null;
    if (field === 'priority' && PRESETS[preset]?.priorityIsImportant && !taken('important', column.key)) field = 'important';
    if (field && SINGLE.has(field) && taken(field, column.key)) field = null;
    if (field) take(field, column.key);
    fields[column.key] = field;
  }
  // What the names don't say, the values may: a column of words is the title; without names, one
  // of days is the due date and one of yeses and noes the done mark.
  for (const column of columns) {
    if (fields[column.key]) continue;
    const values = valuesOf(tables, header, column.key).filter(Boolean);
    const free = (field) => !taken(field, column.key);
    let field = null;
    if (!values.length) field = 'skip';
    else if (header) field = free('title') && values.some((v) => !looksNumber(v) && !looksDate(v)) ? 'title' : null;
    else if (free('due') && values.every(looksDate)) field = 'due';
    else if (free('done') && values.every((v) => truthy(v) || /^(0|false|no|n|falso|nein|non|-)$/i.test(normHeader(v)))) field = 'done';
    else if (free('title') && values.some((v) => !looksNumber(v) && !looksDate(v))) field = 'title';
    if (field && SINGLE.has(field)) take(field, column.key);
    fields[column.key] = field ?? 'extra';
  }
  // A table still without a title: its first column with something in it.
  tables.forEach((_, i) => {
    if (takenIn.get('title')?.has(i)) return;
    const mine = columns.filter((c) => where.get(c.key).includes(i));
    const pick = mine.find((c) => fields[c.key] !== 'skip') ?? mine[0];
    if (!pick) return;
    fields[pick.key] = 'title';
    take('title', pick.key);
  });
  const dated = columns.filter((c) => ['due', 'completed', 'time'].includes(fields[c.key])).flatMap((c) => valuesOf(tables, header, c.key));
  const order = guessOrder(dated) ?? (/^en-us$|^en-ca$|^en-ph$|^es-us$/i.test(locale) ? 'mdy' : 'dmy');
  return { header, order, fields, ambiguous: guessOrder(dated) == null && dated.some((v) => SLASHED.test(splitTime(v).date)) };
}

/* -------------------------------- the rows -------------------------------- */

const ITEM_MARK = /^\s*(?:[-*•]\s+)?(?:\[([ xX])\]|([▫▪☐☑✓✔]))?\s*/u;
/** "Milk; Bread | Eggs", or one a line, maybe ticked ("- [x] Bread", "▪Bread"): the steps of a cell. */
export function stepsIn(text) {
  const s = String(text ?? '').trim();
  if (!s) return [];
  const parts = /\r|\n/.test(s) ? s.split(/\r\n|\r|\n/) : s.split(/\s*[;|]\s*/);
  return parts.map((part) => {
    const m = ITEM_MARK.exec(part);
    return stepOf(part.slice(m[0].length), m[1] ? m[1] !== ' ' : Boolean(m[2]) && '▪☑✓✔'.includes(m[2]));
  }).filter(Boolean);
}

/**
 * The tables as tasks by list, before their refs: [{ list, tasks }] and the report's counts.
 * `mapping` is guessMapping's, as the person left it; `fileList(table)` names a table's default list.
 */
export function tasksOf(tables, mapping, {
  zone = 'UTC', now = Date.now(), words = WORDS, columnWord = 'Column {letter}',
} = {}) {
  const today = todayIn(now, zone);
  const lost = counts(['untitled', 'unreadDates']);
  const report = { lists: 0, tasks: 0, steps: 0, done: 0, lost };
  const lists = new Map();
  const columns = columnsOf(tables, mapping.header, columnWord);
  const perFile = new Map();
  for (const table of tables) perFile.set(table.file, (perFile.get(table.file) ?? 0) + 1);
  for (const table of tables) {
    // A workbook of several sheets: each sheet a list of its own; else the file's name.
    const defaultList = clean(perFile.get(table.file) > 1 && table.sheet ? table.sheet : stem(table.file)) || words.untitled;
    const at = Object.fromEntries(columns.map((c) => [c.key, indexOf(table, mapping.header, c.key)]));
    for (const row of mapping.header ? table.rows.slice(1) : table.rows) {
      if (!row.some((cell) => String(cell ?? '').trim())) continue;
      const get = (field) => columns.filter((c) => mapping.fields[c.key] === field && at[c.key] >= 0)
        .map((c) => ({ column: c, value: String(row[at[c.key]] ?? '').trim() })).filter((x) => x.value);
      const first = (field) => get(field)[0]?.value ?? '';
      const title = cut(clean(first('title')), LIMITS.title);
      if (!title) {
        lost.untitled += 1;
        continue;
      }
      const lines = [];
      const listName = clean(first('list')) || defaultList;
      let due = null;
      let time = null;
      const dueText = first('due');
      if (dueText) {
        const when = readWhen(dueText, { order: mapping.order, today, zone });
        if (when?.day) ({ day: due, time } = when);
        else {
          lost.unreadDates += 1;
          lines.push(fill(words.date, { date: dueText }));
        }
      }
      const timeText = first('time');
      if (timeText) {
        const when = readWhen(timeText, { order: mapping.order, today, zone });
        if (when?.time) {
          time = when.time;
          due = due ?? when.day;
        }
      }
      const completedText = first('completed');
      const completed = completedText ? readWhen(completedText, { order: mapping.order, today, zone }) : null;
      const done = get('done').some((x) => truthy(x.value)) || Boolean(completed?.day);
      const remind = !done && due && time ? momentAt(due, time, zone) : null;
      const priorityText = first('priority');
      for (const { value } of get('tags')) {
        lines.push(fill(words.labels, { names: value.split(/\s*[,;]\s*|\s+(?=#)/).filter(Boolean).map((tag) => (tag.startsWith('#') ? tag : `#${tag}`)).join(words.join) }));
      }
      for (const { column, value } of get('extra')) lines.push(fill(words.field, { name: column.name, value: clean(value) }));
      const steps = fitSteps(get('steps').flatMap((x) => stepsIn(x.value)), lines);
      const body = get('notes').map((x) => x.value.replace(/\r\n?/g, '\n')).join('\n\n').trim();
      const task = {
        title,
        notes: notesOf(body || null, lines),
        done,
        completed_at: done && completed?.day ? instant(momentAt(completed.day, completed.time ?? '12:00', zone)) : null,
        created_at: null,
        due_date: due,
        remind_at: remind && remind > now ? instant(remind) : null,
        important: get('important').some((x) => importantOf(x.value)),
        priority: priorityText ? priorityOf(priorityText) : 'none',
        repeat: null,
        steps,
      };
      if (!lists.has(listName)) lists.set(listName, []);
      lists.get(listName).push(task);
      report.tasks += 1;
      report.steps += steps.length;
      if (done) report.done += 1;
    }
  }
  report.lists = lists.size;
  return { lists: [...lists.entries()].map(([list, tasks]) => ({ list, tasks })), report };
}

/**
 * The bundles of the tables (table.js readTables) with the mapping the person chose, one per list,
 * in the shape microsoft-todo.js toBundle answers: { bundles, report: { lists, tasks, steps, done,
 * lost: { untitled, unreadDates } }, unread: [] }.
 */
export async function fromTables(tables, mapping, {
  timeZone = deviceZone(), now = Date.now(), preset = 'csv', importId = newImportId(), labels = {}, groupName = null,
  columnWord = 'Column {letter}',
} = {}) {
  const words = { ...WORDS, ...labels };
  const { source, group } = PRESETS[preset] ?? PRESETS.csv;
  const { lists, report } = tasksOf(tables, mapping, { zone: zoneOr(timeZone), now, words, columnWord });
  const bundles = [];
  for (const { list, tasks } of lists) {
    const seen = new Map();
    const withRefs = [];
    for (const task of tasks) {
      const n = (seen.get(task.title) ?? 0) + 1;
      seen.set(task.title, n);
      withRefs.push({ ref: await refFor('sheet', `${list}\u0000${task.title}\u0000${n}`), ...task });
    }
    bundles.push({
      source,
      import_id: importId,
      dry_run: false,
      group: { name: groupName || group },
      lists: [{ ref: await refFor('slist', list), ...nameAndIcon(list, words), tasks: withRefs }],
    });
  }
  return { bundles, report, unread: [] };
}

