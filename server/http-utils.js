import {
  HttpError, createRouter, sendJson, readJson, str, oneOf, badRequest, unauthorized, forbidden, notFound,
  color as hexColor, dateOnly, intInRange,
} from './suite/http.js';

/**
 * The suite's HTTP layer (suite/http.js): errors as codes (`{ error: code,
 * ...extra }`, which the browser turns into a sentence in the person's
 * language from its catalogs), the router, reading requests (a JSON body must
 * say `Content-Type: application/json`, as every client of Tasks always has)
 * and the field validators. What is Tasks' own is here: the conflict of a
 * late change (`stale`), the instant of a reminder, and the codes it answers
 * for a colour, a date and a number (the suite's checks).
 */
export {
  HttpError, createRouter, sendJson, readJson, str, oneOf, badRequest, unauthorized, forbidden, notFound,
};

/** The change arrives too late: someone touched that after it was made. */
export const stale = (code, extra) => new HttpError(409, code, { stale: true, ...extra });

/* ------------------------------- validation ------------------------------ */

/** A colour as #rrggbb, lowercased (the suite's check), refused as `invalid_color`. */
export function color(value, fallback = '#2564cf') {
  return hexColor(value, { fallback, code: 'invalid_color' });
}

/**
 * Accepts YYYY-MM-DD (or null). A full ISO timestamp is tolerated and cut to its day. Not written
 * so is `date_format`; a day the calendar doesn't have (2026-02-31), or one outside the years the
 * suite takes (its isoDate, which an assistant's dates pass too, and the host's Calendar and Today),
 * `field_invalid`.
 */
export function dateOrNull(value, field = 'due_date') {
  return dateOnly(value, { field, code: 'date_format', invalid: 'field_invalid' });
}

/**
 * An instant (or null): an ISO timestamp with its zone, as the browser sends
 * `toISOString()`. → the same instant in UTC ("2026-10-03T07:00:00.000Z").
 * A time without its zone is refused: whose nine o'clock it was cannot be known.
 */
export function instantOrNull(value, field) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(value)) {
    throw badRequest('field_invalid', { field });
  }
  const ms = Date.parse(value);
  const year = new Date(ms).getUTCFullYear();
  if (Number.isNaN(ms) || year < 2000 || year > 2200) throw badRequest('field_invalid', { field });
  return new Date(ms).toISOString();
}

/** A whole number (or null), refused as `field_invalid` (the suite's check). */
export function intOrNull(value, field) {
  return intInRange(value, { field });
}
