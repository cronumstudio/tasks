/**
 * Reminders at a given time.
 *
 * A task can carry a moment to be reminded of it, apart from its due date: the
 * due date says when it has to be done, the reminder when to think about it.
 * At that moment a push notice goes out, once, to everyone who has the list —
 * or only to the person the task is assigned to, in a list that assigns tasks.
 *
 * The moment is an instant (`tasks.remind_at`, ISO in UTC), never a wall-clock
 * time: the browser turns the time the person picked into one, and a time an
 * assistant gives in words is read in the person's own time zone
 * (`prefs.tz`, reported by the web app like the language).
 */
import { all, get, run, normalizeSettings, IN_IDS, idList } from './db.js';
import { SERVER_TIME_ZONE, inZoneOf } from './suite/time.js';
import { suite } from './platform.js';
import { translator } from './i18n.js';
import { devicesOf, deliver, assigneeOf, wantsNotifications } from './notify.js';
import { publish, listMembers } from './events.js';
import { visibleListIds } from './auth.js';
import { dueCount } from './store.js';
import { parseDueDate, ResolveError } from './resolve.js';
import { zonedToInstant, zonedStamp } from './zoned-time.js';

/**
 * A reminder that comes due long after its time is not sent: after the server
 * was down for a night, a pile of "remember…" notices from yesterday would only
 * be noise. It is marked as gone all the same.
 */
const LATE_LIMIT_MS = 12 * 3600 * 1000;

/** How a reminder travels by Web Push (suite-core push.js send: `urgency`, `ttl` in seconds): never kept longer than LATE_LIMIT_MS, past which the server sends none either. */
export const REMINDER_DELIVERY = Object.freeze({ urgency: 'high', ttl: LATE_LIMIT_MS / 1000 });

/* ------------------------------- time zones ------------------------------- */

/** An instant as it reads here, with its offset ("2026-10-03 09:00 +02:00"): what an assistant is shown. */
export const reminderStamp = (iso, zone = SERVER_TIME_ZONE) => zonedStamp(iso, zone);

/* --------------------------------- reading -------------------------------- */

const WITH_ZONE = /^\d{4}-\d{2}-\d{2}[T ]\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})$/i;
const TIME_AT_END = /(?:^|\s|T)(?:at\s+|a\s+las?\s+|à\s+|um\s+)?(\d{1,2})(?:[:.h](\d{2}))?\s*(am|pm|h)?$/i;

/**
 * What an assistant gives as the moment of a reminder → an ISO instant, or null
 * to remove it. "2026-10-03T09:00:00+02:00" is taken as it is; "2026-10-03
 * 09:00", "tomorrow 9:00", "mañana a las 9", "friday 18:30" are read in `zone`.
 * Without a time it is 09:00, the start of the day.
 * @throws {ResolveError} when it cannot be understood
 */
export function parseReminder(value, zone = SERVER_TIME_ZONE) {
  if (value == null || value === '') return null;
  const raw = String(value).trim();
  if (/^(none|null|no|off)$/i.test(raw)) return null;
  const notUnderstood = () => new ResolveError(
    `Can't understand the reminder time "${raw}". Use "YYYY-MM-DD HH:MM", "tomorrow 09:00" or ISO 8601 with an offset.`,
  );
  if (WITH_ZONE.test(raw)) {
    const ms = Date.parse(raw.replace(' ', 'T'));
    if (Number.isNaN(ms)) throw notUnderstood();
    return new Date(ms).toISOString();
  }

  // The time at the end, if there is one; what comes before it is the day.
  let hour = 9;
  let minute = 0;
  let dayPart = raw;
  const time = raw.match(TIME_AT_END);
  // A lone number is only a time with its word in front ("a las 9", "um 9"):
  // otherwise "in 3 days" would be read as three o'clock.
  if (time && (time[2] != null || time[3] != null || /(?:^|\s)(?:at|a las?|à|um)\s/i.test(time[0]))) {
    hour = Number(time[1]);
    minute = time[2] != null ? Number(time[2]) : 0;
    const meridiem = (time[3] || '').toLowerCase();
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    if (hour > 23 || minute > 59) throw notUnderstood();
    dayPart = raw.slice(0, time.index).trim();
  }
  let day;
  try {
    day = dayPart ? parseDueDate(dayPart) : parseDueDate('today');
  } catch {
    throw notUnderstood();
  }
  const [y, m, d] = day.split('-').map(Number);
  return zonedToInstant(y, m, d, hour, minute, zone).toISOString();
}

/* ------------------------------ who is told ------------------------------- */

/**
 * Who a task reminds: the person it is assigned to, if it is assigned in a
 * list that assigns tasks, and otherwise everyone who has the list.
 */
export function reminderRecipients(task) {
  const assignee = assigneeOf(task);
  return assignee ? [assignee] : listMembers(task.list_id);
}

/* --------------------------- on the phone's app ---------------------------- */

/** How far ahead Cronum Work's app keeps a person's reminders (public/js/phone.js). */
export const UPCOMING_DAYS = 7;

/**
 * A person's reminders still to come in the next `days` days, soonest first,
 * for Cronum Work's app to schedule on the phone (they ring there without a
 * network): the ones the sweep would send them, in lists with reminders on and
 * whose notices they have on, of tasks neither done nor in the trash, and of a
 * task assigned to someone only the assignee's.
 * → [{ id, list_id, title, remind_at }]
 */
export function upcomingReminders(userId, { days = UPCOMING_DAYS, now = new Date() } = {}) {
  const ids = visibleListIds(userId);
  if (!ids.length) return [];
  const until = new Date(now.getTime() + days * 86400e3).toISOString();
  return all(
    `SELECT t.id, t.list_id, t.title, t.remind_at, t.assigned_to, l.settings AS list_settings
     FROM tasks_tasks t JOIN lists l ON l.id = t.list_id
     WHERE t.list_id IN ${IN_IDS} AND t.remind_at IS NOT NULL AND t.reminded_at IS NULL
       AND t.remind_at > ? AND t.remind_at <= ? AND t.deleted_at IS NULL AND t.done = 0
     ORDER BY t.remind_at, t.id`,
    idList(ids), now.toISOString(), until,
  ).filter((row) => {
    const settings = normalizeSettings(row.list_settings);
    if (!settings.show_reminders || !wantsNotifications(row.list_id, userId)) return false;
    const assignee = settings.assign_tasks ? row.assigned_to : null;
    return !assignee || assignee === userId;
  }).map(({ id, list_id: listId, title, remind_at: remindAt }) => ({ id, list_id: listId, title, remind_at: remindAt }));
}

/**
 * The number on the icon of Cronum Work's app for a person, in their own
 * today: their pending tasks that are overdue or due today (the summary's
 * total_overdue + total_due_today). A reminder's notice carries it.
 */
export function badgeOf(userId) {
  const user = get('SELECT prefs FROM users WHERE id = ?', userId);
  return user ? inZoneOf(user, () => dueCount(userId)) : 0;
}

/* ------------------------------- the sweep -------------------------------- */

/**
 * Which reminder a notice is, for the suite's delivery option `reminder`
 * (suite-core: a phone that scheduled it itself is not pushed it again): the
 * task's id as a string and the instant in UTC ISO, written exactly as
 * public/js/phone.js reminderItems() writes the `at` it hands the phone, from
 * the same column (`tasks.remind_at`). → { id, at }
 */
export function reminderOption(task) {
  return { id: String(task.id), at: new Date(Date.parse(task.remind_at)).toISOString() };
}

/**
 * Sends the reminders whose time has come. Each one is marked as sent before
 * delivering, so that a slow push service cannot make the next sweep send it
 * again. A task that was completed, deleted or moved to the trash before its
 * time reminds nobody. → how many were sent
 */
export async function sendDueReminders(now = new Date()) {
  const nowIso = now.toISOString();
  const due = all(
    `SELECT t.id, t.list_id, t.title, t.remind_at, l.name AS list_name, l.icon AS list_icon, l.settings AS list_settings
     FROM tasks_tasks t JOIN lists l ON l.id = t.list_id
     WHERE t.remind_at IS NOT NULL AND t.reminded_at IS NULL AND t.remind_at <= ?
       AND t.deleted_at IS NULL AND t.done = 0`,
    nowIso,
  );
  if (!due.length) return 0;

  let sent = 0;
  const lists = new Set();
  // Each person's badge once per sweep, whatever number of their devices or reminders.
  const badges = new Map();
  const badge = (userId) => {
    if (!badges.has(userId)) badges.set(userId, badgeOf(userId));
    return badges.get(userId);
  };
  for (const task of due) {
    // A list with its reminders switched off keeps them without sending
    // them, as it keeps its assignments: switched on again, what was pending is
    // back as it was, and one gone more than LATE_LIMIT_MS ago goes out to nobody.
    // One already too late for anyone is marked gone there too: left as it was, every sweep read
    // it again, and those of lists with reminders off only piled up.
    if (!normalizeSettings(task.list_settings).show_reminders) {
      if (now.getTime() - Date.parse(task.remind_at) > LATE_LIMIT_MS) {
        run('UPDATE tasks_tasks SET reminded_at = ? WHERE id = ? AND reminded_at IS NULL AND remind_at = ?', nowIso, task.id, task.remind_at);
      }
      continue;
    }
    // Claimed as it is now, not as it was when the sweep began: a sweep slowed by
    // devices that take their time ends after the next has started, and both sent
    // the same notice; one completed, deleted or moved to another time meanwhile
    // was still sent (and the new time marked as done). Only whoever claims it sends it.
    const claimed = run(`UPDATE tasks_tasks SET reminded_at = ? WHERE id = ? AND reminded_at IS NULL AND remind_at = ?
      AND done = 0 AND deleted_at IS NULL`, nowIso, task.id, task.remind_at).changes;
    if (!claimed) continue;
    lists.add(task.list_id);
    if (now.getTime() - Date.parse(task.remind_at) > LATE_LIMIT_MS) continue;
    if (!suite.push) continue;
    // One reminder that fails —someone's broken device, a row that can't be read—
    // is that one's: the rest of the sweep, everyone else's, goes on.
    try {
      // The assignee, when there is one, comes from the row: re-read so it is current.
      const current = get('SELECT * FROM tasks_tasks WHERE id = ?', task.id) || task;
      const groups = devicesOf(reminderRecipients(current), task.list_id);
      if (!groups.size) continue;
      const list = task.list_icon ? `${task.list_icon} ${task.list_name}` : task.list_name;
      // `category`, `id` and `module` are for the phone's app (suite-core 0.107.0, native push):
      // its actions on a reminder, and what they act on. A browser shows the notice as before.
      // `reminder` tells the suite which reminder this is, so that it does not push it to a phone
      // that already scheduled it itself: the same id and instant the phone was given
      // (reminderOption, as public/js/phone.js reminderItems() writes them). The host adds `module`.
      // A reminder has a time: it goes as urgent, which a phone at rest doesn't hold back (the
      // phone's app already took normal as high), and the push service keeps it a day for a phone
      // without a signal, not the hour every notice gets.
      const options = { reminder: reminderOption(task), ...REMINDER_DELIVERY };
      await Promise.all([...groups].map(([lang, subscriptions]) => deliver(subscriptions, (subscription) => ({
        title: `🔔 ${task.title}`,
        body: translator(lang)('push.reminder.body', { list }),
        tag: `reminder-${task.id}`,
        list_id: task.list_id,
        task_id: task.id,
        category: 'task-reminder',
        id: task.id,
        module: 'tasks',
        ...(subscription?.user_id != null ? { badge: badge(subscription.user_id) } : {}),
      }), options)));
      sent += 1;
    } catch (err) {
      console.error(`[reminders] task ${task.id}:`, err.message);
    }
  }
  // The bell on the row goes out on every screen that has the list open.
  for (const listId of lists) publish({ type: 'task', listId, by: null });
  return sent;
}

/**
 * Sweeps every `everyMs` (30 s by default; REMINDERS_EVERY_MS shortens it in the tests).
 * → a function that stops the sweeps, for a host that closes (suite-core host.js).
 */
export function startReminders(everyMs = Number(process.env.REMINDERS_EVERY_MS) || 30000, { failed = null } = {}) {
  // A sweep that throws reaches the host's alerts where it gives `failed` (suite-core ≥ 0.282.0); on its own, the log.
  const report = failed ? failed('reminders') : (err) => console.error('[reminders]', err.message);
  // One sweep at a time: the next waits for its turn instead of overlapping.
  let sweeping = false;
  const sweep = async () => {
    if (sweeping) return;
    sweeping = true;
    try { await sendDueReminders(); } catch (err) { report(err); } finally { sweeping = false; }
  };
  sweep();
  const timer = setInterval(sweep, everyMs).unref();
  return () => clearInterval(timer);
}
