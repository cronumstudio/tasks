/**
 * The instruction people paste into an assistant, and what to say to it under it
 * (public/js/standing.js): the keys Settings › Your AI draws (the kit's openSettings), the host
 * lists for every module (server/module.js) and Cronum Work's prompt reads, as they have always
 * been, and their words in every language byte for byte. A change of these texts on purpose
 * changes the fingerprints here too.
 *
 *   node --test test/standing-texts.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogsOf } from '../server/suite/tools/i18n.mjs';
import { STANDING, STANDING_MORE, STANDING_SETUP, standingMore, SITE } from '../public/js/standing.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalogs = catalogsOf(path.join(ROOT, 'public', 'i18n'));
const EXAMPLES = ['home', 'freelance', 'team', 'trip', 'morning', 'agent'];

/** A text's length and its FNV-1a hash (32 bits): any byte changed changes it. */
function fingerprint(text) {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${text.length}:${hash}`;
}

/** Per language: the instruction, then what goes under it, each line after the other. */
const PRINTS = {
  en: ['302:1042756925', '615:2513588259'],
  es: ['335:1635297795', '634:637336852'],
  fr: ['345:3420598942', '703:1729807140'],
  de: ['335:1330790564', '683:4159275812'],
  it: ['326:2362976725', '672:3222116760'],
};

test('the instruction, what goes under it and the website are the ones Tasks has always declared', () => {
  assert.equal(STANDING, 'settings.mcp.standingText');
  assert.deepEqual(STANDING_MORE, [
    'settings.mcp.examplesTitle',
    ...EXAMPLES.map((k) => [`settings.mcp.examples.${k}`, `settings.mcp.examples.${k}Ask`]),
  ]);
  assert.equal(SITE, 'https://cronumstudio.com/work/tasks/');
  // In Cronum Work one prompt saves every module's instruction; on its own Tasks' own prompt goes last.
  assert.equal(standingMore(true), STANDING_MORE);
  assert.deepEqual(standingMore(false), [...STANDING_MORE, STANDING_SETUP]);
  assert.equal(STANDING_SETUP, 'settings.mcp.standingPrompt');
});

test('their words in every language are what people have always copied, byte for byte', () => {
  for (const [lang, [instruction, more]] of Object.entries(PRINTS)) {
    const words = catalogs[lang];
    assert.equal(fingerprint(words[STANDING]), instruction, `${lang}: the instruction`);
    assert.equal(fingerprint(STANDING_MORE.flat().map((key) => words[key]).join('\n')), more, `${lang}: what goes under it`);
    assert.ok(words[STANDING_SETUP], `${lang}: the prompt that saves it`);
  }
});
