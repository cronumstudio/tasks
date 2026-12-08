/**
 * Tasks that repeat, here and on the server: what a rule is and the next day it
 * falls on. It imports nothing, so the page (the row's mark, the editor) and the
 * server (store.js, which makes the next task on completing one) load the same.
 *
 * A rule is a small object, kept as JSON in `tasks_tasks.repeat_rule`:
 *
 *   { every: 'day' | 'week' | 'month' | 'year',
 *     interval: 1…99,          every N of them ("every 2 weeks")
 *     days: [1…7],             week only: ISO weekdays, 1 Monday … 7 Sunday
 *     day: 1…31,               month and year: the day of the month it falls on
 *     month: 1…12,             year only
 *     from: 'due' | 'done',    counted from the due date, or from the day it was completed
 *     until: YYYY-MM-DD,       optional: the last day it may fall on (stopped from a day on)
 *     skip: [YYYY-MM-DD…] }    optional: days of it left out (one deleted, or moved on its own)
 *
 * Working days are a week on [1, 2, 3, 4, 5]. The anchors (`days`, `day`,
 * `month`) are filled from the due date when the rule is saved, so a monthly
 * one on the 31st stays on the 31st (and the last day of shorter months)
 * instead of drifting to the 28th after February.
 *
 * Counted from the due date, the next one is the first day of the rule after
 * it that is also after today: one done late does not leave another already
 * overdue behind it. Counted from completion, it is the first one after today.
 */

export const REPEAT_UNITS = ['day', 'week', 'month', 'year'];
export const WORKDAYS = [1, 2, 3, 4, 5];
const MAX_INTERVAL = 99;
/** The most days one rule leaves out: a year of a daily one, more than anyone skips by hand. */
export const MAX_SKIP = 366;

/* ------------------------------- days ------------------------------------ */

const parse = (day) => {
  const [y, m, d] = String(day).split('-').map(Number);
  return { y, m, d };
};
const iso = (y, m, d) => new Date(Date.UTC(y, m - 1, d, 12)).toISOString().slice(0, 10);
const plusDays = (day, n) => {
  const { y, m, d } = parse(day);
  return iso(y, m, d + n);
};
const monthLength = (y, m) => new Date(Date.UTC(y, m, 0, 12)).getUTCDate();
/** ISO weekday of a day: 1 Monday … 7 Sunday. */
export const weekdayOf = (day) => {
  const { y, m, d } = parse(day);
  return new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay() || 7;
};
const mondayOf = (day) => plusDays(day, 1 - weekdayOf(day));
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
const isDay = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
/** A day that exists: 2026-02-31 doesn't. */
const isRealDay = (value) => isDay(value) && iso(...value.split('-').map(Number)) === value;
/** The day before. */
export const dayBefore = (day) => plusDays(day, -1);

/** The day `rule.day` of a month, or that month's last day when it is shorter. */
const inMonth = (y, m, day) => iso(y, m, Math.min(day, monthLength(y, m)));

/* ------------------------------- rules ----------------------------------- */

/** Thrown with the reason a rule was not understood, for the API's 400 and the assistant. */
export class RepeatError extends Error {}

const SHORTHANDS = {
  daily: { every: 'day' },
  weekdays: { every: 'week', days: WORKDAYS },
  workdays: { every: 'week', days: WORKDAYS },
  weekly: { every: 'week' },
  monthly: { every: 'month' },
  yearly: { every: 'year' },
  annually: { every: 'year' },
};
const WEEKDAY_NAMES = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7 };

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new RepeatError('The repeat is not valid JSON.');
  }
}

/**
 * A repeat said in a few English words, as an assistant writes it: "every 2 weeks on mon, thu",
 * "every other month", "weekly on friday", "every 10 days after done", "monthly on the 15th",
 * "weekdays after done", and after any of them "until 2026-12-31" (its last day) or "except
 * 2026-11-26, 2026-12-03" (days left out). What it cannot read is a RepeatError naming the forms it can.
 */
export function parseRepeatText(text) {
  const raw = String(text).toLowerCase();
  const until = /\buntil\s+(\d{4}-\d{2}-\d{2})\b/.exec(raw);
  const except = /\b(?:except|skip|skipping)\s+((?:\d{4}-\d{2}-\d{2}(?:\s*,\s*|\s+and\s+|\s+)?)+)/.exec(raw);
  const words = raw.replace(/\b(?:until|except|skip|skipping)\s+(?:\d{4}-\d{2}-\d{2}(?:\s*,\s*|\s+and\s+|\s+)?)+/g, ' ')
    .replace(/[.;]/g, ' ').trim();
  const rule = {};
  if (until) rule.until = until[1];
  if (except) rule.skip = except[1].match(/\d{4}-\d{2}-\d{2}/g);
  if (/\b(after|from|since)\s+(done|completion|completed|completing|finished)\b/.test(words)) rule.from = 'done';
  const base = words.replace(/\b(after|from|since)\s+(done|completion|completed|completing|finished)\b/, '').trim();
  const lead = /^(daily|weekdays|workdays|weekly|monthly|yearly|annually)\b/.exec(base);
  const every = /\bevery\s+(other\s+|\d+\s+)?(day|week|month|year)s?\b/.exec(base);
  if (lead) Object.assign(rule, SHORTHANDS[lead[1]]);
  else if (every) {
    rule.every = every[2];
    const n = every[1]?.trim();
    if (n) rule.interval = n === 'other' ? 2 : Number(n);
  } else if (/^every\s+(mon|tue|wed|thu|fri|sat|sun)/.test(base)) {
    rule.every = 'week';
  } else {
    throw new RepeatError(`Unknown repeat "${text}": use daily, weekdays, weekly, monthly, yearly, `
      + '"every 2 weeks on mon, thu", "every 10 days after done", or "none"; then "until 2026-12-31" or "except 2026-11-26".');
  }
  const named = [...base.matchAll(/\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/g)].map((m) => WEEKDAY_NAMES[m[1]]);
  if (named.length && rule.every === 'week' && !lead?.[1]?.match(/weekdays|workdays/)) rule.days = named;
  const day = /\b(?:on\s+(?:the\s+)?|day\s+)(\d{1,2})(?:st|nd|rd|th)?\b/.exec(base);
  if (day && (rule.every === 'month' || rule.every === 'year')) rule.day = Number(day[1]);
  return rule;
}

/**
 * A rule as stored, from what a request says, or null to stop repeating.
 * Takes the object above, or a word: "daily", "weekdays", "weekly", "monthly",
 * "yearly" ("none", "" or null: no repeat). `anchor` is the due date the
 * anchors come from (today when the task has none). Throws RepeatError.
 */
export function normalizeRepeat(value, anchor) {
  if (value == null || value === '' || value === false) return null;
  let raw = value;
  if (typeof raw === 'string') {
    const word = raw.trim().toLowerCase();
    if (['none', 'no', 'never', 'off'].includes(word)) return null;
    raw = SHORTHANDS[word] ?? (word.startsWith('{') ? parseJson(raw) : parseRepeatText(word));
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new RepeatError('The repeat must be a word or an object.');
  const every = String(raw.every ?? '').toLowerCase().replace(/s$/, '');
  if (!REPEAT_UNITS.includes(every)) throw new RepeatError('The repeat needs "every": day, week, month or year.');
  const interval = raw.interval == null ? 1 : Number(raw.interval);
  if (!Number.isInteger(interval) || interval < 1 || interval > MAX_INTERVAL) {
    throw new RepeatError(`The repeat's interval is a whole number from 1 to ${MAX_INTERVAL}.`);
  }
  const from = raw.from == null ? 'due' : String(raw.from).toLowerCase();
  if (from !== 'due' && from !== 'done') throw new RepeatError('The repeat counts "from": "due" or "done".');
  const base = isDay(anchor) ? anchor : null;
  const rule = { every, interval, from };
  if (every === 'week') {
    const days = Array.isArray(raw.days) ? raw.days : (raw.days == null ? [] : [raw.days]);
    const numbers = days.map((d) => (typeof d === 'string' && WEEKDAY_NAMES[d.trim().slice(0, 3).toLowerCase()]) || Number(d));
    if (numbers.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) {
      throw new RepeatError('The repeat\'s days are weekdays: 1 Monday … 7 Sunday (or "mon", "tue"…).');
    }
    const chosen = [...new Set(numbers)].sort((a, b) => a - b);
    rule.days = chosen.length ? chosen : [weekdayOf(base ?? todayUTC())];
  }
  if (every === 'month' || every === 'year') {
    const day = raw.day == null ? parse(base ?? todayUTC()).d : Number(raw.day);
    if (!Number.isInteger(day) || day < 1 || day > 31) throw new RepeatError('The repeat\'s day of the month is 1 to 31.');
    rule.day = day;
  }
  if (every === 'year') {
    const month = raw.month == null ? parse(base ?? todayUTC()).m : Number(raw.month);
    if (!Number.isInteger(month) || month < 1 || month > 12) throw new RepeatError('The repeat\'s month is 1 to 12.');
    rule.month = month;
  }
  if (raw.until != null && raw.until !== '') {
    if (!isRealDay(raw.until)) throw new RepeatError('The repeat\'s "until" is a day: YYYY-MM-DD.');
    rule.until = raw.until;
  }
  const skip = raw.skip == null ? [] : (Array.isArray(raw.skip) ? raw.skip : [raw.skip]);
  if (skip.some((d) => !isRealDay(d))) throw new RepeatError('The repeat\'s "skip" days are YYYY-MM-DD.');
  // Sorted, once each, none past its last day, and the latest kept when there are too many.
  const kept = [...new Set(skip)].sort().filter((d) => !rule.until || d <= rule.until).slice(-MAX_SKIP);
  if (kept.length) rule.skip = kept;
  return rule;
}

/** The rule kept in a row's text, or null (a broken one repeats nothing rather than breaking the list). */
export function readRepeat(text) {
  if (!text) return null;
  try {
    const rule = typeof text === 'string' ? JSON.parse(text) : text;
    return rule && REPEAT_UNITS.includes(rule.every) ? rule : null;
  } catch {
    return null;
  }
}

/**
 * The same rule with its anchors moved to a new due date: a monthly one whose
 * date is moved by hand from the 15th to the 20th goes on the 20th from then
 * on. A weekly one moved from a day it falls on (`from`) to another weekday
 * swaps that weekday for the new one (Thursday and Monday, moved from a
 * Thursday to a Saturday: Saturday and Monday); the other days stay.
 */
export function reanchor(rule, due, from = null) {
  if (!rule || !isDay(due)) return rule;
  const { m, d } = parse(due);
  if (rule.every === 'month') return { ...rule, day: d };
  if (rule.every === 'year') return { ...rule, day: d, month: m };
  if (rule.every === 'week' && isDay(from)) {
    const was = weekdayOf(from);
    const now = weekdayOf(due);
    if (was !== now && rule.days.includes(was) && !rule.days.includes(now)) {
      return { ...rule, days: rule.days.map((x) => (x === was ? now : x)).sort((a, b) => a - b) };
    }
  }
  return rule;
}

/** Today in UTC: only a default for anchors when no day is given. */
const todayUTC = () => new Date().toISOString().slice(0, 10);

/** Does `day` fall on the rule (ignoring the interval)? */
function fallsOn(rule, day) {
  const { m, d, y } = parse(day);
  if (rule.every === 'week') return rule.days.includes(weekdayOf(day));
  if (rule.every === 'month') return day === inMonth(y, m, rule.day);
  if (rule.every === 'year') return m === rule.month && day === inMonth(y, m, rule.day);
  return true;
}

/**
 * The first day of the rule strictly after `day` that isn't left out (`skip`), or null past its
 * last day (`until`): the series stopped there.
 */
export function nextAfter(rule, day) {
  const skipped = new Set(rule.skip || []);
  let next = step(rule, day);
  for (let guard = 0; skipped.has(next) && guard <= MAX_SKIP; guard += 1) next = step(rule, next);
  return rule.until && next > rule.until ? null : next;
}

/** The rule's next day after `day`, left out or not. */
function step(rule, day) {
  const { y, m } = parse(day);
  const n = rule.interval || 1;
  if (rule.every === 'day') return plusDays(day, n);
  if (rule.every === 'week') {
    const start = mondayOf(day);
    for (let i = 1; i <= 7 * n + 7; i += 1) {
      const candidate = plusDays(day, i);
      const weeks = Math.round(daysBetween(start, mondayOf(candidate)) / 7);
      if (weeks % n === 0 && rule.days.includes(weekdayOf(candidate))) return candidate;
    }
    return plusDays(day, 7 * n);
  }
  if (rule.every === 'month') {
    // This month's day if it is still ahead and the rule counts from here, else N months on.
    const here = inMonth(y, m, rule.day);
    if (here > day && n === 1) return here;
    const total = (m - 1) + n;
    return inMonth(y + Math.floor(total / 12), (total % 12) + 1, rule.day);
  }
  const here = inMonth(y, rule.month, rule.day);
  if (here > day && n === 1) return here;
  return inMonth(y + n, rule.month, rule.day);
}

/** The first day of the rule on or after `day`: the due date a task gets when a repeat is set on it without one. */
export function firstOnOrAfter(rule, day) {
  if (rule.until && day > rule.until) return null;
  return fallsOn(rule, day) && !(rule.skip || []).includes(day) ? day : nextAfter(rule, day);
}

/**
 * Whether `day` is one of the days ahead of a task due on `due`, as the calendar shows them
 * (calendar.js): after it and after today, counted from the due date, on the rule and kept.
 */
export function isComingDay(rule, due, today, day) {
  if (!isDay(day) || !isDay(due) || rule.from === 'done' || day <= due || day <= today) return false;
  let next = nextDue(rule, due, today);
  for (let guard = 0; next && next < day && guard < 5000; guard += 1) next = nextAfter(rule, next);
  return next === day;
}

/**
 * The due date of the next one, when the task with `due` (or none) is
 * completed on `today` (both YYYY-MM-DD, in the person's zone).
 */
export function nextDue(rule, due, today) {
  if (rule.from === 'done' || !isDay(due)) {
    // From completion: N of them from today, on the same day of the month for months and years.
    const { m, d } = parse(today);
    const fromToday = rule.every === 'month' ? { ...rule, day: d }
      : (rule.every === 'year' ? { ...rule, day: d, month: m } : rule);
    return nextAfter(fromToday, today);
  }
  let next = nextAfter(rule, due);
  for (let guard = 0; next && next <= today && guard < 5000; guard += 1) next = nextAfter(rule, next);
  return next;
}

const DAY_SHORT = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ordinal = (n) => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th')}`;

/**
 * A rule in the same words parseRepeatText reads, for an assistant: "every 2 weeks on mon, thu",
 * "weekdays", "monthly on the 15th after done". The page says it in each language (views.js).
 */
export function describeRepeat(rule) {
  if (!rule) return '';
  const n = rule.interval || 1;
  const after = rule.from === 'done' ? ' after done' : '';
  const tail = `${rule.until ? ` until ${rule.until}` : ''}${rule.skip?.length ? ` except ${rule.skip.join(', ')}` : ''}`;
  if (rule.every === 'week' && n === 1 && rule.days?.join() === WORKDAYS.join()) return `weekdays${after}${tail}`;
  const unit = { day: 'daily', week: 'weekly', month: 'monthly', year: 'yearly' }[rule.every];
  const head = n === 1 ? unit : `every ${n} ${rule.every}s`;
  // Counted from completion, months and years fall on the day it was done: no day to name.
  if (rule.every === 'week') return `${head} on ${rule.days.map((d) => DAY_SHORT[d - 1]).join(', ')}${after}${tail}`;
  if (rule.from === 'done') return `${head}${after}${tail}`;
  if (rule.every === 'month') return `${head} on the ${ordinal(rule.day)}${tail}`;
  if (rule.every === 'year') return `${head} on ${MONTH_SHORT[rule.month - 1]} ${rule.day}${tail}`;
  return `${head}${tail}`;
}

/** Days from `a` to `b`, for moving a reminder along with its date. */
export const dayShift = (a, b) => daysBetween(a, b);
