/**
 * A new account's first lists in the language of the browser it is made from.
 *
 * A sign-up, the first sign-in through WorkOS and an account made in the suite's /admin say no
 * locale, and the account has no language of its own yet: the lists it starts with (Shopping,
 * Household chores, To do; Home, Work) are named in the language of the request that made it (its
 * Accept-Language), else in the installation's. A locale the request does give still wins.
 *
 *   node --test test/seed-language.test.js
 */
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { startApp, fakeWorkos, client } from '../server/suite/tools/test-kit.mjs';
import { checks, SERVER, ROOT, COOKIE_NAME } from './checks.js';

const PASSWORD = 'admin12345';

/** The names an account starts with in `lang`, from its catalog: its lists, then its groups. */
const seedNames = (lang) => {
  const c = JSON.parse(readFileSync(path.join(ROOT, 'public', 'i18n', `${lang}.json`), 'utf8'));
  return [...['shopping', 'chores', 'todo'].map((id) => c[`seed.lists.${id}`]), ...['home', 'work'].map((id) => c[`seed.groups.${id}`])];
};
/** The names of what an account has: its lists in their order, then its groups in theirs. */
const namesOf = async (api) => {
  const boot = (await api('GET', '/api/bootstrap')).data ?? {};
  const groups = [...(boot.groups ?? [])].sort((a, b) => a.sort_order - b.sort_order);
  const lists = [...(boot.lists ?? [])].sort((a, b) => groups.findIndex((g) => g.id === a.group_id) - groups.findIndex((g) => g.id === b.group_id)
    || a.sort_order - b.sort_order);
  return [...lists.map((l) => l.name), ...groups.map((g) => g.name)];
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

test('A new account starts in the language of the browser it is made from', (t) => checks(t, async ({ check, started }) => {
  const app = await startApp(SERVER, {
    prefix: 'tasks-seedlang-',
    env: { DEFAULT_LANGUAGE: 'en', ADMIN_USER: 'admin', ADMIN_PASSWORD: PASSWORD, SIGNUP: 'open' },
  });
  t.after(() => app.stop());
  started('The server starts with sign-up open', app.down, app.log);

  /** Someone who signs up from a browser in `language` (none: a browser that says no language). */
  const signUp = async (username, language, extra = {}) => {
    const person = client(app.base, { cookieName: COOKIE_NAME });
    const res = await person('POST', '/api/auth/signup', { username, display_name: username, email: `${username}@example.com`, password: PASSWORD, ...extra },
      language ? { 'Accept-Language': language } : {});
    return { res, names: res.status === 201 ? await namesOf(person) : [] };
  };

  const french = await signUp('nina', 'fr-FR,fr;q=0.9,en;q=0.8');
  check('Signing up from a French browser starts with the lists in French (their French names)',
    french.res.status === 201 && same(french.names, seedNames('fr')), `${french.res.status} ${JSON.stringify(french.names)}`);
  const german = await signUp('otto', 'de-AT,de;q=0.9');
  check('…from an Austrian German one, in German (Einkauf…)', german.res.status === 201 && same(german.names, seedNames('de')),
    `${german.res.status} ${JSON.stringify(german.names)}`);
  const silent = await signUp('sam', null);
  check('…from a browser that says no language, in the installation\'s (English here)', silent.res.status === 201 && same(silent.names, seedNames('en')),
    `${silent.res.status} ${JSON.stringify(silent.names)}`);
  const given = await signUp('lola', 'fr-FR,fr;q=0.9', { locale: 'es' });
  check('A locale the sign-up gives beats the browser\'s language (es over fr)', given.res.status === 201 && same(given.names, seedNames('es')),
    `${given.res.status} ${JSON.stringify(given.names)}`);
  const nina = client(app.base, { cookieName: COOKIE_NAME });
  await nina('POST', '/api/auth/login', { username: 'nina', password: PASSWORD });
  const ninaLang = (await nina('GET', '/api/me')).data?.user?.prefs?.lang;
  check('The seed does not pin the interface language: the account stays on "auto"', ninaLang === 'auto', JSON.stringify(ninaLang));

  // The suite's /admin sends no locale either: the administrator's browser says the language.
  const admin = client(app.base, { cookieName: COOKIE_NAME });
  await admin('POST', '/api/auth/login', { username: 'admin', password: PASSWORD });
  const made = await admin('POST', '/api/admin/users', { username: 'ines', password: PASSWORD, display_name: 'Inés' }, { 'Accept-Language': 'it-IT,it;q=0.9' });
  const ines = client(app.base, { cookieName: COOKIE_NAME });
  await ines('POST', '/api/auth/login', { username: 'ines', password: PASSWORD });
  const inesNames = await namesOf(ines);
  check('An account the administrator makes from an Italian browser, with no locale, starts in Italian (Spesa…)',
    [200, 201].includes(made.status) && same(inesNames, seedNames('it')), `${made.status} ${JSON.stringify(inesNames)}`);
}));

test('The first sign-in through WorkOS starts in the language of the browser', (t) => checks(t, async ({ check, started }) => {
  const workos = await fakeWorkos({
    accounts: {
      user_lea: { id: 'user_lea', email: 'lea@example.com', email_verified: true, first_name: 'Léa' },
      user_max: { id: 'user_max', email: 'max@example.com', email_verified: true, first_name: 'Max' },
    },
  });
  t.after(() => workos.close());
  const app = await startApp(SERVER, {
    prefix: 'tasks-seedlang-workos-',
    env: {
      DEFAULT_LANGUAGE: 'es',
      AUTH_PROVIDER: 'workos',
      WORKOS_API_URL: workos.url,
      WORKOS_AUTHKIT_DOMAIN: workos.url,
      WORKOS_CLIENT_ID: workos.clientId,
      WORKOS_API_KEY: workos.apiKey,
    },
  });
  t.after(() => app.stop());
  started('The server starts in WorkOS mode', app.down, app.log);

  /**
   * The kit's round trip (/auth/login → "AuthKit" → /auth/callback) from a browser that says its
   * language on every request, as browsers do.
   */
  const signInFrom = async (id, language) => {
    const headers = language ? { 'Accept-Language': language } : {};
    const out = await fetch(`${app.base}/auth/login`, { redirect: 'manual', headers });
    const target = out.headers.get('location');
    const state = (out.headers.getSetCookie?.() || []).filter((c) => c.startsWith('tasks_auth')).map((c) => c.split(';')[0]).join('; ');
    const code = workos.grant(id, target);
    const back = await fetch(`${app.base}/auth/callback?code=${encodeURIComponent(code)}&state=${new URL(target).searchParams.get('state')}`,
      { redirect: 'manual', headers: { ...headers, Cookie: state } });
    const cookie = (back.headers.getSetCookie?.() || []).find((c) => c.startsWith(`${COOKIE_NAME}=`))?.split(';')[0];
    return { back, api: client(app.base, { cookieName: COOKIE_NAME, cookie }) };
  };

  const lea = await signInFrom('user_lea', 'fr-CA,fr;q=0.9,en;q=0.8');
  const leaNames = await namesOf(lea.api);
  check('Signing in for the first time from a French browser starts with the lists in French, not the installation\'s Spanish',
    lea.back.status === 302 && same(leaNames, seedNames('fr')), `${lea.back.status} ${JSON.stringify(leaNames)}`);
  const again = await signInFrom('user_lea', 'de-DE,de;q=0.9');
  check('Signing in again from another language changes nothing: the lists are made once',
    again.back.status === 302 && same(await namesOf(again.api), seedNames('fr')));
  const max = await signInFrom('user_max', null);
  const maxNames = await namesOf(max.api);
  check('From a browser that says no language, the installation\'s (Spanish here)',
    max.back.status === 302 && same(maxNames, seedNames('es')), `${max.back.status} ${JSON.stringify(maxNames)}`);
}));
