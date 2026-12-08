/**
 * Offer of notifications on the cover.
 *
 * The notification permission can only be asked for from a gesture by the
 * person, never on start-up. And as long as nobody asks for it, the system does
 * not show the app in its notification settings: it does not exist for it yet.
 * With the option hidden in Settings, that turns into an app that "does not
 * notify" with no explanation of why.
 *
 * This banner (the suite's, under the header) is the step before: it shows on
 * entering, tells what the notifications are about and, if accepted, triggers
 * the real permission from that very tap. Closing it postpones it, and then it
 * does not come back for a month.
 */
import { state } from './store.js';
import { pushStatus, enablePush, offerPostponed, postponeOffer } from './push.js';
import { showBanner, hideBanner } from './frame.js';
import { t } from '../suite/i18n.js';

/** Shows the offer if it makes sense to. Silent in any other case. */
export async function offerNotifications() {
  if (offerPostponed()) return;
  if (!state.push?.enabled) return;

  // Only "inactive" is actionable: the rest are cases with no possible
  // permission (denied, browser without support, iPhone not installed) or
  // already settled. All of them are explained in Settings → Notifications,
  // which is where they belong.
  const info = await pushStatus().catch(() => null);
  if (info?.status !== 'inactive') return;

  showBanner('push', () => ({
    kind: 'accent',
    iconName: 'bell',
    text: `${t('push.prompt.title')} ${t('push.prompt.text')}`,
    action: {
      label: t('push.prompt.enable'),
      // No await before asking for the permission: the browser demands that it
      // comes out of the tap, and a wait in between would invalidate it.
      onClick: () => { enablePush().then((ok) => { if (ok) hideBanner('push'); }); },
    },
    onClose: () => postponeOffer(),
  }));
}
