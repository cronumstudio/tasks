/**
 * Tasks as a module: what its server hands createApp(), and its own jobs, for
 * index.js to start Tasks on its own and for a host (suite-core host.js) to
 * mount it at its own path, beside other apps of the suite. Importing it
 * creates Tasks' services (platform.js): on its own, its database; inside a
 * host that is loading it, the host's, with Tasks' tables in it.
 *
 * Tasks adds to the suite its routes (api.js), its tools (mcp.js), how the
 * browser sees an account (selfUser), a note of every change and its own
 * clean-ups and reminders.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { suite } from './platform.js';
import { api } from './api.js';
import { INSTRUCTIONS, tools, describeError, brief, recordChange } from './mcp.js';
import { prompts } from './mcp-prompts.js';
import { selfUser, TASKS_PREFS } from './store.js';
import { purgeStaleMyDay, sweep as sweepPlans, deleteAttachmentsOfLists, handOverSharedLists } from './store.js';
import { all } from './db.js';
import { publish } from './events.js';
import { sweepOrphanAttachments } from './attachments.js';
import { startReminders } from './reminders.js';
import { flushPending } from './notify.js';
import { TASKS_DATA } from './portable.js';
import { APP_VERSION } from './version.js';
import { cards } from './cards.js';
import { calendar } from './calendar.js';
import { day } from './day.js';
import { storageOf, storageAll } from './attachments.js';
import { usageOf, usageAll } from './usage.js';
import { metrics } from './metrics.js';
import { sampleData } from './sample-data.js';
import { STANDING, STANDING_MORE, SITE } from '../public/js/standing.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(HERE, '..', 'public');

const HOUR = 3600 * 1000;

/**
 * A note of every change: what, who and when.
 *
 * A subtask once turned up unticked without anyone touching it, and nothing
 * could be found out: subtasks keep neither author nor date, and only errors
 * were written here. Without a trail there is no diagnosis, only theories.
 *
 * Only writes are noted. Reads never stop —the live channel, the refresh every
 * fifteen seconds— and would drown exactly what is being looked for. Docker
 * keeps 30 MB, rotating: weeks of normal use.
 *
 * On purpose, NOT the content: no titles, no notes, no passwords. Only the
 * path. A log is no place for what people write. The suite's own routes
 * (signing in, the admin's) go to its audit log instead.
 */
function withChangeLog(router) {
  const match = router.match.bind(router);
  return {
    ...router,
    match(method, pathname) {
      const found = match(method, pathname);
      if (!found?.handler) return found;
      const write = method !== 'GET' && method !== 'HEAD';
      return {
        ...found,
        handler(ctx) {
          if (write) {
            const who = ctx.user ? `${ctx.user.username}#${ctx.user.id}` : 'anonymous';
            console.log(`[change] ${new Date().toISOString()} ${who} ${method} ${pathname}`);
          }
          return found.handler(ctx);
        },
      };
    },
  };
}

// An account that goes (deleted in the suite's /admin panel, or at its owner's
// request once its days are over) first hands its shared lists to the people
// using them (store.js handOverSharedLists), then takes the files of the lists
// left with it: the rows go by cascade, but the files on disk stayed, and a big
// account's could even keep the sweep of the rest from running. (Before the rows go.)
// Whoever was only invited to one of its lists (accepted = 0) hears it live, so the invitation's
// card leaves without a reload (as Projects, 0.125.0): the list goes with its owner, or passes to
// an heir and names them now. Gathered first, as the hand-over changes whose lists they are; told
// last, inside the removal's one transaction, so their tabs ask once the rows are gone.
// Once, on importing this file: on its own and in a host alike.
suite.accounts.whenRemoved((userId) => {
  const invited = all(`SELECT DISTINCT s.user_id FROM list_shares s JOIN lists l ON l.id = s.list_id
    WHERE l.owner_id = ? AND s.accepted = 0 AND s.user_id <> ?`, userId, userId).map((r) => r.user_id);
  handOverSharedLists(userId);
  deleteAttachmentsOfLists(all('SELECT id FROM lists WHERE owner_id = ?', userId).map((l) => l.id));
  if (invited.length) publish({ type: 'share', userIds: invited, by: null });
});

/**
 * A clean-up that fails is logged and tried again next time. Before starting
 * it must not keep the server from listening, and later it must not stop it:
 * either would leave everyone without Tasks over some rows to tidy. A host
 * (suite-core ≥ 0.282.0) gives its own, which also reaches its alerts; this is
 * the one on its own.
 */
const logOnly = (name, fn) => () => {
  try { fn(); } catch (err) { console.error(`[tasks] ${name} failed:`, err); }
};

/**
 * Tasks' own jobs, once before listening and then every so often: the
 * clean-ups and the reminders. → a function that stops them all. A host hands
 * it `failed(name)` → (err) => …, and `safely(name, fn)` → () => …, so what
 * throws reaches its alerts; on its own neither comes, and failures are logged.
 */
function start({ failed = null, safely: hostSafely = null } = {}) {
  const safely = typeof hostSafely === 'function' ? hostSafely : logOnly;
  const timers = [];

  // "My Day" marks expire when the day changes. The filter already ignores them;
  // this only tidies the database now and then.
  const tidyMyDay = safely('My Day clean-up', purgeStaleMyDay);
  tidyMyDay();
  timers.push(setInterval(tidyMyDay, HOUR).unref());

  // A net under all of the above: every deletion takes its files with it, but
  // five different paths destroy tasks and it takes one slip to start leaving
  // photos that belong to nobody. Only what has been loose for over a day is
  // touched, so it never catches an upload halfway.
  const sweep = safely('attachment sweep', sweepOrphanAttachments);
  sweep();
  timers.push(setInterval(sweep, 12 * HOUR).unref());

  // Reminders at a given time: every half minute, the ones whose time has come go out.
  const stopReminders = startReminders(undefined, { failed: typeof failed === 'function' ? failed : null });

  // Stopped (a deploy restarts the process): the notices still grouping go now, not never. The
  // host waits for them a few seconds.
  return () => {
    for (const timer of timers) clearInterval(timer);
    stopReminders();
    return flushPending().catch(typeof failed === 'function' ? failed('notices on stop')
      : (err) => console.error(`[notify] on stop: ${err.message}`));
  };
}

/** What createApp() takes for Tasks, and its jobs (`start`), on its own or in a host. */
export function createModule() {
  return {
    publicDir: PUBLIC_DIR,
    // A list's public page, which any site may put in an iframe (public-page.js): it only shows.
    embeds: ['/shared.html'],
    routes: withChangeLog(api),
    // Today is the date where the person asking is (suite-core time.js): the suite runs each
    // route in their zone, as it does each tool, on its own and in a host alike.
    zonedRoutes: true,
    // A host serves one MCP for all its modules: it takes this from here when it does.
    // On its own, a note of each change (mcp.js); a host keeps its own and leaves this one aside.
    mcp: { instructions: INSTRUCTIONS, brief, prompts, describeError, recordChange, tools },
    serializeUser: selfUser,
    // Its preferences (store.js): the suite serves GET and PATCH /api/me with them, keeping the
    // other modules' keys of the same row in Cronum Work.
    prefs: TASKS_PREFS,
    version: APP_VERSION,
    // Copies of someone's data and of the whole install (Settings, /admin, scripts/data.js).
    portable: TASKS_DATA,
    // What a plan keeps for a while only —the trash, completed tasks— (store.js, sweep): on the
    // suite's timers, createApp's on its own and the host's in Cronum Work. Without PLANS nothing goes.
    sweep: sweepPlans,
    // What its tasks and lists look like to the other modules of Cronum Work (suite-core links.js).
    cards,
    // Its tasks due each day, for the calendar of Cronum Work (suite-core calendar.js).
    calendar,
    // What someone has to do today and what they did, for Cronum Work's daily summary
    // (day.js): read on their day, in their zone, in which the host asks it.
    day,
    // Its part of the examples of Cronum Work's Settings (sample-data.js): one of two made in one
    // go, and taken back whole. A host that doesn't know the key leaves it.
    sampleData,
    // Its sections of Settings, for the other modules' Settings in a host to name (public/js/settings.js).
    settings: {
      sections: [
        { id: 'preferences', icon: 'sliders', label: 'settings.prefs.title', hint: 'settings.prefs.hint' },
        { id: 'lists', icon: 'notes', label: 'kit.usage.items.lists', hint: 'settings.listDefaults.hint' },
        { id: 'list-notices', icon: 'bell', label: 'settings.notices.listsTitle', hint: 'settings.notices.listsHint' },
        { id: 'shared', icon: 'users', label: 'kit.shared.title', hint: 'kit.shared.hint' },
        { id: 'import', icon: 'download', label: 'settings.import.title', hint: 'settings.import.hint' },
      ],
      about: true,
      // Its instruction for an assistant and what goes under it, shown in Your AI in every module,
      // and its website, linked from its card in About (public/js/standing.js).
      standing: STANDING,
      standingMore: STANDING_MORE,
      site: SITE,
    },
    // What it keeps of someone's photos and files, for the host to add up against storage.mb.
    storage: storageOf,
    // What someone has here —lists, tasks, steps, files— and when they last did something, for
    // the Usage of their account at the host's /admin; the lists, against lists.max (usage.js).
    usage: usageOf,
    // Both for many people at once, for the host's list of every account at /admin (suite-core
    // usage.js peaksOf): Map id → the same answer, in a fixed number of statements per 500 people.
    usageAll,
    storageAll,
    // What people made each day and a few figures of the module, for the Usage tab of the host's
    // /admin (suite-core metrics.js): counts only, in two statements (metrics.js).
    metrics,
    // What its page asks first on starting (public/js/main.js): who is signed in, then their
    // lists. A host names them in the page's Link header (suite-core page-hints.js), so they
    // come with the code instead of after it. Plain same-origin GETs, as the page asks them.
    preload: ['/api/me', '/api/bootstrap'],
    start,
  };
}
