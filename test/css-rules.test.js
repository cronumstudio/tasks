/**
 * The kit's rules for a style sheet, on Tasks's own (suite-core docs/web-kit.md, «Same in every
 * module», rule 24; suite tools/css-rules.mjs): the look's sizes by name, never with a number
 * beside them (that fails); sides said logically, and layouts that change at the brand's widths,
 * 640 and 960 px (those warn, with where).
 *
 *   npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookFallbacks, physicalSides, layoutWidths } from '../server/suite/tools/css-rules.mjs';

const CSS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'css');
const SHEETS = readdirSync(CSS).filter((f) => f.endsWith('.css'));
const read = (file) => readFileSync(path.join(CSS, file), 'utf8');
/** Where a side is physical on purpose: nowhere in this module. */
const PHYSICAL = null;
/** The containers that are the frame, whose widths are the screen's. */
const FRAME = ['tasks', 'kit-app'];

test('the look\'s sizes are said by name, never with a number beside them', () => {
  assert.ok(SHEETS.length >= 1);
  for (const file of SHEETS) {
    assert.deepEqual(lookFallbacks(read(file)).map((f) => `${file}:${f.line} ${f.text}`), [], file);
  }
});

test('sides are logical, physical only where a drawing runs left to right (warns)', (t) => {
  const found = SHEETS.flatMap((file) => physicalSides(read(file), { allow: PHYSICAL }).map((f) => `${file}:${f.line} ${f.text}`));
  for (const line of found) t.diagnostic(`physical side: ${line}`);
});

test('layouts change at the brand\'s widths, 640 and 960 (warns)', (t) => {
  const found = SHEETS.flatMap((file) => layoutWidths(read(file), { containers: FRAME }).map((f) => `${file}:${f.line} ${f.text}`));
  for (const line of found) t.diagnostic(`width off the brand's: ${line}`);
});
