/**
 * What the install files and the docs promise, checked against what the code does: the files
 * Settings → About links to, the settings .env.example offers and the development compose passes
 * on, the defaults docs/installation.md gives, what a new password does to the tokens
 * (docs/mcp.md), and that every email address in the repository is on a reserved domain.
 *
 *   node --test test/install-docs.test.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { aboutAnswer } from '../server/suite/about.js';
import { resolveConfig } from '../server/suite/config.js';
import { serverTimeZone } from '../server/suite/time.js';
import { startApp, client, rpc } from '../server/suite/tools/test-kit.mjs';
import product from '../server/suite.config.js';
import { APP_VERSION } from '../server/version.js';
import { ROOT, SERVER, COOKIE_NAME } from './checks.js';

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** The default cell of a variable's row in docs/installation.md's tables. */
function defaultIn(doc, name) {
  const row = doc.split('\n').find((line) => line.startsWith(`| \`${name}\` |`));
  assert.ok(row, `docs/installation.md has a row for ${name}`);
  return row.split(' | ')[1];
}

test('Settings → About links to this repository and to files it has', () => {
  const about = aboutAnswer(null, { id: product.app.id, version: APP_VERSION });
  const repository = new URL(JSON.parse(read('package.json')).repository.url.replace(/\.git$/, '')).pathname;
  assert.ok(new URL(about.source).pathname.startsWith(`${repository}/tree/`), `${about.source} is in ${repository}`);
  const notices = new URL(about.third_party).pathname;
  assert.ok(notices.startsWith(`${repository}/blob/`), `${about.third_party} is in ${repository}`);
  const file = notices.split('/').slice(5).join('/');
  assert.ok(fs.existsSync(path.join(ROOT, file)), `${file}, which About links to, is in the repository`);
});

/** The variables named in the first column of the table under `heading` in docs/installation.md. */
function tableIn(doc, heading) {
  const rows = doc.slice(doc.indexOf(heading)).split('\n').slice(1);
  const table = rows.slice(rows.findIndex((line) => line.startsWith('|')));
  const names = [];
  for (const line of table) {
    if (!line.startsWith('|')) break;
    names.push(...[...line.split('|')[1].matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((m) => m[1]));
  }
  return names;
}

test('every setting .env.example offers or docs/installation.md documents reaches the development container', () => {
  const compose = read('docker-compose.yml');
  const offered = [...read('.env.example').matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]);
  assert.ok(offered.length > 20, 'the settings are found');
  // Read by the server; the compose fixes where it listens and where the data lives on purpose.
  const documented = tableIn(read('docs/installation.md'), '\nRead by the server:');
  assert.ok(documented.length > 40, 'the documented settings are found');
  const fixed = new Set(['PORT', 'HOST', 'DATA_DIR', 'DB_PATH']);
  const missing = [...new Set([...offered, ...documented])]
    .filter((name) => !fixed.has(name))
    .filter((name) => !compose.includes(`\${${name}:`) && !compose.includes(`\${${name}}`));
  assert.deepEqual(missing, [], 'docker-compose.yml passes them on (it has no env_file)');
});

test('docs/installation.md names the OpenID Connect settings the server checks, and only those', () => {
  const doc = read('docs/installation.md');
  const guide = doc.slice(doc.indexOf('## Accounts from an OpenID Connect provider'));
  const sentence = guide.split(/(?<=\.)\s+/).find((text) => /doesn't start/.test(text));
  assert.ok(sentence, 'the guide says what stops the server');
  const named = [...sentence.matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((m) => m[1]);
  assert.ok(named.length, `"${sentence}" names the settings it means`);

  const errors = (env) => resolveConfig(product, env, { cwd: ROOT }).errors;
  // Nothing else the guide lists (secret, name, ADMIN_EMAIL) is needed to start.
  const enough = { AUTH_PROVIDER: 'oidc', OIDC_ISSUER: 'https://id.example.com', OIDC_CLIENT_ID: 'tasks' };
  assert.deepEqual(errors(enough), []);
  for (const name of named) {
    const { [name]: _left, ...without } = enough;
    assert.ok(errors(without).some((error) => error.includes(name)), `without ${name} the server doesn't start, and says so`);
  }
  assert.match(guide, /`ADMIN_EMAIL` is not checked/);
});

test('docs/installation.md gives the defaults the code has', () => {
  const doc = read('docs/installation.md');

  // TZ: the server never reads the machine's own zone.
  assert.equal(serverTimeZone({}), 'UTC');
  assert.equal(defaultIn(doc, 'TZ'), '`UTC`');

  // SECURITY_CONTACT: ADMIN_EMAIL's address, or no security.txt at all; never anybody else's.
  const contact = (env) => resolveConfig(product, env, { cwd: ROOT }).install.securityContact;
  assert.equal(contact({ ADMIN_EMAIL: 'admin@example.com' }), 'mailto:admin@example.com');
  assert.equal(contact({}), null);
  const given = defaultIn(doc, 'SECURITY_CONTACT');
  assert.match(given, /ADMIN_EMAIL/);
  assert.match(given, /no `security\.txt`/);
  const example = read('.env.example');
  assert.match(example, /Empty, it is ADMIN_EMAIL's\s+#\s+address; with neither set, no security\.txt is served/);
  for (const text of [doc, example]) assert.doesNotMatch(text, /Cronum Studio's\s+(#\s+)?address/);

  // AUTH_PROVIDER: every value the code accepts is documented, and each documented one is accepted.
  const accepted = /\[([^\]]+)\]\.includes\(authProvider\)/.exec(read('server/suite/config.js'))?.[1]
    .match(/'([a-z]+)'/g).map((v) => v.slice(1, -1));
  assert.ok(accepted?.length, 'the values the code accepts are found');
  const readme = read('README.md').split('\n').find((line) => line.startsWith('| `AUTH_PROVIDER` |'));
  const installation = doc.split('\n').find((line) => line.startsWith('| `AUTH_PROVIDER` |'));
  for (const value of accepted) {
    const env = { AUTH_PROVIDER: value, WORKOS_API_KEY: 'k', WORKOS_CLIENT_ID: 'c', WORKOS_AUTHKIT_DOMAIN: 'https://auth.example.com', OIDC_ISSUER: 'https://auth.example.com', OIDC_CLIENT_ID: 'c' };
    assert.equal(resolveConfig(product, env, { cwd: ROOT }).install.authProvider, value);
    assert.ok(readme.includes(`\`${value}\``), `README.md names AUTH_PROVIDER=${value}`);
    if (value !== 'local') assert.ok(installation.includes(`\`${value}\``), `docs/installation.md names AUTH_PROVIDER=${value}`);
  }
  for (const name of ['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET']) defaultIn(doc, name);
});

test('a new password ends the API tokens, as docs/mcp.md says', async (t) => {
  const doc = read('docs/mcp.md');
  assert.doesNotMatch(doc, /survive a password/);
  assert.match(doc, /A new password or a reset \*\*ends them\*\*, together with every other session and every\s+connected assistant/);

  const app = await startApp(SERVER, { prefix: 'tasks-docs-', env: { ADMIN_USER: 'admin', ADMIN_PASSWORD: 'admin12345' } });
  t.after(() => app.stop());
  assert.equal(app.down, '', app.log);
  const admin = client(app.base, { cookieName: COOKIE_NAME });
  assert.equal((await admin('POST', '/api/auth/login', { username: 'admin', password: 'admin12345' })).status, 200);
  const { data } = await admin('POST', '/api/me/tokens', { name: 'Assistant' });
  assert.equal((await rpc(app.base, data.token, 'tools/list')).status, 200, 'the token works');
  const changed = await admin('POST', '/api/me/password', { current_password: 'admin12345', password: 'another-secret-2' });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  assert.equal((await rpc(app.base, data.token, 'tools/list')).status, 401, 'after a new password it is refused');
  assert.equal((await admin('GET', '/api/me')).status, 200, 'the session that changed it stays');
});

// RFC 2606 and RFC 6761: names that can never be someone's mailbox.
const RESERVED = /^(.+\.)?(example\.(com|org|net)|example|test|invalid|localhost)$/i;
// Not addresses: Microsoft Graph's annotations (`@odata.nextLink`).
const NOT_AN_ADDRESS = /^odata\./;
const SCANNED = /\.(m?js|json|md|html|css|ya?ml|example|sh|txt|csv)$|^Dockerfile$/;

/**
 * The repository's files under `root`: git's list (tracked, and new ones not ignored), so that what
 * .gitignore keeps local (private notes, tool settings, .env, backups/) is never read. Without git,
 * a walk that leaves out the same paths. suite-core is its own repository and isn't listed.
 */
function repositoryFiles(root) {
  const prefix = spawnSync('git', ['rev-parse', '--show-prefix'], { cwd: root, encoding: 'utf8' });
  if (prefix.status === 0 && prefix.stdout.trim() === '') {
    const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.equal(listed.status, 0, listed.stderr);
    return listed.stdout.split('\0').filter(Boolean)
      .map((file) => path.join(root, file))
      .filter((full) => fs.statSync(full, { throwIfNoEntry: false })?.isFile());
  }
  const skip = new Set(['.git', 'node_modules', 'data', 'suite', '.claude', 'tmp', 'backups', '.cloudflare', 'CLAUDE.local.md']);
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name) || (entry.name.startsWith('.env') && entry.name !== '.env.example')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(root);
  return files;
}

/** Every address under `root` that is not on a reserved domain, as "file: address". */
function strayAddresses(root) {
  const found = [];
  for (const full of repositoryFiles(root)) {
    if (!SCANNED.test(path.basename(full))) continue;
    const text = fs.readFileSync(full, 'utf8');
    for (const [address, domain] of text.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g)) {
      if (!RESERVED.test(domain) && !NOT_AN_ADDRESS.test(domain)) found.push(`${path.relative(root, full)}: ${address}`);
    }
  }
  return found;
}

test('every email address in the repository is on a reserved domain', () => {
  assert.deepEqual(strayAddresses(ROOT), []);
});

test('the address check reads the repository, not what .gitignore keeps local', (t) => {
  if (spawnSync('git', ['--version']).status !== 0) return t.skip('git is not installed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-addresses-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => assert.equal(spawnSync('git', args, { cwd: dir }).status, 0, `git ${args.join(' ')}`);
  git('init', '-q');
  // Built at run time, so that this file has no such address in it.
  const real = ['someone', 'mailbox.net'].join('@');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'CLAUDE.local.md\n.claude/\n');
  fs.writeFileSync(path.join(dir, 'README.md'), 'Write to team@example.com.\n');
  fs.writeFileSync(path.join(dir, 'CLAUDE.local.md'), `Private notes: ${real}\n`);
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.writeFileSync(path.join(dir, '.claude', 'notes.md'), `${real}\n`);
  git('add', '.gitignore', 'README.md');
  assert.deepEqual(strayAddresses(dir), [], 'the ignored files are not read');

  // A new file nobody added yet is still the repository's.
  fs.writeFileSync(path.join(dir, 'new.md'), `${real}\n`);
  assert.deepEqual(strayAddresses(dir), [`new.md: ${real}`]);
});
