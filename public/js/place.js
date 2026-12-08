/**
 * Where Tasks is: the whole page on its own (boot.js), or a window of Cronum Work's one-document
 * shell, which mounts it with a `ctx` (main.js mount). Every read of the address, every change of
 * it and everything that hangs on the page goes through here (the kit's createPlace) instead of
 * `location`, `history`, `document.body` or a listener of its own on `window`: with several
 * modules in one document, none of them may take the address, the page's listeners or its body
 * for itself.
 *
 * Tasks' route is its address after the app's base, which is all it reads from an address: its
 * query (`?list=12&task=389`, `?view=today&add=1`, `?settings=…`). On its own the route is the
 * page's, read once at the start as it always was, and never moved (only tidied: replace); in
 * Cronum Work it is the window's (`ctx.route()`), and Tasks tells the shell when it moves to
 * another list or task.
 */
import { createPlace } from '../suite/mount.js';

/** The query of a route, wherever it is in it: `?list=12#x` and `list?list=12` alike. */
export function paramsOf(route = '') {
  const query = String(route).split('#')[0];
  const at = query.indexOf('?');
  return new URLSearchParams(at < 0 ? '' : query.slice(at + 1));
}

const here = createPlace({
  // Unless the shell says the window isn't in front, the keyboard is Tasks'.
  active: (said) => said !== false,
  reload: true,
  own: {
    /** The route: the address after the app's base (`?list=12&task=389`), or the window's. */
    get route() { return here.route(); },
    /** What the route asks for (`list`, `task`, `view`, `add`, `settings`). */
    get params() { return paramsOf(here.route()); },
    /** The route's query as `location.search` has it: `?list=12`, or '' without one. */
    get search() {
      const query = here.route().split('#')[0];
      const at = query.indexOf('?');
      return at < 0 || at === query.length - 1 ? '' : query.slice(at);
    },
    /**
     * Tasks moved to another route: a new entry in the window's history in Cronum Work. On its own
     * page Tasks never changes the address it was opened at (only tidies it), so nothing is done.
     */
    navigate(route) { here.navigate(route); },
    /**
     * The route written again without a new entry: on its own page the address keeps its path and
     * takes the route's query, as `history.replaceState` always did here.
     */
    replace(route) { here.navigate(route, { replace: true }); },
    /** `fn(route)` when the shell changes the window's route (Back, a link opened in Work). */
    watch(fn, { signal } = {}) { here.onRoute(fn, { signal }); },
    /**
     * How wide Tasks is: the window's width in Cronum Work, the screen's on its own page (what a
     * `max-width` media query measures).
     */
    get width() { return here.place.embedded ? (here.place.root?.clientWidth || 0) : window.innerWidth; },
  },
});

/**
 * `place`: the route and the moves above, and the kit's `embedded`, `root`, `mounted`, `services`,
 * `active`, `signal`, `retitle()`, `lateCode()` and `reload()`. `placeIn(where, ctx)`, set by
 * mount(), answers the mount's signal; `leavePlace()`, by unmount(), aborts it.
 */
export const { place, placeIn, placeOut: leavePlace } = here;
