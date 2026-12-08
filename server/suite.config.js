/**
 * Tasks as a product, for suite-core: what it is, the same for every install.
 * Where and how a copy runs —its address, secrets, WorkOS, plans for a hosted
 * service— comes from the environment instead (.env.example). Checked on
 * start: a mistake here stops the server, saying what is wrong. See the
 * suite's docs/architecture.md, section 5.
 *
 * It lives in server/ because that is the folder installs mount live.
 */
import { COMMON_FEATURES, pick } from './suite/plans.js';

export default {
  app: {
    id: 'tasks',                       // also the cookie (tasks_sid) and the database (tasks.db)
    name: 'Tasks',
    color: '#EF4B2A',                  // coral: the accent of the OAuth consent screen
    icon: '/icons/favicon.svg?v=2',    // with the version the icons carry (docs/development.md)
    port: 3456,
    languages: ['en', 'es', 'fr', 'de', 'it'],   // the suite's texts (the consent screen); English is the fallback
  },

  // Lists are shared person to person: no groups. Nothing is sold here: in Cronum Work the
  // plan and its payments are the host's, the same in every module. The live
  // channel (/api/events) and notifications (/api/push/*, the same VAPID keys
  // and table as before) are the suite's; events.js and notify.js say what.
  // Attachments are stored, served and swept by the suite (modules.uploads);
  // attachments.js keeps their table, the limit per task and the trash.
  modules: { organizations: false, live: true, push: true, uploads: true },

  accounts: { minPasswordLength: 10 },

  // What a plan may switch off or cap. Without PLANS there is one plan with every
  // default: free and unlimited. The barriers are the suite's entitlements.require,
  // and plans.js's requireListRoom for the lists cap, which counts them.
  features: {
    'lists.max': { type: 'limit', default: null, label: 'own lists' },
    sharing: { type: 'flag', default: true, label: 'sharing lists' },
    attachments: { type: 'flag', default: true, label: 'photos and files in tasks' },
    mcp: { type: 'flag', default: true, label: 'using Tasks from an assistant' },
    // Photos and files a person keeps, in MB (50, 5120, 10240…): their own in use, and in their
    // lists what is in the trash or was left by whoever no longer has the list (attachments.js PAYER).
    'storage.mb': { type: 'limit', default: null, label: 'storage for photos and files (MB)' },
    // The suite's common keys, by the plan of the list's owner: retention.days is how long the
    // trash and completed tasks are kept (store.js, sweep); assign is giving tasks to others;
    // templates, the ready-made categories beyond the supermarket's and one's own (templates.js);
    // publish, a list's public page (free), and embed, that page in another site's iframe (Pro's)
    // (public-page.js).
    // The hosted service reads the suite's catalog (PLANS=cronum-work, suite/plans.js).
    ...pick(COMMON_FEATURES, ['retention.days', 'assign', 'templates', 'mcp.calls_per_day', 'publish', 'embed']),
  },
  // The catalog without PLANS: one free plan. Its id is English, as in every app of the suite; it
  // was "gratis" until 1.50.0, which renamed the stored grants (migration 8), and the suite stops
  // the start of an install whose PLANS or DEFAULT_PLAN still say "gratis".
  plans: { free: { name: 'Free' } },
  defaultPlan: 'free',
};
