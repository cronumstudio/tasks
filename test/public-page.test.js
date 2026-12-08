/**
 * A list's public page (server/public-page.js): its owner turns a link on, anyone with it sees
 * the list read only —never a task's notes, files, reminders, My Day, whom it is for, nor anyone
 * but the owner's name—, turned off it stops working, and the page may be framed by any site.
 * Without PLANS every plan embeds; Free's refusal is in test/plans.test.js (15b).
 *
 *   node --test test/public-page.test.js
 */
import test from 'node:test';
import { startApp } from '../server/suite/tools/test-kit.mjs';
import { checks, SERVER, COOKIE_NAME } from './checks.js';

test('A list’s public page', (t) => checks(t, async ({ check, started }) => {
  const app = await startApp(SERVER, { prefix: 'tasks-public-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' } });
  t.after(() => app.stop());
  started('It starts', app.down, app.log);
  const BASE = app.base;
  const session = () => {
    let cookie = '';
    return async (method, route, body) => {
      const res = await fetch(BASE + route, {
        method,
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const fresh = (res.headers.getSetCookie?.() || []).find((c) => c.startsWith(`${COOKIE_NAME}=`));
      if (fresh) cookie = fresh.split(';')[0];
      const text = await res.text();
      let data = text;
      try { data = JSON.parse(text); } catch { /* not JSON */ }
      return { status: res.status, data, headers: res.headers };
    };
  };
  const anyone = session();
  const boss = session();
  await boss('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  for (const [username, name] of [['ana', 'Ana'], ['bea', 'Bea'], ['cid', 'Cid']]) {
    await boss('POST', '/api/admin/users', { username, password: `${username}-secret-1`, display_name: name, email: `${username}@example.com` });
  }
  const [ana, bea, cid] = [session(), session(), session()];
  await ana('POST', '/api/auth/login', { username: 'ana', password: 'ana-secret-1' });
  await bea('POST', '/api/auth/login', { username: 'bea', password: 'bea-secret-1' });
  await cid('POST', '/api/auth/login', { username: 'cid', password: 'cid-secret-1' });

  const list = (await ana('POST', '/api/lists', { name: 'Garden', icon: '🌱', color: '#3aab5c' })).data;
  const beans = (await ana('POST', `/api/lists/${list.id}/tasks`, {
    title: 'Plant the beans', notes: 'Key under the pot: 4471', due_date: '2030-04-01', important: true,
    my_day: true, remind_at: '2030-03-31T08:00:00Z', subtasks: ['Buy seeds', 'Dig the bed'],
  })).data;
  await ana('POST', `/api/lists/${list.id}/tasks`, { title: 'Water the roses' });
  const mown = (await ana('POST', `/api/lists/${list.id}/tasks`, { title: 'Mow the lawn' })).data;
  await ana('PATCH', `/api/tasks/${mown.id}`, { done: true });
  const binned = (await ana('POST', `/api/lists/${list.id}/tasks`, { title: 'Binned one' })).data;
  await ana('DELETE', `/api/tasks/${binned.id}`);
  await ana('PATCH', `/api/subtasks/${beans.subtasks[0].id}`, { done: true });
  const tokenOf = (url) => new URL(url).searchParams.get('p');
  const ownList = async (who) => (await who('GET', '/api/bootstrap')).data.lists.concat((await who('GET', '/api/bootstrap')).data.shared_lists)
    .find((l) => l.id === list.id);

  check('Off by default: no link, and nobody sees anything',
    (await ownList(ana)).public_url === null && (await anyone('GET', `/api/public/${'A'.repeat(32)}`)).status === 404
    && (await anyone('GET', '/api/public/..%2Fetc')).status === 404);

  const opened = await ana('POST', `/api/lists/${list.id}/public`, {});
  const url = opened.data?.url || 'http://x/';
  check('Turned on by its owner: a link to shared.html with a long token, the same each time, on the list',
    opened.status === 200 && /\/shared\.html\?p=[A-Za-z0-9_-]{32}$/.test(url)
    && (await ana('POST', `/api/lists/${list.id}/public`, {})).data.url === url && (await ownList(ana)).public_url === url,
    JSON.stringify(opened.data));
  check('…and, without PLANS, its plan embeds it', opened.data?.embed === true && typeof opened.data.since === 'string');

  const page = await anyone('GET', `/api/public/${tokenOf(url)}`);
  const d = page.data || {};
  check('The page, for anyone: the list, whose it is, and what is left in its order',
    page.status === 200 && d.list?.name === 'Garden' && d.list.icon === '🌱' && d.list.color === '#3aab5c' && d.list.owner === 'Ana'
    && d.list.open_count === 2 && d.tasks?.map((x) => x.title).join() === 'Plant the beans,Water the roses', JSON.stringify(d));
  check('…each task with its star, its date and its steps, done ones last',
    d.tasks?.[0]?.important === true && d.tasks[0].due_date === '2030-04-01'
    && JSON.stringify(d.tasks[0].subtasks) === JSON.stringify([{ title: 'Dig the bed', done: false }, { title: 'Buy seeds', done: true }]),
    JSON.stringify(d.tasks?.[0]));
  check('…and what was done, counted, the trash left out',
    d.list?.done_count === 1 && d.done?.length === 1 && d.done[0].title === 'Mow the lawn' && !JSON.stringify(d).includes('Binned'),
    JSON.stringify(d.done));
  check('Never kept by a browser or a proxy, nor indexed',
    page.headers.get('cache-control') === 'no-store' && page.headers.get('x-robots-tag') === 'noindex',
    `${page.headers.get('cache-control')} ${page.headers.get('x-robots-tag')}`);
  const text = JSON.stringify(d);
  check('What is never public: notes, reminders, My Day, ids of people, emails, the token',
    !/4471|remind|my_day|ana@example\.com|owner_id|created_by|assigned_to|public_token|"files"/.test(text), text);
  const framed = await anyone('GET', `/api/public/${tokenOf(url)}?embed=1`);
  check('Embedded, the same page, since its owner’s plan embeds', framed.status === 200 && framed.data?.list?.name === 'Garden');

  // Grouped by its sections, the page shows them, only those with something to do, and the list's settings.
  const section = (await ana('POST', `/api/lists/${list.id}/item-categories`, { name: 'Beds', icon: '🪴' })).data;
  await ana('POST', `/api/lists/${list.id}/item-categories`, { name: 'Empty' });
  await ana('PATCH', `/api/tasks/${beans.id}`, { item_category_id: section.id });
  await ana('PATCH', `/api/lists/${list.id}`, { settings: { group_by_item_category: true, show_due_dates: false, completed_position: 'hidden' } });
  const grouped = (await anyone('GET', `/api/public/${tokenOf(url)}`)).data;
  check('Grouped: its sections with something in them, each task in its own, and what the list hides stays hidden',
    grouped.sections?.map((s) => s.name).join() === 'Beds' && grouped.tasks.find((x) => x.title === 'Plant the beans')?.section === section.id
    && grouped.tasks.find((x) => x.title === 'Water the roses')?.section === null
    && grouped.tasks.every((x) => x.due_date === null) && grouped.done.length === 0 && grouped.list.done_count === 0,
    JSON.stringify(grouped));

  // Shared with Bea, who may edit it: she sees the list, but not its link, and may not publish it.
  await ana('POST', `/api/lists/${list.id}/share`, { username: 'bea', permission: 'edit' });
  await bea('POST', `/api/lists/${list.id}/accept`, {});
  const beaList = await ownList(bea);
  check('Only its owner turns it on or off: not whoever it is shared with, who doesn’t get the link either',
    beaList && !('public_url' in beaList) && (await bea('POST', `/api/lists/${list.id}/public`, {})).status === 403
    && (await bea('DELETE', `/api/lists/${list.id}/public`)).status === 403
    && (await bea('POST', `/api/lists/${list.id}/public`, {})).data?.error === 'list_owner_only_public', JSON.stringify(beaList));
  check('…and to someone who doesn’t have the list, it isn’t there', (await cid('POST', `/api/lists/${list.id}/public`, {})).status === 404);

  const off = await ana('DELETE', `/api/lists/${list.id}/public`);
  const gone = await anyone('GET', `/api/public/${tokenOf(url)}`);
  check('Turned off, the link stops working at once', off.status === 200 && gone.status === 404 && gone.data?.error === 'public_not_found'
    && (await ownList(ana)).public_url === null, JSON.stringify(gone.data));
  const again = (await ana('POST', `/api/lists/${list.id}/public`, {})).data?.url || '';
  check('On again, it is a new link', again && again !== url && (await anyone('GET', `/api/public/${tokenOf(again)}`)).status === 200);

  // The page: any site may frame it, and nothing else of Tasks.
  const shared = await anyone('GET', '/shared.html');
  const home = await anyone('GET', '/');
  check('Its page may be embedded by any site, and nothing else of Tasks',
    shared.status === 200 && /js\/shared-page\.js/.test(shared.data) && /frame-ancestors \*/.test(shared.headers.get('content-security-policy'))
    && shared.headers.get('x-frame-options') === null && /frame-ancestors 'none'/.test(home.headers.get('content-security-policy')),
    shared.headers.get('content-security-policy'));
}));
