/**
 * Microsoft To Do, read in the browser and turned into Tasks' import bundle
 * (POST /api/import). To Do has no export of its own: the only way out is
 * Microsoft Graph, read with the person's token (delegated Tasks.Read), so
 * their tasks go from Microsoft to their browser and from there to Tasks.
 *
 *   readTodo()        reads Graph: the lists, every task of each (the done
 *                     ones too), their steps and what their attachments are.
 *   toBundle()        turns that into one bundle per list (the browser sends a
 *                     list per request, all with the same import_id) and the
 *                     report of what cannot come over. Pure: no network.
 *   readAttachment()  the bytes of one attachment, asked for later, one by one,
 *                     for the ones the server takes (images and PDFs).
 *
 * What Tasks has no place for goes into the notes when it can (a status, a
 * repeat said in words, the categories, a linked item), and is counted in the
 * report when it can't: list groups and My Day (Graph shows neither), start
 * dates, the flagged e-mails list, sharing.
 *
 * Nothing is imported but repeat.js, which imports nothing either: the tests
 * run this file in Node as it is.
 */
import {
  normalizeRepeat, firstOnOrAfter, nextAfter, RepeatError,
} from '../repeat.js';

export const SOURCE = 'microsoft-todo';
export const GRAPH = 'https://graph.microsoft.com/v1.0';
export const GROUP_NAME = 'Microsoft To Do'; // i18n-exempt: Microsoft's name for its app, the same in every language

/** Graph's limit per mailbox and app: four requests at a time. */
export const PARALLEL = 4;
/** The most times a request is tried while Graph is busy (429, 503, 504), and the longest wait before trying again. */
export const TRIES = 5;
export const MAX_WAIT_MS = 60_000;
const BUSY = new Set([429, 503, 504]);

/**
 * What one bundle carries at most (the contract's): the server cuts too, but the browser never sends more.
 * `attachment`: the files offered for upload are under this size.
 */
export const LIMITS = {
  name: 80, title: 500, notes: 10_000, steps: 100, step: 300, attachment: 10 * 1024 * 1024,
};

/** The files the server's attachments take (it reads their first bytes: server/suite/uploads.js). */
const UPLOADABLE = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf']);
const BY_EXTENSION = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf',
};

/**
 * The words this file writes into the notes, in English: the page passes its own, in the
 * person's language, with the same placeholders (the kit's t() fills `{name}` the same way).
 */
export const LABELS = {
  untitled: 'Untitled',
  status: 'Status: {status}',
  statuses: { inProgress: 'In progress', waitingOnOthers: 'Waiting on others', deferred: 'Deferred' }, // i18n-exempt: defaults, the page passes its own
  categories: 'Categories: {names}',
  link: 'Link: {link}',
  repeated: 'Repeated: {rule}',
  every: { day: 'every day', week: 'every week', month: 'every month', year: 'every year' },
  everyN: { day: 'every {n} days', week: 'every {n} weeks', month: 'every {n} months', year: 'every {n} years' },
  /** relativeMonthly: "every month on the second Tuesday". */
  onWeekday: '{every} on the {index} {days}',
  /** relativeYearly: "every year on the first Monday of March". */
  onWeekdayOf: '{every} on the {index} {days} of {month}',
  onDays: '{every} on {days}',
  onDay: '{every} on day {day}',
  onDayOf: '{every} on {month} {day}',
  until: '{rule}, until {date}',
  times: '{rule}, {n} times',
  index: { first: 'first', second: 'second', third: 'third', fourth: 'fourth', last: 'last' },
  weekdays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
  months: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  join: ', ',
};

/** Graph's weekdays as ISO ones: 1 Monday … 7 Sunday. */
const WEEKDAY = {
  monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6, sunday: 7,
};
const NOTED_STATUS = new Set(['inProgress', 'waitingOnOthers', 'deferred']);

/**
 * A Graph call that went wrong, with a message for the developer (the page says it in words of its
 * own). `code`: 'auth' (sign in again), 'throttled', 'network' or 'graph'.
 */
export class TodoError extends Error {
  constructor(message, { code = 'graph', status = null, graph = null } = {}) {
    super(message);
    this.name = 'TodoError';
    this.code = code;
    this.status = status;
    /** Graph's own code for it ("BadRequest", "ErrorItemNotFound"…), when it says one. */
    this.graph = graph;
  }
}

/* --------------------------------- refs ----------------------------------- */

/**
 * A stable ref from a Graph id, as the bundle wants them (/^[\w-]{8,64}$/): Graph's ids are long
 * and full of "=" and "/". The first 40 hex digits of its SHA-256, after "todo-".
 */
export async function refOf(id) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(id)));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `todo-${hex.slice(0, 40)}`;
}

/** An id for one import run, which every request of it shares. */
export function newImportId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/* ------------------------------- reading ---------------------------------- */

/** The zone this device is in ("Europe/Madrid"), or UTC. */
export function deviceZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** A wait that stops when `signal` aborts. */
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** At most `max` of the functions given running at a time; the rest wait their turn in order. */
function limiter(max) {
  let running = 0;
  const waiting = [];
  const next = () => {
    if (running >= max || !waiting.length) return;
    running += 1;
    const { job, resolve, reject } = waiting.shift();
    Promise.resolve().then(job).then(resolve, reject).finally(() => {
      running -= 1;
      next();
    });
  };
  return (job) => new Promise((resolve, reject) => {
    waiting.push({ job, resolve, reject });
    next();
  });
}

const backoff = (tried, cap) => Math.min(1000 * 2 ** (tried - 1), cap);

/** How long Graph asks to wait (Retry-After: seconds or a date), within the cap; doubling waits when it doesn't say. */
function retryAfter(res, tried, cap) {
  const header = res.headers?.get?.('retry-after');
  let ms = Number.NaN;
  if (header != null && String(header).trim() !== '') {
    const seconds = Number(header);
    ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  }
  if (!Number.isFinite(ms)) ms = backoff(tried, cap);
  return Math.min(Math.max(ms, 0), cap);
}

const segment = (id) => encodeURIComponent(String(id));

/**
 * Graph as this file asks it: with the person's token and zone, four requests at a time, the busy
 * answers tried again, and the pages of a collection followed to the end.
 */
function graphClient({
  token, fetch: fetchImpl = globalThis.fetch, base = GRAPH, timeZone = deviceZone(), signal = null,
  wait = pause, tries = TRIES, maxWait = MAX_WAIT_MS, parallel = PARALLEL,
}) {
  if (!token) throw new TodoError('There is no Microsoft token.', { code: 'auth' });
  const root = String(base).replace(/\/+$/, '');
  const origin = new URL(root).origin;
  const slot = limiter(parallel);

  const headers = async () => ({
    Authorization: `Bearer ${typeof token === 'function' ? await token() : token}`,
    // Dates come back in the person's zone, when Graph honours it (it doesn't always: dueDay).
    Prefer: `outlook.timezone="${timeZone}"`,
    Accept: 'application/json',
  });

  async function attempt(url) {
    for (let tried = 1; ; tried += 1) {
      signal?.throwIfAborted();
      let res;
      try {
        res = await fetchImpl(url, { method: 'GET', headers: await headers(), signal });
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        if (tried >= tries) throw new TodoError(`Microsoft Graph could not be reached: ${error?.message || error}`, { code: 'network' });
        await wait(backoff(tried, maxWait), signal);
        continue;
      }
      if (res.ok) {
        try {
          return await res.json();
        } catch {
          throw new TodoError('Microsoft Graph answered something that is not JSON.', { code: 'graph', status: res.status });
        }
      }
      if (BUSY.has(res.status) && tried < tries) {
        await wait(retryAfter(res, tried, maxWait), signal);
        continue;
      }
      const problem = (await res.json().catch(() => null))?.error;
      const said = problem?.message ? `: ${problem.message}` : '';
      if (res.status === 401) throw new TodoError(`Microsoft asks to sign in again${said}`, { code: 'auth', status: 401, graph: problem?.code });
      const code = BUSY.has(res.status) ? 'throttled' : 'graph';
      throw new TodoError(`Microsoft Graph answered ${res.status}${said}`, { code, status: res.status, graph: problem?.code });
    }
  }

  /** One answer of Graph, `path` under the base or a whole address of it. */
  const get = (path) => slot(() => attempt(path.startsWith('https://') || path.startsWith('http://') ? path : `${root}${path}`));

  /** Every item of a collection, page after page (`@odata.nextLink`). */
  async function all(path, first = null) {
    const items = [];
    let page = first ?? await get(path);
    for (;;) {
      items.push(...(Array.isArray(page?.value) ? page.value : []));
      const next = page?.['@odata.nextLink'];
      if (!next) return items;
      page = await get(sameOrigin(next));
    }
  }

  /** A next page is only followed on Graph's own address: the token goes nowhere else. */
  function sameOrigin(link) {
    let url = null;
    try {
      url = new URL(link, `${root}/`);
    } catch { /* below */ }
    if (!url || url.origin !== origin) throw new TodoError('Microsoft Graph sent a next page somewhere else.', { code: 'graph' });
    return url.href;
  }

  return { get, all, root };
}

/** Graph refusing the expand itself, and not anything else: then the steps are asked for task by task. */
const refusedExpand = (error) => error instanceof TodoError && error.code === 'graph' && [400, 501].includes(error.status);
const missing = (error) => error instanceof TodoError && error.status === 404;

/**
 * Everything of the person's To Do that the import needs, as Graph gives it:
 *
 *   { lists,                 GET /me/todo/lists (the flagged e-mails one too: toBundle counts it)
 *     tasksByList,           { listId: [todoTask…] }, every one, done or not
 *     stepsByTask,           { taskId: [checklistItem…] }, for every task but the flagged e-mails'
 *     attachmentsByTask,     { taskId: [{ id, name, contentType, size }] }, for those with hasAttachments
 *     attachmentsDenied }    how many tasks with attachments Graph wouldn't let be read
 *
 * Graph answers 401 to the attachments of a personal account's tasks with Tasks.Read, while the
 * lists, the tasks and their steps answer as they should (Microsoft Q&A, October 2026; its docs say
 * Tasks.Read is enough). A 401 or 403 there is not a session gone: those tasks come without their
 * attachments, counted in `attachmentsDenied`, and the rest is not asked for (it would only answer
 * the same). Asking for Tasks.ReadWrite would read them, but the import promises to read only.
 *
 * The steps come with the tasks (`$expand=checklistItems`); when Graph refuses that, or a task comes
 * without them, they are asked for task by task. `onProgress({ phase, done, total })` as it goes:
 * phases 'lists', 'tasks' (lists read), 'steps' (tasks asked one by one) and 'attachments'. Throws a
 * TodoError (code 'auth' on a 401), or the signal's reason when `signal` aborts.
 *
 * `wait(ms, signal)` and `tries` are only there for the tests.
 */
export async function readTodo({
  token, fetch, base = GRAPH, onProgress = () => {}, signal = null, timeZone = deviceZone(), wait, tries,
} = {}) {
  signal?.throwIfAborted();
  // Its own signal: when one request fails for good, the others stop too.
  const own = new AbortController();
  const stop = () => own.abort(signal.reason);
  signal?.addEventListener('abort', stop, { once: true });
  const progress = (phase, done, total) => onProgress?.({ phase, done, total });
  try {
    const graph = graphClient({ token, fetch, base, timeZone, signal: own.signal, wait, tries });
    const lists = await graph.all('/me/todo/lists');
    progress('lists', lists.length, lists.length);

    const tasksByList = {};
    const stepsByTask = {};
    const attachmentsByTask = {};
    let attachmentsDenied = 0;
    let denied = false;
    const askSteps = [];
    const askFiles = [];
    let expand = true;
    let listsRead = 0;
    progress('tasks', 0, lists.length);
    await Promise.all(lists.map(async (list) => {
      const path = `/me/todo/lists/${segment(list.id)}/tasks`;
      let tasks = null;
      try {
        if (expand) {
          try {
            tasks = await graph.all(`${path}?$expand=checklistItems`);
          } catch (error) {
            if (!refusedExpand(error)) throw error;
            expand = false;
          }
        }
        tasks ??= await graph.all(path);
      } catch (error) {
        // A list deleted while it was being read: it is not there any more.
        if (!missing(error)) throw error;
      }
      listsRead += 1;
      progress('tasks', listsRead, lists.length);
      if (!tasks) return;
      const flagged = list.wellknownListName === 'flaggedEmails';
      tasksByList[list.id] = await Promise.all(tasks.map(async (task) => {
        const { checklistItems, ...rest } = task;
        delete rest['checklistItems@odata.context'];
        delete rest['checklistItems@odata.nextLink'];
        if (flagged) return rest;
        if (Array.isArray(checklistItems)) {
          const more = task['checklistItems@odata.nextLink'];
          stepsByTask[task.id] = more ? await graph.all(null, { value: checklistItems, '@odata.nextLink': more }) : checklistItems;
        } else {
          askSteps.push({ list, task });
        }
        if (task.hasAttachments) askFiles.push({ list, task });
        return rest;
      }));
    }));

    const oneByOne = async (phase, jobs, run) => {
      let done = 0;
      progress(phase, 0, jobs.length);
      await Promise.all(jobs.map(async (job) => {
        try {
          await run(job);
        } catch (error) {
          // A task deleted while it was being read: nothing of it to bring.
          if (!missing(error)) throw error;
        }
        done += 1;
        progress(phase, done, jobs.length);
      }));
    };
    const taskPath = ({ list, task }) => `/me/todo/lists/${segment(list.id)}/tasks/${segment(task.id)}`;
    await oneByOne('steps', askSteps, async (job) => {
      // None, if the task is gone by then.
      stepsByTask[job.task.id] = [];
      stepsByTask[job.task.id] = await graph.all(`${taskPath(job)}/checklistItems`);
    });
    await oneByOne('attachments', askFiles, async (job) => {
      if (denied) {
        attachmentsDenied += 1;
        return;
      }
      let files;
      try {
        files = await graph.all(`${taskPath(job)}/attachments`);
      } catch (error) {
        if (!(error instanceof TodoError) || ![401, 403].includes(error.status)) throw error;
        denied = true;
        attachmentsDenied += 1;
        return;
      }
      // What they are, not their bytes (readAttachment, later, for the ones that go up).
      attachmentsByTask[job.task.id] = files.map(({ id, name, contentType, size }) => ({ id, name, contentType, size }));
    });
    return { lists, tasksByList, stepsByTask, attachmentsByTask, attachmentsDenied };
  } catch (error) {
    own.abort(error);
    if (signal?.aborted) throw signal.reason;
    throw error;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

/** Base64 as bytes. */
function bytesOf(base64) {
  const text = atob(String(base64 || '').replace(/\s+/g, ''));
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/** One attachment of a task with its bytes: `{ name, contentType, bytes }` (a Uint8Array). Throws as readTodo does. */
export async function readAttachment({
  token, fetch, base = GRAPH, listId, taskId, attachmentId, signal = null, timeZone = deviceZone(), wait, tries,
} = {}) {
  const graph = graphClient({ token, fetch, base, timeZone, signal, wait, tries });
  const file = await graph.get(`/me/todo/lists/${segment(listId)}/tasks/${segment(taskId)}/attachments/${segment(attachmentId)}`);
  return { name: file?.name ?? '', contentType: file?.contentType ?? 'application/octet-stream', bytes: bytesOf(file?.contentBytes) };
}

/* -------------------------------- times ----------------------------------- */

/** "2023-04-14T22:00:00.0000000", with or without a zone at the end: Graph's dates. */
const STAMP = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

/** A stamp read as it is written: its moment as if it were UTC (`wall`), its day, and its offset when it says one. */
function readStamp(text) {
  const m = STAMP.exec(String(text ?? '').trim());
  if (!m) return null;
  const [, y, mo, d, h = '0', mi = '0', s = '0', fraction = '', zone] = m;
  const wall = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), Number(`0.${fraction || 0}`) * 1000);
  if (!Number.isFinite(wall)) return null;
  let offset = null;
  if (zone) {
    const z = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
    offset = z ? (z[1] === '-' ? -1 : 1) * (Number(z[2]) * 60 + Number(z[3])) * 60_000 : 0;
  }
  return { wall, day: `${y}-${mo}-${d}`, midnight: wall % 86_400_000 === 0, offset };
}

const isDay = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value
  // Graph's "no date" is 0001-01-01 (a range with no end has it as its endDate).
  && value > '1900';

const UTC_NAMES = /^(?:utc|etc\/utc|etc\/gmt|gmt|z|coordinated universal time|tzone:\/\/microsoft\/utc)$/i;
const isUtc = (zone) => zone == null || zone === '' || UTC_NAMES.test(String(zone).trim());

/** One formatter per zone, made the first time a zone is asked for (null: a zone this runtime doesn't know). */
const formats = new Map();
function zoneFormat(zone) {
  if (!formats.has(zone)) {
    let format = null;
    try {
      format = new Intl.DateTimeFormat('en-US', {
        timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
      });
    } catch { /* not a zone */ }
    formats.set(zone, format);
  }
  return formats.get(zone);
}
export const knownZone = (zone) => typeof zone === 'string' && Boolean(zoneFormat(zone));

/** The wall time in `zone` at the moment `ms`, as if it were UTC. */
function wallIn(ms, zone) {
  const parts = Object.fromEntries(zoneFormat(zone).formatToParts(ms).map((p) => [p.type, p.value]));
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
}

/** The moment a wall time of `zone` is (summer time included). */
export function fromWall(wall, zone) {
  const offsetAt = (ms) => wallIn(ms, zone) - Math.floor(ms / 1000) * 1000;
  const guess = wall - offsetAt(wall);
  const again = wall - offsetAt(guess);
  return again === guess ? guess : again;
}

/** The day the moment `ms` falls on in `zone`. */
export const dayIn = (ms, zone) => new Date(wallIn(ms, zone)).toISOString().slice(0, 10);

/** A moment as the bundle writes them: "2026-11-20T10:00:00Z". */
export const instant = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');

/**
 * The moment of a Graph dateTimeTimeZone, in UTC. Its zone is UTC, a zone this runtime knows, or
 * one it doesn't (Windows names, "W. Europe Standard Time"): Graph answers in the zone it was asked
 * for in its own words, so an unknown one is read as the person's.
 */
function momentOf(value, zone) {
  const stamp = readStamp(value?.dateTime);
  if (!stamp) return null;
  if (stamp.offset != null) return instant(stamp.wall - stamp.offset);
  if (isUtc(value.timeZone)) return instant(stamp.wall);
  return instant(fromWall(stamp.wall, knownZone(value.timeZone) ? value.timeZone : zone));
}

/**
 * The day a task is due, in the person's zone. To Do's due dates are days, kept as their midnight
 * in the zone of whoever set them. Graph often ignores the zone it was asked for and answers in
 * UTC: the 15th of April set in Madrid comes as "2023-04-14T22:00:00", UTC, so a UTC one is moved
 * to the person's zone. One already in a zone is its day as written. One at midnight UTC is a day
 * already (some clients write the day itself), which moved west would fall on the day before.
 */
function dueDay(value, zone) {
  const stamp = readStamp(value?.dateTime);
  if (!stamp) return null;
  if (stamp.offset != null) return dayIn(stamp.wall - stamp.offset, zone);
  if (!isUtc(value.timeZone) || stamp.midnight) return stamp.day;
  return dayIn(stamp.wall, zone);
}

/** A plain stamp with its zone (createdDateTime: "2020-08-18T22:10:12.9726325Z"), in UTC. */
function createdOf(text) {
  const stamp = readStamp(text);
  return stamp ? instant(stamp.wall - (stamp.offset ?? 0)) : null;
}

/* ------------------------------- repeats ---------------------------------- */

/** The most occurrences walked to find the last day of a numbered series; past it, the series has no end. */
const MAX_WALK = 10_000;

/** Graph's pattern as one of our rules, before normalizeRepeat; null for what ours can't say ("the second Tuesday"). */
function ruleOf(pattern) {
  const interval = Number(pattern?.interval) || 1;
  const day = Number(pattern?.dayOfMonth) > 0 ? { day: Number(pattern.dayOfMonth) } : {};
  switch (pattern?.type) {
    case 'daily': return { every: 'day', interval };
    case 'weekly': return {
      every: 'week', interval, days: (pattern.daysOfWeek || []).map((d) => WEEKDAY[String(d).toLowerCase()]).filter(Boolean),
    };
    case 'absoluteMonthly': return { every: 'month', interval, ...day };
    case 'absoluteYearly': return { every: 'year', interval, ...day, ...(Number(pattern.month) > 0 ? { month: Number(pattern.month) } : {}) };
    default: return null;
  }
}

/** The last day of a range: its endDate, or, numbered, the day its last occurrence falls on, counted from `from`. */
function lastDayOf(rule, range, from) {
  if (range?.type === 'endDate') return isDay(range.endDate) ? range.endDate : null;
  if (range?.type !== 'numbered') return null;
  const count = Number(range.numberOfOccurrences);
  if (!Number.isInteger(count) || count < 1 || count > MAX_WALK) return null;
  let day = firstOnOrAfter(rule, from);
  for (let i = 1; day && i < count; i += 1) day = nextAfter(rule, day);
  return day;
}

/**
 * The rule of a task that repeats and the day it is due: To Do's own when it has one, else the
 * first day of the rule from the series' start (a rule needs a due date), else from `today`.
 * Null when ours can't say it.
 */
function repeatOf(recurrence, due, today) {
  const raw = ruleOf(recurrence.pattern);
  if (!raw) return null;
  const range = recurrence.range || {};
  const start = isDay(range.startDate) ? range.startDate : null;
  const anchor = due || start || today;
  try {
    let rule = normalizeRepeat(raw, anchor);
    const day = due || firstOnOrAfter(rule, anchor) || anchor;
    const until = lastDayOf(rule, range, start || day);
    if (until) rule = normalizeRepeat({ ...rule, until }, day);
    return { rule, due: day };
  } catch (error) {
    if (error instanceof RepeatError) return null;
    throw error;
  }
}

export const fill = (template, vars) => String(template).replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));

/** A repeat ours can't keep, in words, for the notes: "Repeated: every month on the second Tuesday, until 2027-06-30". */
function describeRecurrence(recurrence, words) {
  const pattern = recurrence.pattern || {};
  const range = recurrence.range || {};
  const n = Number(pattern.interval) || 1;
  const unit = {
    daily: 'day', weekly: 'week', absoluteMonthly: 'month', relativeMonthly: 'month', absoluteYearly: 'year', relativeYearly: 'year',
  }[pattern.type] || 'day';
  const every = n === 1 ? words.every[unit] : fill(words.everyN[unit], { n });
  const days = (pattern.daysOfWeek || []).map((d) => words.weekdays[WEEKDAY[String(d).toLowerCase()] - 1]).filter(Boolean).join(words.join);
  const month = words.months[Number(pattern.month) - 1];
  const index = words.index[pattern.index] ?? pattern.index ?? words.index.first;
  let rule = every;
  if (pattern.type === 'relativeMonthly' && days) rule = fill(words.onWeekday, { every, index, days });
  else if (pattern.type === 'relativeYearly' && days && month) rule = fill(words.onWeekdayOf, { every, index, days, month });
  else if (pattern.type === 'weekly' && days) rule = fill(words.onDays, { every, days });
  else if (pattern.type === 'absoluteMonthly' && pattern.dayOfMonth) rule = fill(words.onDay, { every, day: pattern.dayOfMonth });
  else if (pattern.type === 'absoluteYearly' && pattern.dayOfMonth && month) rule = fill(words.onDayOf, { every, day: pattern.dayOfMonth, month });
  if (range.type === 'endDate' && isDay(range.endDate)) rule = fill(words.until, { rule, date: range.endDate });
  else if (range.type === 'numbered' && Number(range.numberOfOccurrences) > 0) rule = fill(words.times, { rule, n: Number(range.numberOfOccurrences) });
  return fill(words.repeated, { rule });
}

/* ------------------------------ HTML notes -------------------------------- */

const ENTITIES = Object.assign(Object.create(null), {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '', ensp: ' ', emsp: ' ', thinsp: ' ',
  zwj: '‍', zwnj: '‌', lrm: '', rlm: '', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’',
  sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›', bull: '•',
  middot: '·', copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', yen: '¥', cent: '¢', deg: '°', plusmn: '±',
  times: '×', divide: '÷', iexcl: '¡', iquest: '¿', ordf: 'ª', ordm: 'º', sect: '§', para: '¶', micro: 'µ',
  szlig: 'ß', aelig: 'æ', AElig: 'Æ', oelig: 'œ', OElig: 'Œ', oslash: 'ø', Oslash: 'Ø', eth: 'ð', ETH: 'Ð',
  thorn: 'þ', THORN: 'Þ', frac12: '½', frac14: '¼', frac34: '¾', sup1: '¹', sup2: '²', sup3: '³',
  larr: '←', rarr: '→', uarr: '↑', darr: '↓',
});
/** The accented letters by their names (&aacute;, &Ntilde;, &uuml;…): the letter and its mark, composed. */
const MARK = {
  grave: '̀', acute: '́', circ: '̂', tilde: '̃', uml: '̈', ring: '̊', cedil: '̧',
};

function entity(name) {
  if (name in ENTITIES) return ENTITIES[name];
  const accented = /^([a-zA-Z])(grave|acute|circ|tilde|uml|ring|cedil)$/.exec(name);
  if (!accented) return null;
  const letter = `${accented[1]}${MARK[accented[2]]}`.normalize('NFC');
  return letter.length === 1 ? letter : null;
}

/** HTML's entities as the characters they are; an unknown one stays as written. */
export function decodeEntities(text) {
  return String(text).replace(/&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([a-zA-Z][a-zA-Z\d]{1,31}));/g, (match, dec, hex, name) => {
    if (name) return entity(name) ?? match;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '�';
    return String.fromCodePoint(code);
  });
}

/** What never shows: the head (Outlook's style block), scripts, styles. */
const HIDDEN = /<(head|style|script|title|template|noscript|xml)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const TOKEN = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<\?[^>]*>|<(\/?)([a-zA-Z][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+|</g;
const PARAGRAPHS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'table', 'hr', 'dl', 'figure', 'center', 'address']);
const LINES = new Set(['div', 'section', 'article', 'header', 'footer', 'nav', 'aside', 'main', 'tr', 'dt', 'dd', 'caption', 'figcaption', 'form', 'fieldset', 'body']);
const EMPHASIS = { b: '**', strong: '**', i: '*', em: '*' };

const attribute = (attrs, name) => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs || '');
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3]).trim() : null;
};
/**
 * An address as the notes show it: with its spaces and brackets escaped, so that the notes'
 * linkify takes all of it, and none of it, as the link ("text (https://…)").
 */
const escapeHref = (href) => href.replace(/\s/g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');

/** A link's address when it may be one (web or mail), escaped as escapeHref does. */
const hrefOf = (attrs) => {
  const href = attribute(attrs, 'href');
  if (!href || !/^(?:https?:\/\/|mailto:)/i.test(href)) return null;
  return escapeHref(href);
};

/** A link as plain text: its words, then its address in brackets; the address alone when they are the same. */
function linkText(text, href) {
  const address = href.replace(/^mailto:/i, '');
  if (!text || text === href || text === address || `${text}/` === href) return text || address;
  return `${text} (${address})`;
}

/**
 * An HTML body (Outlook's, mostly) as the text the notes keep. They make a bare address a link
 * but read no Markdown links, so: paragraphs and line breaks, links as "text (https://…)", lists
 * (- and 1.), and **bold** and *italic* as their marks. The rest is only its text.
 */
export function htmlToMarkdown(html) {
  const source = String(html ?? '').replace(HIDDEN, ' ');
  let out = '';
  let fresh = true; // at the start of a line: its leading spaces go
  let itemAt = -1; // where the last list item's mark ended
  let pre = 0;
  const lists = [];
  const marks = [];
  let link = null;

  const trimEnd = () => {
    out = out.replace(/[ \t ]+$/, '');
  };
  const breakLine = (count) => {
    if (out.length === itemAt) return;
    trimEnd();
    if (!out) return;
    const have = /\n*$/.exec(out)[0].length;
    if (have < count) out += '\n'.repeat(count - have);
    fresh = true;
  };
  const write = (text) => {
    if (pre) {
      out += text;
      fresh = text.endsWith('\n');
      return;
    }
    let s = text;
    if (fresh) s = s.replace(/^[  ]+/, '');
    else if (out.endsWith(' ')) s = s.replace(/^ +/, '');
    if (!s) return;
    out += s;
    fresh = false;
  };
  const closeMark = (name) => {
    const at = marks.findLastIndex((m) => m.name === name);
    if (at < 0) return;
    const [mark] = marks.splice(at, 1);
    if (!mark.mark) return;
    const inner = out.slice(mark.at + mark.mark.length);
    if (!inner.trim()) {
      out = out.slice(0, mark.at) + inner;
      return;
    }
    // "** bold **" isn't bold in Markdown: the spaces go outside the marks.
    const lead = /^\s*/.exec(inner)[0];
    const trail = /\s*$/.exec(inner)[0];
    out = `${out.slice(0, mark.at)}${lead}${mark.mark}${inner.trim()}${mark.mark}${trail}`;
  };
  const closeLink = () => {
    const { href, at } = link;
    link = null;
    if (!href) return;
    const inner = out.slice(at);
    const text = inner.trim();
    const lead = /^\s*/.exec(inner)[0];
    const trail = text ? /\s*$/.exec(inner)[0] : '';
    out = `${out.slice(0, at)}${text ? lead : ''}${linkText(text, href)}${trail}`;
    fresh = false;
  };

  for (const [token, closing, rawName, attrs] of source.matchAll(TOKEN)) {
    if (rawName === undefined) {
      if (/^<[!?]/.test(token)) continue;
      write(decodeEntities(pre ? token.replace(/\r\n?/g, '\n') : token.replace(/[\t\n\r\f ]+/g, ' ')));
      continue;
    }
    const name = rawName.toLowerCase();
    if (name === 'br') {
      trimEnd();
      out += '\n';
      fresh = true;
    } else if (name === 'ul' || name === 'ol') {
      breakLine(1);
      if (closing) lists.pop();
      else lists.push({ ordered: name === 'ol', n: (Number(attribute(attrs, 'start')) || 1) - 1 });
    } else if (name === 'li') {
      breakLine(1);
      if (closing) continue;
      // An empty item before this one leaves no mark of its own.
      if (out.length === itemAt) out = out.slice(0, out.lastIndexOf('\n') + 1);
      const list = lists.at(-1);
      if (list) list.n += 1;
      const indent = lists.slice(0, -1).reduce((sum, l) => sum + (l.ordered ? 3 : 2), 0);
      out += `${' '.repeat(indent)}${list?.ordered ? `${list.n}. ` : '- '}`;
      itemAt = out.length;
      fresh = true;
    } else if (EMPHASIS[name]) {
      if (closing) closeMark(name);
      else {
        const mark = EMPHASIS[name];
        // Bold inside bold is bold: once.
        const open = marks.some((m) => m.mark === mark);
        marks.push({ name, mark: open ? null : mark, at: out.length });
        if (!open) out += mark;
      }
    } else if (name === 'a') {
      if (closing && link) closeLink();
      else if (!closing && !link) link = { href: hrefOf(attrs), at: out.length };
    } else if (name === 'td' || name === 'th') {
      if (closing) write(' ');
    } else if (PARAGRAPHS.has(name)) {
      breakLine(lists.length ? 1 : 2);
      if (name === 'pre') pre = Math.max(0, pre + (closing ? -1 : 1));
    } else if (LINES.has(name)) {
      breakLine(1);
    }
    // Anything else (span, font, u, img, o:p…) is only its text.
  }
  if (link) closeLink();
  for (let i = marks.length - 1; i >= 0; i -= 1) {
    const { mark, at } = marks[i];
    if (mark) out = out.slice(0, at) + out.slice(at + mark.length);
  }
  return out.replace(/ /g, ' ').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}

/* ------------------------------- the bundle ------------------------------- */

/** `text` in at most `max` characters, with an ellipsis when cut (and never half an emoji). */
export function cut(text, max) {
  if (text.length <= max) return text;
  let end = max - 1;
  if (/[\ud800-\udbff]/.test(text[end - 1])) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
}

export const clean = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** An emoji at the start of a name: one, with its skin tone, its joined parts, a flag or a keycap. */
const LEADING_EMOJI = /^(?:\p{Regional_Indicator}{2}|[#*0-9]️?⃣|(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}️)(?:\p{Emoji_Modifier}|️|[\u{e0020}-\u{e007f}])*(?:‍\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|️)*)*)/u;

/** A list's name and icon: To Do keeps a list's emoji as the start of its name ("🛒 Shopping"). */
export function nameAndIcon(displayName, words) {
  const name = clean(displayName) || words.untitled;
  const emoji = LEADING_EMOJI.exec(name)?.[0] ?? null;
  const rest = emoji ? name.slice(emoji.length).trim() : name;
  return { name: cut(rest || name, LIMITS.name), icon: emoji };
}

/**
 * A text body as the notes keep it. Graph gives a formatted note as Outlook's own text, which
 * writes a link as "words<https://…>" and a list item as "  *   item" or "  1.  item": those
 * become "words (https://…)", "- item" and "1. item". The rest stays as it was typed.
 */
export function plainBody(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/(\S?)<((?:https?:\/\/|mailto:)[^<>\s]+)>/gi, (match, before, href, at, all) => {
      const address = href.replace(/^mailto:/i, '');
      // "https://a.com<https://a.com/>": the address was its own words.
      const word = /\S*$/.exec(all.slice(0, at + before.length))[0];
      if (word && (word === href || word === address || `${word}/` === href)) return before;
      return `${before}${before ? ' ' : ''}(${escapeHref(address)})`;
    })
    .replace(/^([ \t ]+)\*[ \t ]+/gm, (match, lead) => `${' '.repeat(Math.max(0, lead.length - 2))}- `)
    .replace(/^([ \t ]+)(\d+)\.[ \t ]{2,}/gm, (match, lead, n) => `${' '.repeat(Math.max(0, lead.length - 2))}${n}. `)
    .trim();
}

/** The body of a task as notes: text as plainBody leaves it, HTML through htmlToMarkdown. */
function bodyOf(body) {
  const content = String(body?.content ?? '');
  const text = String(body?.contentType ?? '').toLowerCase() === 'html'
    ? htmlToMarkdown(content)
    : plainBody(content);
  return text || null;
}

/** The notes: the body, then the lines added here, which always fit (the body is what is cut). */
export function notesOf(body, lines) {
  const tail = lines.join('\n');
  if (!tail) return body ? cut(body, LIMITS.notes) : null;
  if (!body) return cut(tail, LIMITS.notes);
  const room = LIMITS.notes - tail.length - 2;
  return room < 1 ? cut(`${body}\n\n${tail}`, LIMITS.notes) : `${cut(body, room)}\n\n${tail}`;
}

const stampMs = (text) => {
  const stamp = readStamp(text);
  return stamp ? stamp.wall - (stamp.offset ?? 0) : Number.POSITIVE_INFINITY;
};

/** A task's steps: in the order they were made (Graph gives them no order of their own), at most LIMITS.steps. */
function stepsOf(items) {
  return (items || [])
    .map((item, at) => ({ item, at, made: stampMs(item?.createdDateTime) }))
    .sort((a, b) => (a.made - b.made) || (a.at - b.at))
    .map(({ item }) => ({ title: cut(clean(item.displayName), LIMITS.step), done: item.isChecked === true }))
    .filter((step) => step.title)
    .slice(0, LIMITS.steps);
}

/** An attachment the server takes: an image or a PDF, under the size. */
function uploadable(file) {
  let type = String(file?.contentType ?? '').split(';')[0].trim().toLowerCase();
  if (!type || type === 'application/octet-stream') type = BY_EXTENSION[/\.([a-z0-9]+)$/i.exec(file?.name ?? '')?.[1]?.toLowerCase()] ?? type;
  return UPLOADABLE.has(type) && !(Number(file?.size) >= LIMITS.attachment);
}

/** A linked item's line: "Its name (https://…)", or the address alone. */
function linkOf(resource) {
  const url = String(resource?.webUrl ?? '').trim();
  if (!/^https?:\/\//i.test(url)) return null;
  return linkText(clean(resource.displayName || resource.applicationName), escapeHref(url));
}

/**
 * What readTodo read, as the bundles POST /api/import takes, one per list (all with the same
 * `import_id`), and what cannot come over:
 *
 *   { bundles: [{ source, import_id, dry_run: false, group: { name }, lists: [one list] }],
 *     report: { lists, tasks, steps, done, attachments: { images, other: [{ name, task }], denied },
 *               lost: { groups: true, myDay, categories, startDates, flaggedEmails, shared,
 *                       unsupportedRepeat, statusNoted } },
 *     uploads: [{ list, task, listId, taskId, attachmentId, name, contentType, size }] }
 *
 * `uploads` are the attachments to send once the server has answered with the new tasks' ids
 * (matched by `task`, their ref): images and PDFs under 10 MB, read with readAttachment.
 * `report.attachments.images` counts them, `other` names the rest. My Day is not in Graph, so
 * `lost.myDay` stays 0: the page says it is lost, as it says of the groups.
 *
 * `timeZone` is the person's (the one readTodo asked Graph for), `now` today's moment, `labels`
 * the words of the notes (LABELS), `importId` the run's id (a new one by default). Only refOf's
 * hashing makes it async; it reads nothing and changes nothing it is given.
 */
export async function toBundle({
  lists = [], tasksByList = {}, stepsByTask = {}, attachmentsByTask = {}, attachmentsDenied = 0, timeZone = deviceZone(), now = Date.now(),
  groupName = GROUP_NAME, importId = newImportId(), labels = {},
} = {}) {
  const words = { ...LABELS, ...labels };
  const zone = knownZone(timeZone) ? timeZone : 'UTC';
  const today = dayIn(new Date(now).getTime(), zone);
  const lost = {
    groups: true, myDay: 0, categories: 0, startDates: 0, flaggedEmails: 0, shared: 0, unsupportedRepeat: 0, statusNoted: 0,
  };
  const report = {
    // `denied`: tasks whose attachments Graph wouldn't let be read (readTodo attachmentsDenied).
    lists: 0, tasks: 0, steps: 0, done: 0, attachments: { images: 0, other: [], denied: Math.max(0, Number(attachmentsDenied) || 0) }, lost,
  };
  const bundles = [];
  const uploads = [];

  for (const list of lists) {
    const tasks = tasksByList[list.id] || [];
    // The flagged e-mails are Outlook's, not tasks someone wrote: left in Outlook, and counted.
    if (list.wellknownListName === 'flaggedEmails') {
      lost.flaggedEmails += tasks.length;
      continue;
    }
    if (list.isShared) lost.shared += 1;
    const listRef = await refOf(list.id);
    const converted = [];
    for (const task of tasks) {
      const ref = await refOf(task.id);
      const title = cut(clean(task.title), LIMITS.title) || words.untitled;
      const done = task.status === 'completed';
      const lines = [];
      if (NOTED_STATUS.has(task.status)) {
        lost.statusNoted += 1;
        lines.push(fill(words.status, { status: words.statuses[task.status] ?? task.status }));
      }
      let due = dueDay(task.dueDateTime, zone);
      let repeat = null;
      // A done one's next is a task of its own in To Do (imported with it): the done one repeats no more.
      if (!done && task.recurrence?.pattern) {
        const made = repeatOf(task.recurrence, due, today);
        if (made) {
          repeat = made.rule;
          due = made.due;
        } else {
          lost.unsupportedRepeat += 1;
          lines.push(describeRecurrence(task.recurrence, words));
        }
      }
      const categories = (Array.isArray(task.categories) ? task.categories : []).map(clean).filter(Boolean);
      if (categories.length) {
        lost.categories += 1;
        lines.push(fill(words.categories, { names: categories.join(words.join) }));
      }
      for (const resource of Array.isArray(task.linkedResources) ? task.linkedResources : []) {
        const line = linkOf(resource);
        if (line) lines.push(fill(words.link, { link: line }));
      }
      if (readStamp(task.startDateTime?.dateTime)) lost.startDates += 1;

      const steps = stepsOf(stepsByTask[task.id]);
      for (const file of attachmentsByTask[task.id] || []) {
        if (uploadable(file)) {
          report.attachments.images += 1;
          uploads.push({
            list: listRef, task: ref, listId: list.id, taskId: task.id, attachmentId: file.id,
            name: file.name ?? '', contentType: file.contentType ?? null, size: Number(file.size) || 0,
          });
        } else {
          report.attachments.other.push({ name: file.name ?? '', task: title });
        }
      }

      converted.push({
        ref,
        title,
        notes: notesOf(bodyOf(task.body), lines),
        done,
        completed_at: done ? momentOf(task.completedDateTime, zone) : null,
        created_at: createdOf(task.createdDateTime),
        due_date: due,
        remind_at: task.isReminderOn ? momentOf(task.reminderDateTime, zone) : null,
        important: task.importance === 'high',
        priority: 'none',
        repeat,
        steps,
      });
      report.tasks += 1;
      report.steps += steps.length;
      if (done) report.done += 1;
    }
    bundles.push({
      source: SOURCE,
      import_id: importId,
      dry_run: false,
      group: { name: groupName },
      lists: [{ ref: listRef, ...nameAndIcon(list.displayName, words), tasks: converted }],
    });
    report.lists += 1;
  }
  return { bundles, report, uploads };
}
