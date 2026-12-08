/**
 * The device's copy kept up to date while Tasks is not on screen. In Cronum
 * Work's shell Tasks may never be mounted in the page, or be mounted in a
 * window that is paused: either way it hears no live notice, its copy
 * (offline.js) grows old, and opened later without signal it showed old lists,
 * and what was ticked from them collided with what had changed. The shell calls
 * `refreshDevice` for every module not on screen: once idle after starting,
 * back in the foreground, when the signal returns, and with the module's live
 * notices while it is hidden.
 *
 * First what Tasks left in its queue goes up (offline.js sendLeft): only the
 * module on screen is mounted, and ticks made without a signal and then left
 * for another module waited until Tasks was opened again on that device. Then
 * only the copy is written (offline.js updateCopy): nothing is drawn and the
 * mounted Tasks' state is never touched (a paused one reloads by itself when it
 * is shown again), but for a task made offline that went up, whose id it hears.
 * The requests are the kit's own, not Tasks' client (api.js): that one tells
 * the mounted app whether there is signal, which redraws it, and an app put
 * away still believing the signal gone would never ask at all.
 *
 * Inside Cronum Work's app on a phone the same calls give the app the reminders
 * it rings and the number on its icon (phone.js), whatever the copy holds: on
 * screen, Tasks gives them itself as its tasks change, but the app opens on any
 * module, and with Notes or Projects open nothing renewed them:
 * a reminder done or moved on the computer rang anyway, and one set
 * there never reached the phone until Tasks was opened.
 */
import { api } from '../suite/api.js';
import { PATIENCE_MS } from './api.js';
import {
  readCopy, updateCopy, freshMirror, rememberedUser, sendLeft, withCounts, COPY_DONE_DAYS,
} from './offline.js';
import { syncPhone } from './phone.js';

/** The most lists one call asks for, one after another. */
export const FRESH_LISTS = 25;

/** Where the next call without notices starts, when there are more lists than it asks for. */
let turn = 0;

const ask = (path) => api.get(path, { patience: PATIENCE_MS });

/**
 * A change of Tasks' queue as Tasks sends it (api.js request): the time it was made as `client_ts`
 * unless it goes without one (`ts` null), its id as the Idempotency-Key.
 */
export function sendDirect(method, path, body, ts, key) {
  let route = path;
  let payload = body;
  if (ts != null) {
    if (method === 'DELETE') route += `${path.includes('?') ? '&' : '?'}client_ts=${ts}`;
    else payload = { ...(body || {}), client_ts: ts };
  }
  return api.write(method, route, payload, { key, patience: PATIENCE_MS });
}

const listIds = (workspace) => [...(workspace?.lists || []), ...(workspace?.shared_lists || [])]
  .map((list) => list.id).filter(Number.isInteger);

/**
 * The lists to ask for, of those the person sees now (`visible`): every one the
 * copy keeps, and after them any it doesn't keep yet (as the start fetches them
 * all, prefetchAll), with no notices; with them, those they name. Never more
 * than FRESH_LISTS: with more, each call without notices goes on where the last
 * one stopped.
 */
export function freshLists(visible, kept, events = null) {
  if (events) {
    const named = new Set(events.map((e) => e?.data?.list_id).filter(Number.isInteger));
    return visible.filter((id) => named.has(id)).slice(0, FRESH_LISTS);
  }
  const keeps = new Set(Object.keys(kept).map(Number));
  const all = [...visible.filter((id) => keeps.has(id)), ...visible.filter((id) => !keeps.has(id))];
  if (all.length <= FRESH_LISTS) return all;
  const from = turn % all.length;
  turn = from + FRESH_LISTS;
  return [...all, ...all].slice(from, from + FRESH_LISTS);
}

/** Whether the copy is `user`'s: the workspace it keeps is theirs, and nobody else was signed in here since. */
function theirs(workspace, user) {
  const kept = rememberedUser();
  return workspace?.user?.id != null && Number(workspace.user.id) === Number(user.id)
    && (!kept || Number(kept.id) === Number(user.id));
}

/** A notice that changes only tasks, not a list, its sharing or a group (main.js refreshFor reads them so too). */
const ofTasks = (event) => !['list', 'share', 'group'].includes(event?.data?.type);

/** One call at a time: two at once would ask the same and write over each other. */
let running = Promise.resolve();

/**
 * Brings the copy on this device up to date while Tasks is not on screen
 * (Cronum Work's shell calls it for a module that is not, mounted and paused or
 * never mounted). `user`: who is signed in (the host's `/api/auth/me`); a copy
 * that is someone else's, or nobody's, is left as it is, never wiped. `events`:
 * the live notices since the last call (`[{ event, id, data }]`, connectLive's),
 * or null for everything the copy keeps. The workspace and at most FRESH_LISTS
 * lists, one after another; nothing without signal. Before them, what `user`
 * left in Tasks' queue on this device, what goes cleanly. A task with a change still
 * waiting to go up is kept as the person left it. Errors (no network halfway, a
 * session gone) are thrown, for the shell to catch. In Cronum Work's app, the
 * phone's reminders and badge too (`toPhone`), not waited for.
 * @param {object} [options.local]  the device's storage, when Tasks wasn't started (tests)
 * @param {Function} [options.send]  how a change goes (tests): sendDirect
 * → the ids of the lists written.
 */
export function refreshDevice({ user, events = null, local = null, send = sendDirect } = {}) {
  toPhone({ user, events }).catch(() => {});
  const call = running.then(() => refresh({ user, events, local, send }));
  running = call.catch(() => {});
  return call;
}

/**
 * The reminders and the badge to the app (phone.js), for whoever is signed in,
 * with everything or with notices that may change them (a link's never does);
 * outside the app, nothing. → once given, or not.
 */
export function toPhone({ user, events = null }) {
  if (user?.id == null || (events && !events.some((e) => e?.event !== 'links'))) return Promise.resolve();
  return syncPhone({ get: ask });
}

async function refresh({ user, events, local, send }) {
  if (globalThis.navigator?.onLine === false || user?.id == null) return [];
  // What waits goes before the copy is read from the server: what went up is then in it, and
  // what didn't stays as the person left it (freshMirror). A failure of it leaves the queue as it was.
  await sendLeft({ user, sender: send, local }).catch(() => {});
  // A link of a task changed (Cronum Work): the copy doesn't keep them.
  const notices = events && events.filter((e) => e?.event !== 'links');
  if (notices && !notices.length) return [];
  const copy = await readCopy({ local });
  if (!theirs(copy.workspace, user)) return [];

  // Notices of tasks alone change only the counters of the workspace: those, into the one the copy
  // keeps (GET /api/counts), not the whole bootstrap; anything else, or a list come or gone, the whole.
  const workspace = (notices && notices.every(ofTasks) && withCounts(copy.workspace, await ask('/api/counts')))
    || await ask('/api/bootstrap');
  if (Number(workspace?.user?.id) !== Number(user.id)) return [];
  const fresh = {};
  let stopped = null;
  for (const id of freshLists(listIds(workspace), copy.mirror, notices)) {
    try {
      // Of the completed, only what the copy keeps (freshMirror drops the rest).
      fresh[id] = await ask(`/api/lists/${id}/tasks?include_done=true&done_days=${COPY_DONE_DAYS}`);
    } catch (err) {
      // Gone since the workspace was read (deleted, no longer shared): the others still count.
      if (err?.status === 404) continue;
      // The signal gone halfway: what came is written all the same, and the shell hears why it stopped.
      stopped = err;
      break;
    }
  }
  // Asked again as it is now: someone else may have signed in here meanwhile.
  const written = await updateCopy(({ workspace: now, mirror, pending }) => (theirs(now, user)
    ? { workspace, mirror: freshMirror(mirror, fresh, pending) }
    : null), { local });
  if (stopped) throw stopped;
  return written ? Object.keys(fresh).map(Number) : [];
}
