/**
 * What Tasks puts on the calendar of Cronum Work (suite-core calendar.js): the
 * tasks due on each day, in the lists someone sees, with the same permissions
 * as Tasks' own pages. A task is due on one day, so it starts and ends on it.
 * Done ones come too, as done, for the calendar to show or hide; subtasks have
 * no date of their own, and a "My Day" mark is a plan for today, not a date.
 *
 * A task that repeats (public/js/repeat.js) is one task, the next of its chain:
 * completing it makes the one after. The days after it come too, as `repeat`
 * items, for the calendar and its subscription link (Google Calendar, Outlook,
 * Apple Calendar) to show what is coming: each the day its rule gives, as if
 * every one before were done on time, and none on today or earlier, the way
 * completing one late skips what it left behind. They are not tasks yet: the
 * calendar opens the real one, and changes nothing through them. Counted from
 * completion (`from: 'done'`), the days ahead depend on when each is done, so
 * only the task itself is there.
 *
 * On its own Tasks has no calendar and none of this is called.
 */
import { all, IN_IDS, idList } from './db.js';
import { visibleListIds, whoseTasks } from './auth.js';
import { todayFor } from './suite/time.js';
import { readRepeat, nextDue, nextAfter } from '../public/js/repeat.js';

/** The most a range answers, the earliest kept: the host shows weeks, not years. */
export const CALENDAR_LIMIT = 2000;
/** The most days ahead one repeating task gives a range: a daily one fills a whole year, no more. */
export const REPEATS_PER_TASK = 366;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The same link as its card (cards.js): the task, open in its list. */
const linkOf = (row) => `?list=${row.list_id}&task=${row.id}`;

export const calendar = {
  /**
   * The tasks due in [from, to], both days included ('YYYY-MM-DD'), and the days ahead of those
   * that repeat: `mine` when they are the person's, as the daily summary counts them (auth.js
   * whoseTasks): assigned to them, or to nobody in a list they may edit. `today` is the
   * person's (the host asks inside their zone). Nothing there is [], never an error.
   */
  range(user, { from, to, today = todayFor(user), limit } = {}) {
    if (!DAY.test(String(from)) || !DAY.test(String(to)) || to < from) return [];
    // The host's `limit` (suite-core ≥ 0.280.0), never more than this module's own.
    const cap = Number.isInteger(Number(limit)) && Number(limit) > 0 ? Math.min(Number(limit), CALENDAR_LIMIT) : CALENDAR_LIMIT;
    const ids = visibleListIds(user.id);
    if (!ids.length) return [];
    const { mine } = whoseTasks(user.id, ids);
    const rows = all(
      `SELECT t.id, t.title, t.done, t.due_date, t.assigned_to, t.list_id, l.name AS list_name
       FROM tasks_tasks t JOIN lists l ON l.id = t.list_id
       WHERE t.list_id IN ${IN_IDS} AND t.deleted_at IS NULL
         AND t.due_date IS NOT NULL AND t.due_date BETWEEN ? AND ?
       ORDER BY t.due_date, t.id
       LIMIT ?`,
      idList(ids), from, to, cap,
    );
    const items = rows.map((row) => ({
      type: 'task',
      id: row.id,
      title: row.title,
      start: row.due_date,
      end: row.due_date,
      state: row.done ? 'done' : 'open',
      where: row.list_name,
      url: linkOf(row),
      mine: mine(row),
    }));
    // Only what can come after today: a range all behind it has no days ahead.
    if (DAY.test(String(today)) && to > today) items.push(...comingRepeats(mine, ids, { from, to, today }));
    return items
      .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0)
        || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }))
      .slice(0, cap);
  },
};

/**
 * The days ahead of the open tasks that repeat from their due date, in [from, to] and after
 * `today`: from the day completing each today would give (nextDue), one after another
 * (nextAfter). Each is `{ type: 'repeat', id: '<task>-<day>' }`, open, with the task's title,
 * list, link and whose it is; the id tells one day from another, here and in the subscription.
 */
function comingRepeats(mine, ids, { from, to, today }) {
  const rows = all(
    `SELECT t.id, t.title, t.due_date, t.assigned_to, t.list_id, t.repeat_rule, l.name AS list_name
     FROM tasks_tasks t JOIN lists l ON l.id = t.list_id
     WHERE t.list_id IN ${IN_IDS} AND t.deleted_at IS NULL AND t.done = 0 AND t.repeated_as IS NULL
       AND t.repeat_rule IS NOT NULL AND t.due_date IS NOT NULL AND t.due_date <= ?
     ORDER BY t.due_date, t.id
     LIMIT ?`,
    idList(ids), to, CALENDAR_LIMIT,
  );
  const coming = [];
  for (const row of rows) {
    const rule = readRepeat(row.repeat_rule);
    if (!rule || rule.from === 'done') continue;
    let day = nextDue(rule, row.due_date, today);
    for (let n = 0; day <= to && n < REPEATS_PER_TASK; n += 1) {
      if (day >= from) {
        coming.push({
          type: 'repeat',
          id: `${row.id}-${day}`,
          title: row.title,
          start: day,
          end: day,
          state: 'open',
          where: row.list_name,
          url: linkOf(row),
          mine: mine(row),
        });
      }
      day = nextAfter(rule, day);
    }
  }
  return coming;
}
