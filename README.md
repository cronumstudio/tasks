# Tasks

Tasks is a multi-user app for task and shopping lists, made for people who share them: a
household, a small team. It is an installable web app (PWA) with live sync between devices,
lists shared with view or edit rights, smart views (My Day, Tomorrow, Important), a shopping
list that remembers what you buy, photos and PDFs on tasks, reminders and push notifications.
It also has a built-in **MCP server**, so Claude, ChatGPT or any other MCP client can read and
change your lists for you. It runs on Node 24 with **no npm dependencies**: SQLite comes with
Node (`node:sqlite`), and the HTTP server is Node's own.

## Part of Cronum Work

Tasks is one of the four modules of [Cronum Work](https://github.com/cronumstudio/work), along
with Projects, Notes and Next. Work mounts it at `/tasks/` and gives the four modules one
account, one sign-in, one admin panel and one MCP connection. Tasks also runs on its own, and
that is how it is developed and tested in this repository.

Either way it is built on [suite-core](https://github.com/cronumstudio/suite-core), the platform
the Cronum apps share. suite-core provides accounts, sessions, the MCP transport and OAuth,
plans, push, the admin panel at `/admin` and the web kit. It is checked out as a git submodule
at `server/suite`.

Cronum Studio also runs Cronum Work as a hosted service: <https://cronumstudio.com/work>.

## Self-hosting

**To self-host, run [Cronum Work](https://github.com/cronumstudio/work), which includes this
module.** Its repository explains how to install, configure and update it.

The `Dockerfile` and `docker-compose.yml` in this repository are development tools for running
Tasks on its own. No standalone image of Tasks is published.

## Status

Tasks is under active development and runs in production as part of Cronum Work. Its version
(1.x) is in `package.json`, and each change to the app gets a new one. Database migrations run on
start and only go forward, so there is no downgrade: back up the data folder before you move to
a newer version. If you run Tasks inside Cronum Work, use the version Work pins rather than
this repository's `main`.

---

## What it does

**Lists and groups.** Lists live in groups in the sidebar (Home, Work…). Each list decides which
fields it has: due dates, notes, subtasks, priority, quantities, numbering. A shopping list stays
a shopping list, and a work list gets the lot.

**Sharing.** Invite someone to a list. It shows up on their side once they accept. Permissions
are `view` or `edit`, and the server checks them on every request. What you share stays yours:
someone who edits it deletes only what they created, only you empty its trash, and moving your
task out of your lists makes a copy instead. A shared list can also **assign tasks**: each one to
one person, who is told about it and gets its reminders. A list can also have a **public page**,
a read-only link that anyone can open.

**Smart views.** `My Day` empties itself each morning without deleting anything. `Tomorrow` is
where you plan the next day: what you put there shows up in My Day by itself when the day comes.
A list can also **carry over** what you set for today and didn't do, so it is still there
tomorrow. `Important` gathers starred tasks from every list. All three take new tasks directly.

**Repeating tasks and reminders.** A task can repeat daily, on weekdays, weekly on chosen days,
monthly, yearly or every N days, counted from its due date or from when it was done. A
**reminder** goes out at the time you pick, separate from the due date.

**A shopping list that remembers.** It suggests what you've bought before, most frequent first,
and puts each item back in its own aisle (bakery, cleaning, dairy), with the sections ordered
the way you walk through the shop. Quantities are understood as you type: `200g ham`,
`1.5 kg potatoes`, `3 aubergines`. Category templates set up other kinds of lists the same way.

**Photos and PDFs on any task.** The exact brand of coffee, a meter reading, a warranty invoice.
Images are scaled down to 2000 px in the browser before upload, so a 4 MB photo becomes about
300 kB.

**A trash bin.** Deleted tasks, lists and groups go to the trash, where they can be restored.
Running on its own, Tasks keeps the trash until you empty it. A plan can keep it, and
completed tasks, for a set number of days (`retention.days`). Completing something never
deletes it.

**Offline-tolerant.** The interface is cached, so it opens instantly. The device keeps a copy of
your lists to read without a signal, and changes made offline are queued and sent when you're
back.

**Push notifications** about other people's activity in shared lists ("Laura added 3 things to
the shopping list"). Never about your own changes, and batched, so six edits arrive as one
alert. See [docs/usage.md](docs/usage.md#notifications).

**Five languages.** The interface comes in English, Spanish, French, German and Italian. Each
person picks theirs in Settings → Language and theme (by default it follows their browser).
Dates and weekdays are written in that language, and what you write in your lists is never
translated.

**Two-step verification** for whoever turns it on: after the password, a code from an
authenticator app, set up from a QR code, with ten recovery codes.

A full tour of the interface: **[docs/usage.md](docs/usage.md)**.

## Talking to it from an assistant

The MCP server lets you say:

> "Add milk, bread and eggs to the shopping list"
> "What's due this week?"
> "Mark the certificate thing as important"
> "What do I usually buy that isn't on the list yet?"

Paste `https://your-domain/mcp` into Claude or ChatGPT, sign in in the window that opens, and
allow access. There are no tokens to copy. Settings → Your AI lists the connected assistants and
still offers manual tokens for clients that can't do OAuth. There are **29 tools**, limited to
that user's own lists and the ones shared with them. For the assistant to use Tasks without being
asked, give it the standing instruction from Settings → Your AI, or run the `setup_tasks`
prompt.

Setup and the full tool list: **[docs/mcp.md](docs/mcp.md)**.

## What it doesn't do

- **Full offline sync.** Changes made offline are queued and the copy on the device can be read,
  but what other people changed in the meantime only arrives once you're back online.
- **Encryption at rest.** Passwords and MCP tokens are hashed, so they are useless if the
  database leaks. Task content is not: it's stored in plain text. See
  [docs/security.md](docs/security.md).

---

## Development

You need Node 24 or newer and git.

```bash
git clone --recurse-submodules https://github.com/cronumstudio/tasks.git
cd tasks
npm test        # node --test test/*.test.js, then the smoke suite (scripts/smoke-test.js)
npm run i18n    # every language catalog has the same keys, placeholders and plural forms
npm start       # http://localhost:3456 (npm run dev restarts it when server/ changes)
```

There are no npm dependencies, so there is nothing to install (no `npm ci`). If you cloned
without `--recurse-submodules`, run `git submodule update --init` first: without suite-core in
`server/suite`, the server can't start. The tests start their own servers on temporary
databases and need no services, accounts or secrets. CI runs both commands on every pull
request.

On the first start, the server creates the admin account. If `ADMIN_PASSWORD` is not set, it
generates a random password and prints it once to the log.

### With Docker

`docker-compose.yml` is the development compose file. It builds the image from your working
copy, mounts `server/`, `public/` and `scripts/` read-only, and runs the server under
`scripts/watch-server.js`, which restarts it when `server/` changes. A change in `public/` only
needs a page reload.

```bash
cp .env.example .env    # optional: nothing in it is required
docker compose -p tasks up -d --build
docker compose -p tasks logs tasks    # the admin password, on the first start
```

The port is bound to `127.0.0.1:3456`. Data goes to `./data`.

### Configuration that matters for development

Everything is read from the environment. [.env.example](.env.example) lists the settings with
comments, and [docs/installation.md](docs/installation.md#environment-variables) has the full
table. The ones you are most likely to touch:

| Variable | What it is for |
| --- | --- |
| `DATA_DIR` | Where the database and attachments live (`./data` by default). Point it at a temporary folder for a throwaway install |
| `ADMIN_USER`, `ADMIN_PASSWORD` | The first admin account, created on the first start only |
| `BASE_URL` | The address you open it on. With `https://`, cookies become `Secure` |
| `DEFAULT_LANGUAGE` | `en`, `es`, `fr`, `de` or `it`: the language used when nothing else says which one |
| `TZ` | The server's time zone, for anyone whose app hasn't reported theirs yet |
| `MAIL_PROVIDER` | `log` (the default) writes outgoing mail to the server log instead of sending it |
| `AUTH_PROVIDER` | `local` (the default), `workos` (see [docs/workos.md](docs/workos.md)) or `oidc`, for an OpenID Connect provider (see [docs/installation.md](docs/installation.md#accounts-from-an-openid-connect-provider)) |
| `PLANS`, `DEFAULT_PLAN` | A catalog of plans and limits. Without one, everything is free and unlimited. See [docs/plans.md](docs/plans.md) |
| `CIMD_ALLOW_PRIVATE_HOSTS` | **Development only.** Lets OAuth client metadata come from local addresses, to test an MCP client on your own machine |

Browsers only allow service workers and push in a secure context: HTTPS, or `localhost`. Over
plain HTTP on another address, the app works, but it can't be installed, opened offline or send
notifications. To try those on a phone, see
[docs/installation.md](docs/installation.md#how-to-reach-the-app).

How the code is laid out, the languages, the conventions and the test suite:
**[docs/development.md](docs/development.md)**.

## Documentation

| | |
| --- | --- |
| [Usage](docs/usage.md) | The interface, languages, list settings, the shopping list, notifications, your data |
| [MCP](docs/mcp.md) | Connecting Claude or ChatGPT, tokens, all 29 tools |
| [Development](docs/development.md) | Running from source, project layout, languages and conventions, the test suite |
| [Running it on its own](docs/installation.md) | Node or the development compose, reaching it over HTTPS, environment variables |
| [WorkOS](docs/workos.md) | Hosted accounts and one-click OAuth for Claude and ChatGPT, for open sign-up |
| [Plans](docs/plans.md) | Free by default, and a catalog of plans and limits |
| [Security](docs/security.md) | Threat model, what it protects against and what it doesn't, backups |

## Contributing

Contributions are welcome. Please read the organization's
[contributing guide](https://github.com/cronumstudio/.github/blob/main/CONTRIBUTING.md) before
opening a pull request. Pull requests can be merged only after their authors have signed the
[Contributor License Agreement](https://github.com/cronumstudio/.github/blob/main/CLA.md); a bot
asks for the signature on the pull request.

## Security

Please don't report security problems in public issues. The
[security policy](https://github.com/cronumstudio/.github/blob/main/SECURITY.md) explains how to
report them privately.

## License

Copyright (C) 2026 Martin Andersen (Cronum Studio).

The code of Tasks is free software: you can use, study, change and share it under the
GNU Affero General Public License, version 3 only (AGPL-3.0-only), as published by the Free
Software Foundation. The full text is in [LICENSE](LICENSE). It comes without any warranty and
without liability for damages, to the extent the law allows (sections 15 and 16 of the licence).

In short, if you share it, changed or not, the licence asks you to pass it on under the same terms
with its source code; and if you run a changed version for other people over a network, to offer
them the source code of that version (section 13). The licence itself is what counts.

This repository includes no third-party code, icons or fonts; what the interface shares with
the other modules comes from suite-core, with its notices (see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).

**Names and logos.** The AGPL covers the code, not Cronum Studio's names and logos. As
[NOTICE.md](NOTICE.md) sets out under section 7 of the licence, it grants no trademark rights in
them, and a version that you change and make available to others needs its own name and logos. The
app icons in `public/icons/` aren't under the AGPL either: keep them in unmodified copies, and
replace them in a changed version that you make available to others. How you may use the names and
logos is explained in our
[trademark policy](https://github.com/cronumstudio/.github/blob/main/TRADEMARKS.md). Other product
names mentioned here are trademarks of their respective owners.

Contributions are accepted under the
[Contributor License Agreement](https://github.com/cronumstudio/.github/blob/main/CLA.md).
