# Running Tasks on its own

**To self-host, run [Cronum Work](https://github.com/cronumstudio/work), which includes Tasks.**
Its repository explains how to install, configure and update it. No standalone image of Tasks
is published.

This page is about running Tasks by itself, to develop it, test a change or try it out. It also
lists the settings Tasks reads. Most of them come from
[suite-core](https://github.com/cronumstudio/suite-core), the platform Tasks shares with the
other Cronum apps.

## From source

Node 24 or newer:

```bash
git clone --recurse-submodules https://github.com/cronumstudio/tasks.git
cd tasks
npm start
```

`npm install` downloads nothing: there are no dependencies. Data goes to `./data`. Open
`http://localhost:3456`. The admin password is generated on the first start and written once to
the log.

Change it from **Settings → Password and sign-in**. Editing `ADMIN_PASSWORD` after the first
start has no effect: it only ever seeds the initial account.

## With the development compose

In a clone of this repository (with its submodule), optionally copy `.env.example` as `.env`
and adjust what you need, then:

```bash
docker compose -p tasks up -d --build
docker compose -p tasks logs tasks    # the admin password, on the first start
```

`docker-compose.yml` is for development. It builds the image from your working copy, mounts the
code read-only so a change needs no rebuild, and ties the port to `127.0.0.1`. See
[development.md](development.md#with-docker-against-your-working-copy).

Nothing in `.env` is required: it starts without one. The two worth setting from the beginning
are `BASE_URL` (so session cookies get the right flags) and `SESSION_SECRET` (so the secret
doesn't live only inside one database file).

Data goes to `./data` (`DATA_PATH` in `.env`), so it survives `docker compose down` and every
rebuild.

---

## How to reach the app

This decides which features work, so it's worth settling first.

**HTTPS is not required by this app. It's required by browsers.** Service workers and the Push
API only exist in a secure context: HTTPS, or `localhost`. Without HTTPS everything works except
installing it as an app, opening it offline and push notifications.

### 1. Plain HTTP

Open `http://localhost:3456` on the machine that runs it. That counts as a secure context, so
everything works there. From another device, `http://<machine-ip>:3456` works too (the
development compose only listens on `127.0.0.1`: remove that from its `ports` line first), but
without installing, offline use or notifications.

### 2. Tailscale

Real HTTPS, reachable from your other devices, and **no domain, no DNS, no port forwarding and
no certificate renewals**. The easiest way to try the app on a phone.

Install [Tailscale](https://tailscale.com) on the machine running this and on your phone, signed
into the same account. Then, on the machine:

```bash
sudo tailscale serve --bg 3456
```

That gives you `https://your-machine.your-tailnet.ts.net` with a valid certificate, reachable only
from your own devices. Put that URL in `BASE_URL` and set `TRUST_PROXY=true`, then restart the
server (with the development compose, recreate the container: `docker compose -p tasks up -d`).

The trade-off: everyone who uses the app has to be on your tailnet.

### 3. Your own domain behind a reverse proxy

A subdomain pointing at your IP, a reverse proxy (nginx, Caddy, Traefik…) terminating HTTPS, and
port 443 open. The most steps, and the most dependent on your ISP and router, but the only option
if you want people outside to reach it without installing anything.

Three things that save an afternoon of confusion:

- Set `TRUST_PROXY=true`, or the brute-force limiter counts every attempt as coming from one IP,
  the proxy's, and one person's mistake locks everyone out.
- Bind the port to `127.0.0.1` (the development compose does), or anyone on your network can
  bypass the proxy by going straight to the IP and port, unencrypted and without the security
  headers.
- **The proxy must not buffer the live event stream.** For nginx that's `proxy_buffering off`
  and a long `proxy_read_timeout`. A proxy that can't turn buffering off can be given the
  response headers `X-Accel-Buffering: no` and `Cache-Control: no-cache`. Without this, changes
  arrive in bursts or not at all, and the app silently falls back to polling every 15 seconds.

Behind Cloudflare, in front of your reverse proxy, set `TRUST_PROXY=cloudflare` instead of
`true`, and disable any cache rule for `/api/*` and `/mcp`. Make sure nothing there challenges
the requests assistants send to `/mcp`, `/.well-known/*` and `/oauth/*`: Bot Fight Mode does,
and claude.ai then fails to connect with a vague error.

### 4. Cloudflare Tunnel

Avoids port forwarding and gives you HTTPS, but needs a Cloudflare account and a domain managed
there. Simpler than option 3, more involved than option 2.

---

## Language

The interface comes in **English, Spanish, French, German and Italian**. There is no setting for
the whole install: each person chooses their own under **Settings → Language and theme**, and
the default, *Automatic*, follows the browser. English is the base, and any text missing from a
translation shows in English.

What a person writes (list names, task titles, notes) is never translated. The first lists a new
account starts with, the shopping-list catalog and the push notifications are written in the
language of the person they are for.

One variable matters: `DEFAULT_LANGUAGE` (`en`, `es`, `fr`, `de` or `it`; English if empty). It
is used when nothing says which language someone reads. Most visibly, it sets the lists the
**first administrator** starts with (their account is created before anyone opens a browser)
and the categories an assistant creates through MCP for someone who hasn't chosen a language. A
Spanish household sets `DEFAULT_LANGUAGE=es` once. Accounts that already exist keep the lists
they have; nothing is rewritten. `TZ` has nothing to do with the language: it is the zone
"today" and "tomorrow" fall back to for someone whose app hasn't told the server theirs yet.

---

## Updating

```bash
git pull
git submodule update --init
```

Then start it again (`npm start`). With the development compose, the watcher restarts the server
on its own when `server/` changes; rebuild with `docker compose -p tasks up -d --build` when the
`Dockerfile` or the compose file changed.

Database migrations run automatically at startup and are idempotent: booting twice does not
migrate twice, and a test checks it. There is no automatic rollback, so to go back to an older
version you restore a backup. Take one first: see [security.md#backups](security.md#backups).

## Checking it works

```bash
curl -s http://localhost:3456/health
```

Answers `{"ok":true,"version":{…}}` with the version running, or `503` when the database can't be
read. In the app, the version is under **Settings → About Tasks**, which also has a
*Check for updates* button.

---

## Environment variables

Read by the server:

| Variable | Default | What it does |
| --- | --- | --- |
| `BASE_URL` | `http://localhost:PORT` | The public URL you reach it on. Also decides whether session cookies are marked `Secure`: automatic when it starts with `https://` |
| `SESSION_SECRET` | generated and stored | Signs session identifiers. If unset, the server generates one on the first start and keeps it in its own database. Changing it logs everybody out |
| `ADMIN_USER` | `admin` | Admin account, first start only |
| `ADMIN_PASSWORD` | generated | Its password. **No default**: if unset, a random one is generated and written once to the log |
| `ADMIN_DISPLAY_NAME` | same as `ADMIN_USER` | The name it shows under |
| `SIGNUP` | `admin` | Who may create an account: `admin` (only the admin, from `/admin`), `invite` (whoever the admin invites by email) or `open` (anyone) |
| `TRUST_PROXY` | `false` | Set to `true` **only if there is a reverse proxy in front** (a number if there are several; `cloudflare` for Cloudflare in front of one reverse proxy, which reads the client's address from `CF-Connecting-IP` on requests that come from Cloudflare's own addresses). Decides how far `X-Forwarded-For` is believed when counting login attempts per IP |
| `SECURE_COOKIES` | follows `BASE_URL` | Force (`true`) or disable (`false`) `Secure` cookies |
| `TZ` | `UTC` | The server's time zone; the machine's own is never read. Each person's "today" and "tomorrow" follow the zone their app reports; this one is for whoever hasn't opened it yet, and for the clean-ups |
| `DEFAULT_LANGUAGE` | `en` | The language used when nothing says which one a person reads: `en`, `es`, `fr`, `de` or `it`. See [Language](#language) |
| `PORT` | `3456` | Listening port |
| `HOST` | `0.0.0.0` | Listening interface |
| `DATA_DIR` | `/data` in Docker, `./data` otherwise | Where the database and attachments live. In Docker it must be `/data` or a folder inside it: the container refuses to start otherwise |
| `DB_PATH` | `DATA_DIR/tasks.db` | Database file path, if you want it elsewhere (in Docker, still inside `/data`: the app can't write anywhere else) |
| `SECURITY_CONTACT` | `ADMIN_EMAIL`'s address; without one either, no `security.txt` is served | Where `/.well-known/security.txt` sends reports of a security problem: a `mailto:` or `https:` address, or a bare email. **Set it to your own** on an install that other people use |
| `IMPORT_MAX_MB` | — (`95` with `TRUST_PROXY=cloudflare`) | A lower ceiling, in MB, on the data copy an import accepts over HTTP, for a proxy in front that cuts big requests. Without it, 512 MB for one account's copy and 4096 MB for the whole install's |
| `MAIL_PROVIDER` | `log` | `smtp` sends mail (password resets, invitations, sharing notices); `log` writes each message to the server log instead |
| `MAIL_HOST`, `MAIL_PORT` | —, `587` | The SMTP server. Port 465 means implicit TLS |
| `MAIL_SECURE` | `starttls` (`tls` on port 465) | `tls`, `starttls`, or `none` (only for a relay on the same machine) |
| `MAIL_USER`, `MAIL_PASSWORD` | — | SMTP credentials, both or neither |
| `MAIL_FROM` | — | The sender, like `Tasks <tasks@example.com>`. Required with `smtp` |
| `MAIL_STRANGERS_PER_DAY` | `100` | The most invitations a day, for the whole install, to addresses without an account; `0` sends none |
| `VAPID_PUBLIC_KEY` | — | Push notifications' key pair. Optional: without it the app generates one on its first start and keeps it in the database. A wrong or half pair is logged and the app's own is used |
| `VAPID_PRIVATE_KEY` | — | " |
| `VAPID_SUBJECT` | `mailto:` + `ADMIN_EMAIL`, else the app's https address | Contact address sent with push messages |
| `AUTH_PROVIDER` | `local` | `workos` moves web sign-in and MCP OAuth to WorkOS AuthKit (see [workos.md](workos.md)); `oidc` takes the accounts from an OpenID Connect provider (see [below](#accounts-from-an-openid-connect-provider)) |
| `WORKOS_API_KEY` | — | WorkOS secret key. Required with `AUTH_PROVIDER=workos` |
| `WORKOS_CLIENT_ID` | — | WorkOS client ID. Required with `AUTH_PROVIDER=workos` |
| `WORKOS_AUTHKIT_DOMAIN` | — | `https://….authkit.app`. Required with `AUTH_PROVIDER=workos` |
| `WORKOS_MCP_AUDIENCE` | — | If set, MCP tokens must carry this audience |
| `OIDC_ISSUER` | — | The provider's issuer, exactly as its discovery document states it. Required with `AUTH_PROVIDER=oidc` |
| `OIDC_CLIENT_ID` | — | Tasks' client at the provider. Required with `AUTH_PROVIDER=oidc` |
| `OIDC_CLIENT_SECRET` | — | Its secret; empty for a public client (PKCE only) |
| `OIDC_NAME` | `OpenID Connect` | The provider's name on the sign-in button |
| `OIDC_SCOPES` | `openid email profile` | The scopes asked for |
| `ADMIN_EMAIL` | — | With WorkOS or OpenID Connect: the verified email that becomes (or takes over) the admin. With local accounts: the admin's email, so a forgotten password can come back by mail |
| `MCP_OAUTH` | on | `off` disables the built-in OAuth server: assistants connect with tokens only |
| `CIMD_ALLOW_PRIVATE_HOSTS` | `false` | **Development only.** Lets OAuth client metadata be fetched from local addresses and plain http |
| `PLANS` | one free plan, no limits | JSON catalog of plans and their limits. See [plans.md](plans.md) |
| `DEFAULT_PLAN` | first plan in `PLANS` | Plan for anyone without one, or whose plan has lapsed |
| `MICROSOFT_CLIENT_ID` | — | The id of an app registered at Microsoft, to bring lists from Microsoft To Do. Without it the import isn't offered. See [Importing from Microsoft To Do](#importing-from-microsoft-to-do) |

Read by the development compose, not by the server:

| Variable | Default | What it does |
| --- | --- | --- |
| `PUID` / `PGID` | `node` (1000) | Owner of the files in the data volume. Numbers, never `0`: the app doesn't run as root |
| `DATA_PATH` | `./data` | The folder mounted as `/data` |
| `PROJECT_PATH` | `.` | The working copy whose `server/`, `public/` and `scripts/` are mounted |

## Importing from Microsoft To Do

Microsoft retires the To Do apps on 30 June 2027. **Settings → Bring from other apps** lets
someone bring their lists, tasks, steps, repeats, reminders, notes, stars and attached photos and
PDFs over. It is their own browser that signs in to Microsoft and reads To Do through Microsoft
Graph; the server only receives the lists, already translated (`POST /api/import`). Microsoft's
token never reaches it, so there is no secret to keep.

It needs an app registered at Microsoft, once per install (free):

1. In the [Microsoft Entra admin center](https://entra.microsoft.com), **App registrations →
   New registration**.
2. **Supported account types**: *Accounts in any organizational directory and personal Microsoft
   accounts*. Personal accounts (outlook.com, hotmail.com) are the ones Microsoft leaves without a
   replacement.
3. **Redirect URI**: platform **Single-page application (SPA)**, and the address
   `BASE_URL/api/import/microsoft` (for example `https://tasks.example.com/api/import/microsoft`;
   in Cronum Work, `https://work.example.com/tasks/api/import/microsoft`). It must be the SPA kind:
   only those may trade a sign-in code from a browser.
4. **API permissions**: Microsoft Graph, delegated, `Tasks.Read`. Nothing else is asked for.
5. Copy the **Application (client) ID** into `MICROSOFT_CLIENT_ID` and recreate the container.

People with a work or school account may need their organization to approve the app, and
Microsoft shows apps whose publisher isn't verified as *unverified*. To remove that warning,
verify the publisher in the app's **Branding & properties** (it needs a Microsoft AI Cloud Partner
Program account and a domain of your own).

## Accounts from an OpenID Connect provider

An install that already has an identity provider (Authentik, Keycloak, Zitadel, Google,
Microsoft Entra) can take its accounts from it with `AUTH_PROVIDER=oidc`. People sign in on the
provider's page, and Tasks keeps no passwords. Accounts are made on the first sign-in, and
someone who already had one is linked to it by their email, only when the provider says it is
verified. `ADMIN_EMAIL` says who administers, and `SIGNUP` who else may make an account.
Assistants keep connecting through Tasks' own OAuth by pasting the `/mcp` address.

1. In the provider, create an OpenID Connect application: confidential (with a secret) or public
   (PKCE only), with the redirect URI `BASE_URL/auth/callback` (for example
   `https://tasks.example.com/auth/callback`), the post-logout redirect URI `BASE_URL/` and the
   scopes `openid email profile`, with the email reported as verified.
2. Set `AUTH_PROVIDER=oidc`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` (empty for a
   public client), `OIDC_NAME` and `ADMIN_EMAIL` (see
   [Environment variables](#environment-variables)), and recreate the container. Without
   `OIDC_ISSUER` or `OIDC_CLIENT_ID` the server doesn't start, and its log says which.
   `ADMIN_EMAIL` is not checked: without it nobody who signs in administers, and with
   `SIGNUP=admin` (the default) nobody new gets an account.

## Push notifications

They work out of the box: on its first start the app generates the VAPID key pair that
identifies it to push services and keeps it in its database. If you prefer to hold the keys in
`.env` (to move the install elsewhere without the database, say), generate them once:

```bash
node scripts/generate-vapid.js
```

copy the three lines into `.env` and recreate the container. Don't change them afterwards: every
device's subscription is tied to the public key, and would have to be enabled again.

Each person then enables notifications on their own device. The app offers it on entry, and it's
always available under **Settings → Notifications**.

Push needs HTTPS, and **on iPhone it only works with the app added to the home screen**, not in
a Safari tab. See [usage.md](usage.md#notifications) for the details.
