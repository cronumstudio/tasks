/**
 * What Tasks gives Cronum Work's daily summary (suite-core, the host's `day`):
 *
 *  · agenda — in the morning, what someone has to do today: their open tasks
 *    due today or earlier, however old (overdue), and what they put in My Day
 *    (`planned`). The lists and the marks My Day itself shows: the lists that
 *    take part in it, a mark of an earlier day where the list carries it over
 *    (it moves to today when My Day opens; nothing is moved here). Only theirs,
 *    as the calendar counts them (auth.js whoseTasks): assigned to them, or to
 *    nobody in a list they may edit. Of what is overdue the oldest `limit`, and
 *    today's up to `limit` besides, asked apart: today's are the newest, and one
 *    cap over both left them out behind 200 overdue ones.
 * A host that passes `limit` (suite-core ≥ 0.280.0) gets
 *    `{ items, overdueTotal }`, with how many are overdue in all; an older one,
 *    the list it always took.
 *  · done — in the evening, the tasks they completed on a day of theirs, in the
 *    lists they see: by who completed it (`completed_by`), not by who touched it
 *    last, which a note added afterwards changed. `completed_at` is a UTC
 *    instant: it is read on the person's day (their zone), never by its date in UTC.
 *
 * The host calls both inside the person's zone (inZoneOf). On its own Tasks
 * has no daily summary and none of this is called.
 */
import { all, get, IN_IDS, idList, inBatches, normalizeSettings } from './db.js';
import { visibleListIds, whoseTasks } from './auth.js';
import { carryingListIds } from './store.js';
import { addDays, currentZone, dayIn, isoInstant } from './suite/time.js';

/** The most each part answers: the oldest of what is overdue, today's, the latest of what was done. */
export const DAY_LIMIT = 200;

/** The host's `limit` (suite-core ≥ 0.280.0), never more than DAY_LIMIT; without one, DAY_LIMIT. */
const capOf = (limit) => (Number.isInteger(Number(limit)) && Number(limit) > 0 ? Math.min(Number(limit), DAY_LIMIT) : DAY_LIMIT);

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The lists someone sees, with what the summary asks of each: whether it is in My Day, whether it assigns. */
function listsOf(userId) {
  return inBatches(visibleListIds(userId), (batch) => all(`SELECT id, settings FROM lists WHERE id IN ${IN_IDS}`, batch))
    .map((list) => ({ id: list.id, settings: normalizeSettings(list.settings) }));
}

export const day = {
  /**
   * The open tasks of `user` for `today` ('YYYY-MM-DD', theirs): `date` is the due date when it
   * is today or earlier, else today (a My Day mark without a date, or with a later one). The
   * overdue ones first, the oldest `limit` of them, then today's, up to `limit` too. With
   * `limit` given, `{ items, overdueTotal }`; without it, the items alone, as before.
   */
  agenda(user, { today, limit } = {}) {
    const answer = (items, overdueTotal = 0) => (limit != null ? { items, overdueTotal } : items);
    if (!user || !DAY.test(String(today))) return answer([]);
    const cap = capOf(limit);
    const lists = listsOf(user.id);
    const myDay = lists.filter((l) => l.settings.in_my_day).map((l) => l.id);
    if (!myDay.length) return answer([]);
    const whose = whoseTasks(user.id, myDay);
    const carrying = new Set(carryingListIds(myDay));
    const open = `FROM tasks_tasks t JOIN lists l ON l.id = t.list_id
       WHERE t.list_id IN ${IN_IDS} AND t.deleted_at IS NULL AND t.done = 0 AND ${whose.sql}`;
    const asked = [idList(myDay), ...whose.params];
    const columns = 'SELECT t.id, t.title, t.due_date, t.my_day_date, t.list_id, l.name AS list_name';
    const late = 'AND t.due_date IS NOT NULL AND t.due_date < ?';
    const overdue = all(`${columns} ${open} ${late} ORDER BY t.due_date, t.id LIMIT ?`, ...asked, today, cap);
    const overdueTotal = overdue.length < cap ? overdue.length
      : Number(get(`SELECT COUNT(*) AS n ${open} ${late}`, ...asked, today).n);
    const todays = all(
      `${columns} ${open} AND (t.due_date IS NULL OR t.due_date >= ?)
         AND (t.due_date = ? OR t.my_day_date = ?
              OR (t.my_day_date IS NOT NULL AND t.my_day_date < ? AND t.list_id IN ${IN_IDS}))
       ORDER BY t.id
       LIMIT ?`,
      ...asked, today, today, today, today, idList([...carrying]), cap,
    );
    const items = [...overdue, ...todays].map((row) => {
      const planned = row.my_day_date === today
        || (row.my_day_date != null && row.my_day_date < today && carrying.has(row.list_id));
      return {
        type: 'task',
        id: row.id,
        title: row.title,
        date: row.due_date && row.due_date <= today ? row.due_date : today,
        where: row.list_name,
        // The same link as its card and the calendar's: the task, open in its list.
        url: `?list=${row.list_id}&task=${row.id}`,
        mine: true,
        ...(planned ? { planned: true } : {}),
      };
    });
    return answer(items, overdueTotal);
  },

  /** The tasks `user` completed on `day` ('YYYY-MM-DD', theirs), the latest first: `limit` of them at most. */
  done(user, { day: date, limit } = {}) {
    if (!user || !DAY.test(String(date))) return [];
    const ids = visibleListIds(user.id);
    if (!ids.length) return [];
    const zone = currentZone();
    // Every zone's day falls between the day before and the day after in UTC: those rows, then
    // the ones that are on the person's day where they are. ISO and SQLite stamps both start
    // with their date, so comparing the text by dates takes either.
    const rows = all(
      `SELECT t.id, t.title, t.completed_at, t.list_id, l.name AS list_name
       FROM tasks_tasks t JOIN lists l ON l.id = t.list_id
       WHERE t.list_id IN ${IN_IDS} AND t.deleted_at IS NULL AND t.done = 1 AND t.completed_by = ?
         AND t.completed_at >= ? AND t.completed_at < ?`,
      idList(ids), user.id, addDays(date, -1), addDays(date, 2),
    );
    return rows
      .map((row) => ({ row, at: isoInstant(row.completed_at) }))
      .filter(({ at }) => at && dayIn(zone, at) === date)
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.row.id - a.row.id))
      .slice(0, capOf(limit))
      .map(({ row, at }) => ({
        type: 'task',
        id: row.id,
        title: row.title,
        at,
        where: row.list_name,
        url: `?list=${row.list_id}&task=${row.id}`,
        kind: 'completed',
      }));
  },
};
