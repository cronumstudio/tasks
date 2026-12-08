/**
 * How every import page sends what it read (microsoft-page.js, file-page.js): a list's bundle in
 * pieces small enough for one request each, and the dry run that says, before anything is written,
 * what is new, what an earlier import already brought, and whether the plan has room.
 * `post(body)` sends one request to POST /api/import and answers with what it answered.
 */

/** A request's size: under the server's 1 MB, with room for the JSON around the tasks. */
export const MAX_PIECE_BYTES = 700 * 1024;
export const MAX_PIECE_TASKS = 500;

/** The bundle's tasks as small pieces of the same list: what one request carries. */
export function pieces(bundle) {
  const out = [];
  let tasks = [];
  let bytes = 0;
  const head = JSON.stringify({ ...bundle, lists: [{ ...bundle.lists[0], tasks: [] }] }).length;
  const flush = () => {
    out.push({ ...bundle, lists: [{ ...bundle.lists[0], tasks }] });
    tasks = [];
    bytes = head;
  };
  bytes = head;
  for (const task of bundle.lists[0].tasks) {
    const size = JSON.stringify(task).length + 1;
    if (tasks.length && (bytes + size > MAX_PIECE_BYTES || tasks.length >= MAX_PIECE_TASKS)) flush();
    tasks.push(task);
    bytes += size;
  }
  if (tasks.length || !out.length) flush();
  return out;
}

/**
 * What the server would do with the chosen lists, asked without writing (`dry_run`). Each task goes
 * as its id and title only, which is all a dry run needs to say what is new and what isn't. Besides
 * the counts: of what an earlier import brought, how much is in the trash now (`trashed`), and the
 * groups that would be made for the new lists (`newGroups`, their names).
 */
export async function dryRun(bundles, post) {
  const sum = { lists: 0, tasks: 0, steps: 0, skipped: 0, trashed: 0, newGroups: [], limits: null };
  const groups = new Set();
  let room = null;
  for (const bundle of bundles) {
    const light = { ...bundle, dry_run: true, lists: bundle.lists.map((l) => ({ ...l, tasks: l.tasks.map((x) => ({ ref: x.ref, title: x.title, steps: x.steps })) })) };
    let first = true;
    for (const piece of pieces(light)) {
      const answer = await post(piece);
      // A list in several pieces is new in each of them, a dry run writing nothing: counted once.
      if (first) sum.lists += answer.counts?.lists || 0;
      first = false;
      sum.tasks += answer.counts?.tasks || 0;
      sum.steps += answer.counts?.steps || 0;
      sum.skipped += answer.skipped?.tasks || 0;
      sum.trashed += answer.skipped?.trashed || 0;
      if (answer.group?.created && answer.counts?.lists) groups.add(answer.group.name);
      room = answer.room ?? room;
    }
  }
  sum.newGroups = [...groups];
  // Each request knows only its own list: whether they all fit is said here, against them all.
  if (room?.limit != null && sum.lists && room.current + sum.lists > room.limit) {
    sum.limits = { feature: room.feature, limit: room.limit, current: room.current, needed: sum.lists };
  }
  return sum;
}
