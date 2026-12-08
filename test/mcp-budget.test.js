/**
 * What Tasks's tools cost every conversation: `tools/list` goes whole into the assistant's
 * context on most clients (claude.ai, ChatGPT), each time. Each long parameter description is said
 * in full once and by its first sentence after (suite-core mcp-kit.js, trimRepeats), and this
 * fails when the list grows past its budget: a new tool or a longer description is then a
 * decision, with the budget raised in the same change, not an accident.
 *
 * And the list is the same wherever it is served: on its own (/mcp, createApp) and in Cronum
 * Work's host (suite-core host.js hostMcp, which takes the module's tools as they are and puts
 * `tasks_` before their names).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Importing the module opens its database: a temporary one, never the project's data/.
process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-budget-'));
const { createModule } = await import('../server/module.js');
const { hostMcp } = await import('../server/suite/host.js');
const { toolsListSize, trimRepeats } = await import('../server/suite/mcp-kit.js');

// The characters of tools/list in 1.110.0 (23 642), and 21 957 in 1.137.1, with shorter texts so that Cronum
// Work's whole list fits in 45 500; with a little room for a fix. 22 400 in 1.158.0, for update_task's
// `give` (giving a task away is asked for, not done and said after). Raised to 23 000 after
// measuring 22 923 with suite-core 0.293.0 and later, whose shared MCP texts grew; raised, not
// trimmed.
const BUDGET = 23_000;

const { mcp } = createModule();

test('tools/list stays within its budget', () => {
  const size = toolsListSize(mcp.tools);
  assert.ok(size <= BUDGET, `tools/list takes ${size} characters, over the budget of ${BUDGET}: shorten what was added, or raise BUDGET on purpose`);
});

test('each long parameter description is said in full only once', () => {
  assert.equal(toolsListSize(trimRepeats(mcp.tools)), toolsListSize(mcp.tools));
});

test("Cronum Work's host announces the same tools, with the module's prefix", () => {
  const host = hostMcp({ modules: [{ mount: 'tasks', parts: { mcp } }] });
  const announced = (t) => ({ description: t.description, inputSchema: t.inputSchema, annotations: t.annotations });
  const own = host.tools.filter((t) => t.module === 'tasks');
  assert.deepEqual(own.map((t) => t.name), mcp.tools.map((t) => `tasks_${t.name}`));
  assert.deepEqual(own.map(announced), mcp.tools.map(announced));
});

// What reaches outside Cronum Work is said by openWorldHint, which the connector directories (Claude,
// ChatGPT) check: a download from a link, and an invitation emailed to the address the tool is given,
// as Projects' and Next's share_project. Cronum Work's docs/directory-listing.md names them too.
test('the tools that reach outside Cronum Work say so, and only they', () => {
  const outside = mcp.tools.filter((t) => t.annotations?.openWorldHint === true).map((t) => t.name).sort();
  assert.deepEqual(outside, ['attach_to_task', 'share_list']);
  for (const t of mcp.tools) assert.equal(typeof t.annotations?.openWorldHint, 'boolean', t.name);
});

// Editing a task writes over its title, date and notes and can move it to another list: the
// directories (ChatGPT's) flag it if it is not destructive. Idempotent all the same.
test('what writes over a task or a list is destructive, so clients ask before they run it', () => {
  for (const name of ['update_task', 'update_list', 'apply_category_template']) {
    const t = mcp.tools.find((x) => x.name === name);
    assert.deepEqual({ ...t.annotations },
      { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }, name);
  }
});
