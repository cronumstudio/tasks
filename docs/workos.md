# Accounts with WorkOS

By default Tasks keeps its own accounts: the admin creates users, passwords are hashed with
scrypt, and assistants connect with tokens pasted from **Settings → Your AI**. That is the
right shape for a household server.

For a hosted service where strangers sign up and pay, set `AUTH_PROVIDER=workos` and the
accounts move to [WorkOS AuthKit](https://workos.com/docs/authkit):

- **Web login** goes through AuthKit's hosted page: sign-up, passwords, 2FA, account
  recovery, "Sign in with Google". Tasks never sees a password.
- **Claude and ChatGPT connect with OAuth.** The user pastes `https://your-domain/mcp`, a
  window opens asking them to sign in and allow access, and that's it. No tokens to copy.
  AuthKit is the authorization server — client registration (CIMD and DCR), consent,
  token signing, refresh — and Tasks only checks the signature of what arrives.
- Manual tokens from Settings → Your AI **keep working**, for clients that can't do OAuth.

Everything else — lists, permissions, sharing, push, the 29 MCP tools — is unchanged.

## Why delegate

The parts of authentication that go wrong in dangerous ways are password storage, account
recovery, brute-force protection and token signing. For a paid product those are exactly
the parts you don't want to own. WorkOS AuthKit is free up to one million monthly active
users and implements the MCP authorization spec, including Client ID Metadata Documents,
which is what Claude prefers.

What stays on your server: the session cookie (same as today), the `users` table with a
`workos_user_id` next to each row, and every permission check.

## Setting it up

### 1. In the WorkOS dashboard

1. Create an account and an environment (staging is free and fine for testing).
2. **API Keys**: copy the secret key (`sk_…`) and the client ID (`client_…`).
3. **Applications → your application → Redirects**:
   - Redirect URIs: `https://your-domain/auth/callback` (the default)
   - Initiate login URI: `https://your-domain/auth/login`
   - Sign-out URIs: `https://your-domain/` (the default — Tasks doesn't send `return_to`)
   - Leave the sign-up, invitation and password reset URLs unset: AuthKit hosts those.
4. **Domains**: note your AuthKit domain, `https://<something>.authkit.app`.
5. **Connect → Configuration**: enable **Client ID Metadata Document** (off by default)
   and **Dynamic Client Registration**. CIMD is what Claude uses when available; DCR is
   the fallback for older clients. Tasks caches AuthKit's metadata for an hour, so restart
   it if you enable these after it has started.
6. Decide who can sign up (AuthKit → Authentication) and which methods you allow.

### 2. In `.env`

```bash
BASE_URL=https://your-domain           # must be the public https URL
AUTH_PROVIDER=workos
WORKOS_API_KEY=sk_live_…
WORKOS_CLIENT_ID=client_…
WORKOS_AUTHKIT_DOMAIN=https://<something>.authkit.app
ADMIN_EMAIL=you@example.com            # this account becomes the admin
```

If any of the three `WORKOS_*` values is missing, the server refuses to start and says
which one. `ADMIN_USER` / `ADMIN_PASSWORD` are ignored in this mode.

### 3. Optional: bind MCP tokens to this app

By default AuthKit ignores the `resource` that Claude asks for and issues tokens with an
`aud` shared by the whole environment, so a token for one app on that environment would be
accepted by any other. To bind them:

1. **Connect → Configuration → Resource Indicators**: add `https://your-domain/mcp` and
   make it the default. From then on AuthKit puts exactly that URL in `aud`.
2. Set `WORKOS_MCP_AUDIENCE=https://your-domain/mcp` and restart. The MCP endpoint now
   rejects any token whose `aud` doesn't include it.
3. Reconnect the assistants: tokens issued before step 1 carry the old `aud`.

With several apps (Tasks, Projects, Notes…) on one environment, each adds its own `/mcp`
URL as a Resource Indicator and its own `WORKOS_MCP_AUDIENCE`.

## Moving an existing install

Nothing is lost. On first sign-in with WorkOS:

- An account whose **verified** email matches a local user's `email` is linked to it.
- The person signing in with `ADMIN_EMAIL` (verified) takes over the existing admin
  account — with all its lists.
- Everyone else gets a fresh account with the sample lists.

Only a verified email links to an existing account; otherwise registering in AuthKit with
someone else's address would be enough to take over their lists. Local users have no email
yet, so apart from the admin they start fresh unless you fill `users.email` by hand first.

Their old password hashes stay in the database, unused (password login is closed in this
mode), so switching back to `AUTH_PROVIDER=local` is possible.

## What changes for users

| | Local accounts | WorkOS |
| --- | --- | --- |
| Sign-up | The admin creates the user | Self sign-up on AuthKit's page |
| Password change | Settings → Password and sign-in | AuthKit's page |
| Sharing a list | Pick from everyone | Type the other person's **email** |
| Who you can see | Every user | Only people you share a list with |
| Admin → Users | Create, reset passwords, delete | List and delete only |
| Log out | Closes the local session | Also closes the AuthKit session |

The **closed directory** matters: with open sign-up, other users are strangers. Nobody
gets the full user list — not in the app, not through the API, not through the MCP
`share_list` tool — and sharing by numeric user id only works for people you already share
something with, so ids can't be enumerated (since 1.113.0 that holds with local accounts too,
where sharing by username still picks anyone). The admin still sees everyone.

Whoever a list is offered to is told once: by push if they have a device that takes it, else by
email (1.113.0), and only once a day per pair of people however often the offer is taken back and
made again. The engine is suite-core's `sharing.js`, the same as Notes'; Tasks' rules are
`server/list-sharing.js`.

## Endpoints

| Path | What it is |
| --- | --- |
| `GET /auth/login` | Redirects to AuthKit with PKCE (S256) and a `state` held in an `HttpOnly` cookie scoped to `/auth`. `?signup=1` opens the sign-up screen |
| `GET /auth/callback` | Checks `state`, exchanges the code server-to-server with the secret key, opens the session |
| `GET /.well-known/oauth-protected-resource[/mcp]` | RFC 9728 metadata: `resource` is `BASE_URL/mcp`, the authorization server is AuthKit |
| `GET /.well-known/oauth-authorization-server` | AuthKit's own metadata, proxied for clients that look for it on the MCP host |
| `POST /mcp` without a valid token | `401` with `WWW-Authenticate: Bearer resource_metadata="…"`, which is what makes Claude start the OAuth flow |

MCP access tokens are verified locally: RS256 only, signature against AuthKit's JWKS
(cached for an hour, refetched at most every five minutes when an unknown key id shows up),
issuer equal to the AuthKit domain, `exp`/`nbf` with 30 s of clock skew, and optionally
the audience. The first time someone connects an assistant without ever having opened the
web app, their account is created from WorkOS's user record.

## Limits, for now

- Deleting or blocking a user in WorkOS doesn't end a web session that is already open
  here (up to 30 days), and deleting them only in Admin → Users lets them sign in again
  with a fresh, empty account. To remove someone, do both. A WorkOS webhook for
  `user.deleted` would close this gap.
- Payments aren't part of this. Plans and their limits are ready ([plans.md](plans.md));
  a billing provider only has to set each user's plan.

## Reusing it in other apps

The WorkOS client and the routes above live in suite-core (`server/suite/workos.js` and
`workos-accounts.js`), shared with the other apps of the suite. The per-app glue is
`server/accounts.js`: how a WorkOS account maps to a local user and a session. The rest is
three small hooks: the `401` challenge and token check in the MCP handler, hiding password
UI when `auth_provider` is `workos`, and the closed user directory.
