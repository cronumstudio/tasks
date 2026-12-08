/**
 * Plans and the suite's plans (from scripts/smoke-test.js).
 *
 * Today everything is free and unlimited (the smoke test runs without PLANS, and checks it). Here,
 * each on an install of its own: an example catalog, a free account with caps and a paid one
 * without them, to see that each barrier is in its place; then the suite's catalog
 * (PLANS=cronum-work), its Free and Pro, and the sweep that follows Free's 90 days.
 *
 *   node --test test/plans.test.js
 */
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import fsm, { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../server/suite/tools/test-kit.mjs';
import { checks, SERVER, ROOT, COOKIE_NAME } from './checks.js';

test('Plans', (t) => checks(t, async ({ check, started }) => {
  const EXAMPLE_PLANS = JSON.stringify({
    // A storage cap small enough to reach in a test (the real ones: 50 MB, 5 GB, 10 GB). Every
    // plan says it: one that doesn't has no cap, and the most generous plan someone has wins.
    free: { nombre: 'Gratis', 'lists.max': 4, sharing: false, attachments: false, mcp: false, 'storage.mb': 1 },
    pro: { nombre: 'Pro', 'storage.mb': 1 },
  });
  // A catalog with a misspelled key, a default plan that isn't there or the old "gratis"
  // stop the start: suite-core's (test/entitlements.test.js, test/app.test.js).
  const installEnv = { DEFAULT_LANGUAGE: 'es', ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', PLANS: EXAMPLE_PLANS };
  const app = await startApp(SERVER, { prefix: 'tasks-plans-', env: installEnv });
  t.after(() => app.stop());
  started('It starts with a plans catalog', app.down, app.log);
  const BASE3 = app.base;
  const DATA3 = app.dataDir;
  // The install's environment, for what asks its database from another process.
  const env = { ...process.env, ...installEnv, DATA_DIR: DATA3, BASE_URL: BASE3, SECURE_COOKIES: 'false' };

  const session = () => {
    let cookie = '';
    return async (method, route, body) => {
      const res = await fetch(BASE3 + route, {
        method,
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const fresh = (res.headers.getSetCookie?.() || []).find((c) => c.startsWith(`${COOKIE_NAME}=`));
      if (fresh) cookie = fresh.split(';')[0];
      const text = await res.text();
      let data = text;
      try { data = JSON.parse(text); } catch { /* not JSON */ }
      return { status: res.status, data, cookie };
    };
  };
  const boss = session();
  await boss('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  await boss('POST', '/api/admin/users', { username: 'carla', password: 'carla-secret', display_name: 'Carla' });
  await boss('POST', '/api/admin/users', { username: 'dani', password: 'dani-secret1', display_name: 'Dani' });
  const carla = session();
  await carla('POST', '/api/auth/login', { username: 'carla', password: 'carla-secret' });

  const me = (await carla('GET', '/api/me')).data.user;
  // `nombre` is the API's key for the plan's display name (the PLANS entry has it as `nombre`).
  check('Without an assigned plan one has the default one', me.plan?.id === 'free' && me.plan.nombre === 'Gratis', JSON.stringify(me.plan));
  check('The interface knows there are plans to choose from', me.plan?.hay_planes === true);
  check('And what its own includes', me.plan?.limites?.listas_max === 4 && me.plan.limites.mcp === false, JSON.stringify(me.plan?.limites));

  const fourth = await carla('POST', '/api/lists', { name: 'Cuarta' });
  check('Within the cap, lists are created', fourth.status === 201, JSON.stringify(fourth.data));
  const fifth = await carla('POST', '/api/lists', { name: 'Quinta' });
  // The 402 carries the suite's code and the details the interface writes the sentence from.
  check('Past the cap, 402 with the plan_limit code and its details',
    fifth.status === 402 && fifth.data?.error === 'plan_limit' && fifth.data.feature === 'lists.max'
    && fifth.data.limit === 4 && fifth.data.current === 4 && fifth.data.plan === 'free' && fifth.data.plan_name === 'Gratis',
    JSON.stringify(fifth.data));

  const own = (await carla('GET', '/api/bootstrap')).data.lists[0];
  const share = await carla('POST', `/api/lists/${own.id}/share`, { username: 'dani' });
  check('Sharing, if the plan does not include it, is refused too',
    share.status === 402 && share.data?.error === 'plan_feature' && share.data.feature === 'sharing' && share.data.plan === 'free',
    JSON.stringify(share.data));

  const task = await carla('POST', `/api/lists/${own.id}/tasks`, { title: 'Con foto' });
  const photo = await fetch(`${BASE3}/api/tasks/${task.data.id}/files?name=foto.jpg`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg', Cookie: task.cookie },
    body: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(80, 7)]),
  });
  const photoData = await photo.json().catch(() => null);
  check('Nor can photos be attached',
    photo.status === 402 && photoData?.error === 'plan_feature' && photoData.feature === 'attachments', JSON.stringify(photoData));

  const token = (await carla('POST', '/api/me/tokens', { name: 'Claude' })).data.token;
  const rpc = async (method, params = {}) => (await fetch(`${BASE3}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })).json();
  const toolList = await rpc('tools/list');
  check('Without MCP in the plan, the connector still connects', toolList.result?.tools?.length > 10);
  const call = await rpc('tools/call', { name: 'list_lists', arguments: {} });
  // The suite asks the plan before the tool runs (the tools need its `mcp` feature, mcp.js), and
  // says what is left out in a sentence the assistant can pass on.
  check('But the tools explain that the plan does not include it',
    call.result?.isError && /plan does not include using Tasks from an assistant/.test(call.result.content[0].text),
    JSON.stringify(call.result));

  // The catalog and each person's plan are the suite's /admin.
  const catalog = await boss('GET', '/api/admin/plans');
  check('The administrator sees the catalog', catalog.data?.plans?.map((p) => p.id).join() === 'free,pro'
    && catalog.data.defaultPlan === 'free', JSON.stringify(catalog.data));
  check('Which is not for everyone else', (await carla('GET', '/api/admin/plans')).status === 403);
  check('A plan that does not exist is not assigned',
    (await boss('PUT', `/api/admin/users/${me.id}/plan`, { plan: 'oro' })).status === 400);

  const toPro = await boss('PUT', `/api/admin/users/${me.id}/plan`, { plan: 'pro' });
  check('The administrator moves them to Pro', toPro.status === 200);
  check('And it shows right away', (await carla('GET', '/api/me')).data.user.plan?.id === 'pro');
  check('With Pro, more lists', (await carla('POST', '/api/lists', { name: 'Quinta' })).status === 201);
  check('With Pro, sharing', (await carla('POST', `/api/lists/${own.id}/share`, { username: 'dani' })).status === 200);
  const withMcp = await rpc('tools/call', { name: 'list_lists', arguments: {} });
  check('With Pro, Claude', !withMcp.result?.isError, JSON.stringify(withMcp.result).slice(0, 200));
  // Storage: what a person keeps in photos and files, the trash included, up to the plan's MB.
  const storageTask = await carla('POST', `/api/lists/${own.id}/tasks`, { title: 'Fotos grandes' });
  const bigPhoto = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(600 * 1024, 7)]);
  const send = (name) => fetch(`${BASE3}/api/tasks/${storageTask.data.id}/files?name=${name}`, {
    method: 'POST', headers: { 'Content-Type': 'image/jpeg', Cookie: storageTask.cookie }, body: bigPhoto,
  }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
  const firstPhoto = await send('una.jpg');
  const secondPhoto = await send('dos.jpg');
  const kept = fsm.readdirSync(path.join(DATA3, 'uploads'), { recursive: true }).filter((f) => /\.jpg$/.test(String(f)));
  check('The plan’s storage caps photos: within it they go in, past it 402 plan_limit, and the file is not kept',
    firstPhoto.status === 201 && secondPhoto.status === 402 && secondPhoto.data?.error === 'plan_limit'
    && secondPhoto.data.feature === 'storage.mb' && secondPhoto.data.limit === '1 MB' && kept.length === 1,
    JSON.stringify([firstPhoto.status, secondPhoto.data, kept.length]));

  await boss('PUT', `/api/admin/users/${me.id}/plan`, { plan: 'pro', ends_at: '2020-01-01T00:00:00Z' });
  const expired = (await carla('GET', '/api/me')).data.user.plan;
  check('An expired plan goes back to the default one by itself', expired?.id === 'free', JSON.stringify(expired));
  const trialEnd = new Date(Date.now() + 14 * 86400e3).toISOString();
  await boss('PUT', `/api/admin/users/${me.id}/plan`, { plan: 'pro', ends_at: trialEnd });
  const trial = (await carla('GET', '/api/me')).data.user.plan;
  check('And one with a date ahead is valid until then', trial?.id === 'pro' && !!trial.caduca, JSON.stringify(trial));
  await boss('PUT', `/api/admin/users/${me.id}/plan`, { plan: null });
  check('plan: null returns to the default one', (await carla('GET', '/api/me')).data.user.plan?.id === 'free');

  // What someone has, for the Usage of their account at Cronum Work's /admin (createModule().usage):
  // asked in another process on this install's database, as the host would in its own.
  const usageOf = (...ids) => {
    const out = spawnSync(process.execPath, ['--input-type=module', '-e',
      `const { createModule } = await import('./server/module.js'); const { usage } = createModule();
       console.log('RESULT' + JSON.stringify(${JSON.stringify(ids)}.map((id) => usage(id))));`],
    { cwd: ROOT, env: { ...env, PORT: '0' }, encoding: 'utf8', timeout: 30000 });
    return JSON.parse(out.stdout.split('RESULT')[1] || 'null') || [];
  };
  const counted = (usage) => Object.fromEntries((usage?.counts || []).map((c) => [c.id, c.count]));
  const [before] = usageOf(me.id);
  const stepped = await carla('POST', `/api/lists/${own.id}/tasks`, { title: 'Con pasos' });
  await carla('POST', `/api/tasks/${stepped.data.id}/subtasks`, { title: 'Uno' });
  await carla('POST', `/api/tasks/${stepped.data.id}/subtasks`, { title: 'Dos' });
  const binned = await carla('POST', `/api/lists/${own.id}/tasks`, { title: 'A la papelera' });
  await carla('POST', `/api/tasks/${binned.data.id}/subtasks`, { title: 'Con ella' });
  await carla('DELETE', `/api/tasks/${binned.data.id}`);
  // Back on Free with five lists, one more is refused: the 402 says what the barrier counts.
  const overCap = await carla('POST', '/api/lists', { name: 'Sexta' });
  const ownCount = (await carla('GET', '/api/bootstrap')).data.lists.filter((l) => l.owner_id === me.id).length;
  const [after, nobody, unknown, noId] = usageOf(me.id, 999999, 'nobody', null);
  const a = counted(after);
  const b = counted(before);
  check('Usage: the lists count is the one lists.max holds them to, and says so',
    overCap.status === 402 && overCap.data?.feature === 'lists.max' && a.lists === overCap.data.current && a.lists === ownCount
    && after.counts.find((c) => c.id === 'lists').feature === 'lists.max' && after.counts.filter((c) => c.feature).length === 1,
    JSON.stringify([overCap.data, ownCount, after]));
  check('Usage: tasks and steps of their lists, the trash left out, and their files as storage counts them',
    a.tasks === b.tasks + 1 && a.subtasks === b.subtasks + 2 && a.files === 1
    && after.counts.map((c) => c.id).join() === 'lists,tasks,subtasks,files',
    JSON.stringify([before, after]));
  check('Usage: active_at is the last thing they did, as an ISO date',
    typeof after.active_at === 'string' && after.active_at.endsWith('Z') && Date.now() - Date.parse(after.active_at) < 5 * 60e3,
    JSON.stringify(after.active_at));
  check('Usage: zeros and no date for an account that is not there, whatever the id',
    [nobody, unknown, noId].every((u) => u && u.active_at === null && u.counts.length === 4 && u.counts.every((c) => c.count === 0)),
    JSON.stringify([nobody, unknown, noId]));

  const bossList = await boss('POST', '/api/lists', { name: 'Sin tope' });
  check('The administrator has no caps', bossList.status === 201 && (await boss('GET', '/api/me')).data.user.plan.limites.mcp === true);
  const allUsers = (await boss('GET', '/api/admin/users')).data?.users ?? [];
  check('The panel sees everyone\'s plan', allUsers.length >= 3 && allUsers.every((u) => u.plan?.id), JSON.stringify(allUsers.map((u) => u.plan)));
}));

test('The suite’s plans (cronum-work)', (t) => checks(t, async ({ check, started }) => {
  // A DATA_DIR of this test's, not the kit's: the sweep below looks at it once the server is gone.
  const DATA4 = mkdtempSync(path.join(os.tmpdir(), 'tasks-cronum-work-'));
  const installEnv = { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', PLANS: 'cronum-work', DEFAULT_PLAN: '' };
  const app = await startApp(SERVER, { dataDir: DATA4, env: installEnv });
  t.after(async () => {
    await app.stop();
    rmSync(DATA4, { recursive: true, force: true, maxRetries: 5 });
  });
  started('It starts with PLANS=cronum-work', app.down, app.log);
  const BASE4 = app.base;
  const env4 = { ...process.env, ...installEnv, DATA_DIR: DATA4, BASE_URL: BASE4, SECURE_COOKIES: 'false', HOT_RELOAD: 'false' };
  const session = () => {
    let cookie = '';
    return async (method, route, body) => {
      const res = await fetch(BASE4 + route, {
        method,
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const fresh = (res.headers.getSetCookie?.() || []).find((c) => c.startsWith(`${COOKIE_NAME}=`));
      if (fresh) cookie = fresh.split(';')[0];
      return { status: res.status, data: await res.json().catch(() => null) };
    };
  };
  const boss = session();
  await boss('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  await boss('POST', '/api/admin/users', { username: 'eli', password: 'eli-secret-1', display_name: 'Eli' });
  await boss('POST', '/api/admin/users', { username: 'fer', password: 'fer-secret-1', display_name: 'Fer' });
  const eli = session();
  const fer = session();
  await eli('POST', '/api/auth/login', { username: 'eli', password: 'eli-secret-1' });
  await fer('POST', '/api/auth/login', { username: 'fer', password: 'fer-secret-1' });
  const eliId = (await eli('GET', '/api/me')).data.user.id;
  const ferId = (await fer('GET', '/api/me')).data.user.id;
  const f = (await eli('GET', '/api/me/entitlements')).data?.features || {};
  check('Free, from the suite’s catalog: 20 lists, 90 days, 50 MB, sharing but no assigning',
    f['lists.max'] === 20 && f['retention.days'] === 90 && f['storage.mb'] === 50 && f.sharing === true
    && f.assign === false && f['mcp.calls_per_day'] === 100, JSON.stringify(f));
  check('The trash says Free keeps it 90 days', (await eli('GET', '/api/trash')).data?.days === 90);

  const list = (await eli('POST', '/api/lists', { name: 'Casa' })).data;
  const asked = await eli('POST', '/api/lists', { name: 'Con asignar', settings: { assign_tasks: true } });
  const turnedOn = await eli('PATCH', `/api/lists/${list.id}`, { settings: { assign_tasks: true } });
  check('Free: a list can’t start assigning tasks',
    asked.status === 402 && asked.data?.feature === 'assign' && turnedOn.status === 402 && turnedOn.data?.error === 'plan_feature',
    JSON.stringify([asked.data, turnedOn.data]));
  // From one's defaults alone it waits, from the web and from an assistant alike.
  await eli('PATCH', '/api/me', { prefs: { list_defaults: { assign_tasks: true } } });
  const fromWeb = await eli('POST', '/api/lists', { name: 'Por defecto' });
  const eliToken = (await eli('POST', '/api/me/tokens', { name: 'Claude' })).data?.token;
  const byClaude = await (await fetch(`${BASE4}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${eliToken}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_list', arguments: { name: 'Desde Claude' } } }),
  })).json();
  const born = (await eli('GET', '/api/lists')).data?.lists?.find?.((l) => l.name === 'Desde Claude')
    ?? (await eli('GET', '/api/lists')).data?.find?.((l) => l.name === 'Desde Claude');
  check('Free: a list born from defaults that assign doesn’t assign, from the web or from create_list',
    fromWeb.status === 201 && fromWeb.data?.settings?.assign_tasks === false && !byClaude.result?.isError
    && born && born.settings?.assign_tasks === false, JSON.stringify([fromWeb.data?.settings, byClaude, born?.settings]));
  await eli('PATCH', '/api/me', { prefs: { list_defaults: { assign_tasks: false } } });
  check('…but sharing it can', (await eli('POST', `/api/lists/${list.id}/share`, { username: 'fer', permission: 'edit' })).status === 200);
  await fer('POST', `/api/lists/${list.id}/accept`, {});

  // A list's public page (public-page.js): free, but embedding it in another site is Pro's.
  const tokenOf = (url) => new URL(url || 'http://x/').searchParams.get('p');
  const freePublic = await eli('POST', `/api/lists/${list.id}/public`, {});
  const freePage = await fetch(`${BASE4}/api/public/${tokenOf(freePublic.data?.url)}`);
  const freeFramed = await fetch(`${BASE4}/api/public/${tokenOf(freePublic.data?.url)}?embed=1`);
  const freeRefusal = await freeFramed.json().catch(() => null);
  check('Free: a list’s public page turns on and opens, but embedded it is refused (embed is Pro’s)',
    freePublic.status === 200 && freePublic.data?.embed === false && f.publish === true && f.embed === false && freePage.status === 200
    && freeFramed.status === 403 && freeRefusal?.error === 'embed_not_allowed' && freeFramed.headers.get('cache-control') === 'no-store',
    JSON.stringify([freePublic.data, freeFramed.status, freeRefusal]));
  // Someone else on Pro, granted as the admin does, so Eli's plan (and the sweep below) stays as it is.
  await boss('POST', '/api/admin/users', { username: 'gil', password: 'gil-secret-1', display_name: 'Gil' });
  const gil = session();
  await gil('POST', '/api/auth/login', { username: 'gil', password: 'gil-secret-1' });
  const gilId = (await gil('GET', '/api/me')).data.user.id;
  const granted = await boss('POST', '/api/admin/grants', { subject_id: gilId, plan: 'pro' });
  const gilList = (await gil('POST', '/api/lists', { name: 'De Gil' })).data;
  const proPublic = await gil('POST', `/api/lists/${gilList?.id}/public`, {});
  const proFramed = await fetch(`${BASE4}/api/public/${tokenOf(proPublic.data?.url)}?embed=1`);
  check('…on Pro it may be embedded', granted.status === 201 && proPublic.data?.embed === true && proFramed.status === 200
    && (await proFramed.json()).list?.name === 'De Gil', JSON.stringify([granted.data, proPublic.data, proFramed.status]));

  // Templates: Free has the Supermarket's and other lists'; the rest, and one's own, come with Pro.
  const freeOffer = (await eli('GET', '/api/category-templates')).data;
  const freeHardware = await eli('POST', '/api/lists', { name: 'Ferretería', template: 'hardware' });
  const freeSave = await eli('POST', '/api/category-templates', { name: 'Mía', list_id: list.id });
  const freeShopping = await eli('POST', '/api/lists', { name: 'Compra', preset: 'shopping' });
  check('Free: only the Supermarket\'s template, none of one\'s own, and the others refused',
    freeOffer.templates.map((tpl) => tpl.id).join() === 'supermarket' && freeOffer.own.length === 0
      && freeHardware.status === 402 && freeHardware.data?.feature === 'templates'
      && freeSave.status === 402 && freeSave.data?.error === 'plan_feature'
      && freeShopping.status === 201 && freeShopping.data.item_categories.length === 30
      && (await eli('GET', '/api/me')).data.user.plan.limites.plantillas === false,
    JSON.stringify([freeOffer.templates.map((tpl) => tpl.id), freeHardware.data, freeSave.data]));

  await boss('PUT', `/api/admin/users/${eliId}/plan`, { plan: 'pro' });
  const proOffer = (await eli('GET', '/api/category-templates')).data;
  const proSave = await eli('POST', '/api/category-templates', { name: 'Súper de Eli', list_id: freeShopping.data.id });
  const proHardware = await eli('POST', '/api/lists', { name: 'Ferretería', template: 'hardware' });
  check('With Pro, all 23 and one\'s own',
    proOffer.templates.length === 23 && proSave.status === 201 && proHardware.status === 201
      && (await eli('GET', '/api/me')).data.user.plan.limites.plantillas === true,
    JSON.stringify([proOffer.templates.length, proSave.data, proHardware.status]));
  check('With Pro the list assigns', (await eli('PATCH', `/api/lists/${list.id}`, { settings: { assign_tasks: true } })).status === 200);
  const forFer = await eli('POST', `/api/lists/${list.id}/tasks`, { title: 'Para Fer', assigned_to: ferId });
  check('…and a task goes to Fer', forFer.status === 201 && forFer.data.assigned_to === ferId, JSON.stringify(forFer.data));
  await boss('PUT', `/api/admin/users/${eliId}/plan`, { plan: null });
  const keptTemplate = await eli('POST', '/api/lists', { name: 'Desde la mía', template_id: proSave.data.id });
  const stillThere = new DatabaseSync(path.join(DATA4, 'tasks.db'), { readOnly: true });
  const stored = stillThere.prepare('SELECT COUNT(*) AS n FROM tasks_category_templates WHERE user_id = ?').get(eliId).n;
  stillThere.close();
  check('Back on Free: one\'s own template is kept, but not offered nor usable',
    stored === 1 && (await eli('GET', '/api/category-templates')).data.own.length === 0
      && keptTemplate.status === 402 && keptTemplate.data?.feature === 'templates',
    JSON.stringify([stored, keptTemplate.data]));
  const again = await eli('POST', `/api/lists/${list.id}/tasks`, { title: 'Otra para Fer', assigned_to: ferId });
  const mine = await eli('POST', `/api/lists/${list.id}/tasks`, { title: 'Para mí', assigned_to: eliId });
  const kept = (await eli('GET', `/api/lists/${list.id}/tasks`)).data.find((t) => t.id === forFer.data.id);
  check('Back on Free: no new task for someone else, one’s own yes, and Fer keeps what was his',
    again.status === 402 && again.data?.feature === 'assign' && mine.status === 201 && kept?.assigned_to === ferId,
    JSON.stringify([again.data, mine.status, kept?.assigned_to]));
  const byFer = await fer('POST', `/api/lists/${list.id}/tasks`, { title: 'De Fer para Eli', assigned_to: eliId });
  check('…by the owner’s plan, whoever assigns', byFer.status === 402, JSON.stringify(byFer.data));

  // The sweep, apart on the stopped install: what is old goes, counting from when Pro ended.
  const old = (await eli('POST', `/api/lists/${list.id}/tasks`, { title: 'Hecha hace mucho' })).data;
  const pending = (await eli('POST', `/api/lists/${list.id}/tasks`, { title: 'Pendiente antigua' })).data;
  const trashed = (await eli('POST', `/api/lists/${list.id}/tasks`, { title: 'En la papelera' })).data;
  await eli('PATCH', `/api/tasks/${old.id}`, { done: true });
  await eli('DELETE', `/api/tasks/${trashed.id}`);
  // Stopped, and waited for: Windows keeps the database open until the process is gone.
  await app.stop();
  const db4 = new DatabaseSync(path.join(DATA4, 'tasks.db'));
  db4.prepare('UPDATE tasks_tasks SET completed_at = ? WHERE id = ?').run(new Date(Date.now() - 100 * 86400e3).toISOString(), old.id);
  db4.prepare("UPDATE tasks_tasks SET deleted_at = datetime('now', '-100 days') WHERE id = ?").run(trashed.id);
  db4.prepare("UPDATE tasks_tasks SET created_at = datetime('now', '-200 days') WHERE id = ?").run(pending.id);
  const sweep4 = () => {
    const out = spawnSync(process.execPath, ['--input-type=module', '-e',
      "const { sweep } = await import('./server/store.js'); console.log('RESULT' + JSON.stringify(sweep()));"],
    { cwd: ROOT, env: { ...env4, PORT: '0' }, encoding: 'utf8', timeout: 30000 });
    return JSON.parse(out.stdout.split('RESULT')[1] || '{}');
  };
  const exists = (id) => Boolean(db4.prepare('SELECT 1 FROM tasks_tasks WHERE id = ?').get(id));
  const afterPro = sweep4();
  check('Just after Pro ended, nothing goes', afterPro.trash === 0 && afterPro.done === 0 && exists(old.id), JSON.stringify(afterPro));
  db4.prepare("UPDATE entitlement_grants SET revoked_at = ? WHERE subject_id = ? AND revoked_at IS NOT NULL")
    .run(new Date(Date.now() - 120 * 86400e3).toISOString(), eliId);
  const later = sweep4();
  check('90 days on: the old completed task and the old trash go, what is pending stays',
    later.trash === 1 && later.done === 1 && !exists(old.id) && !exists(trashed.id) && exists(pending.id) && exists(forFer.data.id),
    JSON.stringify(later));
  db4.close();
}));
