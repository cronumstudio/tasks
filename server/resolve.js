import { all, get, IN_IDS, idList } from './db.js';
import { visibleListIds } from './auth.js';
import { todayFor } from './suite/time.js';
import {
  ResolveError, numberRef, byNumber, stopwords, matchByName as suiteMatchByName, score, isClear, nameKey,
} from './suite/resolve.js';
import { parseNaturalDate } from './suite/dates.js';

/**
 * An ambiguous or not-found resolution: it reaches the assistant as useful
 * text (the message and, when there are any, the options to ask about).
 * suite-core's, the same in every module of Cronum Work.
 */
export { ResolveError };

// The scoring and the folding of names in any alphabet are suite-core's
// (resolve.js): "Oeufs" finds "Œufs", and "Магазин" or "🎂" are names, never
// the empty start of any reference. Tasks adds the words for list and task to
// the filler words of the four languages.
const STOPWORDS = stopwords(
  'lista', 'listas', 'tarea', 'tareas',
  'list', 'lists', 'task', 'tasks',
  'liste', 'listes', 'tache', 'taches',
  'aufgabe', 'aufgaben', 'listen',
);

/**
 * "nº7", "no. 7", "n°7", "Nr. 7", "number 7" or "#7": the number the person
 * sees next to a task in the app (see resolveTask). → the number, or null.
 */
export function parseNumberRef(ref) {
  const match = String(ref ?? '').trim().match(/^(?:n(?:[ºo°]|um(?:ber)?|r)?\.?|#)\s*(\d+)$/i);
  return match ? Number(match[1]) : null;
}

/**
 * Finds the best match for `ref` among `items`, using `getName`. A reference
 * that is only a number ("12", "id 12", "#12") is the id the tools show and
 * nothing else: the item with it, or the only one whose whole name is that
 * number. It is never looked for inside the names, where "3" finds "Step 3"
 * or "3D printing" and the tool acts on it without a word. A name is matched
 * approximately (suite-core resolve.js); `strict`, for the tools that write,
 * takes only a clear match and asks about any tie.
 * @throws {ResolveError} when nothing matches or the match is ambiguous.
 */
export function matchByName(items, ref, { label = 'item', getName = (i) => i.name, strict = false } = {}) {
  const raw = String(ref ?? '').trim();
  const digits = numberRef(raw) ?? parseNumberRef(raw)?.toString();
  if (raw && digits != null) {
    const found = byNumber(items, digits, getName);
    if (found) return found;
    throw new ResolveError(
      `Can't find ${label} with the id ${digits}. A bare number is the id the tools show, never part of a name.`,
      items.map((i) => `${getName(i)} (id ${i.id})`),
    );
  }
  return suiteMatchByName(items, raw, { label, getName, strict, stopwords: STOPWORDS });
}

/**
 * Whether some of `items` is clearly `ref` (suite-core resolve.js: a match a
 * tool that writes takes without asking), to know which of two sets to
 * resolve among before matching. Asked of the scores, never of the error a
 * match throws: a miss carries every name as options too, and taking it for a
 * tie kept a completed task from being found (see resolveTask).
 */
export const clearlyAmong = (items, ref, getName = (i) => i.name) => {
  const best = items.length ? score(items, ref, { getName, stopwords: STOPWORDS })[0] : null;
  return !!best && isClear(best);
};

/** Resolves a list visible to the user from an id or an approximate name. */
export function resolveList(userId, ref, { requireEdit = false, strict = requireEdit } = {}) {
  // `accepted = 1` in both places. Without that filter the MCP could see and
  // touch lists whose invitation was still pending: exactly what the web
  // interface prevents on purpose, through a door nobody was watching.
  const lists = all(
    `SELECT l.*, (l.owner_id = ?) AS is_owner,
            (SELECT permission FROM list_shares
              WHERE list_id = l.id AND user_id = ? AND accepted = 1) AS share_permission
     FROM lists l
     WHERE l.deleted_at IS NULL AND (l.owner_id = ?
        OR l.id IN (SELECT list_id FROM list_shares WHERE user_id = ? AND accepted = 1))
     ORDER BY l.sort_order, l.id`,
    userId, userId, userId, userId,
  );
  if (!lists.length) throw new ResolveError('The user has no lists yet. Create one with create_list.');
  const list = matchByName(lists, ref, { label: 'the list', strict });
  if (requireEdit && !list.is_owner && list.share_permission !== 'edit') {
    throw new ResolveError(`The user only has read permission on the list "${list.name}".`);
  }
  return list;
}

/** Resolves one of the user's own list groups. */
export function resolveGroup(userId, ref) {
  const groups = all('SELECT * FROM list_groups WHERE user_id = ? AND deleted_at IS NULL ORDER BY sort_order, id', userId);
  if (!groups.length) throw new ResolveError('The user has no list groups yet.');
  return matchByName(groups, ref, { label: 'the group' });
}

/** A task that `state: 'pending'` cannot take because it is done: said as that, never as "can't find it". */
const alreadyDone = (task) => new ResolveError(
  `"${task.title}" (id ${task.id}, in "${task.list_name}") is already completed: there is nothing to complete.`,
);

/**
 * Resolves a task by id, "#7" or approximate title, optionally within one list.
 * `strict` for the tools that write (see matchByName).
 *
 * `state` is the tasks the tool is about. 'any' (the default): pending or
 * completed, the pending first, which win a tie with a completed one of the
 * same title. 'done', to mark one pending again: the completed first, and the
 * options of a miss are those; it may still give a pending one that is
 * clearly the one named, and the caller says it already is. 'pending', to
 * complete one: only those, and one already completed is said to be so.
 *
 * A title is matched first among the tasks the state prefers, alone, and the
 * others are read only when none of those is a clear match: then a clear
 * match among the others is it, and with none clear anywhere the question (or,
 * reading, the best guess) is about all of them. Up to 1.154.0 it went on to
 * the others only when the first ones gave no options, which they always do
 * when they are two or more: "Book the dentist", completed, could not be found
 * while any two tasks were pending, and uncomplete_task "Pick up Mia" put back
 * the pending "Pick up Mia's shoes" instead of the completed "Pick up Mia's
 * present".
 *
 * Of the completed tasks of one list with the same title (the bread of every
 * week, each instance of a repeating task) only the latest completed counts:
 * it is the one meant, and asking between copies nobody can tell apart
 * helps no one. They are read the latest first, so the options are too.
 *
 * Only what the reference needs is read: an id or a "#7" is looked up
 * directly, and a title among the preferred tasks with only what the matching
 * uses of each. Every list's whole history (a shopping list's, which grows
 * without end) is read only when no pending task clearly matches, or to mark
 * one pending again.
 */
export function resolveTask(userId, ref, { listRef = null, state = 'any', strict = false } = {}) {
  let listIds;
  if (listRef) listIds = [resolveList(userId, listRef, { strict }).id];
  else listIds = visibleListIds(userId);
  if (!listIds.length) throw new ResolveError('The user has no lists yet.');

  const lists = idList(listIds);
  const live = `t.list_id IN ${IN_IDS} AND t.deleted_at IS NULL`;
  /** The tasks this state can give at all. */
  const allowed = state === 'pending' ? 'AND t.done = 0' : '';
  const TASK = 'SELECT t.*, l.name AS list_name FROM tasks_tasks t JOIN lists l ON l.id = t.list_id';
  /** What the matching looks at, of the tasks that also meet `extra`, in a fixed order. */
  const candidates = (extra = '', ...params) => all(
    `SELECT t.id, t.title, t.list_id, t.list_number, t.done, l.name AS list_name
     FROM tasks_tasks t JOIN lists l ON l.id = t.list_id
     WHERE ${live} ${extra} ORDER BY t.list_id, t.id`,
    lists, ...params,
  );
  /** The completed ones, the latest first, one per title and list (see above). */
  const completed = () => {
    const seen = new Set();
    return all(
      `SELECT t.id, t.title, t.list_id, t.list_number, t.done, l.name AS list_name
       FROM tasks_tasks t JOIN lists l ON l.id = t.list_id
       WHERE ${live} AND t.done = 1 ORDER BY t.completed_at DESC, t.id DESC`,
      lists,
    ).filter((t) => {
      const key = `${t.list_id} ${nameKey(t.title)}`;
      return !seen.has(key) && seen.add(key);
    });
  };
  /** The whole row of the one found, as callers have always had it. */
  const whole = (found) => get(`${TASK} WHERE t.id = ?`, found.id);
  const noneAtAll = () => !get(`SELECT 1 FROM tasks_tasks t WHERE ${live} ${allowed} LIMIT 1`, lists);
  const nothing = () => new ResolveError('There are no tasks to search in.');

  const raw = String(ref ?? '').trim();
  const gone = state === 'pending' ? 'it may be completed, in the trash or deleted' : 'it may be in the trash or deleted';
  // "19" or "id 19" (as the tools write it): the id.
  const id = raw.match(/^(?:id\s*)?(\d+)$/i)?.[1];
  if (id != null) {
    const byId = get(`${TASK} WHERE ${live} AND t.id = ?`, lists, Number(id));
    if (byId && state === 'pending' && byId.done) throw alreadyDone(byId);
    if (byId) return byId;
    if (noneAtAll()) throw nothing();
    // A number that is no id here is not a text to search for: any title with
    // that digit in it would win, and the tool would act on another task.
    // Only a task called exactly that ("1984") is it.
    const titled = candidates(`${allowed} AND t.title LIKE ? ESCAPE '\\'`, `%${id}%`).filter((r) => r.title.trim() === raw);
    if (titled.length === 1) return whole(titled[0]);
    if (!titled.length) throw new ResolveError(`No task here has the id ${id}: ${gone}.`);
  }
  /**
   * "nº7" (or "#7") is the number the person sees in the app, which is not the
   * id: it counts within its list, starting at 1. It carries its own mark on
   * purpose — a bare "7" stays the id, and mixing the two up would point at
   * another task without warning, which is the worst way to fail here.
   */
  const number = parseNumberRef(raw);
  if (number != null) {
    let matching = candidates(`${allowed} AND t.list_number = ?`, number);
    // To mark one pending again, the one of them that is completed is the one meant.
    if (state === 'done' && matching.filter((r) => r.done).length === 1) matching = matching.filter((r) => r.done);
    if (matching.length === 1) return whole(matching[0]);
    if (matching.length > 1) {
      throw new ResolveError(
        `Several tasks have the number ${number}, one per list. Ask the user which list: `
        + `${matching.map((r) => `"${r.list_name}"`).join(', ')}.`,
      );
    }
    if (noneAtAll()) throw nothing();
    if (state === 'pending') {
      const done = candidates('AND t.done = 1 AND t.list_number = ?', number);
      if (done.length === 1) throw alreadyDone(whole(done[0]));
    }
    // As with steps (resolveSubtask): a number that matches nothing is said, not searched as text.
    throw new ResolveError(`No task has the number ${number}${listRef ? ' in that list' : ''}: ${gone}.`);
  }

  const title = (t) => t.title;
  const scored = (rows) => score(rows, raw, { getName: title, stopwords: STOPWORDS });
  const match = (rows) => whole(matchByName(rows, raw, { label: 'the task', getName: title, strict }));
  const first = state === 'done' ? completed() : candidates('AND t.done = 0');
  const top = scored(first)[0];
  // A clear match among the tasks preferred is it (or a question about a tie among them).
  if (top && isClear(top)) return match(first);
  if (state === 'pending') {
    // Not among those to do: if it is clearly one already completed, that is the answer.
    const done = completed();
    const doneTop = scored(done)[0];
    if (doneTop && isClear(doneTop) && (!top || doneTop.points > top.points)) throw alreadyDone(whole(doneTop.item));
    if (top) return match(first);
    if (!first.length) throw nothing();
    throw new ResolveError(`Can't find the task "${raw}" among those to do.`, first.map(title));
  }
  const others = state === 'done' ? candidates('AND t.done = 0') : completed();
  const otherTop = scored(others)[0];
  if (otherTop && isClear(otherTop)) return match(others);
  // Nothing clear anywhere: asked about (or, reading, the best guess) among all, the preferred first.
  if (top || otherTop) return match([...first, ...others]);
  if (!first.length && !others.length) throw nothing();
  if (state === 'done') {
    if (!first.length) throw new ResolveError(`There are no completed tasks${listRef ? ' in that list' : ''} to mark as pending.`);
    throw new ResolveError(`Can't find a completed task "${raw}".`, first.map(title));
  }
  return match(first.length ? first : others);
}


/* ------------------------------- due dates -------------------------------- */

/**
 * Turns a natural-language date into YYYY-MM-DD (suite-core dates.js), in
 * Spanish, English, French and German: today / tomorrow / the day after
 * tomorrow / yesterday, "in 3 days", "in 2 weeks", "in 1 month", weekdays
 * ("friday", "next friday", "vie") and dd/mm, dd/mm/yyyy (also with "-"),
 * dd.mm and dd.mm.yyyy. Without a year it is the next time that day comes
 * round. Today is the person's (suite-core time.js: the zone of the request). A date
 * that does not exist (31/02, 13.45, 2026-02-31) is not understood: it
 * throws, it never rolls over.
 */
export const parseDueDate = (value) => parseNaturalDate(value, { today: todayFor() });
