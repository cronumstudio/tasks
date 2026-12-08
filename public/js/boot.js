/**
 * Tasks on its own page (index.html): the whole document is its, with its own
 * service worker, the keyboard fitted by the kit and the iPhone's canvas
 * checked, and Tasks mounted in the page's body (main.js). Inside Cronum Work's
 * one-document shell none of this runs: the shell mounts Tasks in a window and
 * has the page's worker and keyboard itself; nobody checks the canvas there.
 */
import { mount, openRoute } from './main.js';
import { discardCopies } from './offline.js';
import { el } from './util.js';
import { registerWorker } from '../suite/worker.js';
import { fitToKeyboard } from '../suite/keyboard.js';
import { icon as kitIcon } from '../suite/icons.js';
import { t } from '../suite/i18n.js';
// Where the app is: / on its own, /tasks/ as a module of a host (suite-core host.js).
import { BASE } from '../suite/base.js';
import { markCroppedCanvas } from '../suite/app-start.js';

/* ---------------------------------- PWA ----------------------------------- */

/** An address of the app as Tasks' route: what comes after its base (`?list=12&task=389`). */
const routeOf = (address) => {
  const url = new URL(address, window.location.href);
  return url.pathname.slice(BASE.length) + url.search;
};

/** A notice tapped with the app open: its list, and its task when it has one. */
function openFromNotice(listId, taskId) {
  if (!listId) return;
  openRoute(`?list=${listId}${taskId ? `&task=${taskId}` : ''}`);
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    // At the app's base: /sw.js on its own, /tasks/sw.js as a module of a host, its scope with it;
    // in Cronum Work, the host's one worker at / instead, with this one retired (suite-core worker.js).
    registerWorker();
  });
  // On tapping a notification with the app open, the service worker says so: the suite's sends
  // 'notification' with what the server sent.
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'notification') openFromNotice(Number(e.data.data?.list_id), Number(e.data.data?.task_id));
  });
}

/*
 * Opened again from the taskbar or the start menu with the app already open,
 * Chrome and Edge bring that window to the front instead of opening another one
 * (the manifest's `launch_handler`). What it was opened for —an icon
 * shortcut, a list— then arrives here instead of in the address. The first
 * launch is left to the start, which reads the address itself (openRoute does
 * nothing until Tasks has its lists).
 */
window.launchQueue?.setConsumer((params) => {
  if (!params?.targetURL) return;
  openRoute(routeOf(params.targetURL));
});

/* ------------------------------ the iPhone canvas ------------------------- */

// With the app installed, iOS draws less of the screen than it has and fills the rest with the
// document's background: the kit checks it and marks it on the document, and the CSS decides what
// to do (`data-canvas="cropped"`, as in Projects). Checked again whenever the phone is turned.
window.addEventListener('resize', markCroppedCanvas);

/* ------------------------------- the keyboard ----------------------------- */

/*
 * On the phone the keyboard covers the lower part of the screen and the browser
 * slides the whole view up to keep the field in sight: the header and the first
 * tasks slid out at the top. The kit fits the frame to the part of the
 * screen left in view (keyboard.js), for the add bar and the task's detail alike.
 */
fitToKeyboard();

/* --------------------------------- start ---------------------------------- */

markCroppedCanvas();
mount(document.body).then(watchBlankScreen);

/*
 * Safety net against the blank screen.
 *
 * Any exception on the way to the frame or the sign-in screen leaves the screen
 * empty and unexplained, which is the worst possible failure: it looks as if
 * the app were broken for good. If neither is there after a few seconds, a
 * notice is shown with a button to reload skipping the cache.
 */
function watchBlankScreen() {
  setTimeout(() => {
    if (document.querySelector('.kit-app, .kit-signin')) return;
    const reload = el('button', { class: 'kit-btn kit-btn--primary', type: 'button', text: t('app.bootFailed.reload') });
    reload.addEventListener('click', async () => {
      // The worker and copies the page came from, discarded first while there is a signal (offline.js).
      await discardCopies().catch(() => {});
      location.replace(`${location.pathname}?fresh=${Date.now()}`);
    });
    document.body.append(el('div', { class: 'boot-failed', role: 'alert' }, [
      el('div', { class: 'kit-blank' }, [
        el('span', { class: 'kit-blank__icon' }, [kitIcon('refresh')]),
        el('strong', { text: t('app.bootFailed.title') }),
        el('p', { text: t('app.bootFailed.text') }),
        reload,
      ]),
    ]));
  }, 4000);
}
