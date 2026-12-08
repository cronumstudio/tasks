/* Service worker: the suite's (web kit, suite/sw-core.js), which Tasks' own
   became. It keeps the application shell for opening without a network, and
   never caches data (/api, /mcp, /auth, /version…): the kit says why for each.
   The kit's files (suite/…) join the shell by themselves.

   Every path is relative to the worker, so the same file serves Tasks on its
   own (/) and as a module of a host (/tasks/, suite-core host.js); the kit
   reads the rest from its scope.

   When `version` goes up, the previous cache is wiped whole on activating.
   v18: My Day in yolk and Important in coral, and `/?app` as the app's address.
   v19: i18n.js and the language catalogs joined the shell, and the code base
   moved to English.
   v20–v24: temporary diagnostics, come and gone.
   v25: network first gives up after a few seconds when there is a copy.
   v26: the suite's web kit: its frame, sign-in, Settings and this worker.
   v27: t() and the language are the kit's (/suite/i18n.js).
   v28: paths relative to the worker, and the kit's base.js in the copy.
   v29: the kit's links.js, the Linked row of a task in Cronum Work.
   v30: ask-category.js, the question of where something added goes.
   v31: without edge-swipe.js: the drawer's gesture is the kit's (shell.js).
   v32: phone.js, Tasks inside Cronum Work's app (reminders and badge).
   v35: without js/theme.js: the theme before the first paint is the kit's
   (suite/theme.js, already in the copy with the rest of the kit).
   v36: boot.js, place.js and parts.js: the page starts Tasks through boot.js,
   and main.js mounts it where it is drawn (a window of Cronum Work too).
   v37: the photo code is the kit's (suite/images.js, in the copy with the
   rest of the kit), and Tasks keeps no copy of its own. v38: buttons, chips,
   the round check, swatches, avatars and group headings are the kit's
   (suite/kit.css), and styles.css names the kit's variables.
   v39: fresh.js, the copy kept up to date while Tasks is not on screen in
   Cronum Work. v40: palette.js, the colours util.js offers, in a file of
   their own so the server proposes the same free one. v41: croc.js, the
   details' "Do it with Croc" row (Cronum Work only). v42: modals.js, the cursor
   in the name of a new list or group. v43: repeat.js, the rules of tasks that
   repeat (views.js draws them, and the server reads the same file).

   A list's public page (shared.html, js/shared-page.js, css/shared.css) is not in the shell:
   it needs nothing of the app, and its data (/api/public/…) is never kept, so a page turned
   off stops showing at once. */

importScripts('suite/sw-core.js');

suiteWorker({
  version: 'tasks-v43',
  shell: [
    './',
    'index.html',
    'css/styles.css',
    // The page's start: it mounts main.js in the page (index.html has nothing else of Tasks).
    'js/boot.js',
    'js/main.js',
    // Where Tasks is drawn and its address (main.js and almost every module import it).
    'js/place.js',
    // Tasks' own parts of the page, which index.html had: without them nothing is drawn.
    'js/parts.js',
    // The version this copy is: the new-version notice compares it with the server's.
    'js/app-version.js',
    // The texts: without them (and the catalog below) the app would start showing keys.
    'js/api.js',
    'js/store.js',
    'js/util.js',
    // `util.js` exports the palette from it: missing, nothing would start offline.
    'js/palette.js',
    // `views.js` imports it: the rules of tasks that repeat, shared with the server.
    'js/repeat.js',
    'js/frame.js',
    'js/views.js',
    'js/modals.js',
    'js/settings.js',
    'js/standing.js',
    'js/suggestions.js',
    // `suggestions.js` and `main.js` import it from above: missing, nothing would start offline.
    'js/ask-category.js',
    'js/sidebar-drag.js',
    'js/push.js',
    'js/push-prompt.js',
    // `main.js` imports it from above; it does something only inside Cronum Work's app.
    'js/phone.js',
    'js/offline.js',
    // `main.js` exports it from above: Cronum Work's shell keeps the copy fresh with it.
    'js/fresh.js',
    // `views.js` imports it: the details' "Do it with Croc" row, in Cronum Work only.
    'js/croc.js',
    // The base language, which every other one falls back to key by key.
    'i18n/en.json',
    'manifest.webmanifest',
    // The icons carry a version in the URL (?v=): the server and Cloudflare keep
    // them for a day, and when the brand changed the old ones kept showing up
    // —even in the installed app's icon—. When changing them, bump the v in
    // index.html, the manifest, suite.config.js (app.icon), frame.js and here.
    'icons/icon-192.png?v=2',
    'icons/icon-512.png?v=2',
    'icons/favicon.png?v=2',
    'icons/favicon.svg?v=2',
    'icons/badge-96.png?v=2',
  ],
  // The other interface languages: switching to one offline is a nicety, so a
  // failure fetching them must not fail the install.
  optional: ['i18n/es.json', 'i18n/fr.json', 'i18n/de.json', 'i18n/it.json'],
  // The server writes each notice in the language of whoever receives it, and
  // says where tapping it goes (`url`: its list, its task, which the kit puts
  // under the worker's scope); a notice per list replaces the one before (`tag`).
  push: {
    title: 'Tasks',
    icon: 'icons/icon-192.png?v=2',
    // Android only uses the alpha channel: the bare glyph, not the whole square.
    badge: 'icons/badge-96.png?v=2',
  },
});
