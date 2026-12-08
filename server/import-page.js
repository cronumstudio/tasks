/**
 * The page that brings someone's lists from another app, and what it needs to know first.
 *
 * Microsoft To Do is read by the person's own browser: it signs in to Microsoft with the
 * authorization code flow and PKCE, as a public client with no secret to keep, and asks Microsoft
 * Graph for the lists itself. The Microsoft token never reaches this server; what does is the
 * lists, translated (public/js/import/microsoft-todo.js), through POST /api/import (import.js).
 *
 * Every other page of the app may only talk to its own server (suite/http.js DEFAULT_CSP). This
 * one may also talk to Microsoft's sign-in and to Graph, and only when the install has an app
 * registered at Microsoft (MICROSOFT_CLIENT_ID, the app's public id: no secret). That is why it is
 * served by a route, which sets its own headers, and not as a file of public/: in a host a module's
 * files go out with the host's policy, and only what is under /api/ reaches the module's routes.
 * The page lives at /api/import/microsoft, and that same address is the one registered at
 * Microsoft to come back to (the "redirect URI", of the "single-page application" kind).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CSP, sendJson, notFound } from './suite/http.js';
import { requireUser } from './auth.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGE_FILE = path.join(HERE, 'import-page.html');

/** Microsoft's addresses the page talks to: the sign-in's token endpoint, and Graph. */
export const MICROSOFT_ORIGINS = ['https://login.microsoftonline.com', 'https://graph.microsoft.com'];

/** An app id at Microsoft (Entra ID): a GUID. Anything else is a mistake in the setting, and off. */
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The install's app at Microsoft, or null when it has none (or a value that isn't one). */
export function microsoftClientId(env = process.env) {
  const id = String(env.MICROSOFT_CLIENT_ID ?? '').trim();
  return GUID.test(id) ? id.toLowerCase() : null;
}

/** The page's policy: the app's own, with Microsoft's two addresses added to what it may fetch. */
export const PAGE_CSP = DEFAULT_CSP.replace("connect-src 'self'", `connect-src 'self' ${MICROSOFT_ORIGINS.join(' ')}`);

let page = null;
const pageHtml = () => (page ??= fs.readFileSync(PAGE_FILE, 'utf8'));

/**
 * GET /api/import/sources: the apps this install can bring lists from, for Settings to offer them.
 * GET /api/import/microsoft: the page that does it (and where Microsoft sends the person back).
 * Without MICROSOFT_CLIENT_ID neither offers Microsoft, and the page is a 404.
 */
export function importPageRoutes(api, { env = process.env } = {}) {
  api.get('/api/import/sources', (ctx) => {
    requireUser(ctx);
    const clientId = microsoftClientId(env);
    sendJson(ctx.res, 200, { microsoft: clientId ? { client_id: clientId } : null });
  });

  api.get('/api/import/microsoft', (ctx) => {
    if (!microsoftClientId(env)) throw notFound();
    // No session asked for here: the page is the same for everyone, and it asks who is signed in
    // itself (and says how to sign in when nobody is). What it reads and sends goes through the
    // routes that ask.
    const body = pageHtml();
    ctx.res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': PAGE_CSP,
      // The code Microsoft sends back is in this address: never kept, never passed on.
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Length': Buffer.byteLength(body),
    });
    ctx.res.end(ctx.req.method === 'HEAD' ? undefined : body);
  });
}
