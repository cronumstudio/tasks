# Development

## Running from source

```bash
git clone --recurse-submodules https://github.com/cronumstudio/tasks.git
cd tasks
npm start          # or: npm run dev, which restarts on change
```

Node 24 or newer. `npm install` downloads nothing — there are no dependencies. `server/suite`
is suite-core, a git submodule: in a clone made without `--recurse-submodules`, run
`git submodule update --init` first. To try it on a throwaway database with a known password:

```bash
DATA_DIR=$(mktemp -d) ADMIN_USER=admin ADMIN_PASSWORD=admin12345 npm start
```

## With Docker, against your working copy

```bash
docker compose -p tasks up -d --build
```

`docker-compose.yml` is the development compose file (self-hosted installs run
[Cronum Work](https://github.com/cronumstudio/work) instead). It builds the image from source,
mounts `server/`, `public/` and `scripts/` from disk, and starts the server under
`scripts/watch-server.js`, so you edit code without rebuilding anything.

| What you changed | What to do |
| --- | --- |
| Anything in `public/` | Reload the page |
| Anything in `server/` | Nothing: the watcher restarts the process within ~2 s |
| `.env` | `docker compose -p tasks up -d`. A restart is not enough — Docker fixes environment variables when the container is *created* |
| `Dockerfile` or the compose file | Same, with `--build` |

**Why not `node --watch`.** It waits for the kernel to report each change (inotify), and
edits made over a network share (a folder on another machine mapped as a drive) may never
reach the container: the server can then run for days on stale code while the web, served
straight from disk, already expects the new API. The watcher checks file dates every two
seconds instead, which works over any mount, and restarts the server if it crashes on its
own. To check it works, `touch server/index.js` and follow the log
(`docker compose -p tasks logs -f tasks`): within a few seconds the watcher writes
`the server code has changed; restarting`.

Each restart drops the live SSE connections. Clients reconnect on their own. A change that
touches many files at once, like a `git checkout`, is waited out and causes one restart.

## Tests

```bash
npm test
```

First `node --test` runs `test/`: the parts that start an install of their own or need none —
accounts with WorkOS (`workos.test.js`), plans (`plans.test.js`), Tasks as a module of a host
(`as-module.test.js`, see [As a module of Cronum Work](#as-a-module-of-cronum-work)), migrations
over an old database (`migrations.test.js`), the SQL statements per MCP answer
(`query-counts.test.js`) and more. Each runs on its own: `node --test test/plans.test.js`. The
servers, clients, fakes and checks they use are the suite's test kit
(`server/suite/tools/test-kit.mjs`).

Then the smoke suite (`scripts/smoke-test.js`) starts a server against a temporary database
and runs over a thousand checks: isolation between users, `view`/`edit` permissions, live
events, the fields each list turns on, starring and My Day with its daily expiry, product
categories, history and suggestions, input validation, attachments, the orphan-sweep guard,
and the full MCP flow. It also checks that no translation is missing (see
[Languages](#languages)).

No services and no `npm install` needed. CI runs `npm test` and `npm run i18n` on every pull
request and on every push to `main`.

## Project layout

```
docker-entrypoint.sh   fixes /data permissions, then drops privileges
server/
  index.js         the server: suite-core's createApp with what module.js gives
  module.js        createModule(): Tasks' routes, tools, pages and data for createApp, and its
                   clean-ups and reminders (start), for index.js and for a host
  suite.config.js  Tasks as a product for suite-core: id, languages, what a plan can limit
  platform.js      creates suite-core's services from that file and the environment, or
                   joins a host's (joinHost) when one is loading Tasks as a module
  migrations.js    Tasks' schema as numbered migrations (the suite's own run after them)
  db.js            the database (suite-core's), task numbers, seeds, list settings
  auth.js          who may see and change each list (sessions, sign-in and MCP tokens are suite-core's)
  ownership.js     whose something is: what an editor of a shared list may delete, and what only its owner may
  list-sharing.js  sharing a list (suite-core's sharing engine): offers, accepting, leaving, permissions
  share-brake.js   the brake on invitations: how many per hour, one notice per sender and recipient a day
  api.js           REST API
  store.js         domain logic shared by REST and MCP
  catalog.js       supermarket catalogue: products, aisles, aliases
  templates.js     category templates: the ready-made ones and a person's own, and applying them
  events.js        live sync over SSE
  reminders.js     reminders at a given time, sent once as a push notice
  zoned-time.js    wall-clock times in a time zone, with Intl alone
  metrics.js       what the host's admin Usage tab asks of Tasks: tasks created per day and a few figures
  public-page.js   a list's public page: its link, turning it on and off, and what the page shows
  portable.js      what Tasks' data is, for copies of an account or of the whole install
  import.js        lists and tasks brought in from another app (POST /api/import, Microsoft
                   To Do first): the bundle checked, a dry run, and what came in kept by its ref
  cards.js         in a host, a task or a list as a card for the other modules of Cronum Work
  usage.js         in a host, what someone has in Tasks, for the admin's usage page
  calendar.js      in a host, its tasks due each day for Cronum Work's calendar, and the days
                   ahead of those that repeat
  day.js           in a host, the daily summary's: what someone has to do today (My Day's lists
                   and rule) and the tasks they completed on a day of theirs
  sample-data.js   in a host, Tasks' part of the examples of Settings («Café Alba», «Ritmo»):
                   one made in one go, and taken back whole
  notify.js        composing activity notifications, in each recipient's language (sending them is suite-core's push.js)
  i18n.js          translations on the server: push notices, what a new account is seeded with, errors an assistant reads
  mcp.js           what is Tasks' own in the MCP (instructions, tools, errors); the transport is suite-core's
  mcp-tools.js     the 29 tools the assistant sees
  mcp-prompts.js   the MCP prompts (setup_tasks) and the standing instruction they carry
  accounts.js      accounts with WorkOS (AUTH_PROVIDER=workos): suite-core's modules, same way
  plans.js         plans: catalog, a user's plan and the barriers
  resolve.js       loose matching of names and dates
  text-utils.js    text normalisation for search and history
  crypto-utils.js  tokens for the old users.mcp_token column and its migration: suite-core's crypto.js
  attachments.js   photos and PDFs: their table, the limit per task, the trash (storing, serving
                   and the orphan sweep are suite-core's uploads.js)
  http-utils.js    suite-core's HttpError and router, request parsing and Tasks' validators
  version.js       the version the app reports
  suite/           suite-core, the code shared by the Cronum Studio apps (git submodule)
public/
  index.html, css/, icons/, sw.js, manifest.webmanifest
  shared.html, css/shared.css, js/shared-page.js    a list's public page, read only
  i18n/  en.json - es.json - fr.json - de.json - it.json    the interface texts, one catalog per language
  js/  boot.js (Tasks on its own page) - place.js (its own page or a window of Cronum Work)
       main.js - parts.js - frame.js - store.js - views.js - modals.js - settings.js - api.js
       util.js - palette.js - offline.js - fresh.js - suggestions.js - ask-category.js
       photo-zoom.js - push.js - push-prompt.js - standing.js - sidebar-drag.js - phone.js
       repeat.js (the rules of repeating tasks, the server reads it too)
scripts/
  as-module.js        Tasks as a module of a bare host (suite-core host.js) at /tasks/: what
                      test/as-module.test.js starts, and a way to try it by hand
  data.js             exports and imports an account's data, or the whole install, from the command line
  generate-vapid.js   generates a Web Push key pair for .env (optional: the app makes its own)
  watch-server.js     runs the server and restarts it when server/ changes
  smoke-test.js       the acceptance suite
  query-counts.js, usage-all.js, list-redraw.mjs    measurements the tests check; run on their own, they print them
test/                 what runs apart with node --test (checks.js: what the files share)
```

## The interface: the suite's web kit

The frame, sign-in, Settings, the notices, the live channel, the new-version notice and the
service worker are the suite's web kit, served by suite-core at `suite/` under the app's base
(its guide: `server/suite/docs/web-kit.md`). `index.html` links `suite/tokens.css` and
`suite/kit.css` before `css/styles.css`, and `<html data-app="tasks">` picks Tasks'
coral from the kit's tokens. `styles.css` names the kit's variables (`--kit-panel`,
`--kit-muted`, `--kit-radius`…) and keeps its own only for what is Tasks' (`--accent`, a list's
colour that views.js paints; the star, the sun, a row's shadow). Buttons, icon buttons, chips,
swatches, the round check, avatars, segmented choices, empty views and group headings are the
kit's classes (`kit-btn`, `kit-chip`, `kit-round-check`…, the guide's "Components in the sheet
alone"). What is Tasks' own is drawn inside the frame:

- `frame.js` builds the frame (`createShell`, a sidebar and a list with its detail) and
  puts Tasks' parts, which `parts.js` builds, into it: the views and the lists into the
  sidebar, the open list into the list pane, the open task into the detail pane (the search is
  the kit's, the sidebar's first line, as in every module). On a phone
  the sidebar is a drawer and the task a screen of its own; from 960 px the task is a column
  on the right of the list. It also keeps the banners (offline, a new version, the offer of
  notices) so that they are written again when the language changes.
- `settings.js` opens the kit's Settings with Tasks' own sections: Preferences, Lists (what
  new lists start with), Lists that send notifications and Sharing (the kit's `shared.js`
  with Tasks' lists, read from `/api/bootstrap` by `sharedItems()` in `util.js` and changed
  through the share and invitation routes), plus blocks under Your AI and About.
- `main.js` starts it all: the kit's `signIn()` when there is no session, `connectLive()`
  for the live channel, `watchUpdates()` for the new-version banner.
- `sw.js` is the kit's `sw-core.js` with Tasks' shell; the kit's files join it by themselves.

- `offline.js` keeps the copy of the lists and the queue of changes made without a signal on the
  device, in the kit's `local.js` (the `tasks-local` IndexedDB database) and `outbox.js`, which
  sends each change with an `Idempotency-Key`. Tasks' own rules ride on top: the time each change
  was made (`client_ts`, so the server knows a late one), a negative provisional id on screen for
  a task created offline (`tmp-…` in the queue), and the copy read into memory at start so the
  views can draw from it. The database opens with the kit's patience (`LOCAL_PATIENCE_MS`): one
  that hangs lets the start go on without the copy, as in the other modules.
  Only changes of tasks are queued; a category made on the spot (`ask-category.js`) still works
  offline because it travels inside one: it gets a negative id on screen and in the copy of the
  workspace (`provisionalCategory`, store.js), and the change that puts a task in it sends
  `item_category: { name, color }`, which the server finds or makes by that exact name.
  Every other change of category sends `item_category: null`, so that when two changes to one
  task are joined in the queue the last one said wins.
  Without signal nothing waits for the server (1.68.0): a request gives up after 8 s
  (`PATIENCE_MS` in `api.js`, the kit's `setPatience` for its own requests); a view shows the copy
  when the server takes longer than 0.7 s (`PROMPT_MS` in `store.js`) and the server's answer over
  it when it comes; once a request finds no signal, the ones still waiting give up too, reads go to
  the copy and changes of tasks to the queue at once, and `/version` is asked now and then (3 s,
  doubling up to 30 s; at once on the browser's `online`, coming back to the app, or a change made)
  to find out when it is back (`isOffline`, `onSignal`, `checkSignal` in `offline.js`).
  The start draws from the copy (1.73.0): once the server has confirmed who is signed in, their id,
  name and language are kept as `tasks.user` (`rememberUser`). On the next start, if the copy of the
  workspace is that person's, `startFromCopy()` in `main.js` draws the frame, the sidebar and the open
  view (`openList`/`openSmart` with `fromCopy`) from it before any answer of the server, then asks
  `/api/me` and draws the server's lists and tasks over the copy in place. A 401 forgets `tasks.user`
  and reloads to the sign-in screen; another person signed in drops the copy (`forgetCopy`, never the
  queue) and starts again; signing out wipes `tasks.user` with the copy. Without `tasks.user` (the
  first time, or after a 401) the start waits for the server, as before.

## As a module of Cronum Work

Tasks also runs as a module of a host (suite-core `host.js`, its architecture §21): the app that
brings Tasks, Projects, Next and Notes together mounts it at `/tasks/`, with the host's database,
session, accounts and `/admin`. `npm run start` is unchanged; `node scripts/as-module.js` runs
Tasks in a bare host, and test/as-module.test.js checks it there. Nothing changes for Tasks
on its own, as long as:

- **The server's parts live in `server/module.js`.** `createModule()` returns what `createApp`
  takes (pages, routes with the change log, MCP tools in each person's time zone,
  `serializeUser`, version, data for copies, and `preload`: `/api/me` and `/api/bootstrap`, what the
  page asks first, which a host names in the page's `Link` header) and `start()`, the clean-ups and reminders, which
  returns a function that stops them. `index.js` spreads it and calls `start()` before listening;
  a host does the same. Hooks on accounts (`whenRemoved`, `whenCreated`) are registered once, when
  the file is imported. `platform.js` tries `joinHost()` before `createSuite()`.
- **The browser names no path of the site as it is.** `index.html` and the scripts use paths
  relative to their base (`suite/kit.css`, `js/main.js`, `../suite/i18n.js`), and what code builds
  goes through the kit's `at()` (`fetch(at(route))`, `register(at('/sw.js'))`, attachment URLs).
  The queue of offline changes keeps the app's paths (`/api/tasks/7`) and `at()` is applied when
  they go up. The views live in the query (`?list=`, `?view=`, `?task=`), never in the path, so
  they don't care where the page is. The smoke test fails on an absolute path in `public/`.
- **`sw.js` lists its shell relative to the worker** (`'./'`, `'js/main.js'`), the notices' icons
  too; the kit reads the rest from its scope, puts the `url` a notice carries (`/?list=…`) under
  it, and names the cache after it.
- **The manifest stays as it is**: on its own its `id`, `start_url` and `scope` are the identity
  of the copies installed on phones. The host serves it rewritten for `/tasks/`.
- **Inside a host the accounts are the suite's**, made before Tasks' tables: `users` has no
  `mcp_token` (a new account gets the placeholder only where the column exists), and
  `avatar_color` comes from the baseline (migration 1), whose `CREATE TABLE IF NOT EXISTS users`
  adds nothing there.
- New tables, routes and tools follow suite-core `CONVENTIONS.md` §9.

## Languages

The interface comes in English (the base), Spanish, French, German and Italian, and the person
chooses theirs under Settings → Language and theme (`Automatic` follows the browser). The rules below
are the same ones the other apps of the suite follow
([suite-core's `CONVENTIONS.md`](https://github.com/cronumstudio/suite-core/blob/main/CONVENTIONS.md),
section 1; a checkout of it is at `server/suite/CONVENTIONS.md`).

- **English is the base.** Spanish, French, German and Italian are translations of the English
  text, written to the same register as the suite's own catalogs (`server/suite/i18n/`): the
  informal "you" in Spanish, German and Italian, the formal one in French, and the same words for
  *list*, *task*, *shared*, *sign in*. No `TODO` placeholders, ever.
- **No visible text in the code or the HTML.** Everything a person reads comes from the
  catalogs: in the browser through `t('key', { vars })` from the kit (`/suite/i18n.js`, the same
  in every app, with the language, `translateDom` and the Intl formats), in `index.html` through
  `data-i18n="key"` and `data-i18n-attr="aria-label:key;title:key"`, and on the server through
  `translator(lang)` (`server/i18n.js`, the suite's `appTexts`). Use a static key string in
  `t('…')` so the checker can find it; for a value picked from a map, write the full keys in
  the map.
- **Catalogs are flat files of dotted keys**, one per language in `public/i18n/`
  (`settings.prefs.title`). A value is a text with `{placeholders}` or a plural object
  (`{ "one": "…", "other": "…" }`, plus exact forms such as `"=0"`) picked with the `n`
  variable. A key missing in a language shows the English one; one missing everywhere shows
  itself, so it gets noticed. The suite's own catalogs (the sentence of each error code it
  sends, the names of its fields) are merged underneath, and Tasks' text wins when it gives
  one.
- **A new key goes into all five files**, with the same placeholders and the same plural
  forms. `npm run i18n` checks that (keys, placeholders, plural forms, leftover `TODO`), and
  the tests fail if one language misses a key.
- **The API answers error codes, not sentences.** `badRequest('field_too_long', { field:
  'title', max: 200 })` is sent as `{ "error": "field_too_long", "field": "title", "max": 200
  }`, and the browser writes the sentence in the person's language from `errors.<code>` and
  `fields.<field>`. Codes are English `snake_case`. Reuse the suite's (`not_found`,
  `forbidden`, `field_required`, `field_too_long`, `field_invalid`, `file_too_large`,
  `plan_feature`…) before inventing one; a new Tasks code needs its `errors.<code>` sentence
  in the five files. Where the browser can't write the sentence — what an assistant reads in
  an MCP error — the server does, with `errorSentence()`.
- **Dates and numbers are written by `Intl`**, in the chosen language: weekdays, months,
  "today" and "tomorrow", "3 days ago". Never a hand-written array of names, and never a
  date built by concatenating pieces. Sorting names uses the language's collation
  (`compareText`).
- **What people write is never translated** — list names, task titles, notes, categories —
  and the logic that reads it understands English, Spanish, French and German: the MCP
  resolves names and dates ("tomorrow", "mañana", "demain", "morgen") and ignores the filler
  words of each one.
- **Where the language comes from.** `prefs.lang` is `auto`, `en`, `es`, `fr`, `de` or `it`, saved
  through `PATCH /api/me`. In the browser, `auto` means the first of the browser's languages
  we have, else English. On the server, `languageFor(req, user)` takes the saved choice, then
  `Accept-Language`, then `prefs.lang_seen` (the language the person's browser last resolved,
  which the web app reports when it follows the browser), then the account's locale, then
  `DEFAULT_LANGUAGE` (English if unset). `userLanguage(user)` is the same without a request:
  what an MCP call or a notice uses. That is what writes each recipient's push notice, a new
  account's first lists and categories, the shopping catalog and the OAuth consent screen.
- **MCP tools, parameters, descriptions and results are in English.** The assistant is the
  one that talks to the person in their language.
- **A new file** in `public/js/` or `public/i18n/` goes into `shell` in `public/sw.js` too, or
  the app will not start offline; bump `version` there so installed apps pick it up.
- **The kit's texts** (`kit.*`: sign-in, Settings, the frame) are suite-core's, in
  `server/suite/i18n/`. `npm run i18n` (`node server/suite/tools/i18n.mjs app . --skip catalog.js --skip metrics.js`)
  runs the suite's checks of an app's texts, the same in every app: flat catalogs that agree, the
  keys in use, no text for people written in the browser's code or in `index.html`, and nothing on
  the server in another language (`catalog.js` is the shopping catalog and `metrics.js` the words of the admin's Usage tab: data in every language);
  the tests run them. A line that has to keep such a word (the words the server reads in other
  languages, such as the Spanish for "me") says `i18n-exempt` and why.

## Icons

The icons in `public/icons/` are the Cronum Tasks logo, which the licence doesn't cover (see
the README's License section). They are not drawn here: they are generated from masters
that Cronum Studio keeps outside this repository, so a contribution can't regenerate them.
If one needs to change, say so in an issue.

They are `favicon.svg` and every PNG the manifest, `index.html` and `sw.js` use: favicons
(32, 64), manifest icons (192, 512), maskable (full bleed, glyph inside the 80 % safe circle),
`apple-touch-*` (opaque, iOS rounds them) and `badge-96.png` (the glyph alone, for Android
notifications). Whenever they are replaced:

- bump the `?v=` on every icon URL (`public/index.html`, `public/manifest.webmanifest`,
  `public/sw.js`, `icon` in `server/suite.config.js`). Icons are cached for a day by the server and by
  Cloudflare, so the same URL keeps serving the old ones, and a new URL is also what makes
  Chrome refresh the icon of the installed app;
- bump `version` in `public/sw.js` so installed apps drop the cached ones.

## Releasing

The version lives in **two** places that must agree: `package.json` and
`server/version.js`. A test enforces that. Each change to the app gets a new version, never
one that an open pull request already uses.

Tasks reaches people as a module of Cronum Work: the
[work repository](https://github.com/cronumstudio/work) pins this one as a git submodule at a
given commit and builds one image with every module in it. No standalone image of Tasks is
published, and the `Dockerfile` here is for trying the module on its own.

## Conventions

- **No npm dependencies.** This is a deliberate constraint, not an accident. It is why the
  image is small, why multi-arch builds are trivial (nothing compiles), and why there is no
  supply chain to audit. Reach for `node:` built-ins first.
- **The interface is built with `el()`** in `public/js/util.js`, which goes through
  `textContent` and `setAttribute`. Nothing is ever assembled as an HTML string. That is
  the entire XSS defence, so keep it that way.
- **Everything is in English**: code, identifiers, comments, MCP tool names and texts, file
  names, environment variables, documentation and commit messages. The only other languages
  are the interface translations in `public/i18n/` (see [Languages](#languages)).
- **Comments explain why, not what.** When a decision was odd, the reason is written next to it.
- **Renaming keeps the old name working.** What existing installs depend on — an environment
  variable, a `localStorage` key, an MCP tool parameter, a key of `PLANS` — keeps being read under
  its old name as a fallback, and user data under an old key is moved to the new one rather
  than dropped (the offline change queue must never be lost).
