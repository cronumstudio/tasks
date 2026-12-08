/**
 * Todoist, from its CSV export, as bundles for POST /api/import (server/import.js).
 *
 * A project exports as one CSV (⋯ › Export as CSV); a backup (Settings › Backups) is a zip of the
 * same CSVs, one per project. The columns are read by name, never by place, as they changed over
 * the years: TYPE, CONTENT, DESCRIPTION, PRIORITY, INDENT, AUTHOR, RESPONSIBLE, DATE, DATE_LANG,
 * TIMEZONE, DURATION, DURATION_UNIT, DEADLINE, DEADLINE_LANG (and older files with fewer). The
 * delimiter is a comma or a semicolon, whichever the header has.
 *
 * - TYPE `task` is a task; `section` names the section of the tasks under it (no sections here:
 *   written in each task's notes); `note` is a comment on the task above (into its notes, an
 *   attached file as its link); `meta` is the view, left out.
 * - INDENT 1 is a task; 2 is a sub-task, a step of the task above; 3 and 4 are steps too, marked
 *   "›" once per level more. A sub-task's own date and description go into its task's notes.
 * - PRIORITY in the CSV is 1 for p1, the highest, to 4 for p4, none: the opposite of Todoist's API.
 * - DATE is in words, in DATE_LANG: a day ("15 Dic", "23 Ene 2027", "tomorrow", "in 15 days" when
 *   the export has "Use relative dates" ticked, as it comes) or a repeat in Todoist's own short
 *   form ("every 2 weeks tuesday", "every march 14", "every monday ending 2027-03-01"), maybe with a time
 *   ("3 Dec 10:00", "in 3 days at 10:00", "every day at 8"). readTodoistDate reads the usual ones
 *   in English and Spanish into our rule (public/js/repeat.js); any other is written in the notes
 *   and counted. A time of day becomes the task's reminder, while it is still to come.
 * - Labels are written in the title ("Buy milk @shop"): out of it, into the notes.
 *
 * The CSV has no ids: a task's ref is its project, its title and how many of the same title came
 * before it there, so bringing a newer export again brings only what is new.
 */
import { normalizeRepeat, firstOnOrAfter, nextAfter, RepeatError, WORKDAYS } from '../repeat.js';
import {
  LIMITS, WORDS, cut, clean, notesOf, fill, newImportId, refFor, zoneOr, todayIn, stepOf, fitSteps, counts, deviceZone,
  momentAt, instant,
} from './common.js';
import { baseName } from './files.js';
import { parseDelimited } from './table.js';

export const SOURCE = 'todoist';
export const GROUP_NAME = 'Todoist'; // i18n-exempt: Todoist's name for its app, the same in every language

/** The entries of a zip worth reading: a backup's CSVs. */
export const wanted = (name) => /\.csv$/i.test(name);

/* ---------------------------------- CSV ----------------------------------- */

/** A CSV's rows, as arrays of fields (table.js reads them): `,` or `;`, as the header says. */
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const header = src.slice(0, Math.max(0, src.search(/\r?\n/)) || src.length);
  return parseDelimited(src, header.split(';').length > header.split(',').length ? ';' : ',');
}

/* --------------------------------- dates ---------------------------------- */

/** Lower case, accent marks removed and single spaces: "Every  Wednesday" → "every wednesday". */
const norm = (text) => String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/\s+/g, ' ').trim();

const MONTH_NAMES = [
  ['january', 'enero'], ['february', 'febrero'], ['march', 'marzo'], ['april', 'abril'], ['may', 'mayo'], ['june', 'junio'],
  ['july', 'julio'], ['august', 'agosto'], ['september', 'septiembre', 'setiembre'], ['october', 'octubre'],
  ['november', 'noviembre'], ['december', 'diciembre'],
];
/** A month's number from its name or its short name, in English or Spanish ("sept", "ene."), or null. */
function monthOf(word) {
  const w = String(word).replace(/\.$/, '');
  if (w.length < 3) return null;
  const i = MONTH_NAMES.findIndex((names) => names.some((n) => n.startsWith(w)));
  return i < 0 ? null : i + 1;
}

const WEEKDAYS = {
  monday: 1, mon: 1, lunes: 1, tuesday: 2, tue: 2, tues: 2, martes: 2, wednesday: 3, wed: 3, miercoles: 3,
  thursday: 4, thu: 4, thur: 4, thurs: 4, jueves: 4, friday: 5, fri: 5, viernes: 5,
  saturday: 6, sat: 6, sabado: 6, sabados: 6, sunday: 7, sun: 7, domingo: 7, domingos: 7,
};
const weekdayOf = (word) => WEEKDAYS[word] ?? WEEKDAYS[String(word).replace(/s$/, '')] ?? null;

const NUMBERS = {
  one: 1, uno: 1, una: 1, two: 2, dos: 2, other: 2, otro: 2, otra: 2, three: 3, tres: 3, four: 4, cuatro: 4,
  five: 5, cinco: 5, six: 6, seis: 6, seven: 7, siete: 7, eight: 8, ocho: 8, nine: 9, nueve: 9, ten: 10, diez: 10,
};
const numberOf = (word) => (/^\d+$/.test(word) ? Number(word) : NUMBERS[word] ?? null);

const UNITS = {
  day: 'day', days: 'day', dia: 'day', dias: 'day', week: 'week', weeks: 'week', semana: 'week', semanas: 'week',
  month: 'month', months: 'month', mes: 'month', meses: 'month', year: 'year', years: 'year', ano: 'year', anos: 'year',
};

const iso = (y, m, d) => {
  const date = new Date(Date.UTC(y, m - 1, d, 12));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
    ? date.toISOString().slice(0, 10) : null;
};
const plusDays = (day, n) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n, 12)).toISOString().slice(0, 10);
};
/** "15", "15th", "1st", "3º": the number, or null. */
const dayNumber = (word) => {
  const m = /^(\d{1,2})(st|nd|rd|th|o|º|ª)?$/.exec(word);
  return m && Number(m[1]) >= 1 && Number(m[1]) <= 31 ? Number(m[1]) : null;
};

/** A time of day at the end ("at 9am", "a las 10:00", "18:30"), left out: the day is read without it. */
const withoutTime = (text) => text
  .replace(/\s+(at|@|a las|a la)\s+.*$/, '')
  .replace(/\s+\d{1,2}(:\d{2}\s*(am|pm|h)?|\s*(am|pm|h))$/, '')
  .trim();

const TIME_AT_END = [
  /\s(?:at|@|a las|a la)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm|h)?$/,
  /\s(\d{1,2}):(\d{2})\s*(am|pm|h)?$/,
  /\s(\d{1,2})()\s*(am|pm)$/,
];
/** The time of day a date ends with ("3 Dec 10:00", "in 3 days at 10:00", "every day at 8"): "HH:MM", or null. */
export function timeOf(text) {
  const s = ` ${norm(text)}`;
  for (const pattern of TIME_AT_END) {
    const m = pattern.exec(s);
    if (!m) continue;
    let hour = Number(m[1]);
    const minute = Number(m[2] || 0);
    if (m[3] === 'pm' && hour < 12) hour += 12;
    if (m[3] === 'am' && hour === 12) hour = 0;
    if (hour > 23 || minute > 59) return null;
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  }
  return null;
}

/** `n` days, weeks, months or years from a day; a month's day past its end is the month's last. */
function plusUnits(day, unit, n) {
  if (unit === 'day') return plusDays(day, n);
  if (unit === 'week') return plusDays(day, 7 * n);
  const [y, m, d] = day.split('-').map(Number);
  const months = (m - 1) + (unit === 'year' ? 12 * n : n);
  const year = y + Math.floor(months / 12);
  const month = ((months % 12) + 12) % 12 + 1;
  const last = new Date(Date.UTC(year, month, 0, 12)).getUTCDate();
  return iso(year, month, Math.min(d, last));
}

/** The words of a date without its fillers: "15 de enero de 2027" → ["15", "enero", "2027"]. */
const wordsOf = (text) => text.replace(/[,]/g, ' ').split(' ').filter((w) => w && !['de', 'del', 'of', 'the', 'el', 'on'].includes(w));

/** A day and month in words ("jan 15", "15 de enero", "january 15th"): { day, month }, or null. */
function monthDay(words) {
  if (words.length !== 2) return null;
  const [a, b] = words;
  const day = dayNumber(a) ?? dayNumber(b);
  const month = dayNumber(a) ? monthOf(b) : monthOf(a);
  return day && month ? { day, month } : null;
}

/**
 * A day in Todoist's words, as YYYY-MM-DD, or null: ISO, "30/11/2026", "30 Nov 2026", "Nov 30",
 * "30 de noviembre", "today", "mañana", "monday". Without a year it is this year's; a weekday
 * alone is the next one from today.
 */
export function readDay(text, { today, lang = 'en' }) {
  const s = withoutTime(norm(text));
  if (!s) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s);
  if (m) {
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const [a, b] = [Number(m[1]), Number(m[2])];
    // Month first only in English, and only when it can be.
    const monthFirst = b > 12 || (a <= 12 && String(lang).toLowerCase().startsWith('en'));
    return monthFirst ? iso(year, a, b) : iso(year, b, a);
  }
  if (['today', 'hoy'].includes(s)) return today;
  if (['tomorrow', 'manana', 'tmr', 'tom'].includes(s)) return plusDays(today, 1);
  if (['yesterday', 'ayer'].includes(s)) return plusDays(today, -1);
  // A relative export: "in 15 days", "in 2 weeks", "3 days ago" (in English whatever the account's
  // language), counted from today as Todoist counts them from the day of the export.
  m = /^(?:in|en|dentro de)\s+(\d+|a|an|un|una)\s+(\w+)$/.exec(s);
  if (m && UNITS[m[2]]) return plusUnits(today, UNITS[m[2]], numberOf(m[1]) ?? 1);
  m = /^(\d+|a|an)\s+(\w+)\s+ago$/.exec(s) ?? /^hace\s+(\d+|un|una)\s+(\w+)$/.exec(s);
  if (m && UNITS[m[2]]) return plusUnits(today, UNITS[m[2]], -(numberOf(m[1]) ?? 1));
  // "next friday" on a Friday is the one of next week; "friday" alone may be today.
  const next = /^(next|el proximo|proximo)\s+/.test(s);
  const words = wordsOf(s.replace(/^(next|this|el proximo|proximo|este)\s+/, ''));
  if (words.length === 1 && weekdayOf(words[0])) {
    const want = weekdayOf(words[0]);
    for (let i = next ? 1 : 0; i < 8; i += 1) {
      const day = plusDays(today, i);
      if ((new Date(`${day}T12:00:00Z`).getUTCDay() || 7) === want) return day;
    }
  }
  const year = words.length === 3 && /^\d{4}$/.test(words[2]) ? Number(words[2]) : null;
  const md = monthDay(year ? words.slice(0, 2) : words);
  if (!md) return null;
  return iso(year ?? Number(today.slice(0, 4)), md.month, md.day);
}

const RECURRING = /^(every!?|ev!?|cada!?|todos los|todas las|daily|weekly|monthly|yearly|annually|diariamente|a diario|semanalmente|mensualmente|anualmente)(\s|$)/;
const SHORTHAND = {
  daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year', annually: 'year',
  diariamente: 'day', 'a diario': 'day', semanalmente: 'week', mensualmente: 'month', anualmente: 'year',
};
const WORKDAY = /^(weekday|weekdays|workday|workdays|work day|work days|business day|business days|dia laborable|dias laborables|dia habil|dias habiles|laborable|laborables|dia de semana|dias de semana|entre semana)$/;
const WEEKEND = /^(weekend|weekends|fin de semana|fines de semana|fin semana|fines semana)$/;
const PARTS_OF_DAY = /^(day|morning|afternoon|evening|night|dia|manana|tarde|noche)$/;
const LAST_DAY = /^(last day|last day of the month|ultimo dia|ultimo dia del mes)$/;

/** Weekdays in words ("mon, wed and fri", "lunes y jueves"): [1…7], or null when a word isn't one. */
function weekdaysOf(text) {
  const words = text.replace(/,/g, ' ').split(' ').filter((w) => w && !['and', 'y', 'e', '&', 'el', 'los', 'las', 'on'].includes(w));
  const days = words.map(weekdayOf);
  return days.length && days.every(Boolean) ? days : null;
}

/** The core of a repeat, after "every"/"cada": our rule without `from`, or null. */
function coreRule(text) {
  const s = text.trim();
  if (PARTS_OF_DAY.test(s)) return { every: 'day' };
  if (WORKDAY.test(s)) return { every: 'week', days: WORKDAYS };
  if (WEEKEND.test(s)) return { every: 'week', days: [6, 7] };
  if (LAST_DAY.test(s)) return { every: 'month', day: 31 };
  if (UNITS[s]) return { every: UNITS[s] };
  const words = s.split(' ');
  // "2 weeks", "other day", "3rd day", "dos semanas", then maybe "on monday" or "on the 15th".
  const n = numberOf(words[0]) ?? (/^\d+(st|nd|rd|th)$/.test(words[0]) && UNITS[words[1]] ? parseInt(words[0], 10) : null);
  const rest = n != null ? words.slice(1) : words;
  const unit = UNITS[rest[0]];
  const interval = n ?? 1;
  if (unit) {
    const tail = rest.slice(1).join(' ').replace(/^(on the|on|el dia|el|los|las|the)\s+/, '');
    if (!tail) return { every: unit, interval };
    // "every day 15" is every day to Todoist (the number left out), not the 15th: "every 15" is that.
    if (unit === 'day' && n == null && dayNumber(tail)) return { every: 'day', interval: 1 };
    if (unit === 'week') {
      const days = weekdaysOf(tail);
      return days ? { every: 'week', interval, days } : null;
    }
    if (unit === 'month') {
      if (LAST_DAY.test(tail)) return { every: 'month', interval, day: 31 };
      const day = dayNumber(tail.replace(/^dia\s+/, ''));
      return day ? { every: 'month', interval, day } : null;
    }
    if (unit === 'year') {
      const md = monthDay(wordsOf(tail));
      return md ? { every: 'year', interval, ...md } : null;
    }
    return null;
  }
  if (n != null && n !== 2 && !NUMBERS[words[0]]) {
    // "every 15", "cada 15": the day of the month.
    if (words.length === 1) {
      const day = dayNumber(words[0]);
      return day ? { every: 'month', day } : null;
    }
  }
  // "every 15th", "the 15th" (and the same in Spanish).
  const day = dayNumber(s.replace(/^(the|el dia|el)\s+/, ''));
  if (day) return { every: 'month', day };
  // "every other monday", "every monday, wednesday".
  const days = weekdaysOf(rest.join(' '));
  if (days) return { every: 'week', interval, days };
  // "every jan 15", "cada 15 de enero".
  const md = monthDay(wordsOf(s));
  if (md) return { every: 'year', ...md };
  return null;
}

const ORDINALS = {
  first: 1, '1st': 1, primer: 1, primero: 1, second: 2, '2nd': 2, segundo: 2, third: 3, '3rd': 3, tercer: 3, tercero: 3,
  fourth: 4, '4th': 4, cuarto: 4, fifth: 5, '5th': 5, quinto: 5, last: -1, ultimo: -1,
};

/** The `nth` weekday of a month (-1: the last), or null when the month hasn't one (a fifth). */
function nthInMonth(y, m, nth, weekday) {
  if (nth === -1) {
    const last = new Date(Date.UTC(y, m, 0, 12));
    return iso(y, m, last.getUTCDate() - (((last.getUTCDay() || 7) - weekday + 7) % 7));
  }
  const first = new Date(Date.UTC(y, m - 1, 1, 12)).getUTCDay() || 7;
  return iso(y, m, 1 + ((weekday - first + 7) % 7) + 7 * (nth - 1));
}

/**
 * "2nd monday", "cada 2º lunes", "last friday": a repeat ours can't say, but its next day from
 * `today` it can, so the task is at least there on it. Null for anything else.
 */
function nthWeekdayDue(text, today) {
  const [first, second, ...more] = text.split(' ');
  if (more.length || !second) return null;
  const nth = ORDINALS[first] ?? (/^[1-5](º|o|ª)?$/.test(first) ? Number(first[0]) : null);
  const weekday = weekdayOf(second);
  if (!nth || !weekday) return null;
  let [y, m] = today.split('-').map(Number);
  for (let i = 0; i < 14; i += 1) {
    const day = nthInMonth(y, m, nth, weekday);
    if (day && day >= today) return day;
    [y, m] = m === 12 ? [y + 1, 1] : [y, m + 1];
  }
  return null;
}

/**
 * A Todoist DATE: { due, repeat, recurring, unreadable }. `repeat` is our rule (normalized) when it
 * is one ours can say, with `due` its first day from today (or from its "starting" day); a repeat
 * ours can't say is `recurring` and `unreadable` (with `due` its next day when that much is
 * known, as for "every 2nd monday"), and so is a day not understood.
 */
export function readTodoistDate(text, { today, lang = 'en' }) {
  const s = withoutTime(norm(text));
  if (!s) return { due: null, repeat: null, recurring: false, unreadable: false };
  const head = RECURRING.exec(s);
  if (!head) {
    const due = readDay(s, { today, lang });
    return { due, repeat: null, recurring: false, unreadable: !due };
  }
  const unreadable = { due: null, repeat: null, recurring: true, unreadable: true };
  const from = head[1].endsWith('!') ? 'done' : 'due';
  let rest = SHORTHAND[head[1]] ? `${SHORTHAND[head[1]]} ${s.slice(head[0].length)}` : s.slice(head[0].length);
  rest = rest.trim();
  let until = null;
  let start = null;
  // "fin 2027-03-01" is how Todoist writes back a Spanish "hasta el 1 mar".
  const end = /\s+(until|ending|ends|hasta el|hasta|fin)\s+(.+)$/.exec(rest);
  if (end) {
    until = readDay(end[2], { today, lang });
    if (!until) return unreadable;
    rest = rest.slice(0, end.index);
  }
  const begin = /\s+(starting on|starting|from|desde el|desde|a partir del|a partir de|empezando el|empezando)\s+(.+)$/.exec(rest);
  if (begin) {
    start = readDay(begin[2], { today, lang });
    if (!start) return unreadable;
    rest = rest.slice(0, begin.index);
  }
  const core = coreRule(rest.trim());
  const anchor = start || today;
  if (!core) {
    const due = nthWeekdayDue(rest.trim(), anchor);
    return due ? { ...unreadable, due } : unreadable;
  }
  try {
    const rule = normalizeRepeat({ ...core, from, ...(until ? { until } : {}) }, anchor);
    const due = firstOnOrAfter(rule, anchor);
    return due ? { due, repeat: normalizeRepeat(rule, due), recurring: true, unreadable: false } : unreadable;
  } catch (error) {
    if (error instanceof RepeatError) return unreadable;
    throw error;
  }
}

/* -------------------------------- the rows -------------------------------- */

const PRIORITY = { 1: 'high', 2: 'medium', 3: 'low' };

/** A title and its labels: "Buy milk @shop @errands" → { title: "Buy milk", labels: ["shop", "errands"] }. */
export function titleOf(content) {
  const labels = [];
  const title = String(content ?? '').replace(/(^|\s)@([^\s@,]+)/g, (match, space, label) => {
    labels.push(label);
    return space;
  });
  return { title: clean(title), labels };
}

/** A project's name from its file: "Shopping [2203306141].csv" → "Shopping". */
export const projectOf = (fileName) => clean(baseName(fileName).replace(/\.csv$/i, '').replace(/\s*[[(]\d+[\])]\s*$/, ''));

/** A comment's author without Todoist's id: "Ana García (12345678)" → "Ana García". */
const authorOf = (text) => clean(String(text ?? '').replace(/\s*\(\d+\)\s*$/, ''));

/** A comment's attached files ([[file {…}]]) as notes lines, and the text without them. */
function commentFiles(content, words) {
  const files = [];
  const text = String(content ?? '').replace(/\[\[file\s*(\{[\s\S]*?\})\s*\]\]/g, (match, json) => {
    try {
      const file = JSON.parse(json);
      if (file?.file_url) files.push(fill(words.file, { name: clean(file.file_name) || words.untitled, link: file.file_url }));
    } catch { /* not a file's JSON: left as it was */ return match; }
    return '';
  });
  return { text: clean(text), files };
}

/**
 * The bundles of what was read (`files`: [{ name, text }], the CSVs chosen or those of a backup's
 * zip), one per project, in the shape microsoft-todo.js toBundle answers:
 *
 *   { bundles, report: { lists, tasks, steps, done, lost: { sections, labels, unsupportedRepeat,
 *     unreadDates, deepSteps, stepDetails, comments, files, assigned, durations } }, unread }
 */
export async function fromTodoist(files, {
  timeZone = deviceZone(), now = Date.now(), groupName = GROUP_NAME, importId = newImportId(), labels = {},
} = {}) {
  const words = { ...WORDS, ...labels };
  const today = todayIn(now, zoneOr(timeZone));
  const lost = counts(['sections', 'labels', 'unsupportedRepeat', 'unreadDates', 'deepSteps', 'stepDetails', 'comments', 'files', 'assigned', 'durations']);
  const report = { lists: 0, tasks: 0, steps: 0, done: 0, lost };
  const bundles = [];
  const unread = [];

  for (const file of files) {
    const rows = parseCsv(file.text);
    const header = (rows[0] || []).map((h) => String(h).trim().toUpperCase());
    if (!header.includes('TYPE') || !header.includes('CONTENT')) {
      unread.push(baseName(file.name));
      continue;
    }
    const col = (row, name) => {
      const i = header.indexOf(name);
      return i < 0 ? '' : String(row[i] ?? '').trim();
    };
    const project = projectOf(file.name) || words.untitled;
    const items = [];
    let section = null;
    let parent = null;
    for (const row of rows.slice(1)) {
      if (row.every((cell) => !String(cell).trim())) continue;
      const type = col(row, 'TYPE').toLowerCase();
      if (type === 'section') {
        section = clean(col(row, 'CONTENT')) || null;
        parent = null;
        continue;
      }
      if (type === 'note') {
        // A comment on the task above, a sub-task's going to its task.
        if (!parent) continue;
        const { text, files: attached } = commentFiles(col(row, 'CONTENT'), words);
        const date = readDay(col(row, 'DATE'), { today, lang: col(row, 'DATE_LANG') }) ?? clean(col(row, 'DATE'));
        const author = authorOf(col(row, 'AUTHOR'));
        if (text) {
          lost.comments += 1;
          parent.comments.push(author ? fill(words.commentBy, { date, author, text }) : date ? fill(words.comment, { date, text }) : text);
        }
        lost.files += attached.length;
        parent.comments.push(...attached);
        continue;
      }
      if (type !== 'task') continue;
      const indent = Math.max(1, Number.parseInt(col(row, 'INDENT'), 10) || 1);
      const { title, labels: tags } = titleOf(col(row, 'CONTENT'));
      if (indent > 1 && parent) {
        if (indent > 2) lost.deepSteps += 1;
        const step = stepOf(`${'› '.repeat(indent - 2)}${title}`, false);
        if (step) parent.steps.push(step);
        const extra = [col(row, 'DATE'), clean(col(row, 'DESCRIPTION'))].filter(Boolean).join(' — ');
        if (extra) {
          lost.stepDetails += 1;
          parent.lines.push(fill(words.step, { step: title || words.untitled, text: extra }));
        }
        continue;
      }
      parent = { row, title, tags, section, lines: [], comments: [], steps: [] };
      items.push(parent);
    }

    const seen = new Map();
    const converted = [];
    for (const item of items) {
      const { row } = item;
      const lines = [];
      const date = col(row, 'DATE');
      const lang = col(row, 'DATE_LANG') || 'en';
      const read = readTodoistDate(date, { today, lang });
      let due = read.due;
      if (read.unreadable) {
        if (read.recurring) lost.unsupportedRepeat += 1;
        else lost.unreadDates += 1;
        lines.push(fill(read.recurring ? words.repeated : words.date, read.recurring ? { rule: date } : { date }));
      }
      // A time of day is the reminder, while it is still to come; a repeat whose time today is
      // gone starts on its next day, so the series keeps its time.
      let remindAt = null;
      const time = due ? timeOf(date) : null;
      if (time) {
        const zone = zoneOr(col(row, 'TIMEZONE') || timeZone);
        let at = momentAt(due, time, zone);
        if (at <= now && read.repeat) {
          const next = nextAfter(read.repeat, due);
          if (next) {
            due = next;
            at = momentAt(due, time, zone);
          }
        }
        if (at > now) remindAt = instant(at);
      }
      const deadlineText = col(row, 'DEADLINE');
      if (deadlineText) {
        const deadline = readDay(deadlineText, { today, lang: col(row, 'DEADLINE_LANG') || lang });
        if (deadline && !due && !read.repeat) due = deadline;
        else lines.push(fill(words.deadline, { date: deadline ?? deadlineText }));
      }
      if (item.section) {
        lost.sections += 1;
        lines.push(fill(words.section, { name: item.section }));
      }
      if (item.tags.length) {
        lost.labels += 1;
        lines.push(fill(words.labels, { names: item.tags.map((tag) => `@${tag}`).join(words.join) }));
      }
      if (col(row, 'RESPONSIBLE')) lost.assigned += 1;
      const duration = col(row, 'DURATION');
      if (duration && !/^none$/i.test(duration) && duration !== '0') lost.durations += 1;
      lines.push(...item.lines);
      if (item.comments.length) lines.push(words.comments, ...item.comments);
      const steps = fitSteps(item.steps, lines);
      const title = cut(item.title, LIMITS.title) || words.untitled;
      const n = (seen.get(title) ?? 0) + 1;
      seen.set(title, n);
      converted.push({
        ref: await refFor('todoist', `${project}\u0000${title}\u0000${n}`),
        title,
        notes: notesOf(col(row, 'DESCRIPTION').replace(/\r\n?/g, '\n').trim() || null, lines),
        done: false,
        completed_at: null,
        created_at: null,
        due_date: due,
        remind_at: remindAt,
        important: false,
        priority: PRIORITY[col(row, 'PRIORITY')] ?? 'none',
        repeat: read.repeat,
        steps,
      });
      report.tasks += 1;
      report.steps += steps.length;
    }
    bundles.push({
      source: SOURCE,
      import_id: importId,
      dry_run: false,
      group: { name: groupName },
      lists: [{ ref: await refFor('tlist', project), name: cut(project, LIMITS.name), icon: null, tasks: converted }],
    });
    report.lists += 1;
  }
  return { bundles, report, unread };
}
