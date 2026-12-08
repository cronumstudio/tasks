/**
 * Accounts with WorkOS (AUTH_PROVIDER=workos), set up by suite-core from the
 * environment (platform.js): WorkOS links kept as identities of the suite's
 * accounts, and Tasks' sessions.
 *
 * Off by default. Then Tasks keeps its own accounts, with passwords, and AI
 * clients connect through the suite's built-in OAuth. With WorkOS, people
 * sign in on AuthKit's page —sign-up, 2FA, Google, recovery— and AuthKit is
 * also the authorization server for the MCP. See docs/workos.md.
 *
 * The links older versions kept in users.workos_user_id are adopted the first
 * time each person signs in; permissions, lists and manual MCP tokens work
 * exactly the same in both modes. A half-configured WorkOS stops the start.
 */
import { suite } from './platform.js';

/** Whether accounts sign in on WorkOS (AUTH_PROVIDER=workos) rather than with passwords here. */
export const WORKOS = suite.config.install.authProvider === 'workos';
