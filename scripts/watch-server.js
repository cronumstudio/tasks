/**
 * Starts the server and restarts it when its code changes.
 *
 *   node scripts/watch-server.js
 *
 * It does what `node --watch` does, but by asking every so often for the
 * files' dates instead of waiting for the system to report them. On a network share the
 * code is edited over the network and those notifications never reach
 * the container: `node --watch` went twenty days waiting while `server/`
 * changed underneath, and the web —served from disk on every request— was
 * already talking to an API the running server did not have. Asking for the
 * date works over any mount, and looking at a few dozen files every two
 * seconds costs nothing.
 *
 * If the server goes down without anyone asking, it is started again after a
 * wait that grows: with `node --watch` it stayed stopped until the next change,
 * and on an install that is used every day that is a server that is down.
 */
import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WATCHED = path.join(ROOT, 'server');
const ENTRY = path.join(WATCHED, 'index.js');
const EVERY_MS = Number(process.env.WATCH_INTERVAL_MS) || 2000;
// How long the server gets to shut itself down; its own shutdown gives up
// after 5 s, so this only kicks in if something has hung.
const PATIENCE_MS = 8000;

const log = (...parts) => console.log('[watcher]', ...parts);

/**
 * Name, date and size of every `.js` under `server/`. If a file disappears
 * halfway through the read —a `git checkout` in progress— it returns null and
 * looks again on the next round.
 */
function fingerprint(dir = WATCHED) {
  try {
    const parts = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const inside = fingerprint(file);
        if (inside == null) return null;
        parts.push(inside);
      } else if (entry.name.endsWith('.js')) {
        const { mtimeMs, size } = statSync(file);
        parts.push(`${entry.name}:${mtimeMs}:${size}`);
      }
    }
    return parts.join('|');
  } catch {
    return null;
  }
}

let child = null;
let startedAt = 0;
let stopping = false;
let wait = 1000;
let retry = null;

function start() {
  clearTimeout(retry);
  startedAt = Date.now();
  const spawned = spawn(process.execPath, [ENTRY], { cwd: ROOT, stdio: 'inherit' });
  child = spawned;
  spawned.on('exit', (code, signal) => {
    if (child === spawned) child = null;
    if (stopping) {
      process.exit(code ?? 0);
      return;
    }
    if (spawned.restarting) return;
    // It went down without anyone asking. If it had been running for a while,
    // this is not a failure to start: begin again with the short wait.
    if (Date.now() - startedAt > 30000) wait = 1000;
    log(`the server has stopped (${signal || `code ${code}`}); trying again in ${wait / 1000} s`);
    retry = setTimeout(start, wait);
    wait = Math.min(wait * 2, 30000);
  });
}

function restart() {
  wait = 1000;
  const old = child;
  if (!old) {
    start();
    return;
  }
  old.restarting = true;
  const kill = setTimeout(() => old.kill('SIGKILL'), PATIENCE_MS);
  old.once('exit', () => {
    clearTimeout(kill);
    if (!stopping) start();
  });
  old.kill('SIGTERM');
}

// A change counts as finished when the fingerprint has gone a round without
// moving: a checkout touches many files in a row, and restarting halfway would
// start a mix of the two versions.
let running = fingerprint();
let seen = running;
setInterval(() => {
  const now = fingerprint();
  if (now == null) return;
  const still = now === seen;
  seen = now;
  if (!still || now === running) return;
  running = now;
  log('the server code has changed; restarting');
  restart();
}, EVERY_MS);

// In the container this process is PID 1, and PID 1 does not die on signals
// unless it handles them: without this, `docker stop` would wait its ten
// seconds and end up killing everything without letting the server close.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    stopping = true;
    clearTimeout(retry);
    if (!child) process.exit(0);
    child.kill(signal);
    setTimeout(() => process.exit(0), PATIENCE_MS).unref();
  });
}

log(`watching ${path.relative(ROOT, WATCHED)}/ every ${EVERY_MS / 1000} s`);
start();
