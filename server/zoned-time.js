/**
 * Wall-clock times in a time zone, without any library: what the runtime's
 * Intl already knows. A reminder is stored as an instant; these turn the time a
 * person means ("tomorrow at 9", where they live) into one, and back.
 *
 * Its own module, with nothing but Intl, so it can be tested on its own.
 */

const partsFormats = new Map();

/** The wall-clock parts of an instant in a zone: { year, month, day, hour, minute, second }. */
function wallClock(ms, zone) {
  if (!partsFormats.has(zone)) {
    partsFormats.set(zone, new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return Object.fromEntries(partsFormats.get(zone).formatToParts(new Date(ms))
    .filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]));
}

/** How far ahead of UTC a zone is at an instant, in ms. */
function offsetAt(ms, zone) {
  const p = wallClock(ms, zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant of a wall-clock time in a zone. The offset is looked up twice
 * because it can change in between (the night the clocks change): a time that
 * does not exist that night lands just after the gap.
 */
export function zonedToInstant(year, month, day, hour, minute, zone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const first = guess - offsetAt(guess, zone);
  return new Date(guess - offsetAt(first, zone));
}

/**
 * The same wall-clock time `days` calendar days later, in `zone`: a reminder at 09:00 moved a week
 * stays at 09:00 across the night the clocks change (a repeating task's, store.js). ISO in UTC.
 */
export function shiftDays(iso, days, zone) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const p = wallClock(ms, zone);
  return zonedToInstant(p.year, p.month, p.day + days, p.hour, p.minute, zone).toISOString();
}

/** "2026-10-03 09:00 +02:00": an instant as a person in `zone` reads it, with its offset so it cannot be misread. */
export function zonedStamp(iso, zone) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const p = wallClock(ms, zone);
  const pad = (n) => String(n).padStart(2, '0');
  const offset = Math.round(offsetAt(ms, zone) / 60000);
  const abs = Math.abs(offset);
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)} `
    + `${offset < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/**
 * A stored instant, in ms: Tasks writes ISO strings, and SQLite's datetime('now') writes UTC
 * without its zone ('2026-10-21 18:22:00'); both read as the same instant. → ms, or null.
 */
export function storedInstant(value) {
  if (!value) return null;
  const text = String(value);
  const ms = Date.parse(/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(text) ? text : `${text.replace(' ', 'T')}Z`);
  return Number.isNaN(ms) ? null : ms;
}
