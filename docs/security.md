# Security and privacy

What the app protects, what it doesn't, and why. A threat model said out loud is worth
more than a list of ticked boxes.

**Found a vulnerability?** Please don't open a public issue: the
[security policy](https://github.com/cronumstudio/.github/blob/main/SECURITY.md) explains how to
report it privately. An install that other people use should set `SECURITY_CONTACT` to its own
address, which `/.well-known/security.txt` then gives (see
[installation.md](installation.md#environment-variables)).

**Your data doesn't leave your server.** No third-party services, no analytics, no
telemetry, not one npm dependency. Push notifications go to Apple or Google servers
because the protocol allows nothing else — the content is encrypted with the device's own
keys (RFC 8291) before it leaves. Besides those, the only outbound traffic is mail through
your own SMTP server, if you set one up (`MAIL_PROVIDER=smtp`), and two fetches made on
request: an OAuth client's metadata document when an assistant connects, and the file an
assistant asks `attach_to_task` to download from a link.

With `AUTH_PROVIDER=workos` ([workos.md](workos.md)) that changes on purpose: sign-in,
passwords and MCP OAuth are delegated to WorkOS AuthKit, so the users' identities (email,
name, how they sign in) live there. Task content still never leaves your server. In that
mode the user directory is closed — nobody sees who else has an account — because anyone
can sign up.

**Connecting an assistant** goes through the app's own OAuth server ([mcp.md](mcp.md#how-it-works))
unless `MCP_OAUTH=off`. What an attacker can do with it is bounded: every grant needs a
user's password on the consent screen, codes need the PKCE verifier, tokens are stored as
hashes and are tied to this `/mcp`. Client metadata documents (CIMD) are only fetched
from public hostnames over HTTPS — never IP literals or names that resolve to a private
address — with no redirects, a 5-second timeout and a 64 KB cap, so a made-up `client_id`
can't turn the server into a probe of your home network.

## What it protects against

| | |
| --- | --- |
| Someone who finds your domain | Without an account they see nothing. Passwords use **scrypt** with a per-user salt; after 10 failures that account is locked for 15 minutes |
| Someone who learned your password | With **two-step verification** on (Settings → Password and sign-in), signing in, connecting an assistant and a new password from a link also ask for a code from an authenticator app, or one of ten single-use recovery codes. Its secret is kept encrypted with a key derived from the session secret; five wrong codes lock the account for 15 minutes |
| Another user of the app | They only see their own groups and lists plus the ones shared with them. The server checks this on every request — not the screen |
| A stolen MCP token | Revoked on its own without touching the others. Only its hash is stored, so copying the `.db` yields none of them |
| XSS | No surface: task text becomes DOM nodes, never HTML. The CSP also forbids any script that did not come from your own server |
| A malicious upload | Header bytes are checked, not the extension. No SVG (it is XML and can carry scripts). Served with `nosniff` and `Content-Disposition`, never executed |
| An assistant's file used against your network | `attach_to_task` downloads a `file_url` only from public addresses: every address the name has, and those of each redirect, are checked, and the connection is made to the address checked, so the server can't be sent to your router or another container. Its one-time upload links are random, kept as a hash, good once for 15 minutes, and no session cookie opens them |
| Brute force through a proxy | The main limit is per account (10 failures, 15 minutes), because behind a reverse proxy a whole household can share one address and a tight per-IP limit would lock the others out for one person's slip. With `TRUST_PROXY=true`, attempts are also counted per real client IP (a generous 60), so an attacker exhausts their own budget rather than yours. Invalid MCP tokens are throttled too (30 per address), and a valid token is never affected |
| One account slowing down everyone's | The server runs on a single thread for every account, so one request is capped at what a person or an assistant really sends. At most 200 tasks are added at once, a task holds at most 100 steps of 300 characters, and repeated ids in a reordering are written once. Lists of ids go to SQLite as a single value, so no table size breaks a statement. The foreign keys that deletes look through are indexed, and a failing clean-up or reminder is logged and retried without stopping the rest |
| A database leak | Passwords and MCP tokens are useless to whoever gets them. **Task content is not** — see below |

## What it does not protect against

- **Anyone who gets into your server sees everything.** The database is not encrypted at
  rest. If you are worried about a disk or a backup leaving the house, encrypt the disk or the
  data folder at the OS level: that defends exactly this, costs no code and breaks nothing.
  Encrypting inside the app with a key that lives in `.env`, next to the database, is
  theatre.
- **Anyone with file access to the project folder** takes `data/tasks.db` and `.env` —
  admin password, session secret, VAPID keys — without going through the app or any
  password at all. Check who has access to that folder. In practice it is the easiest
  way in.
- **An MCP token that leaks** works for whoever has it until it is revoked. The server never
  reads one from the address (`?token=`), where it would end up in proxy logs and screenshots,
  but a token pasted into a shared file is just as exposed: revoke it under
  **Settings → Your AI** when it is no longer needed.
- **No disk quota.** A user with an account can fill the volume with uploads (15 MB each,
  10 per task).
- **The admin can change anyone's password.** This is a household server, not a system
  with separation of powers.
- **Prompt injection through shared lists.** Text written by someone you share a list with
  reaches the assistant's context. Permissions are still enforced server-side, so nothing
  becomes possible that the user could not do anyway — but see
  [mcp.md](mcp.md#a-note-on-prompt-injection).

## How the app is boxed in

It runs in a container as an unprivileged user — starting as root only to fix permissions
on `/data`, then dropping immediately — and the only thing it can write is `/data`. In
the development setup its own source is mounted **read-only**, so even full control of the
process would not let it rewrite itself to persist. It sees nothing else of the host: only
what is mounted.

## What gets logged

Every write, with who and when (`docker logs tasks`):
`[change] ... admin#1 PATCH /api/tasks/12`. Never the content — not titles, not notes, not
passwords. A log is no place for what people write.

---

## Backups

There are **two things** to copy, and one alone is not enough:

1. `data/tasks.db` — lists, tasks, users (plus its `-wal` and `-shm` files).
2. `data/uploads/` — the photos and PDFs. These are **not** inside the database; it only
   holds a row pointing at each file. Restoring the database alone leaves you with tasks
   that claim to have three photos and show none.

For a consistent hot copy of the database, with the container running:

```bash
docker exec -u node tasks node -e "const{DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/tasks.db').exec(\"VACUUM INTO '/data/backup.db'\")"
```

`VACUUM INTO` fails if the destination already exists, so remove the previous
`data/backup.db` before running it again.

Then copy `data/backup.db` **and the `data/uploads/` folder** wherever you keep backups.
The attachments need no special treatment — they are ordinary files.

### Restoring

Stop the container first. Put `tasks.db` back in place, delete any stale `-wal` and `-shm`
alongside it, restore `uploads/`, and start again.

**Restore both together.** If the database comes back empty, or from before the
attachments existed, the orphan sweep would see files on disk that no row claims. It now
refuses to delete anything in that situation and says so in the log — but the safe order
is still to restore both, then start.
