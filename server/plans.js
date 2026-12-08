/**
 * Plans: what each account may do, by the suite's plans (suite/entitlements.js)
 * and in its names. Three pieces, and none knows about the other two:
 *
 * · The catalog (`PLANS`, JSON): which plans exist and what each allows. The
 *   suite reads it (suite.config.js declares the features) and stops the start
 *   if it's wrong.
 * · Each account's plan: grants in the suite's `entitlement_grants`, given by
 *   the suite (/admin, and in Cronum Work its payments);
 *   the most generous one wins. The old `users.plan` and
 *   `users.plan_expires_at` became grants in migration 2.
 * · The barriers, wherever something a plan might not include is done: the
 *   suite's `entitlements.require(user, feature)`, and for the lists cap
 *   `requireListRoom`, which counts them (`ownLists`). And what the interface
 *   reads of the plan (`planToShow`, in what the browser is told of the
 *   account: store.js selfUser).
 */
import { perPerson } from './db.js';
import { suite } from './platform.js';

const { entitlements } = suite;

/** With a single plan there is nothing to choose or to show. */
const HAS_PLANS = entitlements.describe().several;

/**
 * The names the browser read the plan by before it read the suite's (`nombre`, `limites.plantillas`,
 * `hay_planes`…), kept in the answer for a tab still open with that code.
 */
const EARLIER_NAMES = {
  'lists.max': 'listas_max', sharing: 'compartir', attachments: 'adjuntos', mcp: 'mcp', templates: 'plantillas',
};

/**
 * For the interface: which plan, until when and what it includes, as the suite says it
 * (entitlements.of: the plan's id and name, when it `ends`, its `features`; `several`, whether there
 * are plans to choose from), and under the earlier names.
 */
export function planToShow(user) {
  const { plan, ends, features } = entitlements.of(user);
  return {
    id: plan.id, name: plan.name, ends: ends || null, features, several: HAS_PLANS,
    nombre: plan.name, caduca: ends || null,
    limites: Object.fromEntries(Object.entries(EARLIER_NAMES).map(([feature, name]) => [name, features[feature]])),
    hay_planes: HAS_PLANS,
  };
}

/**
 * What `lists.max` counts: the lists someone owns, out of the trash (coming back
 * from it, one asks for its place again: store.js restoreLists). The barrier, a
 * copy's import and the admin's figures all ask here, so that the count beside
 * a cap is always the one the cap is held to.
 */
const OWN_LISTS = perPerson({ select: 'COUNT(CASE WHEN deleted_at IS NULL THEN 1 END) AS n', from: 'lists', who: 'owner_id' });
export const ownLists = (userId) => Number(OWN_LISTS.of(userId).n);

/** ownLists() of many at once, for the admin's list of accounts: Map personId → count, 0 left out. */
export const ownListsOfMany = (userIds) => new Map([...OWN_LISTS.ofMany(userIds)].map(([id, row]) => [id, Number(row.n)]));

/**
 * The barrier of the lists cap: 402 `plan_limit` from the suite, with the plan, the
 * limit and how many there are, so the interface (or the assistant) says it in the
 * person's language. Counted only under a cap. `adding`: how many lists are about to
 * come in, as a group back from the trash brings all of its own.
 */
export function requireListRoom(user, { adding = 1 } = {}) {
  if (entitlements.limit(user, 'lists.max') == null) return;
  entitlements.require(user, 'lists.max', { current: ownLists(user.id) + adding - 1 });
}
