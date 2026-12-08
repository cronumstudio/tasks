/**
 * A Trello board, from its JSON export (Menu › Print, export and share › Export as JSON), as
 * bundles for POST /api/import (server/import.js). Field names as Trello's export writes them
 * (Focalboard's and WeKan's importers read the same):
 *
 *   { id, name, lists: [{ id, name, closed, pos }], cards: [{ id, name, desc, closed, idList, pos,
 *     due, start, dueComplete, dueReminder, idLabels, labels, idMembers, attachments, customFieldItems,
 *     dateLastActivity }], checklists: [{ id, idCard, name, pos, checkItems: [{ name, state, pos }] }],
 *     labels: [{ id, name, color }], customFields: [{ id, name, type, options }], actions: [{ type, date,
 *     memberCreator, data: { card: { id }, text } }] }
 *
 * The board is a group of lists named after it, one list per Trello list, in Trello's order. A
 * card is a task: its description the notes, its checklists the steps (each item after its
 * checklist's name when it has more than one), its labels, comments, custom fields, start date and
 * attachments lines in the notes. An archived card, or one whose due date was ticked, comes done;
 * an archived list is left in Trello, its cards counted. Attachments go as links: a file uploaded to
 * Trello can't be read without the person's Trello key, so its link asks them to sign in there.
 *
 * Each board is its own source (`trello-<board>`), so each has its group, and bringing the same
 * board again brings only the cards that are new.
 */
import {
  LIMITS, WORDS, cut, clean, nameAndIcon, notesOf, fill, newImportId, refFor, instantOf, zoneOr, dayOf,
  stepOf, fitSteps, counts, deviceZone,
} from './common.js';
import { jsonOf, baseName } from './files.js';
import { instant } from './microsoft-todo.js';

export const SOURCE = 'trello';
export const GROUP_NAME = 'Trello'; // i18n-exempt: Trello's name for its app, the same in every language

const byPos = (a, b) => (Number(a?.pos) || 0) - (Number(b?.pos) || 0);
const HEX24 = /^[0-9a-f]{24}$/;

/** Whether a JSON is a Trello board: its lists and cards. */
export const isBoard = (doc) => Boolean(doc && typeof doc === 'object' && Array.isArray(doc.lists) && Array.isArray(doc.cards));

/** A board's source: "trello-" and its id (24 hex digits), or a hash of it, within the bundle's 32 characters. */
async function sourceOf(board) {
  const id = String(board.id ?? '').toLowerCase();
  if (HEX24.test(id)) return `${SOURCE}-${id}`;
  return `${SOURCE}-${(await refFor('x', id || board.name)).slice(2, 26)}`;
}

/** A Trello id's moment: its first 8 hex digits are the seconds it was made at. */
function createdOf(id) {
  const text = String(id ?? '');
  if (!HEX24.test(text)) return null;
  const ms = Number.parseInt(text.slice(0, 8), 16) * 1000;
  return ms > Date.UTC(2011, 0, 1) && ms < Date.now() + 86_400_000 ? instant(ms) : null;
}

/** A custom field's value on a card, in words: its text, number, day, a tick, or its option. */
function fieldValue(item, field, zone) {
  const value = item?.value;
  if (item?.idValue) return clean(field?.options?.find((o) => o.id === item.idValue)?.value?.text) || null;
  if (!value) return null;
  if (value.text != null) return clean(value.text) || null;
  if (value.number != null) return String(value.number);
  if (value.date != null) return dayOf(value.date, zone);
  if (value.checked != null) return value.checked === 'true' || value.checked === true ? '✓' : null;
  return null;
}

/**
 * The bundles of what was read (`files`: [{ name, text }], board JSONs), one per open list, in the
 * shape microsoft-todo.js toBundle answers, with each board's group:
 *
 *   { bundles, report: { lists, tasks, steps, done, groups: [board names], lost: { archivedListCards,
 *     archivedCards, labels, files, comments, startDates, members, customFields } }, unread }
 */
export async function fromTrello(files, {
  timeZone = deviceZone(), now = Date.now(), importId = newImportId(), labels = {},
} = {}) {
  const words = { ...WORDS, ...labels };
  const zone = zoneOr(timeZone);
  const lost = counts(['archivedListCards', 'archivedCards', 'labels', 'files', 'comments', 'startDates', 'members', 'customFields']);
  const report = { lists: 0, tasks: 0, steps: 0, done: 0, groups: [], lost };
  const bundles = [];
  const unread = [];

  for (const file of files) {
    const board = jsonOf(file.text);
    if (!isBoard(board)) {
      unread.push(baseName(file.name));
      continue;
    }
    const source = await sourceOf(board);
    const groupName = cut(clean(board.name), LIMITS.name) || GROUP_NAME;
    report.groups.push(groupName);
    const labelsById = new Map((board.labels || []).map((l) => [l.id, l]));
    const fields = new Map((board.customFields || []).map((f) => [f.id, f]));
    const checklists = (board.checklists || []).filter(Boolean);
    const comments = new Map();
    for (const action of board.actions || []) {
      const cardId = action?.data?.card?.id;
      if (action?.type !== 'commentCard' || !cardId || !clean(action.data.text)) continue;
      if (!comments.has(cardId)) comments.set(cardId, []);
      comments.get(cardId).push(action);
    }
    const lists = [...board.lists].filter(Boolean).sort(byPos);
    const open = new Set(lists.filter((l) => !l.closed).map((l) => l.id));
    for (const card of board.cards) {
      if (card && !open.has(card.idList)) lost.archivedListCards += 1;
    }

    for (const list of lists.filter((l) => !l.closed)) {
      const cards = board.cards.filter((c) => c && c.idList === list.id).sort(byPos);
      const converted = [];
      for (const card of cards) {
        const done = card.closed === true || card.dueComplete === true;
        if (card.closed) lost.archivedCards += 1;
        const lines = [];
        const due = dayOf(card.due, zone);
        const start = dayOf(card.start, zone);
        if (start) {
          lost.startDates += 1;
          lines.push(fill(words.start, { date: start }));
        }
        const cardLabels = (Array.isArray(card.labels) && card.labels.length ? card.labels : (card.idLabels || []).map((id) => labelsById.get(id)))
          .filter(Boolean).map((l) => clean(l.name) || clean(l.color)).filter(Boolean);
        if (cardLabels.length) {
          lost.labels += 1;
          lines.push(fill(words.labels, { names: cardLabels.join(words.join) }));
        }
        if ((card.idMembers || []).length) lost.members += 1;
        const values = (card.customFieldItems || []).map((item) => {
          const field = fields.get(item.idCustomField);
          const value = fieldValue(item, field, zone);
          return field && value ? fill(words.field, { name: clean(field.name), value }) : null;
        }).filter(Boolean);
        if (values.length) {
          lost.customFields += 1;
          lines.push(...values);
        }
        for (const file of card.attachments || []) {
          if (!file?.url) continue;
          const name = clean(file.name || file.fileName);
          if (file.isUpload) {
            lost.files += 1;
            lines.push(fill(words.file, { name: name || words.untitled, link: file.url }));
          } else {
            lines.push(fill(words.link, { link: name && name !== file.url ? `${name}: ${file.url}` : file.url }));
          }
        }
        const said = (comments.get(card.id) || []).sort((a, b) => String(a.date).localeCompare(String(b.date)));
        if (said.length) {
          lines.push(words.comments);
          for (const action of said) {
            lost.comments += 1;
            const author = clean(action.memberCreator?.fullName || action.memberCreator?.username);
            const date = dayOf(action.date, zone) ?? '';
            const text = String(action.data.text).replace(/\r\n?/g, '\n').trim();
            lines.push(author ? fill(words.commentBy, { date, author, text }) : fill(words.comment, { date, text }));
          }
        }
        const own = checklists.filter((c) => c.idCard === card.id).sort(byPos);
        const steps = [];
        for (const checklist of own) {
          const prefix = own.length > 1 && clean(checklist.name) ? `${clean(checklist.name)}: ` : '';
          for (const item of [...(checklist.checkItems || [])].sort(byPos)) {
            const step = stepOf(`${prefix}${clean(item?.name)}`, item?.state === 'complete');
            if (step && clean(item?.name)) steps.push(step);
          }
        }
        const kept = fitSteps(steps, lines);
        // A reminder only while it is still to come: one long gone would go off the moment it arrived.
        const dueMs = Date.parse(card.due ?? '');
        // No reminder is null (or -1), not 0: Number(null) would be one at the due time.
        const minutes = card.dueReminder == null || card.dueReminder === '' ? NaN : Number(card.dueReminder);
        const remindMs = Number.isFinite(dueMs) && Number.isFinite(minutes) && minutes >= 0 ? dueMs - minutes * 60_000 : null;
        converted.push({
          ref: await refFor('tcard', card.id ?? `${list.id}:${card.name}`),
          title: cut(clean(card.name), LIMITS.title) || words.untitled,
          notes: notesOf(String(card.desc ?? '').replace(/\r\n?/g, '\n').trim() || null, lines),
          done,
          completed_at: done ? instantOf(card.dateLastActivity) : null,
          created_at: createdOf(card.id),
          due_date: due,
          remind_at: !done && remindMs && remindMs > now ? instant(remindMs) : null,
          important: false,
          priority: 'none',
          repeat: null,
          steps: kept,
        });
        report.tasks += 1;
        report.steps += kept.length;
        if (done) report.done += 1;
      }
      bundles.push({
        source,
        import_id: importId,
        dry_run: false,
        group: { name: groupName },
        lists: [{ ref: await refFor('tlist', list.id ?? list.name), ...nameAndIcon(list.name, words), tasks: converted }],
      });
      report.lists += 1;
    }
  }
  return { bundles, report, unread };
}
