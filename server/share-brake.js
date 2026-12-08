/**
 * The brake on invitations: sharing a list sends a push
 * with the sender's name and the list's name to someone who never asked for
 * it, and sharing again after unsharing used to send it again, as often as
 * anyone liked.
 *
 *   · offers: how many new invitations one person can make per hour (429).
 *   · notices: one push per sender and recipient every 24 hours, which
 *     outlives removing the share and offering it again.
 *
 * The suite's limiter (suite/rate-limit.js) keeps one 15-minute window for
 * everything and purges what is older, so a 24-hour memory cannot live there:
 * the log is Tasks' own, small, and trims itself.
 */
import { get, run } from './db.js';

export const OFFERS_PER_HOUR = 20;
const HOUR = 60 * 60 * 1000;
const NOTICE_EVERY = 24 * HOUR;

const stamp = (ms) => new Date(ms).toISOString();

/** Records one new offer by this person if they have not made too many this hour. → { allowed, retryAfter? } */
export function offerAllowed(senderId, now = Date.now()) {
  run('DELETE FROM tasks_share_log WHERE at <= ?', stamp(now - NOTICE_EVERY));
  const { n, oldest } = get(
    "SELECT COUNT(*) AS n, MIN(at) AS oldest FROM tasks_share_log WHERE kind = 'offer' AND sender_id = ? AND at > ?",
    senderId, stamp(now - HOUR),
  );
  if (Number(n) >= OFFERS_PER_HOUR) {
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((Date.parse(oldest) + HOUR - now) / 1000)) };
  }
  run("INSERT INTO tasks_share_log (kind, sender_id, target_id, at) VALUES ('offer', ?, NULL, ?)", senderId, stamp(now));
  return { allowed: true };
}

/** Whether the push for this invitation may go out: once per sender and recipient every 24 hours. */
export function noticeAllowed(senderId, targetId, now = Date.now()) {
  const recent = get(
    "SELECT 1 AS found FROM tasks_share_log WHERE kind = 'notice' AND sender_id = ? AND target_id = ? AND at > ?",
    senderId, targetId, stamp(now - NOTICE_EVERY),
  );
  if (recent) return false;
  run("INSERT INTO tasks_share_log (kind, sender_id, target_id, at) VALUES ('notice', ?, ?, ?)", senderId, targetId, stamp(now));
  return true;
}
