/**
 * Statements per MCP answer (from scripts/smoke-test.js, 1.103.0).
 *
 * The busiest answers of the assistant, run in another process on a database of its own
 * (scripts/query-counts.js): each one costs a fixed number of SQL statements, however many
 * tasks it tells, instead of five or six per task on the one process that serves Cronum Work.
 *
 *   node --test test/query-counts.test.js
 */
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { checks, ROOT } from './checks.js';

test('Statements per MCP answer', (t) => checks(t, async ({ check }) => {
  // Its own throwaway database, which it deletes when done: never this test's nor the install's.
  const { DATA_DIR: _theirs, ...envWithoutData } = process.env;
  const measure = (tasks, history, lists = 10) => {
    const out = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'query-counts.js'),
      '--tasks', String(tasks), '--lists', String(lists), '--history', String(history), '--runs', '0', '--json'],
    { cwd: ROOT, env: { ...envWithoutData, PORT: '0' }, encoding: 'utf8', timeout: 120000 });
    const found = JSON.parse(out.stdout.split('RESULT')[1] || 'null');
    if (!found) check(`query-counts.js ran with ${tasks} tasks`, false, `${out.stdout}\n${out.stderr}`.slice(-2000));
    return found;
  };
  const small = measure(120, 50);
  const large = measure(400, 300);
  if (small && large) {
    const of = (run, name) => run.results.find((r) => r.name.startsWith(name)) || {};
    // The most each may take: what it reads, its lists and people, its steps and attachments.
    // An edit by reference adds to the lookup what updateTask itself does (access, the row, its
    // steps, the notices). A search that fills its 50 counts the rest: one statement more.
    const ceilings = [
      ['get_agenda', 8], ['list_my_day (tomorrow)', 9], ['list_my_day', 12], ['list_important', 9],
      ['search_tasks ("item 77"', 8], ['search_tasks ("item 1"', 9, 'one more when it fills its 50'],
      ['list_tasks', 7], ['cards: 30 task cards', 3], ['cards: every list card', 2],
      ['update_task by name', 14], ['update_task by #n', 14], ['update_task by id', 13],
      ['complete by name + uncomplete by id', 28], ['complete in Groceries by name', 23],
    ];
    for (const [name, most, grows] of ceilings) {
      const a = of(small, name).queries;
      const b = of(large, name).queries;
      check(`${name}: at most ${most} statements, ${grows ? `${grows}` : 'the same with 120 tasks as with 400'}`,
        (grows ? b - a <= 1 : a === b) && b <= most, `120 tasks: ${a}, 400 tasks: ${b}`);
    }
    check('A search with more results than it lists says how many more, and to narrow it',
      /^…and \d+ more: narrow the search to see them\.$/.test(of(large, 'search_tasks ("item 1"').last || ''), of(large, 'search_tasks ("item 1"').last);
    check('Cards read in a batch are the ones read one by one (gone, someone else\'s, unknown ids included)',
      small.sameCards && large.sameCards);
  }
  // The workspace and the answers that tell every list: a fixed number of statements however many
  // lists there are (236 for the bootstrap of 33 lists and 256 for the summary before).
  const wide = measure(400, 300, 30);
  if (large && wide) {
    const of = (run, name) => run.results.find((r) => r.name.startsWith(name)) || {};
    for (const [name, most] of [['workspace + smart counts', 22], ['summary', 4], ['list_lists', 6], ['counters (GET /api/counts)', 12]]) {
      const a = of(large, name).queries;
      const b = of(wide, name).queries;
      check(`${name}: at most ${most} statements, the same with 11 lists as with 31`, a === b && b <= most, `11 lists: ${a}, 31 lists: ${b}`);
    }
    check('The counters alone are the ones the workspace tells', large.sameCounters && wide.sameCounters);
  }
}));
