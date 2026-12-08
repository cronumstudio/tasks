/**
 * Bringing lists from Microsoft To Do, its page and its sign-in (server/import-page.js,
 * public/js/import/microsoft-auth.js): the page and the offer only with an app registered at
 * Microsoft, the page allowed to talk to Microsoft and nothing else beyond its own server, and the
 * PKCE sign-in's two halves.
 *
 *   node --test test/import-page.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from '../server/suite/tools/test-kit.mjs';
import { checks, SERVER, COOKIE_NAME } from './checks.js';
import { microsoftClientId, PAGE_CSP, MICROSOFT_ORIGINS } from '../server/import-page.js';
import { DEFAULT_CSP } from '../server/suite/http.js';
import { startSignIn, returned, finishSignIn, errorCode, SignInError, SCOPES, WRITE_SCOPES, PATIENCE_MS } from '../public/js/import/microsoft-auth.js';

const CLIENT = '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0';

function sessionOf(base) {
  let cookie = '';
  return async (method, route, body) => {
    const res = await fetch(base + route, {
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
}

test('the app id at Microsoft: a GUID, or off', () => {
  assert.equal(microsoftClientId({}), null);
  assert.equal(microsoftClientId({ MICROSOFT_CLIENT_ID: '' }), null);
  assert.equal(microsoftClientId({ MICROSOFT_CLIENT_ID: 'not-a-guid' }), null);
  assert.equal(microsoftClientId({ MICROSOFT_CLIENT_ID: ` ${CLIENT.toUpperCase()} ` }), CLIENT);
});

test('the page may talk to its server and to Microsoft, and nothing else changes', () => {
  assert.match(PAGE_CSP, /connect-src 'self' https:\/\/login\.microsoftonline\.com https:\/\/graph\.microsoft\.com(;|$)/);
  assert.deepEqual(MICROSOFT_ORIGINS, ['https://login.microsoftonline.com', 'https://graph.microsoft.com']);
  const rest = (csp) => csp.split('; ').filter((d) => !d.startsWith('connect-src'));
  assert.deepEqual(rest(PAGE_CSP), rest(DEFAULT_CSP));
  assert.match(PAGE_CSP, /script-src 'self'(;|$)/);
});

test('Import from Microsoft To Do, off and on', (t) => checks(t, async ({ check, started }) => {
  const off = await startApp(SERVER, { prefix: 'tasks-import-off-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', MICROSOFT_CLIENT_ID: '' } });
  t.after(() => off.stop());
  started('It starts without an app at Microsoft', off.down, off.log);
  const offAdmin = sessionOf(off.base);
  await offAdmin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  check('Without it, nothing is offered', (await offAdmin('GET', '/api/import/sources')).data?.microsoft === null);
  check('And the page is not there', (await offAdmin('GET', '/api/import/microsoft')).status === 404);

  const on = await startApp(SERVER, { prefix: 'tasks-import-on-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345', MICROSOFT_CLIENT_ID: CLIENT } });
  t.after(() => on.stop());
  started('It starts with an app at Microsoft', on.down, on.log);
  const anyone = sessionOf(on.base);
  const admin = sessionOf(on.base);
  await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' });
  check('Who it is for is asked: no session, no sources', (await anyone('GET', '/api/import/sources')).status === 401);
  const sources = await admin('GET', '/api/import/sources');
  check('Signed in, Microsoft is offered with the app’s public id', sources.status === 200 && sources.data?.microsoft?.client_id === CLIENT);

  const page = await anyone('GET', '/api/import/microsoft');
  check('The page answers, the same for anyone', page.status === 200 && /text\/html/.test(page.headers.get('content-type') || ''));
  check('With its own policy, which reaches Microsoft', page.headers.get('content-security-policy') === PAGE_CSP);
  check('Never kept, never referred', page.headers.get('cache-control') === 'no-store' && page.headers.get('referrer-policy') === 'no-referrer');
  check('It loads its script from the app’s files, two folders up', /src="\.\.\/\.\.\/js\/import\/microsoft-page\.js"/.test(page.data));
  check('The script it loads is there', (await anyone('GET', '/js/import/microsoft-page.js')).status === 200);
  check('Every other page keeps the app’s policy', (await anyone('GET', '/')).headers.get('content-security-policy')?.includes("connect-src 'self';") === true);
  const back = await anyone('GET', '/api/import/microsoft?code=abc&state=xyz');
  check('Microsoft’s return comes to the same page', back.status === 200 && back.data === page.data);
}));

/* ------------------------------- the sign-in ------------------------------- */

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k), map };
}

test('signing in: the address Microsoft is sent to', async () => {
  const storage = memoryStorage();
  let went = null;
  await startSignIn({ clientId: CLIENT, redirectUri: 'https://work.example/tasks/api/import/microsoft', storage, go: (url) => { went = new URL(url); } });
  assert.equal(went.origin + went.pathname, 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
  const q = went.searchParams;
  assert.equal(q.get('client_id'), CLIENT);
  assert.equal(q.get('response_type'), 'code');
  assert.equal(q.get('redirect_uri'), 'https://work.example/tasks/api/import/microsoft');
  assert.equal(q.get('scope'), SCOPES.join(' '));
  assert.deepEqual(SCOPES, ['Tasks.Read']);
  assert.equal(q.get('code_challenge_method'), 'S256');
  const kept = JSON.parse(storage.getItem('tasks.import.microsoft'));
  assert.equal(q.get('state'), kept.state);
  // The challenge is the verifier's SHA-256, base64url without padding.
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(kept.verifier)));
  const expected = Buffer.from(digest).toString('base64url');
  assert.equal(q.get('code_challenge'), expected);
  assert.match(kept.verifier, /^[A-Za-z0-9_-]{43,128}$/);
});

test('signing in: what comes back', async () => {
  assert.deepEqual(returned('?code=c1&state=s1'), { code: 'c1', state: 's1' });
  assert.equal(returned(''), null);
  assert.equal(returned('?state=s1'), null);
  assert.equal(returned('?error=access_denied&error_description=AADSTS65004%3A+User+declined').error, 'access_denied');

  const storage = memoryStorage();
  let sent = null;
  await startSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', storage, go: () => {} });
  const { state, verifier } = JSON.parse(storage.getItem('tasks.import.microsoft'));
  const fetch = async (url, init) => {
    sent = { url, body: new URLSearchParams(init.body) };
    return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3599 }), { status: 200 });
  };
  const result = await finishSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', answer: { code: 'c1', state }, storage, fetch, now: () => 1000 });
  assert.deepEqual(result, { token: 'tok', expiresAt: 1000 + 3599 * 1000, scopes: ['Tasks.Read'] });
  assert.equal(sent.url, 'https://login.microsoftonline.com/common/oauth2/v2.0/token');
  assert.equal(sent.body.get('grant_type'), 'authorization_code');
  assert.equal(sent.body.get('code'), 'c1');
  assert.equal(sent.body.get('code_verifier'), verifier);
  assert.equal(sent.body.get('redirect_uri'), 'https://w/x');
  assert.equal(storage.getItem('tasks.import.microsoft'), null, 'the verifier is used once');

  // Another tab's state, or none kept: refused before asking Microsoft.
  await startSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', storage, go: () => {} });
  await assert.rejects(finishSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', answer: { code: 'c', state: 'other' }, storage, fetch }),
    (err) => err instanceof SignInError && err.code === 'state');
  await assert.rejects(finishSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', answer: { code: 'c', state: 'x' }, storage, fetch }),
    (err) => err.code === 'state');

  // Microsoft says no to the trade.
  await startSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', storage, go: () => {} });
  const again = JSON.parse(storage.getItem('tasks.import.microsoft')).state;
  const refuses = async () => new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'AADSTS70008: expired' }), { status: 400 });
  await assert.rejects(finishSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', answer: { code: 'c', state: again }, storage, fetch: refuses }),
    (err) => err.code === 'failed');
});

test('signing in for the attachments: the wider permission asked, kept and traded for; nothing else ever', async () => {
  assert.deepEqual(WRITE_SCOPES, ['Tasks.ReadWrite']);
  const storage = memoryStorage();
  let went = null;
  let sent = null;
  const fetch = async (url, init) => {
    sent = new URLSearchParams(init.body);
    return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
  };
  await startSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', scopes: WRITE_SCOPES, storage, go: (url) => { went = new URL(url); } });
  assert.equal(went.searchParams.get('scope'), 'Tasks.ReadWrite');
  const kept = JSON.parse(storage.getItem('tasks.import.microsoft'));
  assert.deepEqual(kept.scopes, ['Tasks.ReadWrite']);
  const result = await finishSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', answer: { code: 'c', state: kept.state }, storage, fetch });
  assert.equal(sent.get('scope'), 'Tasks.ReadWrite');
  assert.deepEqual(result.scopes, ['Tasks.ReadWrite']);

  // By default, and for anything that isn't one of the two, reading only.
  await startSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', storage, go: (url) => { went = new URL(url); } });
  assert.equal(went.searchParams.get('scope'), 'Tasks.Read');
  await startSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', scopes: ['Mail.Read'], storage, go: (url) => { went = new URL(url); } });
  assert.equal(went.searchParams.get('scope'), 'Tasks.Read');
  // A kept sign-in that says something else is traded for reading only too.
  storage.setItem('tasks.import.microsoft', JSON.stringify({ verifier: 'v'.repeat(64), state: 'zz', at: Date.now(), scopes: ['Mail.ReadWrite'] }));
  await finishSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', answer: { code: 'c', state: 'zz' }, storage, fetch });
  assert.equal(sent.get('scope'), SCOPES.join(' '));
});

test('signing in: an hour to come back, and not a minute more', async () => {
  assert.equal(PATIENCE_MS, 60 * 60 * 1000);
  const storage = memoryStorage();
  const fetch = async () => new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
  let at = 0;
  await startSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', storage, go: () => {} });
  let { state } = JSON.parse(storage.getItem('tasks.import.microsoft'));
  at = JSON.parse(storage.getItem('tasks.import.microsoft')).at;
  // Fifty minutes later, as in the first real try (where 15 were too few): it goes through.
  const late = await finishSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', answer: { code: 'c', state }, storage, fetch, now: () => at + 50 * 60 * 1000 });
  assert.equal(late.token, 'tok');
  await startSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', storage, go: () => {} });
  ({ state, at } = JSON.parse(storage.getItem('tasks.import.microsoft')));
  await assert.rejects(finishSignIn({ clientId: CLIENT, redirectUri: 'https://w/x', answer: { code: 'c', state }, storage, fetch, now: () => at + 61 * 60 * 1000 }),
    (err) => err.code === 'state');
});

test('signing in: why it didn’t work, in a word', () => {
  assert.equal(errorCode({ error: 'access_denied', description: 'AADSTS65004: User declined to consent' }), 'cancelled');
  assert.equal(errorCode({ error: 'access_denied', description: 'AADSTS90094: The grant requires admin permission.' }), 'admin');
  assert.equal(errorCode({ error: 'consent_required' }), 'admin');
  assert.equal(errorCode({ error: 'invalid_request', description: 'AADSTS65001: The user or administrator has not consented' }), 'admin');
  assert.equal(errorCode({ error: 'invalid_client', description: 'AADSTS700016: app not found' }), 'failed');
  assert.equal(errorCode({ error: 'server_error' }), 'failed');
});
