/**
 * Google Tasks, from a Google Takeout export, as bundles for POST /api/import (server/import.js).
 *
 * Takeout gives a zip with `Takeout/Tasks/Tasks.json` (the folder's name may be in the account's
 * language, and some exports have one file per list), so every JSON in it is looked at and the
 * ones Google's API shapes are kept:
 *
 *   { kind: 'tasks#taskLists', items: [{ kind: 'tasks#tasks', id, title, updated, items: [task…],
 *     recurrences: [{ id, external_reference_task_id, schedule }] }] }
 *   or a list alone: { kind: 'tasks#tasks', id, title, items: [task…] }
 *   task: { kind: 'tasks#task', id, title, notes, status: 'needsAction' | 'completed', completed,
 *           created, updated, parent, scheduled_time: [{ current, start }], task_recurrence_id,
 *           starred, deleted, hidden, links: [{ type, description, link }] }
 *
 * That is a real export (Takeout of 30/11/2026), which is not the API's shape:
 *
 * - The day is `scheduled_time` (the one marked `current`), a moment: midnight of the person's
 *   zone for a day (2026-11-29T23:00:00Z is 30 November in Madrid), another time for a task with a
 *   time of day, which becomes its reminder while it is still to come. The API's `due` (a day,
 *   read as written) is read too.
 * - A repeat is the list's: `recurrences` holds a `schedule` per repeating task, found by the
 *   task's `task_recurrence_id` (or its `external_reference_task_id`): { interval: {
 *   interval_multiplier, daily | weekly: { day_of_week: ['SATURDAY'] } | monthly: { day_of_month } |
 *   monthly: { monthly_day_of_week: { week_number, day_of_week } } | yearly: { date_of_year: {
 *   month, day } } }, end_condition: { instance_number_limit } | an end day, first_instance_date,
 *   time_zone }. It becomes our rule; "the last Monday of the month" can't, and is written in the
 *   notes and counted, the task still on its day. An iCalendar RRULE in a task's field is read too.
 * - A done subtask may come without its `parent`: it comes as a done task of its own.
 *
 * A list is a list, a task a task, and a subtask (`parent`, one level in Google) a step of its
 * task; a subtask's own notes and date go into its task's notes. `starred` is Important. A deleted
 * task (in Google's bin) isn't brought. Cleared done tasks (`hidden`) are.
 */
import { normalizeRepeat, firstOnOrAfter, nextAfter, RepeatError } from '../repeat.js';
import {
  LIMITS, WORDS, cut, clean, nameAndIcon, notesOf, fill, newImportId, refFor, instantOf, zoneOr, todayIn,
  stepOf, fitSteps, counts, deviceZone, dayOf, momentAt, instant,
} from './common.js';
import { knownZone } from './microsoft-todo.js';
import { jsonOf, baseName } from './files.js';

export const SOURCE = 'google-tasks';
export const GROUP_NAME = 'Google Tasks'; // i18n-exempt: Google's name for its app, the same in every language

/** The entries of a zip worth reading: JSON files (Takeout's folders change with the account's language). */
export const wanted = (name) => /\.json$/i.test(name);

const WEEKDAY = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };
const FREQ = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' };
/** The most occurrences walked to find the last day of a COUNT. */
const MAX_WALK = 10_000;

/**
 * An iCalendar RRULE ("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;UNTIL=20271231") as our rule, before
 * normalizeRepeat, with its COUNT apart; null for what ours can't say ("the second Tuesday", hours).
 */
export function parseRrule(text) {
  const body = String(text ?? '').replace(/^[\s\S]*?RRULE:/i, '').trim();
  if (!/FREQ=/i.test(body)) return null;
  const parts = Object.fromEntries(body.split(';').map((p) => p.split('=')).filter((p) => p.length === 2)
    .map(([k, v]) => [k.trim().toUpperCase(), v.trim().toUpperCase()]));
  const every = FREQ[parts.FREQ];
  if (!every) return null;
  for (const key of Object.keys(parts)) {
    if (!['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'UNTIL', 'COUNT', 'WKST'].includes(key)) return null;
  }
  const rule = { every, interval: parts.INTERVAL ? Number(parts.INTERVAL) : 1 };
  if (parts.BYDAY) {
    const days = parts.BYDAY.split(',').map((d) => WEEKDAY[d]);
    // "1MO", "-1FR": a weekday of the month, which ours has no way to say.
    if (days.some((d) => !d) || every !== 'week') return null;
    rule.days = days;
  }
  if (parts.BYMONTHDAY) {
    const day = Number(parts.BYMONTHDAY);
    if (!Number.isInteger(day) || day < 1 || day > 31 || (every !== 'month' && every !== 'year')) return null;
    rule.day = day;
  }
  if (parts.BYMONTH) {
    const month = Number(parts.BYMONTH);
    if (!Number.isInteger(month) || every !== 'year') return null;
    rule.month = month;
  }
  if (parts.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(parts.UNTIL);
    if (!m) return null;
    rule.until = `${m[1]}-${m[2]}-${m[3]}`;
  }
  const count = parts.COUNT ? Number(parts.COUNT) : null;
  if (count != null && (!Number.isInteger(count) || count < 1)) return null;
  return { rule, count };
}

/** An iCalendar RRULE in one of a task's fields named like a repeat (never an id's): its text and what it says. */
function rruleOf(task) {
  for (const [key, value] of Object.entries(task)) {
    if (!/recurr|repeat|rrule/i.test(key) || /id$/i.test(key)) continue;
    const text = /FREQ=[^"\\\s]+/i.exec(typeof value === 'string' ? value : JSON.stringify(value ?? ''))?.[0];
    if (text) return { text, read: parseRrule(text) };
  }
  return null;
}

const DAY_NAMES = { MONDAY: 1, TUESDAY: 2, WEDNESDAY: 3, THURSDAY: 4, FRIDAY: 5, SATURDAY: 6, SUNDAY: 7 };

/** The last day in a Takeout end_condition, whatever its key: an ISO day or { year, month, day }. */
function endDayOf(end) {
  for (const [key, value] of Object.entries(end && typeof end === 'object' ? end : {})) {
    if (key === 'instance_number_limit') continue;
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
    if (value && typeof value === 'object' && value.year && value.month && value.day) {
      return `${value.year}-${String(value.month).padStart(2, '0')}-${String(value.day).padStart(2, '0')}`;
    }
  }
  return null;
}

/**
 * A Takeout `schedule` as our rule, before normalizeRepeat, with its count apart (as parseRrule
 * answers); null for what ours can't say (the last Monday of the month).
 */
export function scheduleRule(schedule) {
  const every = schedule?.interval;
  if (!every || typeof every !== 'object') return null;
  const interval = Number(every.interval_multiplier ?? 1) || 1;
  let rule;
  if (every.daily) rule = { every: 'day', interval };
  else if (every.weekly) {
    const days = (Array.isArray(every.weekly.day_of_week) ? every.weekly.day_of_week : []).map((d) => DAY_NAMES[String(d).toUpperCase()]);
    if (!days.length || days.some((d) => !d)) return null;
    rule = { every: 'week', interval, days };
  } else if (every.monthly) {
    const day = Number(every.monthly.day_of_month);
    if (!Number.isInteger(day) || day < 1 || day > 31) return null;
    rule = { every: 'month', interval, day };
  } else if (every.yearly) {
    const day = Number(every.yearly.date_of_year?.day);
    const month = Number(every.yearly.date_of_year?.month);
    if (!Number.isInteger(day) || !Number.isInteger(month)) return null;
    rule = { every: 'year', interval, day, month };
  } else return null;
  const until = endDayOf(schedule.end_condition);
  if (until) rule.until = until;
  const count = Number(schedule.end_condition?.instance_number_limit) || null;
  return { rule, count };
}

const ORDINAL = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: '5th', '-1': 'last' };
/** A schedule ours can't follow, in words for the notes: "every month on the last MONDAY". */
function scheduleText(schedule) {
  const every = schedule?.interval || {};
  const n = Number(every.interval_multiplier ?? 1) || 1;
  const which = every.monthly?.monthly_day_of_week;
  if (which) {
    const day = String(which.day_of_week ?? '').toLowerCase();
    return `every ${n > 1 ? `${n} months` : 'month'} on the ${ORDINAL[which.week_number] ?? which.week_number} ${day}`;
  }
  return JSON.stringify(every);
}

/**
 * The rule and the day it is due, or null when ours can't say it. `due` may be null: the first day
 * from today. A count is walked from the first day of the series (`first`), else from `due`.
 * TickTick's importer (ticktick.js) reads its RRULEs with this too.
 */
export function repeatOf(read, due, today, first = null) {
  if (!read) return null;
  const anchor = due || today;
  try {
    let rule = normalizeRepeat(read.rule, anchor);
    const day = due || firstOnOrAfter(rule, today);
    if (!day) return null;
    if (read.count && read.count <= MAX_WALK) {
      let last = first && first <= day ? firstOnOrAfter(rule, first) : day;
      for (let i = 1; last && i < read.count; i += 1) last = nextAfter(rule, last);
      if (last && last >= day) rule = normalizeRepeat({ ...rule, until: last }, day);
    }
    return { rule, due: day };
  } catch (error) {
    if (error instanceof RepeatError) return null;
    throw error;
  }
}

/**
 * A task's day, and its moment when it has a time of day: from Takeout's `scheduled_time` (the one
 * marked current; midnight of `zone` is a day alone) or the API's `due` (a day as written).
 */
function whenOf(task, zone) {
  const slots = Array.isArray(task.scheduled_time) ? task.scheduled_time : [];
  const slot = slots.find((s) => s?.current) ?? slots[0];
  const ms = Date.parse(slot?.start ?? '');
  if (Number.isFinite(ms)) {
    const day = dayOf(slot.start, zone);
    return { day, at: momentAt(day, '00:00', zone) === ms ? null : ms };
  }
  return { day: dueOf(task.due), at: null };
}

/** Google's lists in what was read: every object of the API's shapes, each list once. */
export function listsIn(docs) {
  const seen = new Set();
  const out = [];
  const take = (list) => {
    if (!list || typeof list !== 'object' || !Array.isArray(list.items)) return;
    const key = list.id ?? `${list.title}\u0000${out.length}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(list);
  };
  for (const doc of docs) {
    if (Array.isArray(doc)) doc.forEach((d) => take(d));
    else if (doc?.kind === 'tasks#taskLists') (doc.items || []).forEach(take);
    else if (doc?.kind === 'tasks#tasks' || (doc && Array.isArray(doc.items) && doc.items.some((x) => x?.kind === 'tasks#task'))) take(doc);
  }
  return out;
}

/** A day as Google writes `due` ("2026-12-01T00:00:00.000Z"): the day it says. */
const dueOf = (text) => (/^\d{4}-\d{2}-\d{2}/.exec(String(text ?? ''))?.[0] ?? null);

/** Google's order: `position` when the file has it (zero-padded, so sorted as text), else the file's. */
const ordered = (tasks) => tasks.map((task, i) => ({ task, i }))
  .sort((a, b) => (a.task.position && b.task.position ? String(a.task.position).localeCompare(String(b.task.position)) : 0) || a.i - b.i)
  .map((x) => x.task);

/**
 * The bundles of what was read (`files`: [{ name, text }], the JSON files of a Takeout zip or the
 * JSON chosen alone), one per list, in the shape microsoft-todo.js toBundle answers:
 *
 *   { bundles, report: { lists, tasks, steps, done, lost: { deleted, unsupportedRepeat, stepDetails } }, unread }
 *
 * `unread`: the files that weren't Google's (none read means the wrong file was chosen).
 */
export async function fromGoogleTasks(files, {
  timeZone = deviceZone(), now = Date.now(), groupName = GROUP_NAME, importId = newImportId(), labels = {},
} = {}) {
  const words = { ...WORDS, ...labels };
  const zone = zoneOr(timeZone);
  const today = todayIn(now, zone);
  const docs = [];
  const unread = [];
  for (const file of files) {
    const doc = jsonOf(file.text);
    if (doc && listsIn([doc]).length) docs.push(doc);
    else unread.push(baseName(file.name));
  }
  const lost = counts(['deleted', 'unsupportedRepeat', 'stepDetails']);
  const report = { lists: 0, tasks: 0, steps: 0, done: 0, lost };
  const bundles = [];

  for (const list of listsIn(docs)) {
    const all = list.items.filter((x) => x && typeof x === 'object');
    const live = all.filter((x) => {
      if (x.deleted) lost.deleted += 1;
      return !x.deleted;
    });
    const ids = new Set(live.map((x) => x.id).filter(Boolean));
    const children = new Map();
    for (const task of live) {
      if (task.parent && ids.has(task.parent)) {
        if (!children.has(task.parent)) children.set(task.parent, []);
        children.get(task.parent).push(task);
      }
    }
    const tops = ordered(live.filter((x) => !(x.parent && ids.has(x.parent))));
    // The list's repeats, by their id and by the task they belong to.
    const recurrences = new Map();
    for (const r of Array.isArray(list.recurrences) ? list.recurrences : []) {
      if (r?.id) recurrences.set(`r:${r.id}`, r);
      if (r?.external_reference_task_id) recurrences.set(`t:${r.external_reference_task_id}`, r);
    }
    const converted = [];
    for (const [i, task] of tops.entries()) {
      const title = cut(clean(task.title), LIMITS.title);
      const kids = ordered(children.get(task.id) || []);
      const recurrence = recurrences.get(`r:${task.task_recurrence_id}`) ?? recurrences.get(`t:${task.id}`) ?? null;
      const scheduleZone = recurrence?.schedule?.time_zone;
      const when = whenOf(task, knownZone(scheduleZone) ? scheduleZone : zone);
      // A blank line someone left in a list: nothing to bring.
      if (!title && !clean(task.notes) && !when.day && !kids.length) continue;
      const done = task.status === 'completed';
      const lines = [];
      let due = when.day;
      let repeat = null;
      const rrule = recurrence ? null : rruleOf(task);
      if ((recurrence || rrule) && !done) {
        const read = recurrence ? scheduleRule(recurrence.schedule) : rrule.read;
        const first = dueOf(recurrence?.schedule?.first_instance_date);
        const made = repeatOf(read, due, today, first);
        if (made) {
          ({ rule: repeat, due } = made);
        } else {
          lost.unsupportedRepeat += 1;
          lines.push(fill(words.repeated, { rule: recurrence ? scheduleText(recurrence.schedule) : rrule.text }));
        }
      }
      for (const link of Array.isArray(task.links) ? task.links : []) {
        if (!link?.link) continue;
        lines.push(fill(words.link, { link: link.description ? `${clean(link.description)}: ${link.link}` : link.link }));
      }
      const steps = [];
      for (const kid of kids) {
        const step = stepOf(kid.title, kid.status === 'completed');
        const extra = [whenOf(kid, zone).day, clean(kid.notes)].filter(Boolean).join(' — ');
        if (extra) {
          lost.stepDetails += 1;
          lines.push(fill(words.step, { step: step?.title ?? words.untitled, text: extra }));
        }
        if (step) steps.push(step);
      }
      const kept = fitSteps(steps, lines);
      converted.push({
        ref: await refFor('gtasks', task.id ?? `${list.id}:${i}:${title}`),
        title: title || words.untitled,
        notes: notesOf(String(task.notes ?? '').replace(/\r\n?/g, '\n').trim() || null, lines),
        done,
        completed_at: done ? instantOf(task.completed) : null,
        created_at: instantOf(task.created),
        due_date: due,
        // A time of day is the reminder, while it is still to come.
        remind_at: !done && when.at && when.at > now ? instant(when.at) : null,
        important: task.starred === true,
        priority: 'none',
        repeat,
        steps: kept,
      });
      report.tasks += 1;
      report.steps += kept.length;
      if (done) report.done += 1;
    }
    bundles.push({
      source: SOURCE,
      import_id: importId,
      dry_run: false,
      group: { name: groupName },
      lists: [{ ref: await refFor('glist', list.id ?? list.title), ...nameAndIcon(list.title, words), tasks: converted }],
    });
    report.lists += 1;
  }
  return { bundles, report, unread };
}
