/**
 * Tasks as a module of a host, at /tasks/ (from scripts/smoke-test.js).
 *
 * The app that brings Tasks, Projects, Next and Notes together (suite-core host.js) mounts each
 * one at its own path, with the host's database, session, accounts and /admin.
 * scripts/as-module.js starts Tasks alone in a bare host, at /tasks/: the same code as on its own,
 * from server/module.js.
 *
 *   node --test test/as-module.test.js
 */
import test from 'node:test';
import fsm from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { startApp, liveNotice, sleep } from '../server/suite/tools/test-kit.mjs';
import { checks, ROOT } from './checks.js';

test('Tasks as a module of a host, at /tasks/', (t) => checks(t, async ({ check, started }) => {
  const app = await startApp(path.join(ROOT, 'scripts', 'as-module.js'), {
    prefix: 'tasks-host-',
    env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', REMINDERS_EVERY_MS: '250' },
  });
  t.after(() => app.stop());
  started('Starts inside a host', app.down, app.log);
  const HO = app.base;
  const hoDir = app.dataDir;
  let hoCookie = '';
  const ho = async (method, url, body, headers = {}) => {
    const raw = body !== undefined && !Buffer.isBuffer(body);
    const res = await fetch(HO + url, {
      method, redirect: 'manual',
      headers: { ...(raw ? { 'Content-Type': 'application/json' } : {}), ...(hoCookie ? { Cookie: hoCookie } : {}), ...headers },
      body: raw ? JSON.stringify(body) : body,
    });
    const set = (res.headers.getSetCookie?.() || []).find((c) => c.startsWith('host_sid='));
    if (set) hoCookie = set.split(';')[0];
    const text = await res.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, data, headers: res.headers };
  };

  const home = await ho('GET', '/');
  check('The host opens on Tasks', home.status === 302 && home.headers.get('location') === '/tasks/', home.headers.get('location'));
  const page = await ho('GET', '/tasks/');
  check('…its page, at /tasks/', page.status === 200 && /<html[^>]*data-app="tasks"/.test(page.data));

  // What a browser would load from that page: what it links, and every module those scripts
  // import, the kit's included, followed from file to file.
  const toLoad = [...String(page.data).matchAll(/(?:href|src)="([^"]+)"/g)].map(([, ref]) => new URL(ref, `${HO}/tasks/`));
  const seen = new Set();
  const unloaded = [];
  while (toLoad.length) {
    const url = toLoad.shift();
    if (url.origin !== HO || seen.has(url.pathname)) continue;
    seen.add(url.pathname);
    const res = await fetch(url);
    const body = await res.text();
    if (res.status !== 200 || !url.pathname.startsWith('/tasks/')) unloaded.push(`${url.pathname} (${res.status})`);
    if (/\.js$/.test(url.pathname)) {
      for (const [, , spec] of body.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)(['"])(\.{1,2}\/[^'"]+)\1/g)) toLoad.push(new URL(spec, url));
    }
  }
  check('…and everything it loads, module by module, from under /tasks/',
    seen.has('/tasks/js/main.js') && seen.has('/tasks/js/offline.js') && seen.has('/tasks/suite/base.js')
    && seen.has('/tasks/suite/outbox.js') && !unloaded.length, unloaded.join(', ') || [...seen].join(', '));
  // What the page asks first comes named with it (createModule().preload, suite-core page-hints.js):
  // its scripts always; who is signed in and their lists (Tasks' own routes) only to someone signed
  // in (suite-core 0.101.0), and here nobody is yet.
  const hints = page.headers.get('link') || '';
  check('…and its answer names its scripts, and nobody’s answers to someone not signed in, at /tasks/',
    hints.includes('</tasks/js/main.js>; rel=modulepreload') && !hints.includes('</tasks/api/me>')
    && !hints.includes('</tasks/api/bootstrap>') && !hints.includes('/api/auth/me>'), hints.slice(0, 600));

  const hoManifest = (await ho('GET', '/tasks/manifest.webmanifest')).data;
  const ownManifest = JSON.parse(fsm.readFileSync(path.join(ROOT, 'public', 'manifest.webmanifest'), 'utf8'));
  check('…its manifest, at its place (id, start, scope, icons and shortcuts under /tasks/), the file as it was',
    hoManifest.id === '/tasks/' && hoManifest.start_url === '/tasks/' && hoManifest.scope === '/tasks/'
    && hoManifest.icons.every((i) => i.src.startsWith('/tasks/icons/'))
    && hoManifest.shortcuts.every((s) => s.url.startsWith('/tasks/?view='))
    && ownManifest.id === '/' && ownManifest.start_url === '/' && ownManifest.scope === '/', JSON.stringify(hoManifest).slice(0, 400));

  // Everything the service worker keeps, read from the file: its shell, the other catalogs, the
  // notices' icons and the kit's files, which sw-core.js adds at the worker's scope.
  const workerSource = fsm.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const kept = [...workerSource.matchAll(/'([^']+)'/g)].map(([, file]) => file).filter((file) => file !== 'Tasks' && !file.startsWith('tasks-v'));
  const kitFiles = [...fsm.readFileSync(path.join(ROOT, 'server', 'suite', 'web', 'sw-core.js'), 'utf8')
    .matchAll(/'\/(suite\/[^']+)'/g)].map(([, file]) => file);
  const missingKept = [];
  for (const file of ['sw.js', ...kept, ...kitFiles]) {
    const url = new URL(file, `${HO}/tasks/`);
    if (!url.pathname.startsWith('/tasks/') || (await fetch(url)).status !== 200) missingKept.push(file);
  }
  check('…everything its service worker keeps, the kit included, from under /tasks/',
    kept.includes('./') && kept.includes('js/app-version.js') && kept.includes('icons/badge-96.png?v=2') && kitFiles.length > 10
    && !missingKept.length, missingKept.join(', '));
  check('…its texts', (await ho('GET', '/tasks/i18n/es.json')).status === 200 && (await ho('GET', '/tasks/i18n/en.json')).data?.['app.tagline'] != null);
  check('…and its version, under /tasks/', (await ho('GET', '/tasks/version')).status === 200);
  // A list's public page (server/public-page.js, module.js `embeds`): any site may frame it, at its place.
  const embeddable = await ho('GET', '/tasks/shared.html');
  check('Its public page may be embedded by any site, and nothing else of it',
    embeddable.status === 200 && /frame-ancestors \*/.test(embeddable.headers.get('content-security-policy'))
    && embeddable.headers.get('x-frame-options') === null
    && /frame-ancestors 'none'/.test(page.headers.get('content-security-policy')), embeddable.headers.get('content-security-policy'));

  const hoLogin = await ho('POST', '/tasks/api/auth/login', { username: 'admin', password: 'admin12345' });
  check('Signing in from Tasks signs in to the host', hoLogin.status === 200 && Boolean(hoCookie) && hoLogin.data?.user?.username === 'admin',
    JSON.stringify(hoLogin.data).slice(0, 200));
  const boot = await ho('GET', '/tasks/api/bootstrap');
  check('Its API answers under /tasks/: the first lists of a new account, with its avatar colour',
    boot.status === 200 && boot.data.lists?.length > 0 && /^#[0-9a-f]{6}$/i.test(boot.data.user?.avatar_color || ''),
    JSON.stringify(boot.data).slice(0, 300));
  const hoList = await ho('POST', '/tasks/api/lists', { name: 'In the host', icon: '🏠' });
  const hoTask = await ho('POST', `/tasks/api/lists/${hoList.data?.id}/tasks`, { title: 'Mounted' });
  const hoTasks = await ho('GET', `/tasks/api/lists/${hoList.data?.id}/tasks`);
  check('…a list and its task are made and read there', hoList.status === 201 && hoTask.status === 201
    && JSON.stringify(hoTasks.data).includes('Mounted'), JSON.stringify(hoTasks.data).slice(0, 300));
  check('…and the root’s API doesn’t have its routes', (await ho('GET', '/api/lists')).status === 404);
  // Its public page's link is Tasks' own address, which in a host is its mount (store.js publicUrl).
  const hoPublic = await ho('POST', `/tasks/api/lists/${hoList.data?.id}/public`, {});
  const hoToken = new URL(hoPublic.data?.url || 'http://x/').searchParams.get('p');
  const hoShown = await fetch(`${HO}/tasks/api/public/${hoToken}`).then((res) => res.json()).catch(() => null);
  check('A list’s public link points under /tasks/, and opens there without a session',
    hoPublic.status === 200 && new URL(hoPublic.data.url).pathname === '/tasks/shared.html' && hoShown?.list?.name === 'In the host',
    JSON.stringify([hoPublic.data, hoShown]));

  // Accounts are the host's: one made at its /admin, shared with, shows in the list. In a host the
  // directory is closed (the suite's directoryClosed): nobody else's account is listed, someone new
  // is offered a list by email, never by a username, and the offer shows by its address until accepted.
  // A share by email reaches only an account that confirmed the address (suite-core sharing.js), so
  // the admin vouches for this one as it is made.
  const guest = await ho('POST', '/api/admin/users', {
    username: 'guest', email: 'guest@example.com', password: 'guest12345', display_name: 'Guest', email_verified: true,
  });
  const hoWorkspace = await ho('GET', '/tasks/api/bootstrap');
  const byUsername = await ho('POST', `/tasks/api/lists/${hoList.data?.id}/share`, { username: 'guest', permission: 'edit' });
  check('In the host the directory is closed: the bootstrap says it, lists no other account, and takes no username',
    hoWorkspace.data?.directory === 'closed' && !hoWorkspace.data.users.some((u) => u.username === 'guest')
    && byUsername.status === 400 && byUsername.data?.error === 'share_email_required',
    JSON.stringify([hoWorkspace.data?.directory, hoWorkspace.data?.users?.map((u) => u.username), byUsername.data]));
  const shared = await ho('POST', `/tasks/api/lists/${hoList.data?.id}/share`, { email: 'guest@example.com', permission: 'edit' });
  const sharedList = await ho('GET', `/tasks/api/lists/${hoList.data?.id}`);
  check('An account made at the host’s /admin, a list shared with it and the share as Tasks shows it',
    guest.status === 201 && [200, 201].includes(shared.status)
    && JSON.stringify(sharedList.data).includes('guest@example.com'), JSON.stringify([guest.data, shared.data, sharedList.data]).slice(0, 400));

  // A photo goes to the module's own folder of uploads, and comes back under /tasks/.
  const jpegBytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(80, 7)]);
  const hoUpload = await ho('POST', `/tasks/api/tasks/${hoTask.data?.id}/files?name=photo.jpg`, jpegBytes, { 'Content-Type': 'image/jpeg' });
  const hoFile = hoUpload.data?.files?.[0];
  const hoDownload = hoFile ? await fetch(`${HO}/tasks/api/files/${hoFile.id}`, { headers: { Cookie: hoCookie } }) : null;
  const inFolder = (dir) => (fsm.existsSync(dir) ? fsm.readdirSync(dir, { recursive: true }).filter((f) => /\.jpg$/.test(f)) : []);
  check('A photo uploaded under /tasks/ is kept in the module’s own folder and served from there',
    hoUpload.status === 201 && hoDownload?.status === 200 && inFolder(path.join(hoDir, 'uploads', 'tasks')).length === 1,
    JSON.stringify([hoUpload.status, hoDownload?.status, inFolder(path.join(hoDir, 'uploads'))]));

  // Tasks' own jobs run in the host too (module.js start()): a reminder whose time has come is sent.
  await ho('PATCH', `/tasks/api/tasks/${hoTask.data?.id}`, { remind_at: new Date(Date.now() - 1000).toISOString() });
  let reminded = null;
  for (let i = 0; i < 40 && !reminded; i += 1) {
    await sleep(100);
    reminded = (await ho('GET', `/tasks/api/tasks/${hoTask.data?.id}`)).data?.reminded_at;
  }
  check('Its reminders are swept in the host as on its own', Boolean(reminded), String(reminded));

  // Links (suite-core links.js, Cronum Work): what a task and a list look like to the other
  // modules, made and completed by Tasks' own rules. A bare host with Tasks alone links
  // Tasks' things with each other, which is enough to try each card.
  const kinds = (await ho('GET', '/api/modules')).data?.modules?.[0]?.links;
  check('Links: the host knows a task can be linked and created, a list linked',
    kinds?.task?.creates === true && kinds?.list?.creates === false, JSON.stringify(kinds));
  const taskRef = `tasks:task:${hoTask.data?.id}`;
  const toList = await ho('POST', '/api/links', { from: taskRef, to: `tasks:list:${hoList.data?.id}` });
  check('…a task linked with a list shows the list’s card, opening at the list',
    toList.status === 201 && toList.data.link.item.title === 'In the host' && toList.data.link.item.url === `/tasks/?list=${hoList.data?.id}`,
    JSON.stringify(toList.data));
  const places = await ho('GET', '/api/links/search?module=tasks&type=task&q=Moun');
  check('…its search finds tasks by title, and offers the lists one can add to',
    places.data?.items?.some((c) => c.title === 'Mounted') && places.data?.places?.some((p) => p.name === 'In the host')
    && places.data?.creates === true, JSON.stringify(places.data).slice(0, 300));
  const added = await ho('POST', '/api/links/new', {
    from: `tasks:list:${hoList.data?.id}`, module: 'tasks', type: 'task', together: true,
    data: { title: 'Added from a link', place: String(hoList.data?.id) },
  });
  const addedId = Number(added.data?.link?.item?.ref?.split(':')[2]);
  check('…"Add to Tasks" makes the task in the list chosen, by Tasks’ rules, numbered there',
    added.status === 201 && added.data.link.item.title === 'Added from a link'
    && added.data.link.item.url === `/tasks/?list=${hoList.data?.id}&task=${addedId}`
    && (await ho('GET', `/tasks/api/tasks/${addedId}`)).data?.list_number > 0, JSON.stringify(added.data));
  const twin = await ho('POST', '/api/links', { from: taskRef, to: `tasks:task:${addedId}`, together: true });
  await ho('PATCH', `/tasks/api/tasks/${hoTask.data?.id}`, { done: true });
  check('…done together: completing one in Tasks completes the other',
    twin.status === 201 && (await ho('GET', `/tasks/api/tasks/${addedId}`)).data?.done === true);
  await ho('PATCH', `/tasks/api/tasks/${addedId}`, { done: false });
  check('…and reopening it reopens the first', (await ho('GET', `/tasks/api/tasks/${hoTask.data?.id}`)).data?.done === false);
  await ho('DELETE', `/tasks/api/tasks/${addedId}`);
  const afterTrash = (await ho('GET', `/api/links?ref=${taskRef}`)).data?.links?.find((l) => l.item.ref === `tasks:task:${addedId}`);
  await ho('POST', `/tasks/api/tasks/${addedId}/restore`);
  const afterRestore = (await ho('GET', `/api/links?ref=${taskRef}`)).data?.links?.find((l) => l.item.ref === `tasks:task:${addedId}`);
  check('…in the trash it shows as gone, with its title for whoever linked it; restored, it is back',
    afterTrash?.item.state === 'gone' && afterTrash.item.title === 'Added from a link' && afterRestore?.item.state === 'open',
    JSON.stringify([afterTrash, afterRestore]));
  const guestCookie = hoCookie;
  hoCookie = '';
  await ho('POST', '/tasks/api/auth/login', { username: 'guest', password: 'guest12345' });
  const notYet = await ho('GET', `/api/links?ref=${taskRef}`);
  await ho('POST', `/tasks/api/lists/${hoList.data?.id}/accept`, {});
  const guestView = await ho('GET', `/api/links?ref=${taskRef}`);
  check('…someone the list is shared with sees the same links, once they accept it; before, not even that it is there',
    notYet.status === 404 && guestView.status === 200 && guestView.data.links.length === 2,
    JSON.stringify(guestView.data).slice(0, 300));
  const guestSession = hoCookie;
  hoCookie = guestCookie;

  // A group deleted with its lists: what was linked with their tasks hears it, here for the
  // guest, who sees the task at the other side of the link (store.js deleteLists).
  const hoGroup = await ho('POST', '/tasks/api/groups', { name: 'Goes' });
  const hoGroupList = await ho('POST', '/tasks/api/lists', { name: 'In the group', group_id: hoGroup.data?.id });
  const hoGroupTask = await ho('POST', `/tasks/api/lists/${hoGroupList.data?.id}/tasks`, { title: 'Linked, then gone' });
  await ho('POST', '/api/links', { from: taskRef, to: `tasks:task:${hoGroupTask.data?.id}` });
  const linkHeard = await liveNotice(`${HO}/tasks/api/events`, guestSession, /event: links/, async () => {
    await ho('DELETE', `/tasks/api/groups/${hoGroup.data?.id}?force=true`);
  });
  const goneSide = (await ho('GET', `/api/links?ref=${taskRef}`)).data?.links?.find((l) => l.item.ref === `tasks:task:${hoGroupTask.data?.id}`);
  check('…a group deleted with its lists: whoever sees the other side of a link to their tasks hears it live, and it shows as gone',
    Boolean(linkHeard) && goneSide?.item.state === 'gone' && goneSide.item.title === 'Linked, then gone',
    JSON.stringify([Boolean(linkHeard), goneSide]));

  // The host's accounts are every module's, so one users.prefs per person, where Projects,
  // Next and Notes keep theirs too. This bare host has Tasks alone: the other modules' keys
  // are put in the row as they would leave them, and a preference saved from Tasks keeps them.
  const hoPrefs = (prefs) => {
    const db = new DatabaseSync(path.join(hoDir, 'host.db'));
    try {
      if (prefs !== undefined) db.prepare("UPDATE users SET prefs = ? WHERE username = 'admin'").run(JSON.stringify(prefs));
      return JSON.parse(db.prepare("SELECT prefs FROM users WHERE username = 'admin'").get().prefs || '{}');
    } finally {
      db.close();
    }
  };
  hoPrefs({ ...hoPrefs(), default_view: 'gantt', stepAges: true, sort: 'title' });
  const hoSaved = await ho('PATCH', '/tasks/api/me', { prefs: { show_tomorrow_view: false } });
  const hoRow = hoPrefs();
  check('A preference saved from Tasks keeps the other modules’ in the person’s row of the host',
    hoSaved.status === 200 && hoSaved.data.user?.prefs?.show_tomorrow_view === false && hoRow.show_tomorrow_view === false
    && hoRow.default_view === 'gantt' && hoRow.stepAges === true && hoRow.sort === 'title', JSON.stringify(hoRow));

  const hoDb = new DatabaseSync(path.join(hoDir, 'host.db'), { readOnly: true });
  const scopes = hoDb.prepare('SELECT DISTINCT scope FROM schema_migrations').all().map((r) => r.scope).sort();
  const hoRows = hoDb.prepare("SELECT COUNT(*) AS n FROM lists WHERE name = 'In the host'").get().n;
  hoDb.close();
  check('Its tables and migrations live in the host’s database, under its own scope, and it opens no database of its own',
    ['suite', 'tasks'].every((s) => scopes.includes(s)) && scopes.every((s) => ['host', 'suite', 'tasks'].includes(s)) && hoRows === 1 && !fsm.existsSync(path.join(hoDir, 'tasks.db')), scopes.join());
}));
