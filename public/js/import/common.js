/**
 * What the file importers (google-tasks.js, todoist.js, trello.js) share with each other and with
 * Microsoft To Do's (microsoft-todo.js, whose helpers these are): the bundle's limits, its refs,
 * texts cut to fit, notes with lines added under them, and days and moments in the person's zone.
 * Like the converters, it imports nothing of the page: the tests run them in Node.
 */
import {
  LIMITS, cut, clean, nameAndIcon, notesOf, dayIn, knownZone, fill, newImportId, instant, deviceZone, fromWall,
} from './microsoft-todo.js';

export { LIMITS, cut, clean, nameAndIcon, notesOf, fill, newImportId, deviceZone, instant };

/** The moment (ms) a day's time of day ("HH:MM") is in `zone`, summer time included. */
export function momentAt(day, time, zone) {
  const [y, m, d] = day.split('-').map(Number);
  const [h, min] = time.split(':').map(Number);
  return fromWall(Date.UTC(y, m - 1, d, h, min), zone);
}

/**
 * A stable ref from an id at the source, as the bundle wants them (/^[\w-]{8,64}$/): `prefix`,
 * then the first 40 hex digits of the id's SHA-256. The same id always gives the same ref, which is
 * how an import done again knows what it already brought.
 */
export async function refFor(prefix, id) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(id)));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${hex.slice(0, 40)}`;
}

/** The zone to read in: the person's when this runtime knows it, else UTC. */
export const zoneOr = (zone) => (knownZone(zone) ? zone : 'UTC');

/** A moment as the bundle writes them ("2026-11-20T10:00:00Z"), from any text Date reads; null when none. */
export function instantOf(text) {
  if (text == null || text === '') return null;
  const ms = Date.parse(String(text));
  return Number.isFinite(ms) ? instant(ms) : null;
}

/** The day a moment falls on in `zone` ("2026-11-20"), or null. */
export function dayOf(text, zone) {
  if (text == null || text === '') return null;
  const ms = Date.parse(String(text));
  return Number.isFinite(ms) ? dayIn(ms, zone) : null;
}

/** Today in `zone`, at the moment `now`. */
export const todayIn = (now, zone) => dayIn(new Date(now).getTime(), zone);

/** A step as the bundle takes it: its title cut to fit, or null for an empty one. */
export function stepOf(title, done) {
  const text = clean(title);
  return text ? { title: cut(text, LIMITS.step), done: Boolean(done) } : null;
}

/**
 * Steps beyond the most a task takes: the first LIMITS.steps stay steps, the rest go to the
 * notes as a checklist, so none is lost.
 */
export function fitSteps(steps, lines) {
  if (steps.length <= LIMITS.steps) return steps;
  for (const step of steps.slice(LIMITS.steps)) lines.push(`- [${step.done ? 'x' : ' '}] ${step.title}`);
  return steps.slice(0, LIMITS.steps);
}

/** An empty count of each key, for a converter's report of what can't come over as it is. */
export const counts = (keys) => Object.fromEntries(keys.map((k) => [k, 0]));

/**
 * The words the file importers write into a task's notes, in English: the page passes its own, in
 * the person's language (import.file.words.*), with the same placeholders.
 */
export const WORDS = {
  untitled: 'Untitled',
  link: 'Link: {link}',
  repeated: 'Repeated: {rule}',
  date: 'Date: {date}',
  deadline: 'Deadline: {date}',
  start: 'Start: {date}',
  section: 'Section: {name}',
  labels: 'Labels: {names}',
  comments: 'Comments:',
  comment: '{date}: {text}',
  commentBy: '{date}, {author}: {text}',
  file: 'Attachment: {name} ({link})',
  step: '“{step}”: {text}',
  field: '{name}: {value}',
  wontDo: 'Won’t do', // i18n-exempt: the English default; the page passes import.file.words.wontDo
  join: ', ',
};
