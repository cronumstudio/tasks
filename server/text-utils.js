/** Text normalisation shared by search, the history and the MCP. */
import { nameKey } from './suite/resolve.js';

/**
 * Lowercase, without accents or punctuation, keeping every alphabet's letters, digits and emoji:
 * "Café Molido" → "cafe molido", and œ, æ and ß spelled out. The suite's nameKey (resolve.js),
 * which every module compares names with: kept to a–z, "Молоко", "牛乳" or "🍞" came out empty,
 * so they had no history and a section of that name was made again each time. A title of plain
 * ASCII keys as it did before; the history keyed before from any other was keyed again from its
 * titles (migration 20).
 */
export function norm(text) {
  return nameKey(text);
}

/**
 * A leading amount with an optional unit: "2 ", "500 g ", "3 packs of ".
 * The units are the common ones of the four languages (Spanish, English,
 * French, German), written as `norm()` leaves them.
 */
const LEADING_QUANTITY = new RegExp(
  '^(\\d+([.,]\\d+)?\\s*('
  + [
    // symbols and abbreviations
    'kg', 'g', 'gr', 'l', 'ml', 'cl', 'oz', 'lb', 'lbs', 'ud', 'uds', 'pc', 'pcs', 'stk',
    // Spanish
    'unidades', 'paquetes?', 'botes?', 'cajas?', 'docenas?',
    // English
    'units?', 'pieces?', 'packs?', 'packages?', 'cans?', 'jars?', 'bottles?', 'boxes', 'box', 'dozen',
    // French
    'unites?', 'paquets?', 'boites?', 'bouteilles?', 'conserves?', 'douzaines?',
    // German
    'stuck', 'packung(?:en)?', 'pck', 'dosen?', 'glas', 'glaser', 'flaschen?', 'kisten?', 'karton', 'dutzend',
  ].join('|')
  + ')?\\s+(?:(?:of|d)\\s+)?)',   // "6 packs of beer", "3 bouteilles d'eau"
);

/** Removes the leading amount to group in the history: "2 loaves of bread" → "loaves of bread". */
export function itemKey(title) {
  return norm(title).replace(LEADING_QUANTITY, '').trim() || norm(title);
}
