/**
 * Push notifications on the client.
 *
 * On iPhone they only work with the app added to the home screen, and the
 * permission has to be asked for from a tap by the user, never on start-up.
 * That is why all of this is triggered from a button in Settings.
 *
 * `pushStatus()` answers `{ status }` with one of: 'not-configured' (the server
 * has no keys), 'needs-install' (iPhone, app not installed), 'unsupported',
 * 'denied', 'active' (this device is subscribed) or 'inactive' (it can be).
 *
 * What the browser can do and turning notices on are the kit's (suite push.js), as Settings'
 * are: the same device is one row with one name whoever turned them on, and a subscription
 * made with keys the install no longer has is replaced, not sent again.
 *
 * Inside the suite's app on a phone (native.js) there is no Web Push: the app notifies itself
 * (APNs, FCM and its local reminders), and the kit's pushSupport() says 'unsupported' there, which
 * is no browser without notices: in the app the state is the phone's permission, as the app says
 * it (`push-state`), and turning them on is the app's (open-app-settings).
 */
import { API } from './api.js';
import { state } from './store.js';
import { el, toast } from './util.js';
import { t, currentLanguage } from '../suite/i18n.js';
import { markNoticesOn, markNoticesOff, pushSupport, ensureSubscription } from '../suite/push.js';
import { inApp, can, lastNative, onNative, openAppSettings } from '../suite/native.js';

/**
 * In the app, what the phone allows (`push-state`): denied, never asked ('inactive': a tap asks),
 * or allowed. Not told yet, or a build from before 'push' (its reminders are local ones), counts
 * as on: a warning that may be false is worse than none, and Settings › Notifications says the rest.
 */
function appStatus() {
  if (!can('push')) return { status: 'active' };
  const said = lastNative('push-state')?.state;
  if (said === 'denied') return { status: 'denied' };
  if (said === 'undetermined') return { status: 'inactive' };
  return { status: 'active' };
}

/** Current state, to draw the settings. */
export async function pushStatus() {
  // The app's notices don't need the install's Web Push keys: it is asked before them.
  if (inApp()) return appStatus();
  const config = state.push || { enabled: false };
  if (!config.enabled) return { status: 'not-configured' };
  const support = pushSupport();
  // An iPhone or iPad tab: Apple gives notices only to the app on the home screen.
  if (support === 'install') return { status: 'needs-install' };
  if (support === 'unsupported') return { status: 'unsupported' };
  if (support === 'denied') return { status: 'denied' };

  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription) return { status: 'active', subscription };
  return { status: 'inactive' };
}

/** Asks for permission and registers this device. It has to be called from a click. */
export async function enablePush() {
  // In the app: the system's prompt if it can still be shown, the phone's settings otherwise (the
  // app's own). What it answers comes back as `push-state`, and whoever listens paints again.
  if (inApp()) return openAppSettings();
  const config = state.push || {};
  if (!config.enabled || !config.public_key) {
    toast(t('push.noKeys'), { error: true });
    return false;
  }
  // The permission is asked first, from the tap; then the browser and the server can fail (a
  // system block, the notification service down). It returns false and says what happened: if
  // this propagated, whoever called would be left waiting with the button off and no explanation.
  try {
    const { answer } = await ensureSubscription({
      key: config.public_key,
      post: (body) => API.subscribePush(body),
      // The language the person reads the app in (their saved choice, or the
      // browser's when it is automatic), so that notices are written in it.
      lang: currentLanguage() || navigator.language || null,
    });
    // This person turned them on here: signing out and in again brings them back (the kit's renewNotices).
    markNoticesOn(answer?.user_id ?? state.user?.id);
    toast(t('push.enabled'));
    return true;
  } catch (err) {
    const why = {
      install: 'push.iosInstall',
      unsupported: 'push.unsupported',
      not_allowed: globalThis.Notification?.permission === 'denied' ? 'push.denied' : 'push.needPermission',
    }[err?.message];
    toast(why ? t(why) : t('push.registerFailed', { error: err?.cause?.message || err?.message }), { error: true });
    return false;
  }
}

/** Unregisters this device. */
export async function disablePush() {
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription) {
    await API.unsubscribePush(subscription.endpoint).catch(() => {});
    await subscription.unsubscribe().catch(() => {});
  }
  markNoticesOff(state.user?.id);
  // Whoever turns notifications off does not want the cover banner to offer
  // them again the very next moment.
  postponeOffer();
  toast(t('push.disabled'));
}

/**
 * Lets this browser's subscription go on signing out: its notices carry task
 * titles and list names, and kept, they went on reaching a shared phone after
 * the person left it —and showed as "on" to whoever came in next—. Only once the
 * server has heard (the kit's signOut `before`): the server forgets the address
 * with the session, and Tasks used to let go of it before asking, so a "no", or
 * no signal, left the person signed in and without notices.
 */
export async function forgetDevice() {
  const registration = await navigator.serviceWorker?.getRegistration();
  const subscription = await registration?.pushManager?.getSubscription();
  await subscription?.unsubscribe().catch(() => {});
}

/* ---------------------- reminders that would not arrive ------------------- */

/**
 * A line that says when a list's reminders would not reach the person here,
 * with a button when a tap can fix it; hidden while they would. It goes
 * under the switch that turns them on and in a task's "Remind me".
 *
 * Reminders travel as notices, so two things stop them: this device not
 * receiving notices, and the person having silenced the list's notices
 * (`listId`, when there is a list). The device comes first: with it off,
 * turning the list on would change nothing. It is painted when the browser
 * answers, and again after each fix, in case the other one is left.
 */
export function remindersWarning({ listId = null } = {}) {
  const box = el('div', { class: 'remind-warning', role: 'status', hidden: true });
  const say = (text, fix = null) => {
    box.replaceChildren(...[el('p', { text }), fix].filter(Boolean));
    box.hidden = false;
  };
  const paint = async () => {
    const { status } = await pushStatus().catch(() => ({ status: 'unsupported' }));
    if (status === 'inactive') {
      say(t('push.remindWarn.inactive'), el('button', {
        class: 'kit-btn kit-btn--small', type: 'button', text: t('push.remindWarn.enable'),
        onclick: async () => { if (await enablePush()) paint(); },
      }));
      return;
    }
    // In the app a refusal is undone in the phone's settings, which it opens.
    if (status === 'denied' && inApp()) {
      say(t('push.remindWarn.denied'), el('button', {
        class: 'kit-btn kit-btn--small', type: 'button', text: t('kit.notifications.goToSettings'),
        onclick: () => openAppSettings(),
      }));
      return;
    }
    const device = {
      'not-configured': t('push.remindWarn.unconfigured'),
      'needs-install': t('push.remindWarn.needsInstall'),
      unsupported: t('push.remindWarn.unsupported'),
      denied: t('push.remindWarn.denied'),
    }[status];
    if (device) { say(device); return; }
    if (listId != null && state.notifications?.[listId] === false) {
      say(t('push.remindWarn.muted'), el('button', {
        class: 'kit-btn kit-btn--small', type: 'button', text: t('push.remindWarn.unmute'),
        onclick: async () => {
          try {
            await API.setListNotifications(listId, true);
            state.notifications = { ...state.notifications, [listId]: true };
            paint();
          } catch (err) { toast(err.message, { error: true }); }
        },
      }));
      return;
    }
    box.hidden = true;
    box.replaceChildren();
  };
  paint();
  // The app says when the phone's permission changes (its prompt, back from its settings): painted
  // again, until the line, once on the page, has left it.
  if (inApp()) {
    let shown = false;
    const stop = onNative('push-state', () => {
      if (box.isConnected) shown = true;
      else if (shown) { stop(); return; }
      paint();
    });
  }
  return box;
}

/* --------------------------- offer on the cover --------------------------- */

const POSTPONED_KEY = 'tasks.notices.postponed';
const ONE_MONTH = 30 * 24 * 60 * 60 * 1000;

/** When the offer was last postponed, as a timestamp (0 if never). */
function postponedAt() {
  try { return Number(localStorage.getItem(POSTPONED_KEY) || 0); } catch { return 0; }
}

/** Notes that now is not the time to offer notifications again. */
export const postponeOffer = () => {
  try { localStorage.setItem(POSTPONED_KEY, String(Date.now())); } catch { /* private mode */ }
};

export const offerPostponed = () => Date.now() - postponedAt() < ONE_MONTH;
