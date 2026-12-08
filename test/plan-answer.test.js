/**
 * The plan as the browser is told it (store.js selfUser, in /api/me and the bootstrap) and the
 * barriers where a plan may say no: the same answer for a tab open with older code, and the same
 * 402s, to the app and to an assistant.
 *
 * In this process on a throwaway database of its own, with a catalog that caps the lists at one and
 * leaves sharing, attachments and templates out.
 *
 *   node --test test/plan-answer.test.js
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './checks.js';

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'tasks-plan-answer-'));
process.env.DATA_DIR = DATA_DIR;
process.env.PORT = '0';
process.env.PLANS = JSON.stringify({
  free: { name: 'Free', 'lists.max': 1, sharing: false, attachments: false, templates: false },
  pro: { name: 'Pro' },
});
delete process.env.DEFAULT_PLAN;
const load = (file) => import(pathToFileURL(path.join(ROOT, 'server', file)).href);

const { database, run, get, createUser } = await load('db.js');
const { suite } = await load('platform.js');
const { selfUser } = await load('store.js');
const { checkAttach } = await load('attachments.js');
const { createModule } = await load('module.js');
after(() => {
  database.db.close?.();
  try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* left for the system */ }
});

const person = (username, role = 'user') => createUser({ username, display_name: username, role });
const ana = person('ana');
const bob = person('bob');
const boss = person('boss', 'admin');
const withFiles = JSON.stringify({ allow_files: true });
const ownList = Number(run('INSERT INTO lists (owner_id, name, settings) VALUES (?, ?, ?)', ana.id, 'With files', withFiles).lastInsertRowid);
const ownedBy = (user) => get('SELECT COUNT(*) AS n FROM lists WHERE owner_id = ? AND deleted_at IS NULL', user.id).n;
const planOf = (user) => selfUser(get('SELECT * FROM users WHERE id = ?', user.id)).plan;
/** The plan's answer under the names the browser read before the suite's. */
const earlier = ({ id, nombre, caduca, limites, hay_planes: hayPlanes }) => ({ id, nombre, caduca, limites, hay_planes: hayPlanes });

const refusal = (fn) => {
  try {
    fn();
  } catch (err) {
    return { status: err.status, code: err.code, details: err.extra };
  }
  return null;
};

test('the plan keeps the names a tab with older code reads, exactly as they were', () => {
  assert.deepEqual(earlier(planOf(ana)), {
    id: 'free', nombre: 'Free', caduca: null,
    limites: { listas_max: 1, compartir: false, adjuntos: false, mcp: true, plantillas: false }, hay_planes: true,
  });
  assert.deepEqual(earlier(planOf(boss)), {
    id: 'free', nombre: 'Free', caduca: null,
    limites: { listas_max: null, compartir: true, adjuntos: true, mcp: true, plantillas: true }, hay_planes: true,
  }, 'the administrator: no caps');
  const until = new Date(Date.now() + 7 * 86400e3).toISOString();
  suite.entitlements.setPlan(bob.id, 'pro', { endsAt: until });
  const pro = earlier(planOf(bob));
  assert.equal(pro.id, 'pro');
  assert.equal(pro.nombre, 'Pro');
  assert.ok(pro.caduca && Date.parse(pro.caduca) === Date.parse(until), pro.caduca);
  assert.deepEqual(pro.limites, { listas_max: null, compartir: true, adjuntos: true, mcp: true, plantillas: true });
  suite.entitlements.setPlan(bob.id, null);
});

test('and in the suite\'s names, which the browser reads now', () => {
  const plan = planOf(ana);
  assert.deepEqual({ id: plan.id, name: plan.name, ends: plan.ends, several: plan.several }, { id: 'free', name: 'Free', ends: null, several: true });
  assert.deepEqual(plan.features, suite.entitlements.of(ana).features, 'every feature, as the suite says it');
  assert.deepEqual([plan.features['lists.max'], plan.features.sharing, plan.features.attachments, plan.features.templates], [1, false, false, false]);
  assert.equal(planOf(boss).features.templates, true);
  const until = new Date(Date.now() + 7 * 86400e3).toISOString();
  suite.entitlements.setPlan(bob.id, 'pro', { endsAt: until });
  const pro = planOf(bob);
  assert.equal(pro.name, 'Pro');
  assert.equal(pro.ends, pro.caduca);
  suite.entitlements.setPlan(bob.id, null);
});

test('the barriers answer the suite\'s 402 with its details, to the app and to an assistant', async () => {
  const task = Number(run('INSERT INTO tasks_tasks (list_id, title, created_by, updated_by) VALUES (?, ?, ?, ?)',
    ownList, 'With a photo', ana.id, ana.id).lastInsertRowid);
  assert.deepEqual(refusal(() => checkAttach(task, ana)), {
    status: 402, code: 'plan_feature', details: { feature: 'attachments', plan: 'free', plan_name: 'Free' },
  });

  const { mcp } = createModule();
  const call = async (user, name, args) => {
    try {
      const out = await mcp.tools.find((x) => x.name === name).handler(user, args);
      return { text: out.content?.[0]?.text ?? '', isError: Boolean(out.isError) };
    } catch (error) {
      return { text: mcp.describeError(error) ?? String(error?.message), isError: true };
    }
  };
  const owned = ownedBy(ana);
  assert.deepEqual(await call(ana, 'create_list', { name: 'Second' }),
    { text: `Your plan (Free) allows 1, and you already have ${owned}. (feature: lists.max)`, isError: true });
  assert.deepEqual(await call(ana, 'share_list', { list: String(ownList), username: 'bob' }),
    { text: 'Your plan (Free) doesn’t include this. (feature: sharing)', isError: true });
  assert.equal(ownedBy(ana), owned, 'nothing made');
});
