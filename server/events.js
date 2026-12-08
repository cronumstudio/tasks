/**
 * Real-time sync: the suite's channel (suite/live.js), which createApp()
 * serves at GET /api/events because suite.config.js turns on `modules.live`.
 *
 * Each tab gets a notice every time something changes in a list it has access
 * to. The notice carries no data: the client reloads what it needs. That way
 * we avoid problems of ordering and permissions, and the message is tiny. The
 * suite numbers the notices: a tab that comes back receives what it missed, or
 * `resync` if that is too much, and reloads everything.
 *
 * What is Tasks' own is who gets it: the owner of the list and those it is
 * shared with, once they accepted it.
 */
import { all } from './db.js';
import { suite } from './platform.js';

/**
 * Users with access to a list: its owner and whoever accepted it. An invitation not answered
 * yet hears only of itself (list-sharing.js), each time counted by the brake: with every change
 * of the list, one offer by email made that person's tabs reload as often as its owner edited it,
 * until they declined. Their screen catches up on its own (the
 * client reads everything again every minute). The one place that says who has a list: the
 * notices (notify.js), the reminders and Cronum Work's cards (cards.js) ask it too.
 */
export function listMembers(listId) {
  const rows = all(
    `SELECT owner_id AS user_id FROM lists WHERE id = ?
     UNION
     SELECT user_id FROM list_shares WHERE list_id = ? AND accepted = 1`,
    listId, listId,
  );
  return rows.map((r) => r.user_id);
}

/**
 * Publishes a change.
 * @param {object} event
 * @param {string} event.type      'task' | 'list' | 'group' | 'share'
 * @param {number} [event.listId]  the list affected (decides who receives it)
 * @param {number[]} [event.userIds] explicit recipients (when there is no list)
 * @param {number} [event.by]      the user who made the change
 */
export function publish({ type, listId = null, userIds = null, by = null }) {
  const audience = userIds || (listId ? listMembers(listId) : null);
  suite.live.publish({ audience, data: { type, list_id: listId, by, ts: Date.now() } });
}
