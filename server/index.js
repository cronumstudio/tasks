/**
 * The server: the suite's (createApp, suite/app.js) with what is Tasks' own,
 * from module.js: its routes, MCP tools and pages, how the browser sees an
 * account, a note of every change, and its clean-ups and reminders. A host
 * (suite-core host.js) that mounts Tasks at /tasks/ takes the same from there.
 *
 * The suite brings what every app of the suite does the same way: /health and
 * /version (the fingerprint of the frontend, so the installed PWA knows there
 * is something new), the security headers and the check against cross-site
 * requests, signing in and out in one or two steps, a forgotten password, the
 * admin's routes and panel (/admin), the MCP transport on /mcp with its token,
 * the built-in OAuth or WorkOS, the discovery paths that must answer a clean
 * 404, the static files with the SPA fallback, and an orderly shutdown.
 */
import { createApp } from './suite/app.js';
import { suite } from './platform.js';
import { createModule } from './module.js';

const parts = createModule();
const app = createApp({ suite, ...parts });
// The clean-ups run once before listening, then every so often; the reminders every half
// minute. On its own they last as long as the process: a host stops them when it closes.
parts.start();

await app.listen();
console.log(`[tasks] MCP endpoint: ${suite.config.install.baseUrl}/mcp`);
