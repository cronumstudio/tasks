/**
 * TickTick (and Dida365, the same app in China), from its backup CSV, as bundles for POST /api/import
 * (server/import.js). The backup is made on the web: Settings › Account › Generate backup; it comes
 * as a CSV, or as a zip holding it.
 *
 * The file starts with a few lines about itself before its header ("Date: 2026-11-20+0000",
 * "Version: 7.1", and a "Status:" one in quotes over four lines, the codes of its Status column), so
 * the header is found as the first row with "List Name" and "Title". The columns are read by name:
 *
 *   Folder Name, List Name, Title, Kind, Tags, Content, Is Check list, Start Date, Due Date,
 *   Reminder, Repeat, Priority, Status, Created Time, Completed Time, Order, Timezone, Is All Day,
 *   Is Floating, Column Name, Column Order, View Mode, taskId, parentId
 *
 * - A folder is a group named after it, with its lists; the lists in no folder go to a group
 *   "TickTick". Each folder is its own source (`ticktick-<folder>`), as each Trello board is, so it
 *   keeps its group when brought again.
 * - Status in this file is 0 open, 1 completed and 2 archived (the API's codes are others): 1 and 2
 *   come done. A -1, "won't do", comes done too, with a line saying so.
 * - Dates are moments ("2026-12-03T23:00:00+0000"): a day without a time is midnight in the task's
 *   Timezone, so the day is read in that zone. Start Date is the day when there is no due date;
 *   when the two differ, the start is a line in the notes.
 * - Reminder is a trigger before or after the due moment, in ISO 8601 ("-PT30M", "PT0S",
 *   "P0DT9H0M0S" for 9:00 on a day without a time): the first one still to come is the reminder,
 *   the rest are counted. A time of day without a reminder stays behind: the task comes on its day.
 * - Repeat is an iCalendar RRULE ("FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE"), read as Google's
 *   (google-tasks.js parseRrule); one ours can't follow (TickTick's own extensions, "the second
 *   Monday", several rules) is a line in the notes, the task still on its day.
 * - Priority 0, 1, 3, 5 is none, low, medium, high. Tags and the kanban column go into the notes.
 * - A checklist's items are in Content, one a line, "▫" open and "▪" done: they become steps, and
 *   the rest of Content the notes. A subtask (parentId) is a step of its task, deeper ones marked
 *   "›" once per level more; a subtask's own date and text go into its task's notes.
 * - Kind NOTE is a note of TickTick's: it comes as a task with its text as notes.
 *
 * Attachments, comments, habits and focus records are not in the backup.
 */
import {
  LIMITS, WORDS, cut, clean, nameAndIcon, notesOf, fill, newImportId, refFor, zoneOr, todayIn,
  stepOf, fitSteps, counts, deviceZone, instant,
} from './common.js';
import { knownZone, dayIn } from './microsoft-todo.js';
import { parseRrule, repeatOf } from './google-tasks.js';
import { parseDelimited } from './table.js';
import { baseName } from './files.js';

export const SOURCE = 'ticktick';
export const GROUP_NAME = 'TickTick'; // i18n-exempt: TickTick's name for its app, the same in every language

/** The entries of a zip worth reading: the backup's CSV. */
export const wanted = (name) => /\.csv$/i.test(name);

/* ------------------------------- the file --------------------------------- */

const norm = (text) => String(text ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * The backup's rows from its header on: { header (lower case), rows }, or null when the text has no
 * TickTick header. Its delimiter is a comma; a semicolon or a tab is tried when there is none.
 */
export function backupRows(text) {
  for (const delimiter of [',', ';', '\t']) {
    const rows = parseDelimited(text, delimiter);
    const at = rows.findIndex((row) => {
      const cells = row.map(norm);
      return cells.includes('list name') && cells.includes('title');
    });
    if (at >= 0) return { header: rows[at].map(norm), rows: rows.slice(at + 1) };
  }
  return null;
}

/**
 * A moment of the backup's in ms, or null: "2026-12-03T23:00:00+0000", "…Z", or "2026-12-03
 * 23:00:00" (some exports, read as UTC as the others are).
 */
export function momentOf(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
  if (m) {
    const zone = !m[3] || /^z$/i.test(m[3]) ? 'Z' : m[3].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2');
    const ms = Date.parse(`${m[1]}T${m[2].length === 5 ? `${m[2]}:00` : m[2]}${zone}`);
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

/** An ISO 8601 duration ("-PT30M", "P0DT9H0M0S", "TRIGGER:-P1D") in ms, or null. */
export function durationOf(text) {
  const s = String(text ?? '').trim().replace(/^TRIGGER:/i, '');
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(s);
  if (!m || s.replace(/^[+-]/, '') === 'P' || /T$/i.test(s)) return null;
  const [, sign, w, d, h, min, sec] = m;
  const ms = ((((Number(w || 0) * 7 + Number(d || 0)) * 24 + Number(h || 0)) * 60 + Number(min || 0)) * 60 + Number(sec || 0)) * 1000;
  return sign === '-' ? -ms : ms;
}

const PRIORITY = { 1: 'low', 3: 'medium', 5: 'high' };
/** TickTick's priority, 0, 1, 3 or 5 (maybe written "p3"), as ours. */
export const priorityOf = (text) => PRIORITY[Number(String(text ?? '').trim().replace(/^p/i, ''))] ?? 'none';

/** Whether a cell says yes: "Y", "true", "1". */
const yes = (text) => /^(y|yes|true|1)$/i.test(String(text ?? '').trim());

/** The checklist marks of Content: "▫" open, "▪" done (and the same as GitHub writes them). */
const ITEM = /^\s*(?:([▫▪□■☐☑✓✔])|[-*]\s+\[( |x|X)\])\s*(.*)$/u;

/**
 * Content split into its checklist's items and the rest: { steps: [{ title, done }], text }.
 * Lines break with CR in the backup, or LF.
 */
export function contentOf(content, checklist) {
  const lines = String(content ?? '').split(/\r\n|\r|\n/);
  if (!checklist) return { steps: [], text: lines.join('\n').trim() };
  const steps = [];
  const rest = [];
  for (const line of lines) {
    const m = ITEM.exec(line);
    if (!m) {
      rest.push(line);
      continue;
    }
    const step = stepOf(m[3], m[1] ? '▪■☑✓✔'.includes(m[1]) : m[2] !== ' ');
    if (step) steps.push(step);
  }
  return { steps, text: rest.join('\n').trim() };
}

/** Sorting by TickTick's Order, a 64-bit number written as text: compared as one, the file's order kept for a tie. */
function byOrder(a, b) {
  const big = (row) => {
    try {
      return BigInt(String(row.order || '0').trim());
    } catch {
      return 0n;
    }
  };
  const x = big(a);
  const y = big(b);
  return x < y ? -1 : x > y ? 1 : a.at - b.at;
}

/** A folder's source: "ticktick-" and part of a hash of its name, within the bundle's 32 characters. */
async function sourceOf(folder) {
  return folder ? `${SOURCE}-${(await refFor('x', folder)).slice(2, 25)}` : SOURCE;
}

/* ------------------------------ the bundles ------------------------------- */

/**
 * The bundles of what was read (`files`: [{ name, text }], the backup's CSV or the one in its zip),
 * one per list, in the shape microsoft-todo.js toBundle answers, with each folder's group:
 *
 *   { bundles, report: { lists, tasks, steps, done, groups, lost: { sections, labels,
 *     unsupportedRepeat, starts, deepSteps, stepDetails, extraReminders, times, wontDo, noteTasks } }, unread }
 */
export async function fromTickTick(files, {
  timeZone = deviceZone(), now = Date.now(), groupName = GROUP_NAME, importId = newImportId(), labels = {},
} = {}) {
  const words = { ...WORDS, ...labels };
  const zone = zoneOr(timeZone);
  const today = todayIn(now, zone);
  const lost = counts(['sections', 'labels', 'unsupportedRepeat', 'starts', 'deepSteps', 'stepDetails', 'extraReminders', 'times', 'wontDo', 'noteTasks']);
  const report = { lists: 0, tasks: 0, steps: 0, done: 0, groups: [], lost };
  const unread = [];
  const rows = [];

  for (const file of files) {
    const backup = backupRows(file.text);
    if (!backup) {
      unread.push(baseName(file.name));
      continue;
    }
    const col = (row, name) => {
      const i = backup.header.indexOf(name);
      return i < 0 ? '' : String(row[i] ?? '');
    };
    for (const row of backup.rows) {
      if (row.every((cell) => !String(cell).trim())) continue;
      rows.push({
        at: rows.length,
        folder: clean(col(row, 'folder name')),
        list: clean(col(row, 'list name')),
        title: clean(col(row, 'title')),
        kind: col(row, 'kind').trim().toUpperCase(),
        tags: col(row, 'tags').split(',').map(clean).filter(Boolean),
        content: col(row, 'content'),
        checklist: yes(col(row, 'is check list')) || col(row, 'kind').trim().toUpperCase() === 'CHECKLIST',
        start: momentOf(col(row, 'start date')),
        due: momentOf(col(row, 'due date')),
        reminder: col(row, 'reminder'),
        repeat: col(row, 'repeat').trim(),
        priority: priorityOf(col(row, 'priority')),
        status: col(row, 'status').trim(),
        created: momentOf(col(row, 'created time')),
        completed: momentOf(col(row, 'completed time')),
        order: col(row, 'order'),
        zone: knownZone(col(row, 'timezone').trim()) ? col(row, 'timezone').trim() : zone,
        allDay: yes(col(row, 'is all day')),
        column: clean(col(row, 'column name')),
        id: col(row, 'taskid').trim(),
        parent: col(row, 'parentid').trim(),
      });
    }
  }

  // Subtasks under their task (a parent that isn't in the file leaves its subtask a task).
  const byId = new Map(rows.filter((r) => r.id).map((r) => [r.id, r]));
  const childrenOf = new Map();
  const tops = [];
  for (const row of rows) {
    if (row.parent && row.parent !== row.id && byId.has(row.parent)) {
      if (!childrenOf.has(row.parent)) childrenOf.set(row.parent, []);
      childrenOf.get(row.parent).push(row);
    } else tops.push(row);
  }

  // Lists in the order their first task came, under their folders.
  const lists = new Map();
  for (const row of tops) {
    const key = `${row.folder}\u0000${row.list}`;
    if (!lists.has(key)) lists.set(key, { folder: row.folder, name: row.list, rows: [] });
    lists.get(key).rows.push(row);
  }

  const dayOfRow = (ms, row) => (ms == null ? null : dayIn(ms, row.zone));
  const isDone = (row) => ['1', '2', '-1'].includes(row.status);

  const bundles = [];
  const sources = new Map();
  for (const list of lists.values()) {
    if (!sources.has(list.folder)) {
      sources.set(list.folder, await sourceOf(list.folder));
      report.groups.push(list.folder ? cut(list.folder, LIMITS.name) : groupName);
    }
    const seen = new Map();
    const converted = [];
    for (const row of [...list.rows].sort(byOrder)) {
      const lines = [];
      const done = isDone(row);
      const { steps: items, text } = contentOf(row.content, row.checklist);
      const steps = [...items];
      // Its subtasks, depth first, each level marked once more.
      const walk = (parent, depth, visited) => {
        for (const kid of [...(childrenOf.get(parent.id) || [])].sort(byOrder)) {
          if (visited.has(kid.id)) continue;
          visited.add(kid.id);
          if (depth > 0) lost.deepSteps += 1;
          const step = stepOf(`${'› '.repeat(depth)}${kid.title}`, isDone(kid));
          if (step) steps.push(step);
          const kidText = contentOf(kid.content, kid.checklist);
          kidText.steps.forEach((item) => {
            const sub = stepOf(`${'› '.repeat(depth + 1)}${item.title}`, item.done);
            if (sub) steps.push(sub);
          });
          const extra = [dayOfRow(kid.due ?? kid.start, kid), clean(kidText.text)].filter(Boolean).join(' — ');
          if (extra) {
            lost.stepDetails += 1;
            lines.push(fill(words.step, { step: kid.title || words.untitled, text: extra }));
          }
          walk(kid, depth + 1, visited);
        }
      };
      walk(row, 0, new Set([row.id]));

      // The day: the due one, else the start; a start of its own is a line.
      const dueMs = row.due ?? row.start;
      let due = dayOfRow(dueMs, row);
      const startDay = dayOfRow(row.start, row);
      if (row.due != null && startDay && startDay !== due) {
        lost.starts += 1;
        lines.push(fill(words.start, { date: startDay }));
      }

      // The repeat, only while the task is open: done, its next one is TickTick's own task.
      let repeat = null;
      if (row.repeat && !done) {
        const rules = row.repeat.split(/\r\n|\r|\n/).map((r) => r.trim()).filter(Boolean);
        const made = rules.length === 1 ? repeatOf(parseRrule(rules[0]), due, today, startDay) : null;
        if (made) ({ rule: repeat, due } = made);
        else {
          lost.unsupportedRepeat += 1;
          lines.push(fill(words.repeated, { rule: rules.join(' · ') }));
        }
      }

      // The first reminder still to come, from the due moment; one that rang stays in TickTick.
      let remindAt = null;
      if (!done && dueMs != null) {
        const triggers = row.reminder.split(/[,\r\n]+/).map(durationOf).filter((x) => x != null);
        const coming = triggers.map((ms) => dueMs + ms).filter((ms) => ms > now).sort((a, b) => a - b);
        if (coming.length) remindAt = instant(coming[0]);
        if (triggers.length > 1) lost.extraReminders += triggers.length - 1;
        if (!triggers.length && !row.allDay && !isMidnight(dueMs, row.zone)) lost.times += 1;
      }

      if (row.status === '-1') {
        lost.wontDo += 1;
        lines.push(words.wontDo);
      }
      if (row.kind === 'NOTE') lost.noteTasks += 1;
      if (row.column) {
        lost.sections += 1;
        lines.push(fill(words.section, { name: row.column }));
      }
      if (row.tags.length) {
        lost.labels += 1;
        lines.push(fill(words.labels, { names: row.tags.map((tag) => `#${tag}`).join(words.join) }));
      }
      const kept = fitSteps(steps, lines);
      const title = cut(row.title, LIMITS.title) || words.untitled;
      const n = (seen.get(title) ?? 0) + 1;
      seen.set(title, n);
      converted.push({
        ref: await refFor('ticktick', row.id || `${list.folder}\u0000${list.name}\u0000${title}\u0000${n}`),
        title,
        notes: notesOf(text || null, lines),
        done,
        completed_at: done && row.completed != null ? instant(row.completed) : null,
        created_at: row.created != null ? instant(row.created) : null,
        due_date: due,
        remind_at: remindAt,
        important: false,
        priority: row.priority,
        repeat,
        steps: kept,
      });
      report.tasks += 1;
      report.steps += kept.length;
      if (done) report.done += 1;
    }
    bundles.push({
      source: sources.get(list.folder),
      import_id: importId,
      dry_run: false,
      group: { name: list.folder ? cut(list.folder, LIMITS.name) : groupName },
      lists: [{ ref: await refFor('ttlist', `${list.folder}\u0000${list.name}`), ...nameAndIcon(list.name, words), tasks: converted }],
    });
    report.lists += 1;
  }
  return { bundles, report, unread };
}

/** Whether a moment is midnight in `zone`: a day without a time of day. */
function isMidnight(ms, zone) {
  const day = dayIn(ms, zone);
  return dayIn(ms - 1, zone) !== day;
}
