/**
 * Accounts with WorkOS (from scripts/smoke-test.js).
 *
 * The kit's fake WorkOS (the same contract as the real one: authorize, authenticate with PKCE,
 * users, JWKS and AuthKit metadata) and a server of the app pointing at it. Signing in through
 * AuthKit, its tokens for the MCP, its metadata and signing out are suite-core's
 * (test/workos.test.js, test/oidc.test.js); what is checked here is what Tasks does with those
 * accounts: a closed directory, sharing by email, the accounts the admin sees and the tools.
 *
 *   node --test test/workos.test.js
 */
import test from 'node:test';
import { startApp, fakeWorkos, client, rpc as kitRpc } from '../server/suite/tools/test-kit.mjs';
import { checks, SERVER, COOKIE_NAME } from './checks.js';

test('Accounts with WorkOS', (t) => checks(t, async ({ check, started }) => {
  const workos = await fakeWorkos({
    accounts: {
      user_ana: { id: 'user_ana', email: 'Ana@Example.com', email_verified: true, first_name: 'Ana', last_name: 'García' },
      user_luis: { id: 'user_luis', email: 'luis@example.com', email_verified: true, first_name: 'Luis' },
      // Signs up with Ana's email without verifying it: it must not be able to take over her account.
      user_eve: { id: 'user_eve', email: 'ana@example.com', email_verified: false, first_name: 'Eve' },
      user_marta: { id: 'user_marta', email: 'marta@example.com', email_verified: true, first_name: 'Marta' },
    },
  });
  t.after(() => workos.close());
  const WORKOS = workos.url;

  const app = await startApp(SERVER, {
    prefix: 'tasks-workos-',
    env: {
      DEFAULT_LANGUAGE: 'es',
      AUTH_PROVIDER: 'workos',
      WORKOS_API_URL: WORKOS,
      WORKOS_AUTHKIT_DOMAIN: WORKOS,
      WORKOS_CLIENT_ID: workos.clientId,
      WORKOS_API_KEY: workos.apiKey,
      ADMIN_EMAIL: 'ana@example.com',
    },
  });
  t.after(() => app.stop());
  started('The server starts in WorkOS mode', app.down, app.log);

  const anonymous = client(app.base, { cookieName: COOKIE_NAME });
  /** The whole round trip: /auth/login → "AuthKit" → /auth/callback. */
  const signInAs = async (id) => {
    const { back, cookie, client: api } = await workos.signIn(app.base, id, { app: 'tasks' });
    return { back, cookie, api };
  };
  const workosLog = () => app.log.split('\n').filter((l) => /workos|error/i.test(l)).join('\n');

  // /health only says the server listens. Before signing in, check it reaches the
  // fake WorkOS too: the AS metadata route asks it through the same client as
  // the code exchange, so if it can't, this says so (with the log's reason)
  // instead of every sign-in below failing on its own.
  const reach = await anonymous('GET', '/.well-known/oauth-authorization-server').catch((err) => ({ status: 0, data: err.message }));
  check('The server reaches the fake WorkOS', reach?.status === 200, `${reach?.status} ${JSON.stringify(reach?.data)}\n${workosLog()}`);

  const ana = await signInAs('user_ana');
  check('The callback opens a session and leads to the app', ana.back.status === 302 && ana.back.headers.get('location') === '/' && !!ana.cookie,
    `${ana.back.status} ${ana.back.headers.get('location')}\n${workosLog()}`);
  const meAna = await ana.api('GET', '/api/me');
  check('ADMIN_EMAIL signs in as administrator', meAna.data?.user?.role === 'admin', JSON.stringify(meAna.data));
  check('The app knows the account belongs to WorkOS', meAna.data?.user?.auth_provider === 'workos');

  const luis = await signInAs('user_luis');
  const meLuis = await luis.api('GET', '/api/me');
  // Eve signed up with Ana's email without verifying it: another account (suite-core's rule), a stranger here.
  const eve = await signInAs('user_eve');
  const meEve = await eve.api('GET', '/api/me');
  // Null when that sign-in failed: the checks below then fail one by one instead of a TypeError.
  const anaId = meAna.data?.user?.id ?? null;
  const luisId = meLuis.data?.user?.id ?? null;
  const eveId = meEve.data?.user?.id ?? null;

  // Closed directory: with open sign-up, everyone else is a stranger.
  const luisBootstrap = await luis.api('GET', '/api/bootstrap');
  check('Nobody sees the list of all users',
    luisBootstrap.data?.users?.length === 1 && luisBootstrap.data.users[0].id === luisId,
    JSON.stringify(luisBootstrap.data?.users?.map((u) => u.username)));

  const anaList = (await ana.api('GET', '/api/bootstrap')).data?.lists?.[0] ?? {};
  const byId = await ana.api('POST', `/api/lists/${anaList.id}/share`, { user_id: eveId });
  check('Trying ids does not find strangers', byId.status === 404, JSON.stringify(byId.data));
  const byName = await ana.api('POST', `/api/lists/${anaList.id}/share`, { username: 'luis' });
  check('Nor does sharing by username', byName.status === 400, JSON.stringify(byName.data));
  const badEmail = await ana.api('POST', `/api/lists/${anaList.id}/share`, { email: 'nadie@example.com' });
  check('An email with no account is answered like one that has an account (nobody can probe who has one)',
    badEmail.status === 200 && badEmail.data?.invited === true, JSON.stringify(badEmail.data));
  const byEmail = await ana.api('POST', `/api/lists/${anaList.id}/share`, { email: 'LUIS@example.com', permission: 'edit' });
  check('Sharing by email works', byEmail.status === 200, JSON.stringify(byEmail.data));
  const pendingShare = (await ana.api('GET', '/api/bootstrap')).data?.lists?.find((l) => l.id === anaList.id)?.shares?.find((s) => s.email === 'luis@example.com');
  check('Until it is accepted the owner sees the address it went to, not the account behind it',
    pendingShare?.accepted === false && pendingShare.display_name === 'luis@example.com' && pendingShare.username === null
    && pendingShare.avatar_color === null && pendingShare.user_id < 0, JSON.stringify(pendingShare));
  await luis.api('POST', `/api/lists/${anaList.id}/accept`, {});
  const after = await luis.api('GET', '/api/bootstrap');
  check('And from then on they see each other',
    anaId !== null && eveId !== null && !!after.data?.users?.some((u) => u.id === anaId) && !after.data.users.some((u) => u.id === eveId),
    JSON.stringify(after.data?.users?.map((u) => u.username) ?? after.data));
  const permissionChange = await ana.api('POST', `/api/lists/${anaList.id}/share`, { user_id: luisId, permission: 'view' });
  check('Changing the permission of someone known still goes by id', permissionChange.status === 200, JSON.stringify(permissionChange.data));
  // The share dialog's chips (1.70.0) share another list by id with the people one already shares with.
  const anaSecond = (await ana.api('POST', '/api/lists', { name: 'Otra de Ana' })).data ?? {};
  const knownById = await ana.api('POST', `/api/lists/${anaSecond.id}/share`, { user_id: luisId, permission: 'view' });
  check('Someone one already shares with gets another list by id',
    knownById.status === 200 && knownById.data?.shares?.some((s) => s.user_id === luisId && s.permission === 'view'), JSON.stringify(knownById.data));
  const strangerById = await ana.api('POST', `/api/lists/${anaSecond.id}/share`, { user_id: eveId });
  const nobodyById = await ana.api('POST', `/api/lists/${anaSecond.id}/share`, { user_id: 987654 });
  check('A stranger\'s id answers exactly like an id nobody has, so ids cannot be probed',
    strangerById.status === 404 && nobodyById.status === 404 && JSON.stringify(strangerById.data) === JSON.stringify(nobodyById.data),
    JSON.stringify([strangerById.data, nobodyById.data]));
  check('…and nothing is shared with the stranger',
    !(await ana.api('GET', '/api/bootstrap')).data?.lists?.find((l) => l.id === anaSecond.id)?.shares?.some((s) => s.user_id === eveId));
  await ana.api('DELETE', `/api/lists/${anaSecond.id}`);

  const everyone = (await ana.api('GET', '/api/admin/users')).data?.users;
  check('The administrator does see everyone, with their email',
    everyone?.length === 3 && everyone.some((u) => u.email === 'luis@example.com'), JSON.stringify(everyone));
  check('Nor are passwords changed here: WorkOS keeps them',
    (await ana.api('PATCH', '/api/me', { password: 'secreto1', current_password: 'x' })).status === 400);

  /* MCP with OAuth */
  const rpc = (token, method = 'tools/list', params = {}) => kitRpc(app.base, token, method, params, { id: 1 });
  const now = Math.floor(Date.now() / 1000);
  const tokenFor = (sub, extra = {}) => workos.sign({ iss: WORKOS, sub, iat: now, exp: now + 300, ...extra });

  const valid = await rpc(tokenFor('user_luis'));
  const toolsList = valid.json;
  check('An AuthKit token opens the MCP', valid.status === 200 && toolsList?.result?.tools?.length > 10, valid.text.slice(0, 200));
  const luisLists = (await rpc(tokenFor('user_luis'), 'tools/call', { name: 'list_lists', arguments: {} })).json;
  check('And acts as its owner', /Compra/.test(luisLists?.result?.content?.[0]?.text || ''), JSON.stringify(luisLists).slice(0, 200));

  const martaCall = await rpc(tokenFor('user_marta'));
  check('Someone who connects Claude without ever having signed in on the web is valid too', martaCall.status === 200);
  const afterMarta = (await ana.api('GET', '/api/admin/users')).data?.users;
  check('And their account is created with the data from WorkOS',
    Array.isArray(afterMarta) && afterMarta.some((u) => u.email === 'marta@example.com' && u.display_name === 'Marta'), JSON.stringify(afterMarta));

  // By its id: "Compra" is also the name of the list Ana shared with him.
  const own = String(after.data?.lists?.[0]?.id);
  const shareByName = (await rpc(tokenFor('user_luis'), 'tools/call', {
    name: 'share_list', arguments: { list: own, username: 'Eve' },
  })).json;
  check('share_list does not find strangers by name',
    shareByName?.result?.isError && /email/.test(shareByName.result.content[0].text), JSON.stringify(shareByName?.result));
  const shareByEmail = (await rpc(tokenFor('user_luis'), 'tools/call', {
    name: 'share_list', arguments: { list: own, username: 'marta@example.com' },
  })).json;
  check('But does by their email', !shareByEmail?.result?.isError, JSON.stringify(shareByEmail?.result));

  // Nobody is shown anyone's username with WorkOS (1.171.0), yet the tools still take a person by
  // it, or by name, among whoever can edit a list: the members carry none, the tool reads it.
  const team = (await ana.api('POST', '/api/lists', { name: 'Reparto', settings: { assign_tasks: true } })).data ?? {};
  await ana.api('POST', `/api/lists/${team.id}/share`, { user_id: luisId, permission: 'edit' });
  await luis.api('POST', `/api/lists/${team.id}/accept`, {});
  const luisSees = (await luis.api('GET', '/api/bootstrap')).data ?? {};
  const members = [...(luisSees.lists ?? []), ...(luisSees.shared_lists ?? [])].find((l) => l.id === team.id)?.members ?? [];
  check('Whoever has a list sees its members without a username', members.length === 2 && members.every((m) => m.username === null),
    JSON.stringify({ team, members, keys: Object.keys(luisSees) }));
  const assigned = async (assignee) => (await rpc(tokenFor('user_ana'), 'tools/call', {
    name: 'list_tasks', arguments: { list: String(team.id), assignee },
  })).json?.result;
  for (const name of ['Luis', meLuis.data?.user?.username, 'Ana García']) {
    const result = await assigned(name);
    check(`list_tasks finds «${name}» among those who can edit it`, result && !result.isError, JSON.stringify(result));
  }
}));
