/**
 * Signing in to Microsoft from the browser, to read someone's To Do: the authorization code flow
 * with PKCE (RFC 7636) against the Microsoft identity platform's `common` endpoint, which takes work
 * or school accounts and personal ones (outlook.com, hotmail.com) alike. A public client: the app's
 * id is not a secret, and there is none to keep. Only `Tasks.Read` is asked for: reading tasks,
 * never writing them, and nothing else of the account.
 *
 * Two halves, because signing in leaves the page:
 *
 * · `startSignIn` keeps a one-time verifier and state in sessionStorage (this tab only, gone with
 *   it) and goes to Microsoft.
 * · Microsoft sends the person back to the same page with `?code=…&state=…` (or `?error=…`):
 *   `returned()` reads that, and `finishSignIn` trades the code for a token with the verifier. The
 *   token stays in the page's memory for the import and goes with it; nothing keeps it.
 *
 * The app at Microsoft must have this page's address as a redirect of the "single-page
 * application" kind: only those may trade a code from a browser (Microsoft answers the token
 * request across origins for them alone).
 */

const AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0';
export const SCOPES = ['Tasks.Read'];
/**
 * The wider permission, asked only of who chooses to bring the attachments too: Graph won't let a
 * personal account's attachments be read with Tasks.Read (microsoft-todo.js readTodo), and does
 * with Tasks.ReadWrite (tried with a real account: the lists of attachments and the
 * files' bytes come). Microsoft words it "create, read, update and delete your tasks"; the import
 * still only reads.
 */
export const WRITE_SCOPES = ['Tasks.ReadWrite'];
const KEY = 'tasks.import.microsoft';
/**
 * How long a sign-in may take: past this, the kept verifier is stale and the person starts again.
 * An hour: someone may have to recover a password they haven't typed in years (15 minutes turned
 * out short in the first real try). The code Microsoft sends back is fresh whatever this says.
 */
export const PATIENCE_MS = 60 * 60 * 1000;

/** The scopes a kept sign-in asked for: one of the two known sets, never anything else it might say. */
const scopesOf = (kept) => (Array.isArray(kept?.scopes) && kept.scopes.join(' ') === WRITE_SCOPES.join(' ') ? WRITE_SCOPES : SCOPES);

/** Why signing in didn't work, as a code the page says in words. */
export class SignInError extends Error {
  constructor(code, detail = '') {
    super(detail || code);
    this.code = code;
  }
}

const base64url = (bytes) => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomText = (bytes) => base64url(crypto.getRandomValues(new Uint8Array(bytes)));

async function challengeOf(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

/**
 * What Microsoft's error means for the person:
 * · `cancelled`: they said no, or closed the sign-in.
 * · `admin`: their organization doesn't let them give an app access on their own (AADSTS65001,
 *   AADSTS90094 and the like: an administrator has to approve it).
 * · `failed`: anything else.
 */
export function errorCode(answer = {}) {
  const error = String(answer.error || '');
  const text = String(answer.description || answer.error_description || '');
  if (error === 'consent_required' || /AADSTS(65001|90094|90095|900941|50105)\b/.test(text)
    || /admin(istrator)?\b[^.]*\b(approv|consent)/i.test(text)) return 'admin';
  if (error === 'access_denied') return 'cancelled';
  return 'failed';
}

/**
 * Goes to Microsoft to sign in. `scopes`: SCOPES, or WRITE_SCOPES for the attachments; kept with the
 * verifier, so the token is asked for the same. `go` is how the page is left (location.assign), a
 * parameter for the tests.
 */
export async function startSignIn({
  clientId, redirectUri, scopes = SCOPES, storage = globalThis.sessionStorage, go = (url) => globalThis.location.assign(url),
} = {}) {
  const asked = [WRITE_SCOPES, SCOPES].find((known) => known.join(' ') === [scopes].flat().join(' ')) ?? SCOPES;
  const verifier = randomText(48);
  const state = randomText(16);
  storage.setItem(KEY, JSON.stringify({ verifier, state, at: Date.now(), scopes: asked }));
  const url = new URL(`${AUTHORITY}/authorize`);
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    response_mode: 'query',
    scope: asked.join(' '),
    state,
    code_challenge: await challengeOf(verifier),
    code_challenge_method: 'S256',
    // Someone with a work account and a personal one picks which to bring.
    prompt: 'select_account',
  }).toString();
  go(url.toString());
}

/**
 * What the address says Microsoft answered: `{ code, state }`, `{ error, description, subcode }`,
 * or null when this is not a return from Microsoft.
 */
export function returned(search = globalThis.location?.search ?? '') {
  const params = new URLSearchParams(search);
  if (params.has('error')) {
    return { error: params.get('error'), description: params.get('error_description') || '', subcode: params.get('error_subcode') || '' };
  }
  if (params.has('code') && params.has('state')) return { code: params.get('code'), state: params.get('state') };
  return null;
}

/**
 * Trades Microsoft's answer for a token: `{ token, expiresAt, scopes }` (`scopes`: what was asked). The kept verifier is used once and
 * forgotten whatever happens; a state that isn't the one this tab sent (another tab's sign-in, an
 * old link) is refused.
 */
export async function finishSignIn({
  clientId, redirectUri, answer, storage = globalThis.sessionStorage, fetch = globalThis.fetch, now = Date.now,
}) {
  let kept = null;
  try { kept = JSON.parse(storage.getItem(KEY) || 'null'); } catch { kept = null; }
  storage.removeItem(KEY);
  if (answer?.error) throw new SignInError(errorCode(answer), answer.description);
  if (!kept || !answer?.code || kept.state !== answer.state || now() - Number(kept.at) > PATIENCE_MS) {
    throw new SignInError('state');
  }
  let res;
  try {
    res = await fetch(`${AUTHORITY}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        grant_type: 'authorization_code',
        code: answer.code,
        redirect_uri: redirectUri,
        code_verifier: kept.verifier,
        scope: scopesOf(kept).join(' '),
      }).toString(),
    });
  } catch {
    throw new SignInError('offline');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || typeof data.access_token !== 'string') throw new SignInError(errorCode(data), data.error_description || '');
  return { token: data.access_token, expiresAt: now() + (Number(data.expires_in) || 3600) * 1000, scopes: scopesOf(kept) };
}
