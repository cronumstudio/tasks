/**
 * Generates the VAPID key pair that identifies this server to the push
 * services (Apple's, Google's…). It is done ONCE, and it is optional: without
 * VAPID_* the application generates its own on the first start and keeps them
 * in its database (suite/push.js).
 *
 *   node scripts/generate-vapid.js
 *
 * Copy the lines it prints into the .env file and recreate the container. If
 * you change these keys, existing subscriptions stop working and every device
 * will have to give permission again.
 */
import { generateVapidKeys } from '../server/suite/push.js';

const { publicKey, privateKey } = generateVapidKeys();

console.log(`
VAPID keys generated. Add this to your .env:

VAPID_PUBLIC_KEY=${publicKey}
VAPID_PRIVATE_KEY=${privateKey}
VAPID_SUBJECT=mailto:you@example.com

The public one goes to the browser (it is not secret). The private one must
never leave the server: it signs every notification.
`.trim());
