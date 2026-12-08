/**
 * Sharing a list: suite-core's engine (suite/sharing.js, the same as Notes')
 * with Tasks' own rules.
 *
 * A list is offered, not imposed: it is born unaccepted and reaches whoever
 * received it only when they accept it. Only its owner shares it; whoever
 * received it may decline it or, later, leave it. If it was already accepted
 * and only the permission changes, what was accepted is respected.
 *
 * The routes keep the paths and answers Tasks always had (api.js):
 *
 *   POST   /api/lists/:id/share           { email | user_id | username, permission }
 *                                         → by email { invited: true }, whether or not the
 *                                           address has an account; else the list
 *   POST   /api/lists/:id/accept          { group_id? } → the list
 *   DELETE /api/lists/:id/share/:userId   the owner stops sharing; whoever received it leaves
 *                                         or declines (their own id) → { ok: true }
 *
 * and GET /api/sharing/people, the people one already shares with, for the
 * share dialog's chips.
 *
 * By email, the offer waits under the address it went to (tasks_address_offers), whether an
 * account has that address or not: its owner sees the same pending row, by the address, and its
 * tabs get the same notice on the live channel either way, and whoever signs up with that
 * address later finds the invitation (store.js claimAddressOffers). Accepted, the account shows
 * by its name; taken back, the row goes (DELETE …/share/-<offer id>). The engine keeps them
 * (suite-core sharing.js `addressOffers`, over store.js LIST_OFFERS).
 *
 * Who it is offered to: by email, anyone with an account; by `user_id`, only
 * someone one already shares a list with, either way (1.113.0: also with the
 * directory open, where any id used to do), and never whoever one only offered a
 * list to by email (suite-core 0.260.0: that told the address has an account); by
 * `username`, only with the directory open (local accounts, where everyone sees
 * everyone anyway). The engine knows where the offers by address wait
 * (`addresses`): an account waiting behind one is taken back by that offer, never
 * by its id.
 *
 * The brake on its own is Tasks' (share-brake.js, a table that outlives restarts): 20
 * offers an hour to people who haven't accepted —new ones and ones made again
 * (suite-core 0.260.0)—, one notice per pair a day. In Cronum Work it is the host's one
 * for every module (suite.shareBrake). The notice: an email always, and a push too
 * to whoever has a device that takes it (notifyShare; 1.125.0, before only one or the other).
 * On the live channel, whoever hasn't accepted hears only of their invitation: offered (each
 * time counted), taken back, accepted; nothing of the list's changes (events.js).
 */
import { createSharing } from './suite/sharing.js';
import { get, all, run, normalizeUserPrefs, prefsToStore } from './db.js';
import { listAccess, pendingShare, groupAccess } from './auth.js';
import { forbidden, notFound, readJson, oneOf } from './http-utils.js';
import { sendJson } from './suite/http.js';
import { shareNotices } from './suite/share-mail.js';
import { ownership } from './ownership.js';
import {
  serializeList, dropAssignments, DIRECTORY_CLOSED, LIST_OFFERS,
} from './store.js';
import { publish, listMembers } from './events.js';
import { notifyShare, subscriptionsOf } from './notify.js';
import { offerAllowed, noticeAllowed } from './share-brake.js';
import { languageFor } from './i18n.js';
import { suite, hosted } from './platform.js';

const listOf = (id) => get('SELECT * FROM lists WHERE id = ?', id);
const userOf = (id) => get('SELECT * FROM users WHERE id = ?', id);
/** The list as the screens show it, in the language of whoever asked. */
const listFor = (id, userId, ctx) => serializeList(listOf(id), userId, languageFor(ctx?.req, ctx?.user ?? userOf(userId)));

/**
 * The email that tells someone a list was shared with them, besides the push if a device of
 * theirs takes one, and the same email to an address nobody has an account with, where the offer
 * waits: the suite's, the same for every module (suite/share-mail.js shareNotices), in their
 * language (an address's, in that of whoever offered it), in Cronum Work's clothes, with a button
 * to answer it. With no mail server it goes to the log; one that can't go out is logged, and the
 * invitation is in the app all the same. Whether an address without an account may get it is the
 * suite's: once per address and person, within the day's limits, never to one that blocked them.
 */
const LIST_NOTICES = shareNotices({ suite, get });

/* ------------------------------ offers by address ------------------------------ */

/**
 * A new permission for an offer by address, named by its negative id as the owner's list shows it
 * (POST …/share with `user_id: -<offer id>`): what the share dialog sends for an address the owner
 * sees masked, which they inherited and can't type. As offering that address again: the same
 * answer, the same one notice, counted by the brake; an account waiting behind it gets the new
 * permission with it. → { invited: true }, as an offer by email.
 */
export function changeAddressOffer(userId, listId, offerId, permission) {
  const list = KINDS.list.own(userId, listId);
  const offer = LIST_OFFERS.find('list', list.id, offerId);
  if (!offer) throw notFound('user_not_found');
  sharing.countOffer(userId);
  LIST_OFFERS.setPermission(offer.id, permission);
  run(`UPDATE list_shares SET permission = ? WHERE list_id = ? AND accepted = 0 AND by_id = 0
    AND user_id IN (SELECT id FROM users WHERE email = ? COLLATE NOCASE)`, permission, list.id, offer.email);
  KINDS.list.offered({ userId, thing: list, targetId: null, permission });
  return { invited: true };
}

/** Tasks' own brake (share-brake.js): a table, so a restart forgets nothing. */
const TABLE_BRAKE = { offer: offerAllowed, notice: noticeAllowed };
/** The brake an offer counts against: the host's, shared by every module, or Tasks' own. */
const shareBrake = () => (hosted ? suite.shareBrake : null) ?? TABLE_BRAKE;

const KINDS = {
  list: {
    table: 'list_shares', key: 'list_id',
    // list_shares has no invited_by, and its created_at is the column's own (SQLite's datetime).
    invitedBy: null, stamp: false,
    owner: { join: 'JOIN lists t ON t.id = s.list_id', column: 't.owner_id' },
    // Where an offer by email waits, kept by the engine (see the top of the file): its owner lists
    // it (store.js serializeList). An email to someone who has the list already —accepted, or
    // picked by id— waits the same as one to an address without an account, what they may do as it
    // was. Each offer keeps who typed it (`invited_by`): whoever else has the list, such as its
    // heir, sees that address masked (store.js addressOffersOf).
    addressOffers: LIST_OFFERS,
    // An invitation picked by id (a chip), not typed (migration 19; suite-core sharing.js): it
    // shows by name beside an offer by address, and an email to someone who has the list already
    // waits under its address, as one to an address without an account.
    byId: 'by_id',
    path: '/api/lists/:id',
    routes: { segment: 'share', list: false, patch: false },
    own(userId, id) {
      const { list } = listAccess(id, userId);
      // Only its owner, named: "Only its owner, Ana, can share the list" (errors.not_yours_share).
      ownership.requireOwner(userId, list.owner_id, { action: 'share' });
      return list;
    },
    offered({ userId, thing, targetId, permission }) {
      // Down to "view", they can no longer tick anything off: what was theirs is nobody's. An
      // offer waiting under an address keeps its own permission: following one given by id told
      // the owner whose address it is.
      if (targetId && permission === 'view') dropAssignments(thing.id, targetId);
      // Whoever has it, and whoever it was offered to, whom the list's notices don't reach until
      // they accept it: one notice for all, as for an address without an account (`targetId` null).
      publish({ type: 'share', listId: thing.id, userIds: [...new Set([...listMembers(thing.id), targetId])].filter(Boolean), by: userId });
    },
    // By email the answer is the same whether or not the account exists, and so is what waits;
    // otherwise, the list.
    answer: ({ userId, thing, target, invited, ctx }) => {
      if (target.email) return { invited: true };
      return ctx ? listFor(thing.id, userId, ctx) : { invited };
    },
    // Declining an invitation is deleting the share, but while it is pending the
    // list is not "accessible" and `listAccess` does not find it.
    leaving(userId, id, targetId) {
      if (targetId === userId && pendingShare(id, userId)) {
        const list = listOf(id);
        return { thing: list, ownerId: list.owner_id };
      }
      const { list, permission } = listAccess(id, userId);
      // The owner can stop sharing; the recipient can leave on their own.
      if (permission !== 'owner' && targetId !== userId) throw forbidden();
      return { thing: list, ownerId: list.owner_id };
    },
    // Taking back a share that isn't there answers as it always did: done, and tells nobody.
    strictRemove: false,
    removed({ userId, thing, ownerId, targetId, row }) {
      // Only someone who had it hears of it: the id in the path alone made anyone's tabs reload,
      // as often as anyone liked (the engine no longer calls this without one).
      const had = Boolean(targetId && row);
      if (had) dropAssignments(thing.id, targetId);
      publish({ type: 'share', userIds: [ownerId, had ? targetId : null].filter(Boolean), by: userId });
    },
    pending(userId, id) {
      if (!pendingShare(id, userId)) throw notFound('no_pending_invitation');
      return listOf(id);
    },
    // A group can be chosen when accepting (else it goes to "Shared with me"): checked first,
    // so a group that isn't one's own leaves the invitation waiting instead of half accepted.
    accepting({ userId, body }) {
      if (body?.group_id != null) groupAccess(Number(body.group_id), userId);
    },
    accepted({ userId, thing, body, ctx }) {
      if (body?.group_id != null) {
        const user = userOf(userId);
        const prefs = normalizeUserPrefs(user.prefs);
        prefs.shared_lists_group = { ...prefs.shared_lists_group, [thing.id]: Number(body.group_id) };
        run('UPDATE users SET prefs = ? WHERE id = ?', prefsToStore(user.prefs, prefs), userId);
      }
      publish({ type: 'share', userIds: [thing.owner_id, userId], by: userId });
      return listFor(thing.id, userId, ctx);
    },
  },
};

export const sharing = createSharing({
  // Every offer, change, withdrawal and leave goes in /admin › Activity. suite.audit is
  // read when a line is written: it may not be there yet while this file loads. Kits before 0.290.0 ignore it.
  audit: { record: (entry) => suite.audit?.record(entry) },
  module: 'tasks',
  db: { get, all, run },
  // In Cronum Work, the host's one brake for every module (suite.shareBrake): four
  // modules made four limits. On its own, Tasks' table, which outlives restarts. Asked at each offer.
  brake: {
    offer: (senderId) => shareBrake().offer(senderId),
    notice: (senderId, targetId) => shareBrake().notice(senderId, targetId),
  },
  notify: {
    push: ({ thing, targetId, actorId }) => notifyShare(thing.id, targetId, actorId),
    email: LIST_NOTICES.email,
    stranger: LIST_NOTICES.stranger,
  },
  hasPush: (userId) => Boolean(suite.push) && subscriptionsOf(userId).length > 0,
  requirePlan: (userId) => suite.entitlements.require(userOf(userId), 'sharing'),
  byUsername: !DIRECTORY_CLOSED,
  codes: { unknown: 'user_not_found', noTarget: 'share_email_required' },
  kinds: KINDS,
});

/**
 * The engine's routes (suite/sharing.js), where a negative id in DELETE …/share/:userId names an
 * offer by address, with what Tasks adds: as `user_id` in POST …/share, a negative id gives one a
 * new permission (changeAddressOffer, for an address shown masked); any other goes on as it did.
 * And the share dialog's chips (GET /api/sharing/people), the engine's people: whoever one shares
 * a list with, and whoever offered one a list, but not whoever one only offered something to, by
 * name or by address alike —an offer not accepted makes nobody known, as in Projects—, else a chip
 * would show up only for an address with an account.
 */
export function shareRoutes(api, { user, id }) {
  const router = {
    get: api.get,
    delete: api.delete,
    // The body is read here once; the engine's own handler is what sharing.share answers.
    post: (pattern, handler) => (!pattern.endsWith('/share') ? api.post(pattern, handler) : api.post(pattern, async (ctx) => {
      const me = user(ctx);
      const listId = id(ctx, 'id');
      const body = await readJson(ctx.req);
      const target = Number(body.user_id);
      const answer = body.user_id != null && Number.isSafeInteger(target) && target < 0 && body.email == null
        ? changeAddressOffer(me.id, listId, -target, oneOf(body.permission, ['view', 'edit'], 'permission', 'edit'))
        : sharing.share('list', me.id, listId, {
          email: body.email, user_id: body.user_id, username: body.username, permission: body.permission,
        }, ctx);
      sendJson(ctx.res, 200, answer);
    })),
  };
  sharing.routes(router, { user, id });
  api.get('/api/sharing/people', async (ctx) => {
    sendJson(ctx.res, 200, { people: sharing.peopleOf(user(ctx).id) });
  });
}
