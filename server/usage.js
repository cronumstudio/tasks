/**
 * What someone has in Tasks, for the Usage of an account at Cronum Work's
 * /admin (suite-core host.js, createModule().usage): how many of each thing,
 * and when they last did something here.
 *
 * The admin reads the count that carries a `feature` against that cap, as a
 * percentage: it is the very count the barrier holds people to (plans.js
 * ownLists), or the figure would say "80 %" of a cap that refuses at 60.
 * The rest have no cap; they say how big an account is, and so they count
 * what the person sees as theirs: not the trash, which goes by itself. The
 * files are the exception, by design: they count what storage.mb counts
 * (attachments.js PAYER), the trash of one's own lists included until it is
 * emptied, and not what one threw away in someone else's.
 *
 * Only COUNT and MAX over indexed columns: the admin opens it for one account
 * at a time, and nothing here is worth a slower dialog. The admin's list of
 * every account asks for all of them at once (usageAll): the same figures,
 * written once for both (db.js perPerson), in four statements per 500 people.
 *
 * With `{ activity: false }` (suite-core 0.275.0: Settings › Plan and the admin's list, which show
 * no dates) `active_at` is null and its query, MAX over the tasks, lists, files and templates, is
 * not run: three statements instead of four. True or not said: as before.
 */
import {
  all, get, IN_IDS, inBatches, perPerson, personId,
} from './db.js';
import { ownLists, ownListsOfMany } from './plans.js';
import { filesOf, filesOfMany } from './attachments.js';
import { storedInstant } from './zoned-time.js';

// SQLite writes its datetime('now') in UTC without the zone ("2026-10-21 18:22:00"); some
// columns hold the app's ISO strings instead. Both read as the same instant (zoned-time.js).
const instant = storedInstant;

/** The latest of these dates, as an ISO string, or null when there is none. */
const latest = (values) => {
  const ms = Math.max(...values.map(instant).filter((at) => at != null));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/**
 * The last time they created or changed something here: the tasks they
 * created, last changed or sent to the trash (in their lists or in lists
 * shared with them), their lists, the files they uploaded or put in the trash
 * and their category templates. Steps keep no date, and a task's other
 * changes by other people are theirs, not this person's.
 *
 * Each one is [table, date column, column that says whose]: activeAt asks
 * them for one person in a statement, activeAtOfMany for many in another.
 */
const DATES = [
  ['tasks_tasks', 'created_at', 'created_by'],
  ['tasks_tasks', 'updated_at', 'updated_by'],
  ['tasks_tasks', 'deleted_at', 'deleted_by'],
  ['lists', 'created_at', 'owner_id'],
  ['tasks_task_files', 'created_at', 'user_id'],
  ['tasks_task_files', 'deleted_at', 'deleted_by'],
  ['tasks_category_templates', 'updated_at', 'user_id'],
];
const ACTIVE_ONE = `SELECT ${DATES.map(([from, at, who], i) => `(SELECT MAX(${at}) FROM ${from} WHERE ${who} = :me) AS d${i}`).join(', ')}`;
// Each date's latest per person, side by side: their latest is picked here, as instants (the columns
// mix two ways of writing a date, which MAX over the text would not order).
const ACTIVE_MANY = DATES.map(([from, at, who]) =>
  `SELECT ${who} AS who, MAX(${at}) AS at FROM ${from} WHERE ${who} IN ${IN_IDS} GROUP BY ${who}`).join(' UNION ALL ');

const activeAt = (userId) => latest(Object.values(get(ACTIVE_ONE, { me: userId })));

/** activeAt() of many at once: Map personId → ISO date, whoever has none left out. */
function activeAtOfMany(userIds) {
  const dates = new Map();
  for (const { who, at } of inBatches(userIds, (ids) => all(ACTIVE_MANY, ...DATES.map(() => ids)))) {
    const id = Number(who);
    if (!dates.has(id)) dates.set(id, []);
    dates.get(id).push(at);
  }
  return new Map([...dates].map(([id, values]) => [id, latest(values)]));
}

// The tasks of the lists they own, done or not, out of the trash; whoever added them.
// Their steps, those of the same tasks.
const TASKS = perPerson({
  select: 'COUNT(DISTINCT t.id) AS tasks, COUNT(s.id) AS subtasks',
  from: `lists l JOIN tasks_tasks t ON t.list_id = l.id AND t.deleted_at IS NULL
    LEFT JOIN subtasks s ON s.task_id = t.id`,
  who: 'l.owner_id',
});

/** The answer the host reads, from the figures: one shape for usageOf and usageAll. */
const answer = ({ lists = 0, tasks = 0, subtasks = 0, files = 0, activeAt: at = null }) => ({
  counts: [
    { id: 'lists', count: Number(lists), feature: 'lists.max' },
    { id: 'tasks', count: Number(tasks) },
    { id: 'subtasks', count: Number(subtasks) },
    { id: 'files', count: Number(files) },
  ],
  active_at: at,
});

/**
 * What `userId` has here → { counts, active_at }. Zeros, and no date, for whoever has nothing or is unknown.
 * `options.activity === false`: active_at null, not looked for (suite-core 0.275.0).
 */
export function usageOf(userId, options) {
  // An id that is no number would make SQLite refuse the query: as no account is 0, it finds nothing.
  const id = personId(userId);
  return answer({ lists: ownLists(id), ...TASKS.of(id), files: filesOf(id),
    activeAt: options?.activity === false ? null : activeAt(id) });
}

/**
 * usageOf() of many at once (createModule().usageAll), for the admin's list of every account at
 * Cronum Work: Map with each id as given → the same answer, in four statements per 500 people
 * however many there are, instead of four per person.
 */
export function usageAll(userIds, options) {
  const asked = [...userIds];
  const people = asked.map(personId);
  const lists = ownListsOfMany(people);
  const tasks = TASKS.ofMany(people);
  const files = filesOfMany(people);
  const dates = options?.activity === false ? new Map() : activeAtOfMany(people);
  return new Map(asked.map((userId) => {
    const id = personId(userId);
    return [userId, answer({ lists: lists.get(id), ...tasks.get(id), files: files.get(id), activeAt: dates.get(id) })];
  }));
}
